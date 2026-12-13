import os
import json
import requests
from datetime import datetime
from dataclasses import dataclass
from enum import Enum
from typing import Optional, List, Dict, Set
from urllib.parse import urljoin
import time
import threading
import win32serviceutil
import win32event
import win32job
import win32api
import logging
import sys
import subprocess
import difflib
import chardet
import filecmp
import sys
import py7zr
import shutil

from testfarm_agents_utils import *
from testfarm_benchmarks_utils import *

from test_farm_tests import TestCase, BenchmarkCase
from test_farm_api import get_next_job, get_scheduled_test, get_scheduled_benchmark, register_host, unregister_host, update_host_status, complete_test, complete_benchmark, upload_diff, upload_benchmark_results, upload_temp_dir_archive, upload_output, Repository
from test_farm_service_config import Config
from test_farm_repository import checkout_repository
from logging.handlers import RotatingFileHandler

class CommandStatus(Enum):
    SUCCESS = "success"
    ERROR = "error"

    def to_string(self) -> str:
        return self.value

@dataclass
class CommandResult:
    status: CommandStatus
    exit_code: int
    stdout: str
    stderr: str
    leftover_processes: List[int]  # PIDs of child processes that were still running and got terminated

class TestFarmWindowsService(win32serviceutil.ServiceFramework):
    _svc_name_ = "TestFarm"
    _svc_display_name_ = "TestFarm Windows Service"
    _svc_description_ = "TestFarm tests and benchmarks executing service."

    def __init__(self, args=None):
        self._isDebugModeOn = args is None
        self.setup()

        if not self._isDebugModeOn:
            super().__init__(args)
            self.create_win32_event()

    def setup(self):
        self._running = False
        self._host = None
        self._config = None

        self.setup_config()
        self.setup_logging() 

    def create_win32_event(self):
        if not self._isDebugModeOn:
            self._hWaitStop = win32event.CreateEvent(None, 0, 0, None)

    def set_win32_event(self):
        if not self._isDebugModeOn:
            assert self._hWaitStop is not None, "Win32 event must be initialized before setting it."
            win32event.SetEvent(self._hWaitStop)

    def setup_config(self):
        script_dir = os.path.dirname(os.path.abspath(__file__))
        config_path = os.path.join(script_dir, 'config.json')
        self._config = Config.load_config(config_path)

    def setup_logging(self):
        assert self._config is not None, "Configuration must be initialized before setting up logging."

        os.makedirs(self._config.logging.log_dir, exist_ok=True)
        
        log_file = os.path.join(self._config.logging.log_dir, "testfarm_service.log")
        
        if self._isDebugModeOn:
            log_handler = logging.StreamHandler(sys.stdout)
            logging.info("Debug mode: logging to console")
        else:
            log_handler = RotatingFileHandler(
            filename=log_file,
            maxBytes=10*1024*1024,
            backupCount=5,
            )
        log_handler.setFormatter(logging.Formatter("%(asctime)s - %(levelname)s - %(message)s"))
        
        root_logger = logging.getLogger()
        root_logger.setLevel(logging.INFO)
        
        for handler in root_logger.handlers[:]:
            root_logger.removeHandler(handler)
            
        root_logger.addHandler(log_handler)
        
        logging.info(f"Logging initialized to: {log_file}")

    def clone_repository(self, repository: Repository, branch: Optional[str] = None, revision: Optional[str] = None) -> str:
        """Brings the host's clone of the repository to the sources a job must run on.

        Tests pass the branch and the pinned commit of their tests run. Benchmarks pass neither and get
        the repository's default branch - explicitly, because the clone is shared with tests and may
        have been left on any branch by the previous job.
        """
        requested = f"commit {revision} of branch {branch}" if revision else (f"branch {branch}" if branch else "default branch")
        logging.info(f"Fetching {repository.name} tests repository ({requested})...")

        local_repository_dir = expand_magic_variables(f"$__TF_TESTS_REPOS_DIR__/{repository.name}")

        connection_string = f"https://{repository.user}:{repository.token}@{repository.url.replace('https://', '')}"

        commit = checkout_repository(local_repository_dir, connection_string, branch, revision)

        logging.info(f"Tests repository {repository.name} is at commit {commit}")

        return local_repository_dir

    def fail_test_on_checkout_error(self, test, error: Exception):
        """Closes a test whose sources could not be checked out.

        Without this the test would stay "running" forever and its tests run would never complete.
        The reason is uploaded as the test output so it is visible on the results page.
        """
        logging.error(f"Could not check out sources for test {test.test.name} (ID: {test.id}): {error}")

        message_file = expand_magic_variables("$__TF_TEMP_DIR__/checkout_error.txt")
        try:
            os.makedirs(os.path.dirname(message_file), exist_ok=True)
            with open(message_file, 'w', encoding='utf-8') as f:
                f.write(f"The tests repository could not be checked out, the test was not executed.\n\n{error}\n")
            upload_output(test, self._config, message_file)
        except Exception as upload_error:
            logging.error(f"Could not upload the checkout error as test output: {upload_error}")
        finally:
            try:
                if os.path.exists(message_file):
                    os.remove(message_file)
            except Exception:
                pass

        complete_test(test, "error", self._config)
        logging.info("Test completed with ERROR (sources not available).")

    def SvcStop(self):
        self._running = False
        win32event.SetEvent(self._hWaitStop)

        logging.info("TestFarm service is stopping...")
        
        if self._host:
            try:
                logging.info(f"TestFarm service is stopping on host: {self._host.hostname}")
                
                update_host_status("Offline", self._host, self._config)
                logging.info(f"Host {self._host.hostname} status set to \"Offline\"")
                
                unregister_host(self._host, self._config)
                logging.info(f"Host {self._host.hostname} successfully unregistered")
            except Exception as e:
                logging.error(f"Error during host shutdown: {e}")

    def install_artifacts(self, artifacts):
        if artifacts is None or len(artifacts) == 0:
            logging.info("No artifacts to install.")
            return 0
        
        overall_exit_code = -1

        for artifact in artifacts:
            try:
                logging.info(f"Preparing install script for artifact: {artifact.artifact_definition.name} (Build Name: {artifact.build_name} Build ID: {artifact.build_id})")

                script_path = expand_magic_variables("$__TF_TEMP_DIR__/artifact_install_script.py")

                with open(script_path, 'w') as script_file:
                    script_file.write(artifact.artifact_definition.install_script)

                logging.info(f"Executing install script: {script_path}")
                exit_code = os.system(f"python {script_path} --build {artifact.build_id} --hostname {self._host.hostname} --timeout 60")
                
                if exit_code != 0:
                    logging.error(f"Install script failed with exit code {exit_code}")
                    overall_exit_code = exit_code
                else:
                    logging.info("Install script executed successfully")
                    overall_exit_code = 0

            except Exception as e:
                logging.error(f"Error executing artifact install script: {e}")
                overall_exit_code = -1
            
            try:
                if os.path.exists(script_path):
                    os.remove(script_path)
            except:
                break

        return overall_exit_code

    def SvcDoRun(self):
        assert self._config is not None, "Configuration must be initialized before service startup."

        logging.info(f"TestFarm service is starting for grid: {self._config.grid.name}")
        logging.info(f"TestFarm API URL: {self._config.test_farm_api.base_url}")

        logging.info(f"Magic variables:\n{stringify_magic_variables()}")

        self._host = register_host(self._config)
        assert self._host is not None, "Host must be initialized upon service startup."
        logging.info(f"Host registered successfully with hostname: {self._host.hostname} and id: {self._host.id}")

        update_host_status("Waiting for tests...", self._host, self._config)
        logging.info(f"Host {self._host.hostname} status set to \"Waiting for tests...\"")
        
        self._running = True
        logging.info(f"Processing loop started.")

        current_test_run_id = -1

        while self._running:
            try:
                job = get_next_job(self._config)
                if job and job.type == "test":
                    test = get_scheduled_test(self._config, job)

                    if not test:
                        logging.warning(f"No scheduled test found for job: {job.id}")
                        continue

                    self.cleanup_temp_dir()

                    logging.info(f"Received test: {test.test.name} (ID: {test.id})")
                    try:
                        local_repository_dir = self.clone_repository(test.repository, test.test_run.branch, test.test_run.revision)
                    except Exception as e:
                        self.fail_test_on_checkout_error(test, e)
                        continue
                    
                    test_description_file = f"{local_repository_dir}/{test.test.path}/test.testfarm"
                    logging.info(f"Looking for test description under {test_description_file}...")
                    
                    if not os.path.exists(test_description_file):
                        raise FileNotFoundError(f"Test description file does not exist: {test_description_file}")

                    logging.info(f"Found test description file: {test_description_file}")

                    test_case = TestCase.from_file(test_description_file)

                    if current_test_run_id != test.test_run.id:
                        update_host_status("Installing artifacts...", self._host, self._config)
                        logging.info(f"Installing artifacts for test run: {test.test_run.name} (ID: {test.test_run.id})")

                        if self.install_artifacts(test.test_run.artifacts) != 0:
                            update_host_status("Failed to install artifacts", self._host, self._config)
                            logging.error(f"Artifact installation failed for test run: {test.test_run.name} (ID: {test.test_run.id})")

                            complete_test(test, "failed", self._config)
                            logging.info("Test FAILED!")

                            self.cleanup_temp_dir()
                            continue
                        else:
                            logging.info("Artifacts installation succeeded.")
                            current_test_run_id = test.test_run.id

                            self.cleanup_temp_dir()

                    update_host_status("Running test...", self._host, self._config)

                    env = os.environ.copy()
                    env["PYTHONPATH"] = f"{local_repository_dir};{env.get('PYTHONPATH', '')}"
                    logging.debug(f"env: {env}")

                    new_working_dir = os.path.dirname(test_description_file)
                    logging.debug(f"cwd: {new_working_dir}")
                    
                    for pre_step in test_case.pre_steps:
                        expanded_pre_step = expand_magic_variables(pre_step)
                        logging.info(f"Executing pre-step: {expanded_pre_step}")

                        result = self.execute_command(expanded_pre_step, env, new_working_dir)
                        if result.status != CommandStatus.SUCCESS:
                            self.archive_and_upload_temp_dir(test)
                            complete_test(test, "error", self._config)
                            raise RuntimeError(f"Pre-step failed! Exit code: {result.exit_code}\nstdout: {result.stdout}\nstderr: {result.stderr}")

                    expanded_test_command = expand_magic_variables(test_case.command)    
                    logging.info(f"Executing test command: {expanded_test_command}")

                    if test_case.type in ["unit_tests", "playwright_dotnet"]:
                        # For unit tests and Playwright tests, create config file for child test reporting
                        config_path = expand_magic_variables("$__TF_WORK_DIR__/tests_run_config.json")
                        config_data = {
                            "TestFarmApiBaseUrl": self._config.test_farm_api.base_url,
                            "ParentTestResultId": test.id
                        }
                        with open(config_path, 'w', encoding='utf-8') as f:
                            json.dump(config_data, f, indent=2)
                        logging.info(f"Created TestsRunConfig.json at {config_path}")
                    
                    result = self.execute_command(expanded_test_command, env, new_working_dir)
                    if result.status != CommandStatus.SUCCESS:
                        self.archive_and_upload_temp_dir(test)
                        complete_test(test, "error", self._config)
                        raise RuntimeError(f"Test command failed! Exit code: {result.exit_code}\nstdout: {result.stdout}\nstderr: {result.stderr}")
                        
                    for post_step in test_case.post_steps:
                        expanded_post_step = expand_magic_variables(post_step)
                        logging.info(f"Executing post-step: {expanded_post_step}")

                        result = self.execute_command(expanded_post_step, env, new_working_dir)
                        if result.status != CommandStatus.SUCCESS:
                            self.archive_and_upload_temp_dir(test)
                            complete_test(test, "error", self._config)
                            raise RuntimeError(f"Post-step failed! Exit code: {result.exit_code}\nstdout: {result.stdout}\nstderr: {result.stderr}")

                    upload_output(test, self._config, expand_magic_variables(test_case.output))

                    test_passed = True

                    for diff in test_case.diffs:
                        diff_name = os.path.splitext(os.path.basename(diff.gold))[0]

                        gold_file = f"{new_working_dir}/{diff.gold}"
                        if not os.path.exists(gold_file):
                            test_passed = False
                            upload_diff(test, diff_name, "no gold file", self._config)

                            logging.info(f"Gold file {gold_file} not found!")
                            continue
                        
                        new_file = expand_magic_variables(diff.new)
                        if not os.path.exists(new_file):
                            test_passed = False
                            upload_diff(test, diff_name, "no new file", self._config)

                            logging.info(f"New file {new_file} not found!")
                            continue
                        
                        if abs(os.path.getsize(gold_file) - os.path.getsize(new_file)) > 10 * 1024 * 1024:
                            test_passed = False
                            upload_diff(test, diff_name, "files differ in size more than 10MB", self._config)

                            logging.info(f"Files {gold_file} and {new_file} differ in size more than 10MB!")
                            continue

                        report_file = expand_magic_variables(f"$__TF_WORK_DIR__/{diff_name}.html")
                        self.generate_html_diff(gold_file, new_file, report_file, diff.encoding)

                        # Check if the diff report is not empty
                        if os.path.getsize(report_file) > 0:
                            logging.info(f"Differences found in {diff.gold} vs {diff.new}")
                            logging.info(f"HTML difference report generated: {report_file}")
                            test_passed = False
                            upload_diff(test, diff_name, "failed", self._config, report_file)
                        else:
                            logging.info(f"No differences found in {diff.gold} vs {diff.new}")
                            upload_diff(test, diff_name, "passed", self._config)

                    self.archive_and_upload_temp_dir(test)

                    if test_passed:
                        logging.info("Test PASSED! Publishing results...")
                        complete_test(test, "passed", self._config)
                    else:
                        logging.info("Test FAILED! Publishing results...")
                        complete_test(test, "failed", self._config)

                    logging.info("Test completed.")

                elif job and job.type == "bench":
                    benchmark = get_scheduled_benchmark(self._config, job)

                    if not benchmark:
                        logging.warning(f"No scheduled benchmark found for job: {job.id}")
                        continue

                    self.cleanup_temp_dir()

                    logging.info(f"Received benchmark: {benchmark.benchmark.name} (ID: {benchmark.id})")
                    local_repository_dir = self.clone_repository(benchmark.repository)

                    benchmark_description_file = f"{local_repository_dir}/{benchmark.benchmark.path}/benchmark.testfarm"
                    logging.info(f"Looking for benchmark description under {benchmark_description_file}...")

                    if not os.path.exists(benchmark_description_file):
                        raise FileNotFoundError(f"Benchmark description file does not exist: {benchmark_description_file}")

                    logging.info(f"Found benchmark description file: {benchmark_description_file}")

                    benchmark_case = BenchmarkCase.from_file(benchmark_description_file)

                    #TODO: Implement common current run ID or switch completelly to installed artifacts recognition.
                    if current_test_run_id != benchmark.benchmark_run.id:
                        update_host_status("Installing artifacts...", self._host, self._config)
                        logging.info(f"Installing artifacts for benchmark run: {benchmark.benchmark_run.name} (ID: {benchmark.benchmark_run.id})")

                        if self.install_artifacts(benchmark.benchmark_run.artifacts) != 0:
                            update_host_status("Failed to install artifacts", self._host, self._config)
                            logging.error(f"Artifact installation failed for benchmark run: {benchmark.benchmark_run.name} (ID: {benchmark.benchmark_run.id})")

                            complete_test(benchmark, "failed", self._config)
                            logging.info("Benchmark FAILED!")

                            self.cleanup_temp_dir()
                            continue
                        else:
                            logging.info("Artifacts installation succeeded.")
                            current_test_run_id = benchmark.benchmark_run.id

                            self.cleanup_temp_dir()

                    update_host_status("Running benchmark...", self._host, self._config)

                    env = os.environ.copy()
                    env["PYTHONPATH"] = f"{local_repository_dir};{env.get('PYTHONPATH', '')}"
                    logging.debug(f"env: {env}")

                    new_working_dir = os.path.dirname(benchmark_description_file)
                    logging.debug(f"cwd: {new_working_dir}")

                    for pre_bench_step in benchmark_case.pre_bench_steps:
                        expanded_pre_step = expand_magic_variables(pre_bench_step)
                        logging.info(f"Executing pre-bench-step: {expanded_pre_step}")

                        result = self.execute_command(expanded_pre_step, env, new_working_dir)
                        if result.status != CommandStatus.SUCCESS:
                            raise RuntimeError(f"Pre-bench-step failed! Exit code: {result.exit_code}\nstdout: {result.stdout}\nstderr: {result.stderr}")

                    for iteration in range(benchmark_case.iterations):
                        logging.info(f"Starting iteration {iteration + 1} of {benchmark_case.iterations}")

                        for pre_iter_step in benchmark_case.pre_iter_steps:
                            expanded_pre_iter_step = expand_magic_variables(pre_iter_step)
                            logging.info(f"Executing pre-iter-step: {expanded_pre_iter_step}")

                            result = self.execute_command(expanded_pre_iter_step, env, new_working_dir)
                            if result.status != CommandStatus.SUCCESS:
                                raise RuntimeError(f"Pre-iter-step failed! Exit code: {result.exit_code}\nstdout: {result.stdout}\nstderr: {result.stderr}")

                        expanded_benchmark_command = expand_magic_variables(benchmark_case.command)
                        logging.info(f"Executing test command: {expanded_benchmark_command}")

                        result = self.execute_command(expanded_benchmark_command, env, new_working_dir)
                        if result.status != CommandStatus.SUCCESS:
                            raise RuntimeError(f"Benchmark command failed! Exit code: {result.exit_code}\nstdout: {result.stdout}\nstderr: {result.stderr}")

                        for post_iter_step in benchmark_case.post_iter_steps:
                            expanded_post_iter_step = expand_magic_variables(post_iter_step)
                            logging.info(f"Executing post-iter-step: {expanded_post_iter_step}")

                            result = self.execute_command(expanded_post_iter_step, env, new_working_dir)
                            if result.status != CommandStatus.SUCCESS:
                                raise RuntimeError(f"Post-iter-step failed! Exit code: {result.exit_code}\nstdout: {result.stdout}\nstderr: {result.stderr}")

                        logging.info(f"Iteration {iteration + 1} of {benchmark_case.iterations} completed")

                        incr_bench_iter()

                    for post_bench_step in benchmark_case.post_bench_steps:
                        expanded_post_step = expand_magic_variables(post_bench_step)
                        logging.info(f"Executing post-bench-step: {expanded_post_step}")

                        result = self.execute_command(expanded_post_step, env, new_working_dir)
                        if result.status != CommandStatus.SUCCESS:
                            raise RuntimeError(f"Post-bench-step failed! Exit code: {result.exit_code}\nstdout: {result.stdout}\nstderr: {result.stderr}")

                    logging.info("Benchmark finished! Publishing results...")

                    complete_benchmark(benchmark, self._config)

                    expanded_results = expand_magic_variables(benchmark_case.results)
                    upload_benchmark_results(benchmark, self._config, expanded_results)

                    # test_passed = True

                    # for diff in test_case.diffs:
                    #     diff_name = os.path.splitext(os.path.basename(diff.gold))[0]

                    #     gold_file = f"{new_working_dir}/{diff.gold}"
                    #     if not os.path.exists(gold_file):
                    #         test_passed = False
                    #         upload_diff(test, diff_name, "no gold file", self._config)

                    #         logging.info(f"Gold file {gold_file} not found!")
                    #         continue
                        
                    #     new_file = expand_magic_variables(diff.new)
                    #     if not os.path.exists(new_file):
                    #         test_passed = False
                    #         upload_diff(test, diff_name, "no new file", self._config)

                    #         logging.info(f"New file {new_file} not found!")
                    #         continue

                    #     report_file = expand_magic_variables(f"$__TF_WORK_DIR__/{diff_name}.html")
                    #     self.generate_html_diff(gold_file, new_file, report_file, diff.encoding)

                    #     # Check if the diff report is not empty
                    #     if os.path.getsize(report_file) > 0:
                    #         logging.info(f"Differences found in {diff.gold} vs {diff.new}")
                    #         logging.info(f"HTML difference report generated: {report_file}")
                    #         test_passed = False
                    #         upload_diff(test, diff_name, "failed", self._config, report_file)
                    #     else:
                    #         logging.info(f"No differences found in {diff.gold} vs {diff.new}")
                    #         upload_diff(test, diff_name, "passed", self._config)

                    # Archive temp directory contents
                    # temp_dir = expand_magic_variables("$__TF_WORK_DIR__")
                    # archive_path = expand_magic_variables(f"$__TF_TEMP_DIR__/result_temp_archive.7z")
                    # logging.info(f"Archiving contents of {temp_dir} to {archive_path}")
                    
                    # try:
                    #     with py7zr.SevenZipFile(archive_path, mode='w') as archive:
                    #         for root, dirs, files in os.walk(temp_dir):
                    #             for file in files:
                    #                 file_path = os.path.join(root, file)
                    #                 archive_name = os.path.relpath(file_path, temp_dir)
                    #                 archive.write(file_path, archive_name)

                    #     upload_temp_dir_archive(test, self._config, archive_path)
                    #     logging.info(f"Successfully created archive at {archive_path} and uploaded")
                    # except Exception as e:
                    #     logging.error(f"Failed to create or upload archive: {e}")

                    # complete_test(test, "passed", self.read_execution_output(test_case), self._config)
                    # if test_passed:
                    #     logging.info("Test PASSED! Publishing results...")
                    #     complete_test(test, "passed", self.read_execution_output(test_case), self._config)
                    # else:
                    #     logging.info("Test FAILED! Publishing results...")
                    #     complete_test(test, "failed", self.read_execution_output(test_case), self._config)

                    logging.info("Benchmark completed.")
                else:
                    time.sleep(60)
            except KeyboardInterrupt:
                logging.info("KeyboardInterrupt received, shutting down...")
                self._running = False
            except Exception as e:
                logging.error(f"Error processing test: {e}")
            finally:
                if self._running:
                    update_host_status("Waiting for tests...", self._host, self._config)
                    logging.info(f"Host {self._host.hostname} status set to \"Waiting for tests...\"")
        
        if self._host:
            try:
                update_host_status("Offline", self._host, self._config)
                logging.info(f"Host {self._host.hostname} status set to \"Offline\"")
                
                unregister_host(self._host, self._config)
                logging.info(f"Host {self._host.hostname} successfully unregistered")
            except Exception as e:
                logging.error(f"Error during host shutdown: {e}")

        logging.info("TestFarm service has stopped.")

    def archive_and_upload_temp_dir(self, test):
        temp_dir = expand_magic_variables("$__TF_WORK_DIR__")
        archive_path = expand_magic_variables(f"$__TF_TEMP_DIR__/result_temp_archive.7z")
        logging.info(f"Archiving contents of {temp_dir} to {archive_path}")

        try:
            with py7zr.SevenZipFile(archive_path, mode='w') as archive:
                for root, dirs, files in os.walk(temp_dir):
                    for file in files:
                        file_path = os.path.join(root, file)
                        archive_name = os.path.relpath(file_path, temp_dir)
                        archive.write(file_path, archive_name)

            upload_temp_dir_archive(test, self._config, archive_path)
            logging.info(f"Successfully created archive at {archive_path} and uploaded")
        except Exception as e:
            logging.error(f"Failed to create or upload archive: {e}")

    def cleanup_temp_dir(self):
        temp_dir = expand_magic_variables("$__TF_WORK_DIR__")
        logging.info(f"Cleaning up temp directory: {temp_dir}")
        if os.path.exists(temp_dir):
            try:
                shutil.rmtree(temp_dir)
                logging.info(f"Removed existing temp directory")
            except Exception as e:
                logging.error(f"Error cleaning up temp directory: {e}")

        try:
            os.makedirs(temp_dir, exist_ok=True)
            logging.info(f"Created empty temp directory at {temp_dir}")
        except Exception as e:
            logging.error(f"Failed to create temp directory: {e}")
    
    def execute_command(self, command: str, env: dict, cwd: str) -> CommandResult:
        job = None
        process_handle = None
        try:
            # Create a Windows Job Object to group the process and all its children
            job = win32job.CreateJobObject(None, "")

            # Start the process
            process = subprocess.Popen(
                command, shell=True, env=env, cwd=cwd,
                stdout=subprocess.PIPE, stderr=subprocess.PIPE
            )

            # Assign process to the job object so all children are tracked
            try:
                process_handle = win32api.OpenProcess(
                    0x0100 | 0x0001,  # PROCESS_SET_QUOTA | PROCESS_TERMINATE
                    False, process.pid
                )
                win32job.AssignProcessToJobObject(job, process_handle)
            except Exception as e:
                logging.warning(f"Failed to assign process to job object: {e}")

            # Wait for process to complete and collect output
            stdout, stderr = process.communicate()
            exit_code = process.returncode

            stdout_str = stdout.decode('utf-8', errors='replace') if stdout else ""
            stderr_str = stderr.decode('utf-8', errors='replace') if stderr else ""

            # Give child processes a grace period to exit naturally
            time.sleep(2)

            # Terminate any leftover child processes still in the job
            leftover_pids = self._terminate_job_processes(job, exclude_pids={process.pid})

            if exit_code != 0:
                return CommandResult(CommandStatus.ERROR, exit_code, "", f"Non-zero exit code! Code: {exit_code}", leftover_pids)
            else:
                return CommandResult(CommandStatus.SUCCESS, 0, "", "", leftover_pids)
            
        except FileNotFoundError:
            leftover_pids = self._terminate_job_processes(job)
            return CommandResult(CommandStatus.ERROR, -1, "", "Command not found or could not be executed!", leftover_pids)
        
        except Exception as e:
            leftover_pids = self._terminate_job_processes(job)
            return CommandResult(CommandStatus.ERROR, -1, "", f"Command execution failed! Details: {e}", leftover_pids)
        
        finally:
            if job:
                try:
                    win32api.CloseHandle(job)
                except:
                    pass

            if process_handle:
                try:
                    win32api.CloseHandle(process_handle)
                except:
                    pass

    def _terminate_job_processes(self, job, exclude_pids: Set[int] = None) -> List[int]:
        """Query remaining processes in the job, terminate them individually, and return their PIDs."""
        leftover_pids = []
        if not job:
            return leftover_pids

        service_pid = os.getpid()
        safe_exclude = {service_pid}
        if exclude_pids:
            safe_exclude.update(exclude_pids)

        try:
            all_pids = win32job.QueryInformationJobObject(job, win32job.JobObjectBasicProcessIdList)
            logging.info(f"Job process list: {all_pids}, service PID: {service_pid}, excluded: {safe_exclude}")

            leftover_pids = [pid for pid in all_pids if pid not in safe_exclude and pid != 0]
            if leftover_pids:
                logging.warning(f"Terminating {len(leftover_pids)} leftover process(es): {leftover_pids}")
                for pid in leftover_pids:
                    if pid == service_pid:
                        logging.error(f"BUG: Attempted to terminate service PID {service_pid}, skipping!")
                        continue
                    try:
                        handle = win32api.OpenProcess(1, False, pid)  # PROCESS_TERMINATE = 1
                        win32api.TerminateProcess(handle, 1)
                        win32api.CloseHandle(handle)
                        logging.info(f"Successfully terminated leftover process {pid}")
                    except Exception as e:
                        logging.debug(f"Failed to terminate process {pid}: {e}")
        except Exception as e:
            logging.debug(f"Failed to query job processes: {e}")
        return leftover_pids
        
    def read_execution_output(self, test_case: TestCase) -> str:
        output_file_path = expand_magic_variables(test_case.output)

        if os.path.exists(output_file_path):
            try:
                with open(output_file_path, 'r', encoding='utf-8', errors='replace') as output_file:
                    return output_file.read()
            except Exception as e:
                raise RuntimeError(f"Error reading execution output file {output_file_path}: {e}")
        else:
            raise RuntimeError(f"Execution output file not found: {output_file_path}")
        
    def read_atomic_results(self, test_case: TestCase) -> str:
        if not test_case.atomic_results:
            return ""
        
        atomic_results_file_path = expand_magic_variables(test_case.atomic_results)

        if os.path.exists(atomic_results_file_path):
            try:
                print(f"Reading atomic results file: {atomic_results_file_path}")
                with open(atomic_results_file_path, 'r', encoding='utf-8', errors='replace') as atomic_results_file:
                    return atomic_results_file.read()
            except Exception as e:
                raise RuntimeError(f"Error reading atomic results file {atomic_results_file_path}: {e}")
        else:
            return ""

    def detect_encoding(self, file_path):
        with open(file_path, 'rb') as f:
            raw_data = f.read()
            result = chardet.detect(raw_data)
        return result['encoding'] if result['encoding'] else 'utf-8'  # Default to UTF-8 if unknown

    def generate_html_diff(self, gold_file: str, new_file: str, report_file: str, encoding: str):
        # Quick check: if files are byte-identical, skip diffing entirely
        if filecmp.cmp(gold_file, new_file, shallow=False):
            open(report_file, 'w').close()
            return

        # Cap on diff OUTPUT lines (not input). We compare full files but stop
        # collecting differences once we have enough for the report.
        max_diff_lines = 50000
        diff_lines = []
        truncated = False

        # Use git diff for efficient C-based comparison (handles 600K+ line files).
        # Stream output line-by-line and stop early once cap is reached.
        try:
            process = subprocess.Popen(
                ['git', 'diff', '--no-index', '--no-color', '--text', '--unified=10',
                 '--', gold_file, new_file],
                stdout=subprocess.PIPE, stderr=subprocess.PIPE
            )

            for raw_line in process.stdout:
                line = raw_line.decode(encoding, errors='replace').rstrip('\n').rstrip('\r')
                # Skip git diff metadata lines
                if line.startswith('diff ') or line.startswith('index ') or \
                   line.startswith('---') or line.startswith('+++'):
                    continue
                diff_lines.append(line)
                if len(diff_lines) >= max_diff_lines:
                    truncated = True
                    break

            process.stdout.close()
            if process.stderr:
                process.stderr.close()
            process.kill()
            process.wait()

        except (FileNotFoundError, OSError):
            # git not available - fall back to Python difflib.
            # Use generator to cap output lines (SequenceMatcher still processes
            # all input internally, but at least we limit memory for results).
            logging.warning("git not available for diff, falling back to Python difflib (may be slow for large files)")
            with open(gold_file, 'r', encoding=encoding, errors='replace') as f1, \
                 open(new_file, 'r', encoding=encoding, errors='replace') as f2:
                gold_content = f1.readlines()
                new_content = f2.readlines()

            differ = difflib.unified_diff(gold_content, new_content,
                                          fromfile=gold_file, tofile=new_file,
                                          lineterm='', n=10)
            for line in differ:
                if line.startswith('---') or line.startswith('+++'):
                    continue
                diff_lines.append(line)
                if len(diff_lines) >= max_diff_lines:
                    truncated = True
                    break
            del gold_content, new_content

        if not diff_lines:
            open(report_file, 'w').close()
            return

        truncation_note = ''
        if truncated:
            truncation_note = f'<p style="color: #856404; background-color: #fff3cd; padding: 10px; border: 1px solid #ffeeba; border-radius: 4px;">Note: Diff output exceeded {max_diff_lines:,} line limit. Only the first {max_diff_lines:,} differences are shown.</p>'

        html_content = f"""
            <html>
                <head>
                    <title>File Differences [Gold File: {gold_file} vs New File: {new_file}]</title>
                    <style>
                        body {{ font-family: Arial, sans-serif; margin: 20px; }}
                        table {{ width: 100%; border: 1px solid #ddd; border-collapse: collapse; }}
                        th, td {{ padding: 2px; font-family: monospace; white-space: pre; vertical-align: top; }}
                        th {{ background-color: #f4f4f4; }}
                        .added {{ background-color: #d4fcbc; }} /* Green */
                        .removed {{ background-color: #ffdddd; }} /* Red */
                        .context {{ background-color: #f8f8f8; }} /* Gray */
                        .char-added {{ background-color: #acf2bd; font-weight: bold; }} /* Darker green for char highlight */
                        .char-removed {{ background-color: #fdb8c0; font-weight: bold; }} /* Darker red for char highlight */
                        .view-buttons {{ margin-bottom: 15px; }}
                        .view-buttons button {{ padding: 8px 15px; margin-right: 10px; cursor: pointer; }}
                        .view-buttons label {{ margin-left: 20px; cursor: pointer; }}
                        .active-view {{ background-color: #007bff; color: white; border: none; }}
                        .inactive-view {{ background-color: #f8f8f8; border: 1px solid #ddd; }}
                        .hidden {{ display: none; }}
                        .side-by-side-table td {{ width: 50%; }}
                        .highlight-off .char-added, .highlight-off .char-removed {{ background-color: inherit; font-weight: normal; }}
                    </style>
                    <script>
                        function switchView(viewName) {{
                            // Hide all views
                            document.getElementById('side-by-side-view').classList.add('hidden');
                            document.getElementById('unified-view').classList.add('hidden');
                            
                            // Show selected view
                            document.getElementById(viewName).classList.remove('hidden');
                            
                            // Update button styles
                            if (viewName === 'side-by-side-view') {{
                                document.getElementById('side-by-side-btn').classList.add('active-view');
                                document.getElementById('side-by-side-btn').classList.remove('inactive-view');
                                document.getElementById('unified-btn').classList.add('inactive-view');
                                document.getElementById('unified-btn').classList.remove('active-view');
                            }} else {{
                                document.getElementById('unified-btn').classList.add('active-view');
                                document.getElementById('unified-btn').classList.remove('inactive-view');
                                document.getElementById('side-by-side-btn').classList.add('inactive-view');
                                document.getElementById('side-by-side-btn').classList.remove('active-view');
                            }}
                        }}
                        
                        function toggleHighlight() {{
                            var checkbox = document.getElementById('highlight-checkbox');
                            var sideBySideView = document.getElementById('side-by-side-view');
                            var unifiedView = document.getElementById('unified-view');
                            
                            if (checkbox.checked) {{
                                sideBySideView.classList.remove('highlight-off');
                                unifiedView.classList.remove('highlight-off');
                            }} else {{
                                sideBySideView.classList.add('highlight-off');
                                unifiedView.classList.add('highlight-off');
                            }}
                        }}
                    </script>
                </head>
                <body>
                    <h2>File Difference Report</h2>
                    {truncation_note}
                    <div class="view-buttons">
                        <button id="side-by-side-btn" class="active-view" onclick="switchView('side-by-side-view')">Side By Side View</button>
                        <button id="unified-btn" class="inactive-view" onclick="switchView('unified-view')">Unified View</button>
                        <label><input type="checkbox" id="highlight-checkbox" checked onchange="toggleHighlight()"> Highlight Changes</label>
                    </div>
                    
                    <div id="side-by-side-view">
                        <table class="side-by-side-table">
                            <tr><th>Gold File: {gold_file}</th><th>New File: {new_file}</th></tr>
        """
        
        # Process lines for side-by-side view - pair removed and added lines together
        line_size_limit = 5000

        rows = []
        identical_lines = []
        removed_lines = []
        added_lines = []
        
        def flush_changes():
            nonlocal removed_lines, added_lines
            # Pair removed and added lines side by side
            max_len = max(len(removed_lines), len(added_lines))
            for i in range(max_len):
                left_line = removed_lines[i] if i < len(removed_lines) else None
                right_line = added_lines[i] if i < len(added_lines) else None
                
                # Calculate character-level diff if both lines exist
                if left_line is not None and right_line is not None:
                    left_html, right_html = self.highlight_char_diff(left_line, right_line)
                    rows.append((f'<td class="removed">- {left_html}</td>', f'<td class="added">+ {right_html}</td>'))
                elif left_line is not None:
                    rows.append((f'<td class="removed">- {self.escape_html(left_line)}</td>', '<td></td>'))
                else:
                    rows.append(('<td></td>', f'<td class="added">+ {self.escape_html(right_line)}</td>'))
            
            removed_lines = []
            added_lines = []
        
        for line in diff_lines:
            if line.startswith('-'):
                self.append_identical_lines_to_rows(rows, identical_lines)
                removed_lines.append(line[1:].rstrip())
            elif line.startswith('+'):
                self.append_identical_lines_to_rows(rows, identical_lines)
                added_lines.append(line[1:].rstrip())
            else:
                # Context line - flush any pending changes first
                if removed_lines or added_lines:
                    flush_changes()
                identical_lines.append(line)

            line_size_limit = line_size_limit - 1
            if line_size_limit <= 0:
                rows.append((f'<td class="context">... diff content is limited to {5000} ...</td>', 
                            f'<td class="context">... diff content is limited to {5000} ...</td>'))
                break
        
        # Flush any remaining changes
        if removed_lines or added_lines:
            flush_changes()
        self.append_identical_lines_to_rows(rows, identical_lines)

        # Add side-by-side rows (use list + join to avoid O(n²) string concatenation)
        sbs_parts = []
        for left, right in rows:
            sbs_parts.append(f"<tr>{left}{right}</tr>\n")
        html_content += ''.join(sbs_parts)

        # Close the side-by-side table and start unified view
        unified_parts = []
        unified_parts.append("""
                        </table>
                    </div>
                    
                    <div id="unified-view" class="hidden">
                        <table>
                            <tr><th>Unified Diff View</th></tr>
        """)
        
        # Process lines for unified view with character highlighting
        removed_buffer = []
        added_buffer = []
        
        def flush_unified_changes():
            nonlocal removed_buffer, added_buffer
            max_len = max(len(removed_buffer), len(added_buffer))
            for i in range(max_len):
                left_line = removed_buffer[i] if i < len(removed_buffer) else None
                right_line = added_buffer[i] if i < len(added_buffer) else None
                
                if left_line is not None and right_line is not None:
                    left_html, right_html = self.highlight_char_diff(left_line, right_line)
                    unified_parts.append(f'<tr><td class="removed">- {left_html}</td></tr>\n')
                    unified_parts.append(f'<tr><td class="added">+ {right_html}</td></tr>\n')
                elif left_line is not None:
                    unified_parts.append(f'<tr><td class="removed">- {self.escape_html(left_line)}</td></tr>\n')
                else:
                    unified_parts.append(f'<tr><td class="added">+ {self.escape_html(right_line)}</td></tr>\n')
            
            removed_buffer = []
            added_buffer = []
        
        for line in diff_lines:
            if line.startswith('-'):
                removed_buffer.append(line[1:].rstrip())
            elif line.startswith('+'):
                added_buffer.append(line[1:].rstrip())
            else:
                if removed_buffer or added_buffer:
                    flush_unified_changes()
                unified_parts.append(f'<tr><td class="context">{self.escape_html(line)}</td></tr>\n')
        
        # Flush any remaining changes
        if removed_buffer or added_buffer:
            flush_unified_changes()

        # Close the unified table and finish the HTML
        unified_parts.append("""
                        </table>
                    </div>
                </body>
            </html>
        """)
        html_content += ''.join(unified_parts)

        with open(report_file, 'w', encoding='utf-8', errors='replace') as f:
            f.write(html_content)
    
    def escape_html(self, text: str) -> str:
        """Escape HTML special characters."""
        return text.replace('&', '&amp;').replace('<', '&lt;').replace('>', '&gt;')
    
    def highlight_char_diff(self, old_line: str, new_line: str) -> tuple:
        """Generate HTML with character-level highlighting for changed portions."""
        import difflib as char_difflib
        
        matcher = char_difflib.SequenceMatcher(None, old_line, new_line)
        old_html = []
        new_html = []
        
        for tag, i1, i2, j1, j2 in matcher.get_opcodes():
            old_segment = self.escape_html(old_line[i1:i2])
            new_segment = self.escape_html(new_line[j1:j2])
            
            if tag == 'equal':
                old_html.append(old_segment)
                new_html.append(new_segment)
            elif tag == 'replace':
                old_html.append(f'<span class="char-removed">{old_segment}</span>')
                new_html.append(f'<span class="char-added">{new_segment}</span>')
            elif tag == 'delete':
                old_html.append(f'<span class="char-removed">{old_segment}</span>')
            elif tag == 'insert':
                new_html.append(f'<span class="char-added">{new_segment}</span>')
        
        return ''.join(old_html), ''.join(new_html)
    
    def append_identical_lines_to_rows(self, rows: list, identical_lines: list):
        """Append identical lines to rows list for side-by-side view."""
        if len(identical_lines) > 0 and len(identical_lines) < 10:
            for line in identical_lines:
                escaped = self.escape_html(line)
                rows.append((f'<td class="context">{escaped}</td>', f'<td class="context">{escaped}</td>'))
        elif len(identical_lines) >= 10:
            for i in range(5):
                escaped = self.escape_html(identical_lines[i])
                rows.append((f'<td class="context">{escaped}</td>', f'<td class="context">{escaped}</td>'))
            
            rows.append((f'<td class="context">... {len(identical_lines) - 10} more identical lines ...</td>',
                        f'<td class="context">... {len(identical_lines) - 10} more identical lines ...</td>'))
            
            for i in range(len(identical_lines) - 5, len(identical_lines)):
                escaped = self.escape_html(identical_lines[i])
                rows.append((f'<td class="context">{escaped}</td>', f'<td class="context">{escaped}</td>'))
        
        identical_lines.clear()

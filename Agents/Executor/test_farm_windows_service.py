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
import traceback

from testfarm_agents_utils import *
from testfarm_benchmarks_utils import *

from test_farm_tests import TestCase, TestDescriptionError, BenchmarkCase
from test_farm_api import get_next_job, get_scheduled_test, get_scheduled_benchmark, register_host, unregister_host, update_host_status, complete_test, complete_test_result, complete_benchmark, upload_diff, upload_benchmark_results, upload_temp_dir_archive, upload_output, Repository, HostNotFoundError, TestResultNotFoundError
from test_farm_api import get_run_preparation, complete_run_preparation, get_run_preparation_state
from test_farm_service_config import Config
from test_farm_repository import checkout_repository
from test_farm_slots import ExecutionSlot, create_slots
from test_farm_commands import CommandStatus, CommandResult, execute_command as run_command, format_duration, read_log_tail
from logging.handlers import RotatingFileHandler

# Test types whose command is a test runner that reports child tests itself and writes its own verdict.
RUNNER_TEST_TYPES = ["unit_tests", "playwright_dotnet"]

# How long the executor keeps trying to report a finished test before giving up. Each attempt already
# retries for five minutes inside the API client.
RESULT_REPORT_MAX_SECONDS = 60 * 60
RESULT_REPORT_RETRY_DELAY = 30

# Pause after an unexpected error in the processing loop, so a persistent failure does not spin.
LOOP_ERROR_PAUSE_SECONDS = 10

# While tests of a run are executing and a slot is free: how often the backend is asked for a further test
# of that run after it answered that there is none for this host right now.
PARALLEL_ASK_AGAIN_SECONDS = 10
# How often the tests running in slots are looked at.
PARALLEL_WATCH_SECONDS = 0.5

# A server of a client-server run: how often it asks whether the run still needs it.
SERVE_ASK_SECONDS = 15
# How long the end of an installation is reported before giving up, and how long between attempts.
PREPARATION_REPORT_MAX_SECONDS = 15 * 60
PREPARATION_REPORT_RETRY_DELAY = 20


def run_sides_environment(role: Optional[str], server_hosts, client_hosts) -> dict:
    """What a process of a client-server run finds in its environment: who the servers and the clients
    are (host names, comma-separated) and which side this host is on. Empty for any other run."""
    servers = list(server_hosts or [])
    clients = list(client_hosts or [])

    if not servers and not clients:
        return {}

    return {
        "TF_SERVER_HOSTS": ",".join(servers),
        "TF_CLIENT_HOSTS": ",".join(clients),
        "TF_RUN_ROLE": role or ""
    }


class SlotLogFilter(logging.Filter):
    """Says in every log line which slot wrote it, once there is more than one. Lines of the processing
    loop and of an agent with a single slot look exactly as before."""

    def __init__(self, service):
        super().__init__()
        self._service = service

    def filter(self, record):
        slot = self._service.current_slot_or_none()
        record.slot = f"[{slot.name}] " if slot is not None and self._service.slot_count > 1 else ""
        return True


def per_thread(name: str, default):
    """An attribute of the service that every thread has its own value of.

    A test owns its bookkeeping for as long as it runs. With one test at a time that was simply the
    service's; with several, each runs in a thread of its own and the same names must not be shared.
    """
    def getter(self):
        return getattr(self._thread_state, name, default)

    def setter(self, value):
        setattr(self._thread_state, name, value)

    return property(getter, setter)


class TestAborted(Exception):
    """A test that could not be executed, or whose results could not be produced.

    `reason` is the one-line explanation shown on the results page; `details` is the long version
    (command output, full git message) that goes into the test's output.
    """

    def __init__(self, reason: str, details: Optional[str] = None):
        super().__init__(reason)
        self.reason = reason
        self.details = details


def first_line(text, limit: int = 300) -> str:
    """First non-empty line of a possibly long message, short enough for a status reason."""
    for line in str(text).splitlines():
        line = line.strip()
        if line:
            return line if len(line) <= limit else line[:limit - 1] + "\u2026"
    return ""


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

    # Per-test bookkeeping, reset for every test (see process_test_job), and why the last installation of
    # artifacts failed. Per thread: see per_thread.
    _output_uploaded = per_thread("output_uploaded", False)
    _archive_uploaded = per_thread("archive_uploaded", False)
    _artifact_install_failure = per_thread("artifact_install_failure", None)

    def setup(self):
        self._running = False
        self._host = None
        self._config = None

        # What each thread has to itself: the slot it executes a test in, and that test's bookkeeping.
        self._thread_state = threading.local()
        self._slots = []

        # The backend dropped this host's row; register again before taking the next job.
        self._host_registration_lost = False
        # ("test" | "bench", run id) whose artifacts are installed on this host right now, or None when
        # that is unknown. Tests and benchmarks number their runs separately, so the id alone is not enough.
        # One value for the whole host: artifacts are installed on the machine, not in a slot.
        self._artifacts_installed_for = None
        # Artifacts are installed by one test at a time, whatever happens.
        self._artifacts_lock = threading.Lock()
        # How many tests are executing right now, for the status line of the host.
        self._running_tests = 0
        self._running_tests_lock = threading.Lock()

        self.setup_config()
        self.setup_slots()
        self.setup_logging() 

    def setup_slots(self):
        """One slot per test the host may execute at once (see test_farm_slots.py). Slot 1 is what every
        agent has; an agent that is not configured for parallel tests has nothing else."""
        assert self._config is not None, "Configuration must be initialized before setting up slots."
        self._slots = create_slots(self._config.execution.max_parallel_tests, expand_magic_variables)

    @property
    def slot_count(self) -> int:
        return len(self._slots)

    def current_slot_or_none(self) -> Optional[ExecutionSlot]:
        state = getattr(self, "_thread_state", None)
        return getattr(state, "slot", None) if state is not None else None

    @property
    def slot(self) -> ExecutionSlot:
        """The slot the calling thread executes in. The processing loop itself - where a test runs when
        nothing runs beside it, and where benchmarks run - is slot 1."""
        return self.current_slot_or_none() or self._slots[0]

    def expand(self, text: str) -> str:
        """Expands magic variables for the calling thread's slot: its own work, temp and repository
        directories, and everything else as testfarmutils expands it."""
        return self.slot.expand(text)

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
        log_handler.addFilter(SlotLogFilter(self))
        log_handler.setFormatter(logging.Formatter("%(asctime)s - %(levelname)s - %(slot)s%(message)s"))
        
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

        local_repository_dir = self.expand(f"$__TF_TESTS_REPOS_DIR__/{repository.name}")

        connection_string = f"https://{repository.user}:{repository.token}@{repository.url.replace('https://', '')}"

        commit = checkout_repository(local_repository_dir, connection_string, branch, revision)

        logging.info(f"Tests repository {repository.name} is at commit {commit}")

        return local_repository_dir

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

    def install_artifacts(self, artifacts, extra_environment: Optional[dict] = None):
        """Installs the artifacts of a run, in order.

        Returns 0 when every artifact installed and the exit code of the first one that did not; nothing
        after a failure is installed. self._artifact_install_failure then says which artifact and why.

        extra_environment - what the install scripts get beside the environment of the agent: for a
        client-server run, the hosts of both sides and the role of this host.
        """
        self._artifact_install_failure = None

        if artifacts is None or len(artifacts) == 0:
            logging.info("No artifacts to install.")
            return 0

        for artifact in artifacts:
            exit_code, problem = self.install_artifact(artifact, extra_environment)

            if exit_code != 0:
                self._artifact_install_failure = f"Artifact {artifact.artifact_definition.name} (build {artifact.build_name}) could not be installed ({problem})"
                logging.error(self._artifact_install_failure)
                return exit_code

        return 0

    def install_artifact(self, artifact, extra_environment: Optional[dict] = None):
        """Runs the install script of one artifact. Returns (exit code, problem) - (0, None) on success."""
        script_path = self.expand("$__TF_TEMP_DIR__/artifact_install_script.py")
        log_path = self.expand("$__TF_TEMP_DIR__/artifact_install.log")
        timeout_seconds = self._config.execution.artifact_install_timeout_minutes * 60

        try:
            logging.info(f"Preparing install script for artifact: {artifact.artifact_definition.name} (Build Name: {artifact.build_name} Build ID: {artifact.build_id})")

            os.makedirs(os.path.dirname(script_path), exist_ok=True)
            with open(script_path, 'w') as script_file:
                script_file.write(artifact.artifact_definition.install_script)

            logging.info(f"Executing install script: {script_path}")

            # The script's output used to go nowhere; it is kept in a file so a failure can be explained.
            env = os.environ.copy()
            env.setdefault("PYTHONIOENCODING", "utf-8")
            env.update(extra_environment or {})

            with open(log_path, 'wb') as log_file:
                # No job object here on purpose: an installer may legitimately leave services or helper
                # processes running, and they must survive the script.
                process = subprocess.Popen(
                    f"python {script_path} --build {artifact.build_id} --hostname {self._host.hostname} --timeout 60",
                    shell=True, env=env, stdin=subprocess.DEVNULL, stdout=log_file, stderr=subprocess.STDOUT
                )

                try:
                    exit_code = process.wait(timeout=timeout_seconds)
                except subprocess.TimeoutExpired:
                    logging.error(f"Install script did not finish within {format_duration(timeout_seconds)}, stopping it.")
                    subprocess.run(["taskkill", "/PID", str(process.pid), "/T", "/F"],
                                   stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
                    if process.poll() is None:
                        process.kill()
                    process.wait(timeout=30)
                    return -1, f"timed out after {format_duration(timeout_seconds)}"

            if exit_code != 0:
                logging.error(f"Install script failed with exit code {exit_code}. Last output:\n{read_log_tail(log_path, max_lines=50)}")
                return exit_code, f"exit code {exit_code}"

            logging.info("Install script executed successfully")
            return 0, None

        except Exception as e:
            logging.error(f"Error executing artifact install script: {e}")
            return -1, f"{type(e).__name__}: {e}"

        finally:
            try:
                if os.path.exists(script_path):
                    os.remove(script_path)
            except Exception:
                pass

    def SvcDoRun(self):
        assert self._config is not None, "Configuration must be initialized before service startup."

        logging.info(f"TestFarm service is starting for grid: {self._config.grid.name}")
        logging.info(f"TestFarm API URL: {self._config.test_farm_api.base_url}")

        logging.info(f"Magic variables:\n{stringify_magic_variables()}")

        if self.slot_count > 1:
            logging.info(f"This host may execute {self.slot_count} tests of a run at once. Directories of the additional slots:")
            for slot in self._slots[1:]:
                slot.ensure_directories()
                logging.info(f"  {slot.name}: " + ", ".join(f"{variable}={directory}" for variable, directory in slot.directories.items()))

        self._running = True

        # The backend may be down when the machine boots; keep trying rather than leave the service dead.
        self._host = self.register_host_until_success()
        if self._host is None:
            logging.info("TestFarm service was stopped before it could register its host.")
            return

        logging.info(f"Host registered successfully with hostname: {self._host.hostname} and id: {self._host.id}")

        self.set_host_status("Waiting for tests...")

        logging.info(f"Processing loop started.")

        while self._running:
            try:
                self.ensure_host_registered()

                job = get_next_job(self._config, self._host.hostname)
                if job and job.type == "test":
                    self.process_test_jobs(job)

                elif job and job.type == "prepare":
                    self.process_prepare_job(job)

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

                    if self._artifacts_installed_for != ("bench", benchmark.benchmark_run.id):
                        self.set_host_status("Installing artifacts...")
                        logging.info(f"Installing artifacts for benchmark run: {benchmark.benchmark_run.name} (ID: {benchmark.benchmark_run.id})")

                        if self.install_artifacts(benchmark.benchmark_run.artifacts) != 0:
                            self.set_host_status("Failed to install artifacts")
                            self._artifacts_installed_for = None
                            logging.error(f"Artifact installation failed for benchmark run: {benchmark.benchmark_run.name} (ID: {benchmark.benchmark_run.id})")

                            # This used to call complete_test() with the benchmark result, which marked
                            # the TEST result that happens to have the same id as failed. Benchmarks have
                            # no failed state to report, so the failure is only logged.
                            logging.info("Benchmark FAILED!")

                            self.cleanup_temp_dir()
                            continue
                        else:
                            logging.info("Artifacts installation succeeded.")
                            self._artifacts_installed_for = ("bench", benchmark.benchmark_run.id)

                            self.cleanup_temp_dir()

                    self.set_host_status("Running benchmark...")

                    env = os.environ.copy()
                    env["PYTHONPATH"] = f"{local_repository_dir};{env.get('PYTHONPATH', '')}"
                    logging.debug(f"env: {env}")

                    new_working_dir = os.path.dirname(benchmark_description_file)
                    logging.debug(f"cwd: {new_working_dir}")

                    for pre_bench_step in benchmark_case.pre_bench_steps:
                        expanded_pre_step = self.expand(pre_bench_step)
                        logging.info(f"Executing pre-bench-step: {expanded_pre_step}")

                        result = self.execute_command(expanded_pre_step, env, new_working_dir)
                        if result.status != CommandStatus.SUCCESS:
                            raise RuntimeError(f"Pre-bench-step failed! Exit code: {result.exit_code}\nstdout: {result.stdout}\nstderr: {result.stderr}")

                    for iteration in range(benchmark_case.iterations):
                        logging.info(f"Starting iteration {iteration + 1} of {benchmark_case.iterations}")

                        for pre_iter_step in benchmark_case.pre_iter_steps:
                            expanded_pre_iter_step = self.expand(pre_iter_step)
                            logging.info(f"Executing pre-iter-step: {expanded_pre_iter_step}")

                            result = self.execute_command(expanded_pre_iter_step, env, new_working_dir)
                            if result.status != CommandStatus.SUCCESS:
                                raise RuntimeError(f"Pre-iter-step failed! Exit code: {result.exit_code}\nstdout: {result.stdout}\nstderr: {result.stderr}")

                        expanded_benchmark_command = self.expand(benchmark_case.command)
                        logging.info(f"Executing test command: {expanded_benchmark_command}")

                        result = self.execute_command(expanded_benchmark_command, env, new_working_dir)
                        if result.status != CommandStatus.SUCCESS:
                            raise RuntimeError(f"Benchmark command failed! Exit code: {result.exit_code}\nstdout: {result.stdout}\nstderr: {result.stderr}")

                        for post_iter_step in benchmark_case.post_iter_steps:
                            expanded_post_iter_step = self.expand(post_iter_step)
                            logging.info(f"Executing post-iter-step: {expanded_post_iter_step}")

                            result = self.execute_command(expanded_post_iter_step, env, new_working_dir)
                            if result.status != CommandStatus.SUCCESS:
                                raise RuntimeError(f"Post-iter-step failed! Exit code: {result.exit_code}\nstdout: {result.stdout}\nstderr: {result.stderr}")

                        logging.info(f"Iteration {iteration + 1} of {benchmark_case.iterations} completed")

                        incr_bench_iter()

                    for post_bench_step in benchmark_case.post_bench_steps:
                        expanded_post_step = self.expand(post_bench_step)
                        logging.info(f"Executing post-bench-step: {expanded_post_step}")

                        result = self.execute_command(expanded_post_step, env, new_working_dir)
                        if result.status != CommandStatus.SUCCESS:
                            raise RuntimeError(f"Post-bench-step failed! Exit code: {result.exit_code}\nstdout: {result.stdout}\nstderr: {result.stderr}")

                    logging.info("Benchmark finished! Publishing results...")

                    complete_benchmark(benchmark, self._config)

                    expanded_results = self.expand(benchmark_case.results)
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
                        
                    #     new_file = self.expand(diff.new)
                    #     if not os.path.exists(new_file):
                    #         test_passed = False
                    #         upload_diff(test, diff_name, "no new file", self._config)

                    #         logging.info(f"New file {new_file} not found!")
                    #         continue

                    #     report_file = self.expand(f"$__TF_WORK_DIR__/{diff_name}.html")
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
                    # temp_dir = self.expand("$__TF_WORK_DIR__")
                    # archive_path = self.expand(f"$__TF_TEMP_DIR__/result_temp_archive.7z")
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
                logging.exception(f"Error processing job: {e}")
                self.pause(LOOP_ERROR_PAUSE_SECONDS)
            finally:
                # Never raises: an error here used to escape the loop and stop the agent for good.
                if self._running:
                    self.set_host_status("Waiting for tests...")
        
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
        temp_dir = self.expand("$__TF_WORK_DIR__")
        archive_path = self.expand(f"$__TF_TEMP_DIR__/result_temp_archive.7z")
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
        temp_dir = self.expand("$__TF_WORK_DIR__")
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
    
    def execute_command(self, command: str, env: dict, cwd: str,
                        timeout_seconds: Optional[float] = None, log_file: Optional[str] = None) -> CommandResult:
        # Benchmarks call this without a timeout and wait as long as the command takes, as before.
        return run_command(command, env, cwd, timeout_seconds, log_file)

    # ---- host -----------------------------------------------------------------------------------------------

    def pause(self, seconds: float):
        """Sleeps, but wakes up when the service is asked to stop."""
        deadline = time.monotonic() + seconds
        while self._running and time.monotonic() < deadline:
            time.sleep(min(1.0, max(0.0, deadline - time.monotonic())))

    def register_host_until_success(self):
        delay = 10
        while self._running:
            try:
                return register_host(self._config)
            except Exception as e:
                logging.error(f"Could not register the host in TestFarm ({e}); trying again in {delay}s...")
                self.pause(delay)
                delay = min(delay * 2, 300)
        return None

    def set_host_status(self, status: str):
        """Best effort. The status line on the grids page is information for people; failing to update it
        must never break a test or the processing loop."""
        if not self._host:
            return

        try:
            update_host_status(status, self._host, self._config)
            logging.info(f"Host {self._host.hostname} status set to \"{status}\"")
        except HostNotFoundError as e:
            logging.warning(f"{e}; registering again before the next job.")
            self._host_registration_lost = True
        except Exception as e:
            logging.warning(f"Could not set host status to \"{status}\": {e}")

    def ensure_host_registered(self):
        """Registers the host again after the backend lost it. Only called between jobs: registering tells
        the backend that nothing this host was doing is still running."""
        if not self._host_registration_lost:
            return

        self._host = register_host(self._config)
        self._host_registration_lost = False
        logging.info(f"Host registered again with hostname: {self._host.hostname} and id: {self._host.id}")

    # ---- a client-server run: installing, and serving ---------------------------------------------------------

    def process_prepare_job(self, job):
        """Installs what this host needs for a client-server run, and reports it.

        The tests of such a run start only when every host that takes part - the servers on one grid, the
        clients on another - has installed the builds of its role. A client is done once it has reported.
        A server stays with the run: its installation is what the tests talk to, so it takes no other job
        until the run has ended.
        """
        try:
            preparation = get_run_preparation(self._config, job)
        except Exception as e:
            logging.exception(f"Could not read the preparation of job {job.id}: {e}")
            self.report_preparation(job.result_id, "failed", f"Executor could not read what to install: {type(e).__name__}: {first_line(e)}")
            return

        if not preparation:
            logging.info(f"The preparation of job {job.id} is no longer needed.")
            return

        logging.info(f"Preparing this host as a {preparation.role} of run {preparation.test_run_name} (ID: {preparation.test_run_id}).")

        environment = run_sides_environment(preparation.role, preparation.server_hosts, preparation.client_hosts)
        failure = None

        if preparation.missing_artifact_ids:
            ids = ", ".join(str(artifact_id) for artifact_id in preparation.missing_artifact_ids)
            failure = f"Artifact(s) {ids} of the run could not be fetched from TestFarm"
        else:
            self.set_host_status(f"Installing {preparation.role} artifacts...")

            with self._artifacts_lock:
                # Whatever happens, what was installed for the previous run is no longer what is on the host.
                self._artifacts_installed_for = None

                try:
                    installed = self.install_artifacts(preparation.artifacts, environment) == 0
                except Exception as e:
                    logging.exception(f"Unexpected error while installing artifacts: {e}")
                    installed = False
                    self._artifact_install_failure = f"Unexpected executor error: {type(e).__name__}: {first_line(e)}"

                if not installed:
                    failure = self._artifact_install_failure or "Artifacts of the run could not be installed"
                elif preparation.role == "client":
                    # The tests of the run will find their builds installed.
                    self._artifacts_installed_for = ("test", preparation.test_run_id)

        if failure:
            self.set_host_status("Failed to install artifacts")
            logging.error(f"Preparation failed: {failure}")
            self.report_preparation(preparation.id, "failed", failure)
            return

        logging.info("Artifacts installation succeeded.")
        released = self.report_preparation(preparation.id, "ready", None)

        if preparation.role == "server" and not released:
            self.serve_run(preparation)

    def report_preparation(self, preparation_id: int, status: str, reason: Optional[str]) -> bool:
        """Reports the end of an installation; the start of the run waits for it, so it is retried for a
        while. Returns whether the run has released this host already. A report that never arrives counts
        as released: the backend prepares the host again when the agent registers the next time."""
        deadline = time.monotonic() + PREPARATION_REPORT_MAX_SECONDS

        while True:
            try:
                return complete_run_preparation(self._config, preparation_id, status, reason)
            except Exception as e:
                if not self._running or time.monotonic() >= deadline:
                    logging.error(f"Giving up reporting preparation {preparation_id} ({status}): {e}")
                    return True

                logging.error(f"Could not report preparation {preparation_id} ({status}): {e}. Trying again in {PREPARATION_REPORT_RETRY_DELAY}s...")
                self.pause(PREPARATION_REPORT_RETRY_DELAY)

    def serve_run(self, preparation):
        """Stays with a client-server run as one of its servers until the run has ended or was cancelled.
        Nothing is executed here: the server is what the install script started. The host takes no other
        job meanwhile - another run would install over the server the tests are talking to."""
        self.set_host_status(f"Serving run {preparation.test_run_name}...")
        logging.info(f"Serving run {preparation.test_run_name} (ID: {preparation.test_run_id}) until it has ended.")

        while self._running:
            try:
                if not get_run_preparation_state(self._config, preparation.id):
                    break
            except Exception as e:
                # Not knowing is not the same as being released: keep serving and ask again.
                logging.warning(f"Could not ask whether run {preparation.test_run_id} still needs this server: {e}")

            self.pause(SERVE_ASK_SECONDS)

        logging.info(f"Run {preparation.test_run_name} (ID: {preparation.test_run_id}) no longer needs this server.")

    # ---- tests of a run, side by side ------------------------------------------------------------------------

    def process_test_jobs(self, first_job):
        """Runs the test of a job and, while the run and the host allow it, further tests of the same run
        beside it. Returns when none of them is running any more.

        What may run side by side is decided by the backend, job by job: a free slot asks for a further
        test of the run that is executing, and gets one only when that test is also the next job of the
        grid. So a host never executes tests of two runs at once, and never takes a job out of turn.
        """
        if self.slot_count == 1 or not first_job.run_parallel:
            # One test at a time, in this thread: exactly what the agent did before slots existed.
            self.process_test_job(first_job)
            return

        running = {}  # slot -> thread executing a test in it
        self.start_test_in_slot(self._slots[0], first_job, running)

        # A job the backend handed out although it is not a further test of this run. A backend that
        # knows about parallel tests never does; the job is executed on its own afterwards.
        out_of_turn_job = None
        ask_again_at = 0.0

        while running:
            for slot, thread in list(running.items()):
                if not thread.is_alive():
                    del running[slot]

            if not running:
                break

            free_slots = [slot for slot in self._slots if slot not in running]

            # Further tests start only once the artifacts of the run are on the machine: the first test
            # installs them, and nothing must run while a build is being installed.
            may_ask = (free_slots and out_of_turn_job is None and self._running and not self._host_registration_lost
                       and self._artifacts_installed_for == ("test", first_job.run_id)
                       and time.monotonic() >= ask_again_at)

            if may_ask:
                job = None
                try:
                    job = get_next_job(self._config, self._host.hostname, run_id=first_job.run_id)
                except Exception as e:
                    logging.warning(f"Could not ask for a further test of run {first_job.run_id}: {e}")

                if job is not None and (job.type != "test" or job.run_id != first_job.run_id):
                    logging.warning(f"Job {job.id} is not a further test of run {first_job.run_id}; it is executed once the running tests have finished.")
                    out_of_turn_job = job
                elif job is not None:
                    self.start_test_in_slot(free_slots[0], job, running)
                    continue  # there may be room for one more

                else:
                    ask_again_at = time.monotonic() + PARALLEL_ASK_AGAIN_SECONDS

            time.sleep(PARALLEL_WATCH_SECONDS)

        if out_of_turn_job is not None:
            if out_of_turn_job.type == "test":
                self.process_test_job(out_of_turn_job)
            else:
                logging.error(f"Job {out_of_turn_job.id} of type {out_of_turn_job.type} was handed out beside tests and can not be executed here; "
                              f"the backend gives it back to the queue when this agent registers again.")

    def start_test_in_slot(self, slot: ExecutionSlot, job, running: dict):
        logging.info(f"Starting the test of job {job.id} in {slot.name}.")

        thread = threading.Thread(target=self.run_test_job_in_slot, args=(slot, job), name=f"testfarm-{slot.name.replace(' ', '-')}", daemon=True)
        running[slot] = thread
        thread.start()

    def run_test_job_in_slot(self, slot: ExecutionSlot, job):
        """Body of a slot's thread: one test, from job to reported result."""
        self._thread_state.slot = slot
        try:
            self.process_test_job(job)
        except Exception as e:
            # process_test_job reports whatever goes wrong with a test; this is only what is left.
            logging.exception(f"Unexpected error in {slot.name} while processing job {job.id}: {e}")

    def set_running_status(self):
        """The status line of a host that is executing tests: how many, when it is more than one."""
        with self._running_tests_lock:
            count = self._running_tests

        self.set_host_status("Running test..." if count <= 1 else f"Running {count} tests...")

    # ---- one test, from job to reported result -----------------------------------------------------------------

    def process_test_job(self, job):
        """Runs the test of a job and reports its result. Whatever happens in between, a test the backend
        handed out ends with a status and, when it did not simply pass, a reason."""
        try:
            test = get_scheduled_test(self._config, job)
        except Exception as e:
            # The backend marked the test as running before answering, so it must be closed even though its
            # description could not be read here.
            logging.exception(f"Could not read the scheduled test of job {job.id}: {e}")
            self.report_test_result(job.result_id, "error", f"Executor could not read the scheduled test: {type(e).__name__}: {first_line(e)}")
            return

        if not test:
            logging.warning(f"No scheduled test found for job: {job.id}")
            return

        logging.info(f"Received test: {test.test.name} (ID: {test.id})")

        self._output_uploaded = False
        self._archive_uploaded = False

        with self._running_tests_lock:
            self._running_tests += 1

        details = None
        try:
            status, reason = self.run_test(test)
        except TestAborted as e:
            status, reason, details = "error", e.reason, e.details
            logging.error(f"Test {test.test.name} (ID: {test.id}) was aborted: {e.reason}")
        except Exception as e:
            status, reason, details = "error", f"Unexpected executor error: {type(e).__name__}: {first_line(e)}", traceback.format_exc()
            logging.exception(f"Unexpected error while running test {test.test.name} (ID: {test.id}): {e}")
        finally:
            with self._running_tests_lock:
                self._running_tests -= 1

        if status == "error" and not self._output_uploaded:
            # Nothing the test wrote made it to the backend, so the results page would show an error with
            # no output at all. Give it the explanation instead.
            self.upload_error_report(test, reason, details)

        self.report_test_result(test.id, status, reason)
        logging.info(f"Test completed: {status.upper()}{f' ({reason})' if reason else ''}")

    def run_test(self, test):
        """Executes one test and returns (status, reason). Raises TestAborted when it can not be executed."""
        self.prepare_work_dir()

        try:
            local_repository_dir = self.clone_repository(test.repository, test.test_run.branch, test.test_run.revision)
        except Exception as e:
            raise TestAborted(f"Tests repository could not be checked out: {first_line(e)}", details=str(e))

        test_dir = f"{local_repository_dir}/{test.test.path}"
        test_description_file = f"{test_dir}/test.testfarm"
        logging.info(f"Looking for test description under {test_description_file}...")

        if not os.path.isdir(test_dir):
            raise TestAborted(f"Test path does not exist: {test.test.path}")

        if not os.path.isfile(test_description_file):
            raise TestAborted(f"test.testfarm not found in {test.test.path}")

        try:
            test_case = TestCase.from_file(test_description_file)
        except TestDescriptionError as e:
            raise TestAborted(f"test.testfarm is invalid: {e}")

        self.ensure_artifacts_installed(test.test_run)

        self.set_running_status()

        # The test's processes find the slot's directories where they always looked for them: in
        # TF_WORK_DIR, TF_TEMP_DIR and TF_TESTS_REPOS_DIR. TF_SLOT tells them which slot they are in.
        env = self.slot.apply_to(os.environ.copy())
        # A test of a client-server run is executed on a client and is told who the servers are.
        env.update(run_sides_environment("client", getattr(test.test_run, "server_hosts", None), getattr(test.test_run, "client_hosts", None)))
        env["PYTHONPATH"] = f"{local_repository_dir};{env.get('PYTHONPATH', '')}"
        logging.debug(f"env: {env}")

        working_dir = os.path.dirname(test_description_file)
        logging.debug(f"cwd: {working_dir}")

        step_timeout = self._config.execution.command_timeout_minutes * 60
        command_timeout = test_case.timeout * 60 if test_case.timeout else step_timeout

        # The first thing that goes wrong decides the result: (status, reason, log of the failing command).
        failure = None
        sequence = 0

        for index, pre_step in enumerate(test_case.pre_steps, start=1):
            sequence += 1
            result = self.run_test_command(pre_step, env, working_dir, f"{sequence:02d}_pre_step_{index}", step_timeout, "pre-step")
            if not result.succeeded:
                failure = ("error", f"Pre-step {index} of {len(test_case.pre_steps)} failed ({result.describe_failure()})", result.log_file)
                break

        if failure is None:
            is_runner = test_case.type in RUNNER_TEST_TYPES

            if is_runner:
                # For unit tests and Playwright tests, create config file for child test reporting
                config_path = self.expand("$__TF_WORK_DIR__/tests_run_config.json")
                config_data = {
                    "TestFarmApiBaseUrl": self._config.test_farm_api.base_url,
                    "ParentTestResultId": test.id
                }
                with open(config_path, 'w', encoding='utf-8') as f:
                    json.dump(config_data, f, indent=2)
                logging.info(f"Created TestsRunConfig.json at {config_path}")

            sequence += 1
            result = self.run_test_command(test_case.command, env, working_dir, f"{sequence:02d}_command", command_timeout, "test command")

            verdict = self.runner_verdict(result) if is_runner else self.native_verdict(result)
            if verdict is not None:
                failure = (verdict[0], verdict[1], result.log_file)

        # Post-steps are teardown: they run whatever happened before, so a failed test does not leave
        # services, files or processes behind for the next one. A post-step that fails makes the test an
        # error only when nothing else already did.
        for index, post_step in enumerate(test_case.post_steps, start=1):
            sequence += 1
            result = self.run_test_command(post_step, env, working_dir, f"{sequence:02d}_post_step_{index}", step_timeout, "post-step")
            if not result.succeeded:
                problem = f"Post-step {index} of {len(test_case.post_steps)} failed ({result.describe_failure()})"
                if failure is None:
                    failure = ("error", problem, result.log_file)
                else:
                    logging.error(f"{problem}; the test already ended with: {failure[1]}")

        self.upload_test_output(test, self.expand(test_case.output), failure)

        if failure is not None:
            self.archive_test_work_dir(test)
            return failure[0], failure[1]

        try:
            failed_diffs, total_diffs = self.compare_diffs(test, test_case, working_dir)
        except Exception as e:
            logging.exception(f"Could not compare the results of test {test.test.name}: {e}")
            self.archive_test_work_dir(test)
            raise TestAborted(f"Results could not be compared: {type(e).__name__}: {first_line(e)}", details=traceback.format_exc())

        self.archive_test_work_dir(test)

        if failed_diffs == 0:
            logging.info("Test PASSED! Publishing results...")
            return "passed", None

        logging.info("Test FAILED! Publishing results...")
        return "failed", f"{failed_diffs} of {total_diffs} comparisons failed"

    def run_test_command(self, command: str, env: dict, working_dir: str, log_name: str, timeout_seconds: float, what: str) -> CommandResult:
        expanded_command = self.expand(command)
        logging.info(f"Executing {what}: {expanded_command}")

        # Kept in the work directory, so the output of every command ends up in the downloadable archive.
        log_file = self.expand(f"$__TF_WORK_DIR__/testfarm_logs/{log_name}.log")

        result = self.execute_command(expanded_command, env, working_dir, timeout_seconds, log_file)
        if not result.succeeded:
            logging.error(f"The {what} failed ({result.describe_failure()}). Last output:\n{read_log_tail(result.log_file, max_lines=50)}")

        return result

    def native_verdict(self, result: CommandResult):
        """A native test's command must exit with 0; whether the test passed is decided by its diffs."""
        if result.succeeded:
            return None
        if result.timed_out:
            return "error", f"Test command {result.describe_failure()}"
        return "error", f"Test command failed ({result.describe_failure()})"

    def runner_verdict(self, result: CommandResult):
        """Verdict of a test whose command is a test runner (unit tests, Playwright).

        A runner exits with a non-zero code whenever one of its tests fails, so the exit code can not tell
        "tests failed" from "the runner broke". The runner's own verdict, written to result.testfarm in
        the work directory by the TestFarm adapters, can:
          - it says passed       -> nothing went wrong;
          - it reports failures  -> the test FAILED - it ran, and its child tests show what failed;
          - it says aborted      -> ERROR;
          - there is none        -> the runner never finished: ERROR, unless it exited with 0, which keeps
                                    working as before for runners that do not write the file.
        """
        if result.timed_out:
            return "error", f"Test command {result.describe_failure()}"

        runner_result = self.read_runner_result()

        if runner_result is None:
            if result.succeeded:
                return None
            return "error", f"Test runner produced no result ({result.describe_failure()})"

        if runner_result.get("isaborted") or runner_result.get("iscanceled"):
            return "error", "Test run was aborted by the test runner"

        if runner_result.get("hasfailures") or str(runner_result.get("overallstatus", "")).lower() == "failed":
            return "failed", "Child tests failed"

        if not result.succeeded:
            return "error", f"Test command failed ({result.describe_failure()}) although the test runner reported no failures"

        return None

    def read_runner_result(self) -> Optional[dict]:
        """result.testfarm written by the test adapter, with lower-cased keys; None when there is none."""
        result_file = self.expand("$__TF_WORK_DIR__/result.testfarm")
        if not os.path.isfile(result_file):
            return None

        try:
            with open(result_file, 'r', encoding='utf-8-sig') as f:
                data = json.load(f)
            if not isinstance(data, dict):
                raise ValueError("not a JSON object")
            return {str(key).lower(): value for key, value in data.items()}
        except Exception as e:
            logging.error(f"Could not read the test runner's result file {result_file}: {e}")
            return None

    def ensure_artifacts_installed(self, test_run):
        if test_run.missing_artifact_ids:
            ids = ", ".join(str(artifact_id) for artifact_id in test_run.missing_artifact_ids)
            raise TestAborted(f"Artifact(s) {ids} of the run could not be fetched from TestFarm")

        # One installation at a time. Tests of a run start side by side only after its artifacts are
        # installed (see process_test_jobs), so a second test waiting here is not expected - but two
        # installers running at once would be worse than a test that waits.
        with self._artifacts_lock:
            if self._artifacts_installed_for == ("test", test_run.id):
                return

            self.set_host_status("Installing artifacts...")
            logging.info(f"Installing artifacts for test run: {test_run.name} (ID: {test_run.id})")

            # For a client-server run these are the clients' builds, and their install scripts are told who
            # the servers are - as when the host was prepared for the run.
            sides = run_sides_environment("client", getattr(test_run, "server_hosts", None), getattr(test_run, "client_hosts", None))

            if self.install_artifacts(test_run.artifacts, sides) != 0:
                self.set_host_status("Failed to install artifacts")
                # Part of the artifacts may be installed now, so nothing is known about the host any more:
                # the next test - of any run - installs again.
                self._artifacts_installed_for = None
                raise TestAborted(self._artifact_install_failure or "Artifacts of the run could not be installed")

            logging.info("Artifacts installation succeeded.")
            self._artifacts_installed_for = ("test", test_run.id)

        self.prepare_work_dir()

    def prepare_work_dir(self):
        """Gives the test an empty work directory, or aborts it.

        Running in a directory that still holds files of the previous test would let those files be
        compared, archived and reported as this test's results.
        """
        work_dir = self.expand("$__TF_WORK_DIR__")
        logging.info(f"Cleaning up work directory: {work_dir}")

        problem = None
        for attempt in range(3):
            try:
                if os.path.exists(work_dir):
                    shutil.rmtree(work_dir)
                os.makedirs(work_dir, exist_ok=True)
                if not os.listdir(work_dir):
                    return
                problem = "files are left in it"
            except Exception as e:
                # Usually a file still held by a process of the previous test that is just being stopped.
                problem = first_line(e)
            time.sleep(2)

        raise TestAborted(f"Work directory could not be cleaned ({problem})")

    def upload_test_output(self, test, output_file: str, failure):
        """Uploads what the test wrote as its output. When the test went wrong before writing any, the
        explanation and the end of the failing command's output are uploaded in its place."""
        try:
            if failure is not None and not os.path.exists(output_file):
                self.upload_error_report(test, failure[1], read_log_tail(failure[2]))
                return

            upload_output(test, self._config, output_file)
            self._output_uploaded = True
        except Exception as e:
            raise TestAborted(f"Test output could not be uploaded: {first_line(e)}")

    def upload_error_report(self, test, reason: Optional[str], details: Optional[str] = None):
        """Best effort: puts the explanation of an error where the test's output would have been."""
        report_file = self.expand("$__TF_TEMP_DIR__/testfarm_error_report.txt")
        try:
            os.makedirs(os.path.dirname(report_file), exist_ok=True)
            with open(report_file, 'w', encoding='utf-8') as f:
                f.write(f"The test did not complete.\n\n{reason or 'No reason was recorded.'}\n")
                if details and details.strip():
                    f.write(f"\n--------------------------------------------------------------------------------\n{details.rstrip()}\n")
            upload_output(test, self._config, report_file)
            self._output_uploaded = True
        except Exception as e:
            logging.error(f"Could not upload the error report as test output: {e}")
        finally:
            try:
                if os.path.exists(report_file):
                    os.remove(report_file)
            except Exception:
                pass

    def archive_test_work_dir(self, test):
        """Archives and uploads the work directory once per test (the backend keeps one row per upload)."""
        if self._archive_uploaded:
            return
        self._archive_uploaded = True
        self.archive_and_upload_temp_dir(test)

    def compare_diffs(self, test, test_case: TestCase, working_dir: str):
        """Compares every gold file of the test with what the test produced and uploads the reports.
        Returns (number of comparisons that failed, number of comparisons)."""
        failed = 0

        for diff in test_case.diffs:
            diff_name = os.path.splitext(os.path.basename(diff.gold))[0]

            gold_file = f"{working_dir}/{diff.gold}"
            if not os.path.exists(gold_file):
                failed += 1
                upload_diff(test, diff_name, "no gold file", self._config)

                logging.info(f"Gold file {gold_file} not found!")
                continue

            new_file = self.expand(diff.new)
            if not os.path.exists(new_file):
                failed += 1
                upload_diff(test, diff_name, "no new file", self._config)

                logging.info(f"New file {new_file} not found!")
                continue

            if abs(os.path.getsize(gold_file) - os.path.getsize(new_file)) > 10 * 1024 * 1024:
                failed += 1
                upload_diff(test, diff_name, "files differ in size more than 10MB", self._config)

                logging.info(f"Files {gold_file} and {new_file} differ in size more than 10MB!")
                continue

            report_file = self.expand(f"$__TF_WORK_DIR__/{diff_name}.html")
            self.generate_html_diff(gold_file, new_file, report_file, diff.encoding)

            # Check if the diff report is not empty
            if os.path.getsize(report_file) > 0:
                logging.info(f"Differences found in {diff.gold} vs {diff.new}")
                logging.info(f"HTML difference report generated: {report_file}")
                failed += 1
                upload_diff(test, diff_name, "failed", self._config, report_file)
            else:
                logging.info(f"No differences found in {diff.gold} vs {diff.new}")
                upload_diff(test, diff_name, "passed", self._config)

        return failed, len(test_case.diffs)

    def report_test_result(self, test_result_id: int, status: str, reason: Optional[str]) -> bool:
        """Reports the result of a test. This is the one call that must not be lost: until it arrives the
        test stays 'running' and its run never finishes, so it is retried for a long time."""
        deadline = time.monotonic() + RESULT_REPORT_MAX_SECONDS

        while True:
            try:
                complete_test_result(test_result_id, status, self._config, reason)
                return True
            except TestResultNotFoundError as e:
                logging.error(f"{e}; its result ({status}) is dropped.")
                return False
            except Exception as e:
                if not self._running or time.monotonic() >= deadline:
                    logging.error(f"Giving up reporting test result {test_result_id} ({status}): {e}. "
                                  f"The backend closes it when this agent registers again.")
                    return False

                logging.error(f"Could not report test result {test_result_id} ({status}): {e}. Trying again in {RESULT_REPORT_RETRY_DELAY}s...")
                self.pause(RESULT_REPORT_RETRY_DELAY)

    def read_execution_output(self, test_case: TestCase) -> str:
        output_file_path = self.expand(test_case.output)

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
        
        atomic_results_file_path = self.expand(test_case.atomic_results)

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

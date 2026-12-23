"""Runs one command of a test or benchmark (a pre-step, the command itself, a post-step).

Kept apart from the Windows service so it can be exercised on its own.

What a caller can rely on:
  * the call returns. With `timeout_seconds` the command - and every process it started - is stopped when
    the time is up; without it the call waits as long as the command takes, as it always did;
  * the command's output (stdout and stderr together) is written to `log_file` as it is produced, so it
    survives a crash or a timeout and never has to fit in memory. Without `log_file` it is discarded;
  * processes the command left running are stopped once it has finished, as before.

"Finished" means what it meant before: the command's process has exited AND nothing it started still
holds its output open. A command that launches a helper in the background therefore still gets the
helper's output and still waits for it - but no longer for ever.
"""

import logging
import os
import subprocess
import threading
import time
from dataclasses import dataclass
from enum import Enum
from typing import List, Optional, Set

import win32api
import win32job

__all__ = [
    "CommandStatus",
    "CommandResult",
    "execute_command",
    "format_duration",
    "read_log_tail"
]

# Time child processes get to exit by themselves after the command has finished.
_LEFTOVER_GRACE_SECONDS = 2

# Time the output reader gets to drain after the process tree has been killed.
_READER_DRAIN_SECONDS = 10

_PROCESS_TERMINATE = 0x0001
_PROCESS_SET_QUOTA = 0x0100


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
    timed_out: bool = False
    log_file: Optional[str] = None  # where the command's output was written, if it was kept

    @property
    def succeeded(self) -> bool:
        return self.status == CommandStatus.SUCCESS

    def describe_failure(self) -> str:
        """Short text for a status reason: 'exit code 1', 'timed out after 15 min', ..."""
        if self.timed_out or self.exit_code == -1:
            return self.stderr
        return f"exit code {self.exit_code}"


def format_duration(seconds: float) -> str:
    if seconds < 60:
        return f"{seconds:g} s"
    minutes = seconds / 60
    return f"{minutes:g} min"


def read_log_tail(log_file: Optional[str], max_lines: int = 200, max_bytes: int = 256 * 1024) -> str:
    """Last lines of a command's output, for an error report. Empty when there is nothing to read."""
    if not log_file or not os.path.isfile(log_file):
        return ""
    try:
        with open(log_file, 'rb') as f:
            f.seek(0, os.SEEK_END)
            size = f.tell()
            f.seek(max(0, size - max_bytes))
            data = f.read()
        lines = data.decode('utf-8', errors='replace').splitlines()
        return "\n".join(lines[-max_lines:])
    except Exception as e:
        return f"(could not read {log_file}: {e})"


def execute_command(command: str, env: dict, cwd: str,
                    timeout_seconds: Optional[float] = None,
                    log_file: Optional[str] = None) -> CommandResult:
    job = None
    process_handle = None
    process = None
    sink = None
    reader = None
    assigned_to_job = False

    deadline = time.monotonic() + timeout_seconds if timeout_seconds else None

    def remaining() -> Optional[float]:
        return None if deadline is None else max(0.0, deadline - time.monotonic())

    try:
        # Create a Windows Job Object to group the process and all its children
        job = win32job.CreateJobObject(None, "")

        if log_file:
            os.makedirs(os.path.dirname(log_file), exist_ok=True)
            sink = open(log_file, 'wb')

        # Start the process. stdin is closed: nothing can answer a prompt, and a command waiting for one
        # would only sit there until the timeout.
        process = subprocess.Popen(
            command, shell=True, env=env, cwd=cwd,
            stdin=subprocess.DEVNULL, stdout=subprocess.PIPE, stderr=subprocess.STDOUT
        )

        # Assign process to the job object so all children are tracked
        try:
            process_handle = win32api.OpenProcess(_PROCESS_SET_QUOTA | _PROCESS_TERMINATE, False, process.pid)
            win32job.AssignProcessToJobObject(job, process_handle)
            assigned_to_job = True
        except Exception as e:
            logging.warning(f"Failed to assign process to job object: {e}")

        # Output goes straight to the log file (or nowhere) instead of being collected in memory.
        reader = threading.Thread(target=_pump, args=(process.stdout, sink), daemon=True)
        reader.start()

        timed_out = False
        try:
            process.wait(timeout=remaining())
        except subprocess.TimeoutExpired:
            timed_out = True

        if not timed_out:
            # The process has exited; its output ends when everything it started has let go of it.
            reader.join(timeout=remaining())
            timed_out = reader.is_alive()

        if timed_out:
            # Had the command itself already exited, and only something it started kept running?
            only_background_left = process.poll() is not None

            logging.error(f"Command did not finish within {format_duration(timeout_seconds)}, stopping it: {command}")
            _kill_process_tree(job, process, assigned_to_job)
            reader.join(timeout=_READER_DRAIN_SECONDS)

            what = "timed out waiting for a background process it started" if only_background_left else "timed out"
            return CommandResult(CommandStatus.ERROR, -1, "", f"{what} after {format_duration(timeout_seconds)}",
                                 [], timed_out=True, log_file=log_file)

        exit_code = process.returncode

        # Give child processes a grace period to exit naturally
        time.sleep(_LEFTOVER_GRACE_SECONDS)

        # Terminate any leftover child processes still in the job
        leftover_pids = _terminate_job_processes(job, exclude_pids={process.pid})

        if exit_code != 0:
            return CommandResult(CommandStatus.ERROR, exit_code, "", f"Non-zero exit code! Code: {exit_code}", leftover_pids, log_file=log_file)
        else:
            return CommandResult(CommandStatus.SUCCESS, 0, "", "", leftover_pids, log_file=log_file)

    except FileNotFoundError:
        leftover_pids = _terminate_job_processes(job)
        return CommandResult(CommandStatus.ERROR, -1, "", "command not found or could not be executed", leftover_pids, log_file=log_file)

    except Exception as e:
        if process is not None and process.poll() is None:
            _kill_process_tree(job, process, assigned_to_job)
        leftover_pids = _terminate_job_processes(job)
        return CommandResult(CommandStatus.ERROR, -1, "", f"command execution failed: {e}", leftover_pids, log_file=log_file)

    finally:
        if reader is not None and reader.is_alive():
            # Still blocked on a handle some surviving process holds. It is a daemon thread and owns the
            # log file from here on; closing the file under it would only make it fail.
            logging.warning("Output of the command is still held open by a process that could not be stopped.")
        elif sink is not None:
            try:
                sink.close()
            except Exception:
                pass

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


def _pump(stream, sink):
    """Copies a process' output to the log file until every holder of the pipe has closed it."""
    try:
        while True:
            chunk = stream.read1(64 * 1024)
            if not chunk:
                break
            if sink is not None:
                sink.write(chunk)
                sink.flush()
    except Exception as e:
        logging.debug(f"Stopped reading command output: {e}")
    finally:
        try:
            stream.close()
        except Exception:
            pass


def _kill_process_tree(job, process, assigned_to_job: bool):
    """Stops the command and everything it started."""
    if assigned_to_job:
        try:
            win32job.TerminateJobObject(job, 1)
        except Exception as e:
            logging.warning(f"Failed to terminate the job object: {e}")
            assigned_to_job = False

    if not assigned_to_job:
        # The process never made it into the job, so the job can not reach its children; ask Windows to
        # walk the tree instead.
        try:
            subprocess.run(["taskkill", "/PID", str(process.pid), "/T", "/F"],
                           stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=60)
        except Exception as e:
            logging.warning(f"taskkill failed for process {process.pid}: {e}")

    try:
        if process.poll() is None:
            process.kill()
        process.wait(timeout=30)
    except Exception as e:
        logging.warning(f"Process {process.pid} could not be stopped: {e}")


def _terminate_job_processes(job, exclude_pids: Set[int] = None) -> List[int]:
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
                    handle = win32api.OpenProcess(_PROCESS_TERMINATE, False, pid)
                    win32api.TerminateProcess(handle, 1)
                    win32api.CloseHandle(handle)
                    logging.info(f"Successfully terminated leftover process {pid}")
                except Exception as e:
                    logging.debug(f"Failed to terminate process {pid}: {e}")
    except Exception as e:
        logging.debug(f"Failed to query job processes: {e}")
    return leftover_pids

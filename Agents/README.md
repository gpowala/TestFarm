# TestFarm Executor Agent

Console application that registers a host with the TestFarm API and executes scheduled tests and benchmarks.

On a grid machine it is kept alive by a [Windows scheduled task](Task/README.md) that runs exactly one Executor instance as a dedicated account and restarts it whenever it stops. The Executor is never installed as a service, so a grid machine runs the same `run.py` code path you use during development.

## Prerequisites

- Windows with Python 3.x installed **for all users** — a per-user install is registered only under the installing account's `HKCU` and is invisible to the account the grid machine runs the Executor as. Avoid the Microsoft Store build, whose app execution alias breaks process-tree cleanup.
- Administrator access on grid machines (required to register the scheduled task)
- Git available on `PATH` (used both for cloning test repositories and for diff generation)
- Network access to the TestFarm API and to the git repositories under test

## Setup

Run from the repository root (`Agents/`):

```powershell
# 1. Create the virtual environment (leaves you in a shell with it activated)
.\venv_create.bat

# 2. Install dependencies (also registers pywin32's DLLs for this interpreter)
.\requirements_install.bat
```

In a new terminal later, re-activate it with `.venv\Scripts\activate`.

On a grid machine the venv must live **outside any user profile** — a checkout under `C:\Users\<you>\...` can never be read by the task account. Never install requirements with `pip install --user`; those packages land in your own `%APPDATA%` and are invisible to it.

### Installing globally instead (no venv)

If you'd rather install directly against the system/global Python, run `requirements_install.bat` **without** activating a venv first — it installs into whichever interpreter `py` resolves to and locates the right `Scripts` directory automatically, so the `pywin32_postinstall.py` step still works unchanged.

## Configuration

Edit [Executor/config.json](Executor/config.json) before running:

```json
{
    "Grid": {
        "name": "<your grid name>",
        "capabilities": ["tests", "benchmarks"]
    },
    "TestFarmApi": {
        "BaseUrl": "<your TestFarm API base URL>",
        "Timeout": 60
    },
    "Storage": {
        "Repositories": "C:/temp_repositories"
    },
    "Logging": {
        "LogDir": "C:/logs/testfarm",
        "LogFile": "testfarm_executor.log",
        "MaxLogSizeMb": 10,
        "BackupCount": 5
    },
    "Execution": {
        "CommandTimeoutMinutes": 15,
        "ArtifactInstallTimeoutMinutes": 60,
        "MaxParallelTests": 1
    }
}
```

`Execution` is optional; the values above are the defaults.

- `CommandTimeoutMinutes` — how long a single pre-step, test command or post-step may run. When the time is up the command and every process it started are stopped and the test ends in `error` with the reason "timed out". A test can set its own limit for its command with `"timeout": <minutes>` in `test.testfarm`. Benchmarks are not limited.
- `ArtifactInstallTimeoutMinutes` — how long the install script of one artifact may run.
- `MaxParallelTests` — how many tests of one run this host may execute at the same time (1 to 64). The host reports the number when it registers and the grids page shows it. See [Parallel tests](#parallel-tests).

Make sure the account the Executor runs under has write access to `Logging.LogDir` and to whatever repository/temp/work directories are resolved by the `testfarmutils` package.

## Parallel tests

With `MaxParallelTests` above 1 the agent has that many *slots*, and executes up to that many tests at once - under three conditions that are not the agent's to decide:

- **The suite allows it.** Only the author of the tests knows whether they can share a machine, so a suite is marked as parallel in the web (or with `"parallel": true` on a suite of `tests.testfarm`). Tests of any other run are executed one at a time, whatever the host is configured with.
- **Only tests of one run.** A run installs its artifacts on the host, so tests of two runs are never executed side by side. Benchmarks are always executed alone.
- **Order is unchanged.** A free slot gets a further test of the run that is executing only when that test is also the next job of the grid. When the next job belongs to another run (its priority was raised, or it was scheduled earlier) the host finishes what it has and then takes that job.

Artifacts are installed once, by the first test of the run on the host; further tests start after that.

### Directories

A test owns its work directory, its temp directory and its clone of the tests repository while it runs, so every slot has its own:

| Slot | `TF_WORK_DIR` | `TF_TEMP_DIR` | `TF_TESTS_REPOS_DIR` |
|------|---------------|---------------|----------------------|
| 1    | as configured on the machine | as configured | as configured |
| n    | `<TF_WORK_DIR>_slot<n>` | `<TF_TEMP_DIR>_slot<n>` | `<TF_TESTS_REPOS_DIR>_slot<n>` |

The agent creates the directories of the additional slots when it starts and lists them in its log. The account the Executor runs under needs write access to the parent directories. Each slot clones the tests repository the first time it is used, so the first parallel run on a host takes that much longer and the disk holds one clone per slot.

Tests need no change to find their directories: the magic variables in `test.testfarm` (`$__TF_WORK_DIR__`, `$__TF_TEMP_DIR__`, `$__TF_TESTS_REPOS_DIR__`) are expanded with the slot's values, and the processes of a test get the slot's values in the environment variables of the same names, which is where `testfarmutils` and the test adapters read them. `TF_SLOT` (1, 2, ...) is set too, for tests that need something else of their own - a port, a database name, a user profile.

What tests of a parallel suite must not do is share anything outside those directories: the installed product's own state, fixed ports, files under `TF_TOOLS_DIR` or `TF_MAIN_DIR`, machine-wide settings. `TF_TOOLS_DIR` and `TF_MAIN_DIR` are the same for all slots.

With more than one slot, log lines written for a test carry the slot (`[slot 2]`), on the console and in the log file.

## Client-server runs (experimental)

A client-server suite tests a product that is installed in two places: servers on the hosts of one grid, clients on the hosts of another. The tests are executed on the clients and talk to the servers. Such a run is scheduled with two grids and two lists of builds.

What an agent does for such a run depends on the grid it is in:

- **Every host installs first.** Each host of both grids gets a *preparation*: a job addressed to that host that says "install the builds of your role". The tests of the run are held back until every host has reported that it is ready. An installation that fails fails the run - its tests end as errors that say which host and why.
- **A server stays with the run.** After its installation a server host takes no other job until the run has ended or was cancelled; its status reads "Serving run ...". Nothing is executed on it meanwhile - the server is whatever its install script started - and it asks every 15 seconds whether it is still needed.
- **A client is not held.** Once it is ready it takes jobs as usual, and the tests of the run when they are let into the queue. A client that ran something else in between installs the client builds again before its first test of the run, as for any run.

Install scripts and tests of a client-server run find the other side in their environment:

| Variable | Value |
|----------|-------|
| `TF_SERVER_HOSTS` | host names of the servers, comma-separated |
| `TF_CLIENT_HOSTS` | host names of the clients, comma-separated |
| `TF_RUN_ROLE` | `server` or `client`: the side of this host |

A server's install script is the place to start the server and to wait until it answers: the host reports ready when the script exits with 0, and that is what the tests wait for.

The hosts that take part are the hosts registered in the two grids when the run is scheduled. An agent that restarts while it installs or serves is prepared again instead of failing the run. Agents report that they know preparations when they register; a run is refused while a host of either grid still runs an older agent.

## Running it directly

This is how the Executor is always started — by hand during development, and by the scheduled task on a grid machine. From an activated venv, in `Executor/`:

```powershell
cd Executor
py run.py
```

Output goes to the console *and* to the rotating log file configured above. Stop with `Ctrl+C`; the host is set `Offline` and unregistered on the way out.

## Running unattended (scheduled task)

On a grid machine the Executor runs as a scheduled task under a dedicated account, started at boot and restarted automatically whenever it exits:

```powershell
# elevated
cd Task
.\install.ps1 -Username DOMAIN\svc_account
```

See [Task/README.md](Task/README.md) for prerequisites, parameters, restart behaviour, and troubleshooting.

Updating the Executor is then:

```powershell
git pull
Stop-ScheduledTask  -TaskName "TestFarm Executor"
Start-ScheduledTask -TaskName "TestFarm Executor"
```

Note that Task Scheduler **terminates** the Executor rather than asking it to shut down, so on a stop or reboot the host is not unregistered and stays visible in the grid until it times out.

### Migrating from the old services

Two earlier hosting mechanisms are gone:

- **`TestFarm`** — the Executor installed as a Windows Service inside pywin32's `pythonservice.exe`. `run.py` no longer has `install`/`start`/`stop`/`remove` commands, and the executor class is a plain Python class.
- **`TestFarmWatchdog`** — a small supervisor service that spawned `run.py` and signalled it through a named stop event. `run.py` no longer accepts `--stop-event`.

Remove whichever is still registered before installing the scheduled task, so two Executors never run side by side:

```powershell
# as Administrator
Stop-Service TestFarm -ErrorAction SilentlyContinue
sc.exe delete TestFarm

Stop-Service TestFarmWatchdog -ErrorAction SilentlyContinue
sc.exe delete TestFarmWatchdog
```

### Log on account

The Executor runs as whatever account the scheduled task is registered with. Pick one whose environment matches what the test/install commands executed by the Executor (`execute_command`) actually need — a tool installed per-user (a per-user Python, `dotnet`, `node`) or a mapped drive is invisible to any other account.

The password is prompted for at install time and stored by Windows in LSA; it is never written into this repository.

## Logs

Everything the Executor prints goes to the console and to the rotating `Logging.LogFile` in `Logging.LogDir`, capped at `MaxLogSizeMb` with `BackupCount` older files kept.

Under the scheduled task a second file, `testfarm_executor.startup.log`, sits next to it and captures stderr — failures that happen before logging is configured (a bad `config.json`, a missing dependency) can only surface there.

## Troubleshooting

- **Executor keeps restarting**: read `testfarm_executor.log` — it holds the Executor's own output. Task-level problems are in `testfarm_executor.startup.log` and the task's `Last Run Result`. See [Task/README.md](Task/README.md#troubleshooting).
- **`ModuleNotFoundError` for a dependency (e.g. `git`, `py7zr`, `testfarmutils`)**: the interpreter the task runs is not the one the requirements were installed into. Install them into the `.venv` the task points at.
- **Can't reach dependencies**: check the log for errors reaching the TestFarm API or cloning repositories, and confirm the task's account has the required network and filesystem permissions.
- **Test/install commands fail only when running unattended (work fine when started by hand)**: the task account doesn't have your interactive user's `PATH`, profile, or mapped drives. Register the task with the account whose environment the commands rely on.
- **Config not found**: `config.json` must remain alongside `test_farm_windows_service.py` in `Executor/` — its path is resolved relative to that file, not the current working directory.

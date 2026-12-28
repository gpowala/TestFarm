# TestFarm Executor Agent

Windows Service that registers a host with the TestFarm API and executes scheduled tests and benchmarks.

## Prerequisites

- Windows with Python 3.x installed
- Administrator access (required to install/start/stop a Windows service)
- Git available on `PATH` (used both for cloning test repositories and for diff generation)
- Network access to the TestFarm API and to the git repositories under test

## Setup

Run from the repository root (`Agents/`):

```powershell
# 1. Create the virtual environment
.\venv_create.bat

# 2. Activate it
.\venv_start.bat

# 3. Install dependencies
.\requirements_install.bat

# 4. Register pywin32's DLLs for this venv (required for the service host to load)
python .venv\Scripts\pywin32_postinstall.py -install
```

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
    "Logging": {
        "LogDir": "C:/logs/testfarm"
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

The agent creates the directories of the additional slots when it starts and lists them in its log. The account the service runs under needs write access to the parent directories. Each slot clones the tests repository the first time it is used, so the first parallel run on a host takes that much longer and the disk holds one clone per slot.

Tests need no change to find their directories: the magic variables in `test.testfarm` (`$__TF_WORK_DIR__`, `$__TF_TEMP_DIR__`, `$__TF_TESTS_REPOS_DIR__`) are expanded with the slot's values, and the processes of a test get the slot's values in the environment variables of the same names, which is where `testfarmutils` and the test adapters read them. `TF_SLOT` (1, 2, ...) is set too, for tests that need something else of their own - a port, a database name, a user profile.

What tests of a parallel suite must not do is share anything outside those directories: the installed product's own state, fixed ports, files under `TF_TOOLS_DIR` or `TF_MAIN_DIR`, machine-wide settings. `TF_TOOLS_DIR` and `TF_MAIN_DIR` are the same for all slots.

With more than one slot, log lines written for a test carry the slot (`[slot 2]`).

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

Make sure the account the service runs under (`LocalSystem` by default) has write access to `LogDir` and to whatever repository/temp/work directories are resolved by the `testfarmutils` package.

## Running in debug mode (no service install)

Useful to validate configuration and connectivity before installing the service. From an activated venv, in `Executor/`:

```powershell
cd Executor
python run.py debug
```

Logs are printed to the console. Stop with `Ctrl+C`.

## Installing and managing the Windows service

Open the terminal **as Administrator**, with the venv activated, from `Executor/`:

```powershell
# Install the service (registers "TestFarm" in the SCM)
python run.py install

# Start
python run.py start

# Stop
python run.py stop

# Uninstall
python run.py remove
```

Equivalent standard Windows tools also work once installed: `services.msc`, `sc start TestFarm`, `sc stop TestFarm`.

## Logs

Once running as a real service, logging goes to the rotating log file at the `LogDir` configured in [Executor/config.json](Executor/config.json) (e.g. `C:\logs\testfarm\testfarm_service.log`) rather than the console.

## Troubleshooting

- **Service fails to start immediately after install**: verify `pywin32_postinstall.py -install` was run for the venv being used; missing pywin32 DLL registration is a common cause.
- **Service starts then stops / can't reach dependencies**: check the log file for errors reaching the TestFarm API or cloning repositories, and confirm the service's logon account has the required network and filesystem permissions.
- **Config not found**: `config.json` must remain alongside `test_farm_windows_service.py` in `Executor/` — its path is resolved relative to that file, not the current working directory.

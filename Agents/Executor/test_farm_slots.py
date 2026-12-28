"""Execution slots: what lets an agent run several tests of one run at the same time.

Kept free of service / win32 imports so it can be exercised on its own.

A test owns three directories while it runs - the work directory it writes its results to, the temp
directory, and the clone of the tests repository it is started in. Two tests running at once can not
share any of them: the work directory is emptied before each test, and the clone is fetched, checked
out and cleaned for each test. So an agent that may run N tests at once has N slots, and each slot has
its own three directories:

    slot 1   the directories the machine is configured with (TF_WORK_DIR, TF_TEMP_DIR,
             TF_TESTS_REPOS_DIR) - exactly what an agent without parallelism uses;
    slot n   the same paths with "_slot<n>" appended:  C:/tf/work  ->  C:/tf/work_slot2

Siblings rather than subdirectories on purpose: the work directory of slot 1 is deleted and recreated
for every test, and that must not take the other slots with it.

What is NOT per slot is what the tests of a run share by definition: the artifacts installed on the
machine, the tools directory and the main directory.

A test finds its directories the way it always did. The magic variables in test.testfarm
($__TF_WORK_DIR__, ...) are expanded by the agent with the slot's values, and the test's processes get
the slot's values in the environment variables of the same names - which is where testfarmutils and the
test adapters read them from. TF_SLOT (1, 2, ...) is set as well, for tests that need something of
their own beside directories: a port, a database name, a user profile.
"""

import os
from typing import Callable, Dict, List, Mapping, Optional

# Magic variable -> the environment variable it stands for, for the directories a slot has to itself.
SLOT_DIRECTORY_VARIABLES = {
    '$__TF_WORK_DIR__': 'TF_WORK_DIR',
    '$__TF_TEMP_DIR__': 'TF_TEMP_DIR',
    '$__TF_TESTS_REPOS_DIR__': 'TF_TESTS_REPOS_DIR'
}

# Tells a test which slot it runs in.
SLOT_NUMBER_VARIABLE = 'TF_SLOT'


def slot_directory(base_directory: str, slot_number: int) -> str:
    """The directory slot `slot_number` uses in place of `base_directory`."""
    if slot_number <= 1:
        return base_directory

    return f"{base_directory.rstrip('/').rstrip(chr(92))}_slot{slot_number}"


class ExecutionSlot:
    """One of the tests an agent may run at the same time, and the directories that test has to itself."""

    def __init__(self, number: int, expand_rest: Callable[[str], str], base_environment: Optional[Mapping[str, str]] = None):
        """
        number           1 for the slot every agent has, 2.. for the additional ones;
        expand_rest      expands the magic variables a slot does not own (testfarmutils' expander);
        base_environment where the configured directories are read from (the process environment).
        """
        if number < 1:
            raise ValueError("Slots are numbered from 1.")

        environment = os.environ if base_environment is None else base_environment

        self.number = number
        self._expand_rest = expand_rest

        # Environment variable -> value, for the directories this slot uses instead of the configured ones.
        # Empty for slot 1: it uses what the machine is configured with, read at the moment it is needed,
        # so an agent with a single slot behaves exactly as it did before slots existed.
        self.directories: Dict[str, str] = {}

        if number > 1:
            for variable in SLOT_DIRECTORY_VARIABLES.values():
                base_directory = environment.get(variable)
                if not base_directory:
                    raise ValueError(f"Environment variable {variable} is not set.")
                self.directories[variable] = slot_directory(base_directory, number)

    @property
    def name(self) -> str:
        return f"slot {self.number}"

    def expand(self, text: str) -> str:
        """Expands magic variables in `text`: the slot's directories first, everything else as usual."""
        expanded = text

        for magic_variable, variable in SLOT_DIRECTORY_VARIABLES.items():
            if variable in self.directories:
                expanded = expanded.replace(magic_variable, self.directories[variable])

        return self._expand_rest(expanded)

    def apply_to(self, env: dict) -> dict:
        """Puts the slot into the environment of a process that is started for a test of this slot."""
        env.update(self.directories)
        env[SLOT_NUMBER_VARIABLE] = str(self.number)
        return env

    def ensure_directories(self) -> None:
        """Creates the directories of an additional slot. Those of slot 1 are the machine's own."""
        for directory in self.directories.values():
            os.makedirs(directory, exist_ok=True)

    def __repr__(self) -> str:
        return f"ExecutionSlot({self.number})"


def create_slots(count: int, expand_rest: Callable[[str], str], base_environment: Optional[Mapping[str, str]] = None) -> List[ExecutionSlot]:
    """The slots of an agent that may run `count` tests at once."""
    return [ExecutionSlot(number, expand_rest, base_environment) for number in range(1, max(1, count) + 1)]

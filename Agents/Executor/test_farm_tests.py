from dataclasses import dataclass
from typing import List, Optional
import json
import subprocess
import os
from pathlib import Path

__all__ = [
    "DiffPair",
    "TestCase",
    "TestDescriptionError",
    "BenchmarkCase"
]

class TestDescriptionError(ValueError):
    """A test.testfarm file that can not be executed.

    The message is written for the person looking at the results page: it becomes the reason of the
    test's 'error' status.
    """

@dataclass
class DiffPair:
    gold: str
    new: str
    encoding: str = "utf-8"

@dataclass
class TestCase:
    name: str

    command: str
    output: str

    description: str = ""
    owner: str = ""

    type: str = "native"

    pre_steps: List[str] = None
    post_steps: List[str] = None
    diffs: List[DiffPair] = None

    # Minutes the test command may run before the executor stops it. None = the executor's default.
    timeout: Optional[float] = None

    def __post_init__(self):
        # Initialize empty lists for None values
        if self.pre_steps is None:
            self.pre_steps = []
        if self.post_steps is None:
            self.post_steps = []
        if self.diffs is None:
            self.diffs = []

    @staticmethod
    def from_file(file_path: str) -> "TestCase":
        """Reads and validates a test.testfarm file.

        The rules here are what "executable" means; the backend checks the same ones when a run is
        scheduled (Backend/TestFarmApi/test-description.js) - keep the two in step.

        Fields this executor does not know are ignored, so a description may use a field of a newer
        executor without breaking older ones.
        """
        data = TestCase._read_json(file_path)

        if not isinstance(data, dict):
            raise TestDescriptionError("the file does not contain a JSON object")

        problems = []

        for field in ("name", "command", "output"):
            if not isinstance(data.get(field), str) or not data[field].strip():
                problems.append(f'"{field}" is missing or empty')

        for field in ("pre_steps", "post_steps"):
            value = data.get(field)
            if value is not None and not (isinstance(value, list) and all(isinstance(step, str) for step in value)):
                problems.append(f'"{field}" must be a list of commands')

        diffs = []
        raw_diffs = data.get("diffs")
        if raw_diffs is not None:
            if not isinstance(raw_diffs, list):
                problems.append('"diffs" must be a list')
            else:
                for index, diff in enumerate(raw_diffs, start=1):
                    gold = diff.get("gold") if isinstance(diff, dict) else None
                    new = diff.get("new") if isinstance(diff, dict) else None
                    if not isinstance(gold, str) or not gold.strip() or not isinstance(new, str) or not new.strip():
                        problems.append(f'diff {index} needs "gold" and "new"')
                        continue
                    encoding = diff.get("encoding")
                    diffs.append(DiffPair(gold=gold, new=new, encoding=encoding if isinstance(encoding, str) and encoding.strip() else "utf-8"))

        timeout = data.get("timeout")
        if timeout is not None:
            # bool is a subclass of int in Python; "timeout": true is not a number of minutes.
            if isinstance(timeout, bool) or not isinstance(timeout, (int, float)) or not timeout > 0:
                problems.append('"timeout" must be a positive number of minutes')

        if problems:
            raise TestDescriptionError("; ".join(problems))

        return TestCase(
            name=data["name"],
            command=data["command"],
            output=data["output"],
            description=data["description"] if isinstance(data.get("description"), str) else "",
            owner=data["owner"] if isinstance(data.get("owner"), str) else "",
            type=data["type"] if isinstance(data.get("type"), str) and data["type"].strip() else "native",
            pre_steps=list(data.get("pre_steps") or []),
            post_steps=list(data.get("post_steps") or []),
            diffs=diffs,
            timeout=float(timeout) if timeout is not None else None
        )

    @staticmethod
    def _read_json(file_path: str):
        # UTF-8 first (with or without a BOM); a file saved in the machine's ANSI code page, which is what
        # this used to be read as, still loads through the fallback.
        try:
            with open(file_path, 'r', encoding='utf-8-sig') as f:
                return json.load(f)
        except UnicodeDecodeError:
            try:
                with open(file_path, 'r') as f:
                    return json.load(f)
            except (UnicodeDecodeError, json.JSONDecodeError) as e:
                raise TestDescriptionError(f"the file is not valid JSON ({e})")
        except json.JSONDecodeError as e:
            raise TestDescriptionError(f"the file is not valid JSON ({e})")

@dataclass
class BenchmarkCase:
    name: str
    description: str
    owner: str

    iterations: int
    
    command: str

    results: str
    output: str
    
    pre_bench_steps: List[str] = None
    post_bench_steps: List[str] = None

    pre_iter_steps: List[str] = None
    post_iter_steps: List[str] = None
    
    
    def __post_init__(self):
        # Initialize empty lists for None values
        if self.pre_bench_steps is None:
            self.pre_bench_steps = []
        if self.post_bench_steps is None:
            self.post_bench_steps = []

        if self.pre_iter_steps is None:
            self.pre_iter_steps = []
        if self.post_iter_steps is None:
            self.post_iter_steps = []
    
    @staticmethod
    def from_file(file_path: str) -> "BenchmarkCase":
        with open(file_path, 'r') as f:
            data = json.load(f)

        if "diffs" in data:
            diffs = [DiffPair(**diff) for diff in data["diffs"]]
            data["diffs"] = diffs

        return BenchmarkCase(**data)
    
# @dataclass
# class UnitTestsAtomicResults:
#     @dataclass
#     class TestResult:
#         executionId: str = ''
#         testId: str = ''
#         testName: str = ''
#         computerName: str = ''
#         duration: str = ''
#         startTime: str = ''
#         endTime: str = ''
#         testType: str = ''
#         outcome: str = ''
#         testListId: str = ''
#         relativeResultsDirectory: str = ''

#     @dataclass
#     class TestSummary:
#         total: int = 0
#         passed: int = 0
#         failed: int = 0
#         skipped: int = 0
#         inconclusive: int = 0

#     @dataclass
#     class UnitTestData:
#         testResults: List['UnitTestsAtomicResults.TestResult'] = None
#         summary: 'UnitTestsAtomicResults.TestSummary'

#     def __post_init__(self):
#         if self.testResults is None:
#             self.testResults = []

#     interpreter: str
#     data: UnitTestData

#     @staticmethod
#     def from_dict(data: dict) -> "UnitTestsAtomicResults":
#         test_results = [UnitTestsAtomicResults.TestResult(**result) for result in data.get('data', {}).get('testResults', [])]
#         summary = UnitTestsAtomicResults.TestSummary(**data.get('data', {}).get('summary', {}))
#         unit_test_data = UnitTestsAtomicResults.UnitTestData(testResults=test_results, summary=summary)

#         return UnitTestsAtomicResults(
#             interpreter=data.get('interpreter', 'unittest'),
#             data=unit_test_data
#         )
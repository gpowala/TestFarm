import json
import os
from dataclasses import dataclass, field
from typing import List

__all__ = [
    'Config',
    'GridConfig',
    'TestFarmApiConfig',
    'LoggingConfig',
    'ExecutionConfig'
]

@dataclass
class TestFarmApiConfig:
    base_url: str
    timeout: int

@dataclass
class GridConfig:
    name: str
    capabilities: List[str]

@dataclass
class LoggingConfig:
    log_dir: str
    log_file: str
    max_log_size_bytes: int
    backup_count: int

    @property
    def log_path(self) -> str:
        return os.path.join(self.log_dir, self.log_file)

@dataclass
class ExecutionConfig:
    # Minutes a single pre-step, test command or post-step may run before it is stopped together with
    # everything it started. A test can override it for its command with "timeout" in test.testfarm.
    command_timeout_minutes: float = 15
    # Minutes the install script of one artifact may run.
    artifact_install_timeout_minutes: float = 60
    # How many tests of one run this host may execute at the same time. 1: one test at a time. More than
    # one takes effect only for runs whose suite allows it, and gives every additional test its own work,
    # temp and repository directories (see test_farm_slots.py).
    max_parallel_tests: int = 1

@dataclass
class Config:
    test_farm_api: TestFarmApiConfig
    grid: GridConfig
    logging: LoggingConfig
    execution: ExecutionConfig = field(default_factory=ExecutionConfig)

    @staticmethod
    def load_config(config_path: str) -> 'Config':
        with open(config_path, 'r') as f:
            config_data = json.load(f)
            
        api_config = TestFarmApiConfig(
            base_url=config_data['TestFarmApi']['BaseUrl'],
            timeout=config_data['TestFarmApi']['Timeout']
        )
        
        grid_config = GridConfig(
            name=config_data['Grid']['name'],
            capabilities=config_data['Grid']['capabilities']
        )
        
        logging_data = config_data.get('Logging', {})

        logging_config = LoggingConfig(
            log_dir=logging_data.get('LogDir', 'C:/logs/testfarm'),
            log_file=logging_data.get('LogFile', 'testfarm_executor.log'),
            max_log_size_bytes=int(logging_data.get('MaxLogSizeMb', 10)) * 1024 * 1024,
            backup_count=int(logging_data.get('BackupCount', 5))
        )
        
        # Optional section: a config.json written before timeouts existed keeps working with the defaults.
        execution_data = config_data.get('Execution') or {}
        defaults = ExecutionConfig()
        execution_config = ExecutionConfig(
            command_timeout_minutes=Config._positive_minutes(execution_data, 'CommandTimeoutMinutes', defaults.command_timeout_minutes),
            artifact_install_timeout_minutes=Config._positive_minutes(execution_data, 'ArtifactInstallTimeoutMinutes', defaults.artifact_install_timeout_minutes),
            max_parallel_tests=Config._parallel_tests(execution_data, 'MaxParallelTests', defaults.max_parallel_tests)
        )

        return Config(
            test_farm_api=api_config,
            grid=grid_config,
            logging=logging_config,
            execution=execution_config
        )

    @staticmethod
    def _positive_minutes(section: dict, key: str, default: float) -> float:
        value = section.get(key, default)
        if isinstance(value, bool) or not isinstance(value, (int, float)) or not value > 0:
            raise ValueError(f"config.json: Execution.{key} must be a positive number of minutes, got {value!r}")
        return float(value)

    # The backend accepts no more than this either (MAX_PARALLEL_TESTS_LIMIT in parallel-tests.js).
    MAX_PARALLEL_TESTS_LIMIT = 64

    @staticmethod
    def _parallel_tests(section: dict, key: str, default: int) -> int:
        value = section.get(key, default)
        if isinstance(value, bool) or not isinstance(value, int) or not 1 <= value <= Config.MAX_PARALLEL_TESTS_LIMIT:
            raise ValueError(f"config.json: Execution.{key} must be a whole number from 1 to {Config.MAX_PARALLEL_TESTS_LIMIT}, got {value!r}")
        return value
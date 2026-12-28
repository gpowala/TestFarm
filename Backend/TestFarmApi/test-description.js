// What a test.testfarm file must contain to be executable.
//
// The executor is the one that runs the description, so its rules are the truth
// (Agents/Executor/test_farm_tests.py, TestCase.from_file) - keep the two in step. Checking the same rules
// when a run is scheduled turns a description nobody can run into an 'error' result with a reason straight
// away, instead of a job an agent has to pick up first.

function isNonEmptyString(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

function isStringList(value) {
  return Array.isArray(value) && value.every(item => typeof item === 'string');
}

// Returns a list of human readable problems; empty when the description is executable.
function describeTestDescriptionProblems(testConfig) {
  if (testConfig === null || typeof testConfig !== 'object' || Array.isArray(testConfig)) {
    return ['the file does not contain a JSON object'];
  }

  const problems = [];

  for (const field of ['name', 'command', 'output']) {
    if (!isNonEmptyString(testConfig[field])) {
      problems.push(`"${field}" is missing or empty`);
    }
  }

  for (const field of ['pre_steps', 'post_steps']) {
    if (testConfig[field] !== undefined && testConfig[field] !== null && !isStringList(testConfig[field])) {
      problems.push(`"${field}" must be a list of commands`);
    }
  }

  if (testConfig.diffs !== undefined && testConfig.diffs !== null) {
    if (!Array.isArray(testConfig.diffs)) {
      problems.push('"diffs" must be a list');
    } else {
      testConfig.diffs.forEach((diff, index) => {
        if (diff === null || typeof diff !== 'object' || !isNonEmptyString(diff.gold) || !isNonEmptyString(diff.new)) {
          problems.push(`diff ${index + 1} needs "gold" and "new"`);
        }
      });
    }
  }

  // Minutes the test command may run before the executor stops it; optional.
  if (testConfig.timeout !== undefined && testConfig.timeout !== null) {
    if (typeof testConfig.timeout !== 'number' || !Number.isFinite(testConfig.timeout) || testConfig.timeout <= 0) {
      problems.push('"timeout" must be a positive number of minutes');
    }
  }

  return problems;
}

module.exports = {
  describeTestDescriptionProblems
};

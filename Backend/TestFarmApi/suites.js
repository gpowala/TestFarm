// Suites defined in the web: finding them, and applying their rules to the tests of a branch.
//
// The rules themselves - what they are and how they combine - live in suite-rules.js. This module adds what
// needs the database: which suite a name stands for, and the tags the rules select by.

const { Suite } = require('./database');
const { withTestIds } = require('./repository-catalog');
const { withTags } = require('./tests-tags');
const { resolveSuite } = require('./suite-rules');

const SUITE_KIND_TESTS = 'tests';
const SUITE_KIND_BENCHMARKS = 'benchmarks';

const MAX_SUITE_NAME_LENGTH = 100;
const MAX_SUITE_DESCRIPTION_LENGTH = 1000;

// Raised for input the caller can fix; routers translate it to HTTP 400.
class SuiteError extends Error {}

function normalizeSuiteKind(value) {
  const kind = value === undefined || value === null || value === '' ? SUITE_KIND_TESTS : String(value).trim().toLowerCase();

  if (kind === SUITE_KIND_BENCHMARKS) {
    // The table and the API carry the kind from the start, so benchmark suites need no second design;
    // benchmarks themselves are not ready for them (they are still identified by their suite name).
    throw new SuiteError('Benchmark suites can not be defined in the web yet.');
  }
  if (kind !== SUITE_KIND_TESTS) {
    throw new SuiteError(`"${value}" is not a kind of suite. Use "${SUITE_KIND_TESTS}".`);
  }

  return kind;
}

function normalizeSuiteName(value) {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new SuiteError('A suite needs a name.');
  }

  const name = value.trim();

  if (name.length > MAX_SUITE_NAME_LENGTH) {
    throw new SuiteError(`The name of a suite can be at most ${MAX_SUITE_NAME_LENGTH} characters long.`);
  }
  if (/[\u0000-\u001f]/.test(name)) {
    throw new SuiteError('The name of a suite must be a single line of text.');
  }

  return name;
}

function normalizeSuiteDescription(value) {
  if (value === undefined || value === null) {
    return null;
  }
  if (typeof value !== 'string') {
    throw new SuiteError('The description of a suite must be text.');
  }

  const description = value.trim();
  if (description.length > MAX_SUITE_DESCRIPTION_LENGTH) {
    throw new SuiteError(`The description of a suite can be at most ${MAX_SUITE_DESCRIPTION_LENGTH} characters long.`);
  }

  return description === '' ? null : description;
}

// The suite a name stands for in a repository, or null when no suite of that name is defined in the web
// (it may still be a suite of tests.testfarm).
async function findSuite(repositoryName, kind, name) {
  if (typeof name !== 'string' || name.trim() === '') {
    return null;
  }
  return Suite.findOne({ where: { RepositoryName: repositoryName, Kind: kind, Name: name.trim(), IsDeleted: false } });
}

// Applies rules to the tests found on a branch ([{ path, ... }], as repository-catalog lists them). The
// tests get their tags from the database first - tags are what TAG+ and TAG- select by - and come back in
// the result with `testId` and `tags` added. See resolveSuite for the shape of the result.
async function resolveRulesOnTests(rules, repositoryName, tests) {
  const tagged = await withTags(await withTestIds(repositoryName, tests));
  return resolveSuite(rules, tagged);
}

// How a suite is sent to a caller.
function describeSuite(suite) {
  return {
    Id: suite.Id,
    RepositoryName: suite.RepositoryName,
    Kind: suite.Kind,
    Name: suite.Name,
    Description: suite.Description,
    Rules: suite.Rules,
    CreatedBy: suite.CreatedBy,
    CreationTimestamp: suite.CreationTimestamp,
    UpdatedBy: suite.UpdatedBy,
    UpdateTimestamp: suite.UpdateTimestamp
  };
}

module.exports = {
  SUITE_KIND_TESTS,
  SUITE_KIND_BENCHMARKS,
  SuiteError,
  normalizeSuiteKind,
  normalizeSuiteName,
  normalizeSuiteDescription,
  findSuite,
  resolveRulesOnTests,
  describeSuite
};

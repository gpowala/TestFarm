// Suites defined in the web: finding them, and applying their rules to the tests of a branch.
//
// The rules themselves - what they are and how they combine - live in suite-rules.js. This module adds what
// needs the database: which suite a name stands for, and the tags the rules select by.

const { Suite } = require('./database');
const { withTestIds } = require('./repository-catalog');
const { withTags } = require('./tests-tags');
const { RULE_TAG_INCLUDE, RULE_TAG_EXCLUDE, describeRule, resolveSuite } = require('./suite-rules');
const { TOPOLOGY_SINGLE, TOPOLOGY_CLIENT_SERVER, PreparationError, normalizeTopology } = require('./run-preparations');

const SUITE_KIND_TESTS = 'tests';
const SUITE_KIND_BENCHMARKS = 'benchmarks';

const MAX_SUITE_NAME_LENGTH = 100;
const MAX_SUITE_DESCRIPTION_LENGTH = 1000;

// Raised for input the caller can fix; routers translate it to HTTP 400.
class SuiteError extends Error {}

// The kind of a suite: 'tests' (the default) or 'benchmarks'. The two are never mixed in one suite, and
// each kind has its own names: a tests suite and a benchmarks suite of one repository can share a name.
function normalizeSuiteKind(value) {
  const kind = value === undefined || value === null || value === '' ? SUITE_KIND_TESTS : String(value).trim().toLowerCase();

  if (kind !== SUITE_KIND_TESTS && kind !== SUITE_KIND_BENCHMARKS) {
    throw new SuiteError(`"${value}" is not a kind of suite. Use "${SUITE_KIND_TESTS}" or "${SUITE_KIND_BENCHMARKS}".`);
  }

  return kind;
}

// Refuses rules a suite of the given kind can not have. Benchmarks carry no tags, so a rule that selects
// by tag would silently select nothing - or take nothing out.
function requireRulesFitKind(kind, rules) {
  if (kind !== SUITE_KIND_BENCHMARKS) {
    return;
  }

  const byTag = rules.find(rule => rule.type === RULE_TAG_INCLUDE || rule.type === RULE_TAG_EXCLUDE);
  if (byTag) {
    throw new SuiteError(`A benchmarks suite can not select by tag (${describeRule(byTag)}): benchmarks carry no tags. Use ALL, PATH+ and PATH-.`);
  }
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

// Applies rules to the benchmarks found on a branch ([{ path, ... }], as repository-catalog lists them).
// Benchmarks carry no tags, so only ALL and the path rules can select among them. The result has the shape
// resolveSuite gives, with each benchmark under `test`.
function resolveRulesOnBenchmarks(rules, benchmarks) {
  return resolveSuite(rules, benchmarks.map(benchmark => ({ ...benchmark, tags: [] })));
}

// Whether hosts may execute several tests of the suite at once (see parallel-tests.js), as sent with a
// request: true or false, and false when nothing is sent. A benchmarks suite can not be: a benchmark
// measures the machine it has to itself.
function normalizeSuiteParallel(kind, value) {
  if (value === undefined || value === null) {
    return false;
  }
  if (typeof value !== 'boolean') {
    throw new SuiteError('Parallel must be true or false.');
  }
  if (value && kind === SUITE_KIND_BENCHMARKS) {
    throw new SuiteError('A benchmarks suite can not run in parallel: a benchmark measures the host it has to itself.');
  }
  return value;
}

// Whether the tests of the suite need servers installed on another grid (see run-preparations.js), as sent
// with a request: 'single' or 'client-server', and 'single' when nothing is sent. Benchmarks have no such
// runs.
function normalizeSuiteTopology(kind, value) {
  let topology;
  try {
    topology = normalizeTopology(value);
  } catch (error) {
    if (error instanceof PreparationError) {
      throw new SuiteError(error.message);
    }
    throw error;
  }

  if (topology === TOPOLOGY_CLIENT_SERVER && kind === SUITE_KIND_BENCHMARKS) {
    throw new SuiteError('A benchmarks suite can not be client-server: benchmarks run on one grid.');
  }
  return topology;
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
    Parallel: Boolean(suite.Parallel),
    Topology: suite.Topology || TOPOLOGY_SINGLE,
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
  requireRulesFitKind,
  normalizeSuiteName,
  normalizeSuiteDescription,
  normalizeSuiteParallel,
  normalizeSuiteTopology,
  findSuite,
  resolveRulesOnTests,
  resolveRulesOnBenchmarks,
  describeSuite
};

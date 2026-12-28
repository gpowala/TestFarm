// What scheduling a tests run consists of, shared by everything that schedules one: a single run
// (/schedule-tests-run), a rerun (/rerun-tests) and the runs of a group (/schedule-group-run).
//
// The steps are separate on purpose. A caller first finds out WHAT would run - from a clone of the branch -
// and may refuse the request at that point with nothing created; only then does it create the run.

const fs = require('fs');

const { Artifact, MicroJobsQueue, TestRun, TestResult } = require('./database');
const { rankOfRunPriority } = require('./run-priority');
const { DEFAULT_BRANCH } = require('./tests-repository');
const { findOrCreateTest } = require('./tests-identity');
const { RUN_KIND_SUITE, RUN_KIND_TEMP } = require('./tests-list');
const { describeTestDescriptionProblems } = require('./test-description');
const { readTests } = require('./repository-catalog');
const { resolveRulesOnTests } = require('./suites');
const { TOPOLOGY_CLIENT_SERVER, JOB_STATUS_WAITING, createPreparations } = require('./run-preparations');

// Raised for a request the caller can fix; routers translate it to HTTP 400. `details` is sent along
// (for example `invalidTests`).
class ScheduleError extends Error {
  constructor(message, details) {
    super(message);
    this.details = details || {};
  }
}

// Reads test.testfarm of the test at `testPath` of the clone. Throws with a message meant for whoever
// scheduled the run when the test can not be registered at all.
function readTestDescription(localRepositoryDir, testPath) {
  const testDir = `${localRepositoryDir}/${testPath}`;

  // The clone only has *.testfarm files, so a directory is there only when a description is in or below it.
  if (!fs.existsSync(testDir) || !fs.statSync(testDir).isDirectory()) {
    throw Error(`Test path does not exist: ${testPath}`);
  }

  const testConfigPath = `${testDir}/test.testfarm`;
  if (!fs.existsSync(testConfigPath)) {
    throw Error(`test.testfarm not found in ${testPath}`);
  }

  let testConfig;
  try {
    testConfig = JSON.parse(fs.readFileSync(testConfigPath, 'utf8'));
  } catch (error) {
    throw Error(`test.testfarm of ${testPath} is not valid JSON (${error.message})`);
  }

  // Without a name the test can not even be identified, so it can only be reported to the caller.
  if (testConfig === null || typeof testConfig !== 'object' || typeof testConfig.name !== 'string' || !testConfig.name.trim()) {
    throw Error('test.testfarm has no "name"');
  }

  return testConfig;
}

// The ids of the artifacts (builds) a run installs before its tests, as sent with a request: nothing, or a
// list of ids. Returns them as numbers, each once.
function normalizeArtifactIds(artifacts) {
  if (artifacts === undefined || artifacts === null) {
    return [];
  }
  if (!Array.isArray(artifacts)) {
    throw new ScheduleError('Artifacts must be a list of artifact ids.');
  }

  const ids = [...new Set(artifacts.map(Number))];
  if (ids.some(id => !Number.isInteger(id) || id <= 0)) {
    throw new ScheduleError('Artifacts must be a list of artifact ids.');
  }
  return ids;
}

// A host that is told to install an artifact that does not exist aborts every test of the run, so such a
// run is refused instead.
async function requireArtifactsExist(artifactIds) {
  if (artifactIds.length === 0) {
    return;
  }

  const knownIds = new Set((await Artifact.findAll({ where: { Id: artifactIds } })).map(artifact => Number(artifact.Id)));
  const unknownIds = artifactIds.filter(id => !knownIds.has(id));

  if (unknownIds.length > 0) {
    throw new ScheduleError(
      `${unknownIds.length === 1 ? 'Artifact' : 'Artifacts'} ${unknownIds.join(', ')} ${unknownIds.length === 1 ? 'does' : 'do'} not exist; no run was created.`);
  }
}

// What is wrong with the tests of an ad-hoc list on the cloned branch: [{ path, error }], empty when every
// test can be run. Such a list is all or nothing - somebody picked exactly these tests.
function findInvalidTests(localRepositoryDir, testsPaths) {
  const invalidTests = [];

  for (const testPath of testsPaths) {
    try {
      const problems = describeTestDescriptionProblems(readTestDescription(localRepositoryDir, testPath));
      if (problems.length > 0) {
        invalidTests.push({ path: testPath, error: `test.testfarm is invalid: ${problems.join('; ')}` });
      }
    } catch (error) {
      invalidTests.push({ path: testPath, error: error.message });
    }
  }

  return invalidTests;
}

// The paths of the tests a suite defined in the web selects on the cloned branch. The rules select among
// the tests that exist on THIS branch, so the suite follows the branch: a test added under one of its
// paths on a feature branch runs with the suite there, and only there.
async function selectTestsOfSuite(suite, localRepositoryDir) {
  const { matched } = await resolveRulesOnTests(suite.Rules, suite.RepositoryName, readTests(localRepositoryDir));
  return matched.map(entry => entry.test.path);
}

// The paths a suite of tests.testfarm lists on the cloned branch; empty when the file has no such suite.
function readTestsOfFileSuite(localRepositoryDir, suiteName) {
  const testsConfigPath = `${localRepositoryDir}/tests.testfarm`;
  if (!fs.existsSync(testsConfigPath)) {
    throw Error(`${testsConfigPath} file not found in repository`);
  }

  const testsConfig = JSON.parse(fs.readFileSync(testsConfigPath, 'utf8'));
  const requestedSuiteConfig = testsConfig.suites.find(suite => suite.name === suiteName);
  return requestedSuiteConfig ? requestedSuiteConfig.tests : [];
}

// Whether a suite of tests.testfarm lets hosts execute several of its tests at once: "parallel": true on
// the suite. False for a suite that does not say so, and for a name the file does not have.
function isFileSuiteParallel(localRepositoryDir, suiteName) {
  try {
    const testsConfig = JSON.parse(fs.readFileSync(`${localRepositoryDir}/tests.testfarm`, 'utf8'));
    const suite = (testsConfig.suites || []).find(candidate => candidate.name === suiteName);
    return Boolean(suite && suite.parallel === true);
  } catch (error) {
    return false;
  }
}

// Whether a suite of tests.testfarm is a client-server suite: "topology": "client-server" on the suite.
function isFileSuiteClientServer(localRepositoryDir, suiteName) {
  try {
    const testsConfig = JSON.parse(fs.readFileSync(`${localRepositoryDir}/tests.testfarm`, 'utf8'));
    const suite = (testsConfig.suites || []).find(candidate => candidate.name === suiteName);
    return Boolean(suite && String(suite.topology || '').toLowerCase() === TOPOLOGY_CLIENT_SERVER);
  } catch (error) {
    return false;
  }
}

// Creates a run of the given tests and queues a job per test.
//
//   run                 the columns of the run: RepositoryName, SuiteName, SuiteId, Kind, Branch, Revision,
//                       GridName, Name, TeamsNotificationUrl, Artifacts, Parallel, GroupRunId, SourceTestsRunId
//                       - and, for a client-server run, Topology, ServerGridName and ServerArtifacts;
//   testsPaths          the tests to register, as paths of the repository;
//   localRepositoryDir  the clone of the run's commit their descriptions are read from;
//   preparationPlan     for a client-server run: who takes part (see planPreparations). The jobs of the
//                       tests then wait outside the queue until every host has installed its builds.
//
// A description no executor can run becomes a visible 'error' result with the reason, not a job: silently
// leaving the test out would let the run pass without it. A test that can not be registered at all is only
// reported. Both are returned in `failedRegistrations`.
//
// When not a single test could be queued nothing would ever complete the run, so it is removed again and
// `testsRun` comes back null.
async function createTestsRun(run, testsPaths, localRepositoryDir, preparationPlan = null) {
  const jobStatus = preparationPlan ? JOB_STATUS_WAITING : 'queued';

  const testsRun = await TestRun.create({
    ...run,
    OverallCreationTimestamp: new Date(),
    OverallStatus: 'queued'
  });

  let queuedCount = 0;
  const failedRegistrations = [];

  await Promise.all(testsPaths.map(async (testPath) => {
    try {
      const testConfig = readTestDescription(localRepositoryDir, testPath);

      // One test per path of the repository, whatever suite it is scheduled with (see tests-identity.js).
      // Its name, owner and type follow test.testfarm of the default branch only.
      const test = await findOrCreateTest(run.RepositoryName, testPath, testConfig, { refreshDescription: run.Branch === DEFAULT_BRANCH });

      const problems = describeTestDescriptionProblems(testConfig);
      if (problems.length > 0) {
        const reason = `test.testfarm is invalid: ${problems.join('; ')}`;
        await TestResult.create({ TestRunId: testsRun.Id, TestId: test.Id, Status: 'error', StatusReason: reason, ExecutionStartTimestamp: null, ExecutionEndTimestamp: new Date(), ExecutionOutput: null });
        failedRegistrations.push({ path: testPath, error: reason });
        return;
      }

      const result = await TestResult.create({ TestRunId: testsRun.Id, TestId: test.Id, Status: 'queued', ExecutionStartTimestamp: null, ExecutionEndTimestamp: null, ExecutionOutput: null });

      await MicroJobsQueue.create({ Type: 'test', Status: jobStatus, GridName: run.GridName, RunId: testsRun.Id, ResultId: result.Id, Priority: rankOfRunPriority(testsRun.Priority) });
      queuedCount++;
    } catch (error) {
      console.error(`Failed to register test: ${error}`);
      failedRegistrations.push({ path: testPath, error: error.message });
    }
  }));

  if (queuedCount === 0) {
    // Results created for invalid descriptions go first: they reference the run.
    await TestResult.destroy({ where: { TestRunId: testsRun.Id } });
    await testsRun.destroy();
    return { testsRun: null, queuedCount, failedRegistrations };
  }

  if (preparationPlan) {
    await createPreparations(testsRun, preparationPlan);
  }

  return { testsRun, queuedCount, failedRegistrations };
}

module.exports = {
  RUN_KIND_SUITE,
  RUN_KIND_TEMP,
  ScheduleError,
  readTestDescription,
  normalizeArtifactIds,
  requireArtifactsExist,
  findInvalidTests,
  selectTestsOfSuite,
  readTestsOfFileSuite,
  isFileSuiteParallel,
  isFileSuiteClientServer,
  createTestsRun
};

const { execSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const { Sequelize } = require('sequelize'); // Add Sequelize import

const express = require('express');
const router = express.Router();

const { appSettings } = require('./appsettings');
const { Artifact, MicroJobsQueue, Benchmark, BenchmarksRun, BenchmarkResult, Test, TestRun, TestResult, TestResultDiff, TestResultsTempDirArchive, Repository, sequelize } = require('./database');
const { sendTestRunCompletionMessageToTeams } = require('./notifications');
const { DEFAULT_BRANCH, BranchError, normalizeBranchName, redactRepositorySecrets, newCloneDir, removeDir, cloneBranchSparse } = require('./tests-repository');
const { findOrCreateTest, findOrCreateChildTest } = require('./tests-identity');
const { RUN_KIND_SUITE, RUN_KIND_TEMP, MAX_TESTS_IN_LIST, TestsListError, normalizeTestsList } = require('./tests-list');
const { completeTestResult, PENDING_TEST_STATUSES } = require('./tests-completion');
const { refreshGroupRunStatus } = require('./group-runs');
const { SUITE_KIND_TESTS, SUITE_KIND_BENCHMARKS, findSuite } = require('./suites');
const { listBranches } = require('./repository-catalog');
const { selectBenchmarksOfSuite, readBenchmarksOfFileSuite, createBenchmarksRun } = require('./benchmarks-scheduling');
const { completeBenchmarkResult } = require('./benchmarks-completion');
const { rankOfRunPriority } = require('./run-priority');
const { FAILURE_STATUSES, hashOfText, refreshFailureHash } = require('./failure-hash');
const { reserveNextJob } = require('./parallel-tests');
const {
  ScheduleError, normalizeArtifactIds, requireArtifactsExist, findInvalidTests, selectTestsOfSuite, readTestsOfFileSuite, isFileSuiteParallel,
  isFileSuiteClientServer, createTestsRun
} = require('./tests-scheduling');
const {
  TOPOLOGY_SINGLE, TOPOLOGY_CLIENT_SERVER, JOB_STATUS_WAITING, PreparationError, isClientServer, planPreparations, createPreparations, sidesOfRun,
  startPreparation, completePreparation, preparationState
} = require('./run-preparations');

requireRepositoryExists = (repository) => {
  if (repository == null)
    throw Error('Repository does not exist');
}

// Schedules a benchmarks run of a suite. SuiteName is looked up among the benchmarks suites defined in the
// web (Suites) first: its rules are applied to the benchmarks of the repository. A name that is not defined
// there is a suite of benchmarks.testfarm, as before.
//
// Benchmarks have no branch of their own in TestFarm: the run uses the default branch of the repository,
// which is what the executors check out for a benchmark.
router.post('/schedule-benchmarks-run', async (req, res) => {
  console.log('Scheduling benchmarks run:', req.body);

  // TODO: Rename TestRunName to BenchmarksRunName
  const { RepositoryName, SuiteName, Artifacts, TeamsNotificationUrl } = req.body;

  // Refused before anything is cloned, as for a tests run: a run without a name can not be stored, jobs
  // without a grid are taken by no host, and a host can not install an artifact that does not exist.
  const TestRunName = typeof req.body.TestRunName === 'string' ? req.body.TestRunName.trim() : '';
  const GridName = typeof req.body.GridName === 'string' ? req.body.GridName.trim() : '';

  if (TestRunName === '') {
    return res.status(400).json({ error: 'TestRunName is required: the name the run is listed under.' });
  }

  if (GridName === '') {
    return res.status(400).json({ error: 'GridName is required: the grid whose hosts execute the run.' });
  }

  if (typeof SuiteName !== 'string' || SuiteName.trim() === '') {
    return res.status(400).json({ error: 'Nothing to run: send SuiteName (a benchmarks suite).' });
  }

  let artifactIds;
  try {
    artifactIds = normalizeArtifactIds(Artifacts);
  } catch (error) {
    return res.status(400).json({ error: error.message });
  }

  let repository = null;
  let localRepositoryDir = null;

  try {
    repository = await Repository.findOne({ where: { Name: RepositoryName } });
    requireRepositoryExists(repository);

    await requireArtifactsExist(artifactIds);

    const branch = (await listBranches(repository)).defaultBranch || DEFAULT_BRANCH;

    // A clone of its own per request: two runs scheduled at the same moment must not share a folder.
    localRepositoryDir = newCloneDir('schedule-benchmarks', repository);
    cloneBranchSparse(repository, branch, localRepositoryDir);

    const suite = await findSuite(RepositoryName, SUITE_KIND_BENCHMARKS, SuiteName);

    let requestedBenchmarksPaths;
    if (suite) {
      requestedBenchmarksPaths = selectBenchmarksOfSuite(suite, localRepositoryDir);

      if (requestedBenchmarksPaths.length === 0) {
        return res.status(400).json({ error: `Suite "${suite.Name}" selects no benchmark on branch ${branch}; no run was created.` });
      }
    } else {
      requestedBenchmarksPaths = readBenchmarksOfFileSuite(localRepositoryDir, SuiteName);
    }

    // Shared with the runs of a group (see benchmarks-scheduling.js): creates the run and a job per
    // benchmark, and takes the run back when nothing could be queued.
    const { benchmarksRun, failedRegistrations } = await createBenchmarksRun({
      RepositoryName: RepositoryName,
      SuiteName: suite ? suite.Name : SuiteName,
      SuiteId: suite ? suite.Id : null,
      GridName: GridName,
      Name: TestRunName,
      TeamsNotificationUrl: TeamsNotificationUrl,
      Artifacts: artifactIds.length > 0 ? artifactIds : null
    }, requestedBenchmarksPaths, localRepositoryDir);

    if (!benchmarksRun) {
      return res.status(500).json({ error: 'Failed to queue any benchmarks for the scheduled run', failedRegistrations });
    }

    res.status(201).json({ ...benchmarksRun.toJSON(), failedRegistrations });
  } catch (error) {
    if (error instanceof BranchError || error instanceof ScheduleError) {
      return res.status(400).json({ error: error.message });
    }
    // A failed git command carries the clone URL (with the repository token) in its message.
    res.status(500).json({ error: `Internal Server Error: ${redactRepositorySecrets(error, repository)}` });
  } finally {
    removeDir(localRepositoryDir);
  }
});

// Schedules a tests run. What to run is given in one of two ways:
//   SuiteName  a suite of the repository. A suite defined in the web (Suites) is looked up first: its
//              rules are applied to the tests of the requested branch. A name that is not defined there
//              is a suite of tests.testfarm on that branch, as before.
//   Tests      an ad-hoc list of test paths - a "TEMP" run, which has no suite.
//
// Besides that a run needs TestRunName (what it is listed under) and GridName (whose hosts execute it).
// Branch (default: main), Artifacts (ids of the builds to install first) and TeamsNotificationUrl are
// optional.
//
// A client-server suite (see run-preparations.js) needs a second grid: ServerGridName, with ServerArtifacts
// (ids of the builds to install on its hosts). GridName and Artifacts are then the clients'.
router.post('/schedule-tests-run', async (req, res) => {
  console.log('Scheduling tests run:', req.body);

  const { RepositoryName, SuiteName, Artifacts, TeamsNotificationUrl } = req.body;

  // Refused here, before anything is cloned. Without a name the run can not be stored; jobs without a grid
  // are taken by no host, so the run would stay queued for ever; and a host that is told to install an
  // artifact that does not exist aborts every test of the run.
  const TestRunName = typeof req.body.TestRunName === 'string' ? req.body.TestRunName.trim() : '';
  const GridName = typeof req.body.GridName === 'string' ? req.body.GridName.trim() : '';

  if (TestRunName === '') {
    return res.status(400).json({ error: 'TestRunName is required: the name the run is listed under.' });
  }

  if (GridName === '') {
    return res.status(400).json({ error: 'GridName is required: the grid whose hosts execute the run.' });
  }

  const hasSuite = typeof SuiteName === 'string' && SuiteName.trim() !== '';
  const hasTests = req.body.Tests !== undefined && req.body.Tests !== null;

  if (hasSuite && hasTests) {
    return res.status(400).json({ error: 'Send either SuiteName or Tests, not both.' });
  }

  if (!hasSuite && !hasTests) {
    return res.status(400).json({ error: 'Nothing to run: send SuiteName (a suite of tests.testfarm) or Tests (a list of test paths).' });
  }

  // Branch is optional: callers that do not send it keep getting the default branch.
  let branch;
  let artifactIds;
  let adHocTestsPaths = null;
  try {
    artifactIds = normalizeArtifactIds(Artifacts);
    branch = normalizeBranchName(req.body.Branch);

    if (hasTests) {
      adHocTestsPaths = normalizeTestsList(req.body.Tests);
    }
  } catch (error) {
    if (error instanceof BranchError || error instanceof TestsListError || error instanceof ScheduleError) {
      return res.status(400).json({ error: error.message });
    }
    return res.status(500).json({ error: `Internal Server Error: ${error.message}` });
  }

  const isTempRun = adHocTestsPaths !== null;

  let repository = null;
  let localRepositoryDir = null;

  try {
    repository = await Repository.findOne({ where: { Name: RepositoryName } });
    requireRepositoryExists(repository);

    await requireArtifactsExist(artifactIds);

    // The suite definition and the tests are read from the requested branch, and the commit that branch
    // points at right now is stored with the run so that every executor runs exactly these sources.
    localRepositoryDir = newCloneDir('schedule', repository);
    const revision = cloneBranchSparse(repository, branch, localRepositoryDir);

    let requestedTestsPaths;

    const suite = isTempRun ? null : await findSuite(RepositoryName, SUITE_KIND_TESTS, SuiteName);

    if (isTempRun) {
      requestedTestsPaths = adHocTestsPaths;

      // Somebody picked exactly these tests, so the list is all or nothing: a run that quietly leaves one
      // out, or carries it as an error from the start, is not the run that was asked for. A suite is
      // different - it belongs to the repository, and one broken entry must not block the rest.
      const invalidTests = findInvalidTests(localRepositoryDir, requestedTestsPaths);

      if (invalidTests.length > 0) {
        return res.status(400).json({
          error: `${invalidTests.length} of ${requestedTestsPaths.length} tests can not be run on branch ${branch}; no run was created.`,
          invalidTests
        });
      }
    } else if (suite) {
      requestedTestsPaths = await selectTestsOfSuite(suite, localRepositoryDir);

      if (requestedTestsPaths.length === 0) {
        return res.status(400).json({ error: `Suite "${suite.Name}" selects no test on branch ${branch}; no run was created.` });
      }
    } else {
      requestedTestsPaths = readTestsOfFileSuite(localRepositoryDir, SuiteName);
    }

    // Whether hosts may execute several tests of the run at once is the suite's to say (see
    // parallel-tests.js). An ad-hoc list has no suite and nobody who vouched for its tests sharing a host.
    const parallel = isTempRun ? false : (suite ? Boolean(suite.Parallel) : isFileSuiteParallel(localRepositoryDir, SuiteName));

    // So is whether the tests need servers on another grid (see run-preparations.js). Who takes part is
    // settled now, and a run that could never start - no server grid, no hosts, an agent that does not
    // know what a preparation is - is refused before anything is created.
    const clientServer = !isTempRun && (suite ? isClientServer(suite) : isFileSuiteClientServer(localRepositoryDir, SuiteName));
    let preparationPlan = null;
    let serverArtifactIds = [];

    if (clientServer) {
      serverArtifactIds = normalizeArtifactIds(req.body.ServerArtifacts);
      await requireArtifactsExist(serverArtifactIds);
      preparationPlan = await planPreparations(GridName, req.body.ServerGridName);
    } else if (typeof req.body.ServerGridName === 'string' && req.body.ServerGridName.trim() !== '') {
      return res.status(400).json({ error: `ServerGridName was sent, but ${isTempRun ? 'an ad-hoc list of tests' : `suite "${suite ? suite.Name : SuiteName}"`} is not client-server; no run was created.` });
    }

    const { testsRun, failedRegistrations } = await createTestsRun({
      RepositoryName: RepositoryName,
      SuiteName: isTempRun ? null : (suite ? suite.Name : SuiteName),
      SuiteId: suite ? suite.Id : null,
      Kind: isTempRun ? RUN_KIND_TEMP : RUN_KIND_SUITE,
      Branch: branch,
      Revision: revision,
      GridName: GridName,
      Name: TestRunName,
      TeamsNotificationUrl: TeamsNotificationUrl,
      Artifacts: artifactIds.length > 0 ? artifactIds : null,
      Parallel: parallel,
      Topology: clientServer ? TOPOLOGY_CLIENT_SERVER : TOPOLOGY_SINGLE,
      ServerGridName: clientServer ? String(req.body.ServerGridName).trim() : null,
      ServerArtifacts: clientServer ? serverArtifactIds : null
    }, requestedTestsPaths, localRepositoryDir, preparationPlan);

    if (!testsRun) {
      return res.status(500).json({ error: 'Failed to queue any tests for the scheduled run', failedRegistrations });
    }

    res.status(201).json({ ...testsRun.toJSON(), failedRegistrations });
  } catch (error) {
    if (error instanceof BranchError || error instanceof ScheduleError || error instanceof PreparationError) {
      return res.status(400).json({ error: error.message, ...(error.details || {}) });
    }
    // A failed git command carries the clone URL (with the repository token) in its message.
    res.status(500).json({ error: `Internal Server Error: ${redactRepositorySecrets(error, repository)}` });
  } finally {
    removeDir(localRepositoryDir);
  }
});

// The test a result stands for when it is run again: a child test (a unit test or Playwright case) can not
// be executed on its own - its runner is the parent, so picking a child means running the parent.
const findRunnableTest = async (test) => {
  let current = test;
  for (let depth = 0; current && current.ParentTestId && depth < 10; depth++) {
    current = await Test.findByPk(current.ParentTestId);
  }
  return current;
};

// Runs tests of an existing run again, as a new TEMP run linked to it (SourceTestsRunId). The results of
// the source run are not touched.
//
//   TestResultIds  results picked on the results page of ONE run;
//   Revision       'same' (default) - the commit the source run was pinned to, so a test that passes now was
//                  flaky rather than fixed; 'latest' - the current head of the branch;
//   Branch         optional - another branch of the tests repository than the source run's. The run then
//                  uses the head of that branch: the commit of the source run is a commit of its branch;
//   Artifacts      optional - the ids of the builds to install instead of the source run's (an empty list:
//                  none). Left out, the run installs what the source run installed;
//   TestRunName, GridName, TeamsNotificationUrl - optional; the name defaults to "<source> (rerun)" and
//                  the grid to the source run's. Notifications are not inherited: "Test Run PASSED" for
//                  two rerun tests is not what the channel of the full run expects.
//
// With nothing but the results a rerun answers "what happens if these tests run again": same sources, same
// builds. With another branch or other builds it answers "do these tests pass with the fix" - of the tests,
// or of the product - without scheduling the whole suite. The repository is always the source run's.
router.post('/rerun-tests', async (req, res) => {
  console.log('Rerunning tests:', req.body);

  const { TestResultIds, TestRunName, GridName, TeamsNotificationUrl } = req.body;
  const revisionWasGiven = !(req.body.Revision === undefined || req.body.Revision === null);
  let requestedRevision = revisionWasGiven ? req.body.Revision : 'same';

  if (requestedRevision !== 'same' && requestedRevision !== 'latest') {
    return res.status(400).json({ error: 'Revision must be "same" (the commit of the source run) or "latest" (the head of its branch).' });
  }

  // Both are checked before anything is read from the database or cloned.
  let requestedBranch = null;
  let requestedArtifactIds = null;
  try {
    if (!(req.body.Branch === undefined || req.body.Branch === null || String(req.body.Branch).trim() === '')) {
      requestedBranch = normalizeBranchName(req.body.Branch);
    }
    if (!(req.body.Artifacts === undefined || req.body.Artifacts === null)) {
      requestedArtifactIds = normalizeArtifactIds(req.body.Artifacts);
    }
  } catch (error) {
    if (error instanceof BranchError || error instanceof ScheduleError) {
      return res.status(400).json({ error: error.message });
    }
    return res.status(500).json({ error: `Internal Server Error: ${error.message}` });
  }

  if (!Array.isArray(TestResultIds) || TestResultIds.length === 0) {
    return res.status(400).json({ error: 'TestResultIds must list at least one test result.' });
  }

  const resultIds = [...new Set(TestResultIds.map(Number))];
  if (resultIds.some(id => !Number.isInteger(id) || id <= 0)) {
    return res.status(400).json({ error: 'TestResultIds must be ids of test results.' });
  }

  let repository = null;
  let localRepositoryDir = null;

  try {
    const selectedResults = await TestResult.findAll({ where: { Id: resultIds }, include: [{ model: Test, as: 'Test' }] });

    if (selectedResults.length !== resultIds.length) {
      return res.status(404).json({ error: 'Some of the selected test results do not exist any more.' });
    }

    const sourceRunIds = [...new Set(selectedResults.map(result => result.TestRunId))];
    if (sourceRunIds.length !== 1) {
      return res.status(400).json({ error: 'The selected test results belong to different runs; a rerun is of one run.' });
    }

    const sourceRun = await TestRun.findByPk(sourceRunIds[0]);
    if (!sourceRun) {
      return res.status(404).json({ error: 'The run of the selected test results does not exist any more.' });
    }

    repository = sourceRun.RepositoryName ? await Repository.findOne({ where: { Name: sourceRun.RepositoryName } }) : null;
    if (!repository) {
      return res.status(400).json({ error: `Repository "${sourceRun.RepositoryName || '(none)'}" of the source run is not registered in TestFarm, so its tests can not be run again.` });
    }

    // Each picked result becomes the test to run - its parent, for a child - once.
    const tests = [];
    const seenTestIds = new Set();
    for (const result of selectedResults) {
      const test = await findRunnableTest(result.Test);
      if (!test || !test.Path) {
        return res.status(400).json({ error: `Test "${result.Test ? result.Test.Name : result.TestId}" has no path in the repository and can not be run again.` });
      }
      if (!seenTestIds.has(test.Id)) {
        seenTestIds.add(test.Id);
        tests.push(test);
      }
    }

    if (tests.length > MAX_TESTS_IN_LIST) {
      return res.status(400).json({ error: `A run can list at most ${MAX_TESTS_IN_LIST} tests; ${tests.length} were selected.` });
    }

    // A test that has not finished in the source run has nothing to be rerun yet.
    const pendingTests = [];
    for (const test of tests) {
      const pending = await TestResult.count({ where: { TestRunId: sourceRun.Id, TestId: test.Id, Status: PENDING_TEST_STATUSES } });
      if (pending > 0) {
        pendingTests.push({ path: test.Path, name: test.Name });
      }
    }
    if (pendingTests.length > 0) {
      return res.status(400).json({
        error: `${pendingTests.length} of ${tests.length} selected tests have not finished in the source run yet; no run was created.`,
        pendingTests
      });
    }

    const sourceBranch = normalizeBranchName(sourceRun.Branch);
    const branch = requestedBranch || sourceBranch;
    const onAnotherBranch = branch !== sourceBranch;

    if (onAnotherBranch) {
      if (revisionWasGiven && requestedRevision === 'same') {
        return res.status(400).json({ error: `Revision "same" is the commit of the source run on branch ${sourceBranch}; a rerun on branch ${branch} uses the head of that branch. Send Revision "latest", or leave it out.` });
      }
      requestedRevision = 'latest';
    }

    // The builds to install: the ones asked for, or the source run's. A host that is told to install a
    // build that does not exist aborts every test of the run, so such a rerun is refused instead.
    const artifactIds = requestedArtifactIds !== null ? requestedArtifactIds : (sourceRun.Artifacts || []).map(Number);
    if (requestedArtifactIds !== null) {
      await requireArtifactsExist(artifactIds);
    }

    let revision = onAnotherBranch ? null : (sourceRun.Revision || null);

    // On the commit of the source run the tests are known to be there - they were scheduled from it - so
    // nothing has to be fetched. Anything else (a branch head was asked for, or the source run predates
    // pinned commits) is new ground and is verified like an ad-hoc list: all or nothing.
    if (requestedRevision === 'latest' || !revision) {
      localRepositoryDir = newCloneDir('rerun', repository);
      revision = cloneBranchSparse(repository, branch, localRepositoryDir);

      const invalidTests = findInvalidTests(localRepositoryDir, tests.map(test => test.Path));

      if (invalidTests.length > 0) {
        return res.status(400).json({
          error: `${invalidTests.length} of ${tests.length} tests can not be run on the head of branch ${branch}; no run was created.`,
          invalidTests
        });
      }
    }

    const gridName = typeof GridName === 'string' && GridName.trim() !== '' ? GridName : sourceRun.GridName;

    // Tests of a client-server run need their servers again: the rerun is prepared like the run was, on
    // the same server grid with the same server builds, by the hosts the two grids have now.
    const preparationPlan = isClientServer(sourceRun) ? await planPreparations(gridName, sourceRun.ServerGridName) : null;

    const name = typeof TestRunName === 'string' && TestRunName.trim() !== ''
      ? TestRunName.trim()
      : (/\(rerun\)$/.test(sourceRun.Name) ? sourceRun.Name : `${sourceRun.Name} (rerun)`);

    const testsRun = await TestRun.create({
      RepositoryName: sourceRun.RepositoryName,
      SuiteName: null,
      Kind: RUN_KIND_TEMP,
      SourceTestsRunId: sourceRun.Id,
      Branch: branch,
      Revision: revision,
      GridName: gridName,
      Name: name,
      TeamsNotificationUrl: typeof TeamsNotificationUrl === 'string' && TeamsNotificationUrl.trim() !== '' ? TeamsNotificationUrl : null,
      Artifacts: artifactIds.length > 0 ? artifactIds : null,
      // The tests are the source run's, so what its suite said about running them side by side still holds.
      Parallel: Boolean(sourceRun.Parallel),
      Topology: preparationPlan ? TOPOLOGY_CLIENT_SERVER : TOPOLOGY_SINGLE,
      ServerGridName: preparationPlan ? sourceRun.ServerGridName : null,
      ServerArtifacts: preparationPlan ? sourceRun.ServerArtifacts : null,
      OverallCreationTimestamp: new Date(),
      OverallStatus: 'queued'
    });

    for (const test of tests) {
      const result = await TestResult.create({ TestRunId: testsRun.Id, TestId: test.Id, Status: 'queued', ExecutionStartTimestamp: null, ExecutionEndTimestamp: null, ExecutionOutput: null });
      await MicroJobsQueue.create({ Type: 'test', Status: preparationPlan ? JOB_STATUS_WAITING : 'queued', GridName: gridName, RunId: testsRun.Id, ResultId: result.Id, Priority: rankOfRunPriority(testsRun.Priority) });
    }

    if (preparationPlan) {
      await createPreparations(testsRun, preparationPlan);
    }

    res.status(201).json({ ...testsRun.toJSON(), TestsCount: tests.length });
  } catch (error) {
    if (error instanceof BranchError || error instanceof ScheduleError || error instanceof PreparationError) {
      return res.status(400).json({ error: error.message });
    }
    console.error('Error rerunning tests:', error);
    // A failed git command carries the clone URL (with the repository token) in its message.
    res.status(500).json({ error: `Internal Server Error: ${redactRepositorySecrets(error, repository)}` });
  } finally {
    removeDir(localRepositoryDir);
  }
});

router.post('/add-child-test-to-run', async (req, res) => {
  console.log('Adding child test to run:', req.body);

  const { ParentTestResultId, Name } = req.body;

  try {
    // Validate that the parent TestResult exists and get related data
    const parentTestResult = await TestResult.findByPk(ParentTestResultId, {
      include: [
        { model: TestRun, as: 'TestRun' },
        { model: Test, as: 'Test' }
      ]
    });

    if (!parentTestResult) {
      return res.status(404).json({ error: 'Parent TestResult not found' });
    }

    const testsRun = parentTestResult.TestRun;
    const parentTest = parentTestResult.Test;

    // A child test is identified by its parent and its name (see tests-identity.js); everything else is
    // taken from the parent.
    const test = await findOrCreateChildTest(parentTest, Name);

    // Check if TestResult already exists for this TestRun and Test combination
    const existingTestResult = await TestResult.findOne({
      where: { TestRunId: testsRun.Id, TestId: test.Id }
    });

    if (existingTestResult) {
      return res.status(409).json({
        error: 'TestResult already exists for this Test in the specified TestRun',
        Test: test,
        TestResult: existingTestResult
      });
    }

    // Create the TestResult
    const testResult = await TestResult.create({
      TestRunId: testsRun.Id,
      TestId: test.Id,
      Status: 'queued',
      ExecutionStartTimestamp: null,
      ExecutionEndTimestamp: null,
      ExecutionOutput: null
    });

    res.status(201).json({
      Test: test,
      TestResult: testResult
    });
  } catch (error) {
    console.error('Error adding test to run:', error);
    res.status(500).json({ error: 'Internal Server Error', details: error.message });
  }
});

// The next job of a grid, taken out of the queue for the host that asks.
//
//   GridName  the grid;
//   Hostname  sent by executors that support lost-agent recovery; older ones leave it out and their jobs
//             are simply not recoverable, as before;
//   RunId     sent by a host that is executing tests of that run and has room for another one: it gets a
//             further test of the run, or nothing (see parallel-tests.js). A host that is doing nothing
//             leaves it out.
//
// The job comes back with RunParallel: whether the host may ask for further tests of its run.
router.get('/get-next-job', async (req, res) => {
  const { GridName, Hostname } = req.query;

  const asksAlongside = !(req.query.RunId === undefined || req.query.RunId === null || req.query.RunId === '');
  const alongsideRunId = asksAlongside ? Number(req.query.RunId) : null;

  if (asksAlongside && (!Number.isInteger(alongsideRunId) || alongsideRunId <= 0)) {
    return res.status(400).json({ error: 'RunId must be the id of the tests run the host is executing.' });
  }

  try {
    const { job, reason } = await reserveNextJob(GridName, Hostname, alongsideRunId);

    return job ? res.status(200).json(job) : res.status(404).json({ message: reason });

  } catch (error) {
    console.error('Error getting next job:', error);
    res.status(500).json({ error: 'Internal Server Error', details: error.message });
  }
});

// ---- client-server runs: what the hosts call (see run-preparations.js) --------------------------------------

// A host took the job of a preparation and asks what to install: its role, the ids of the builds of that
// role and the hosts of both sides. 404 when there is nothing to install any more.
router.get('/get-run-preparation', async (req, res) => {
  const preparationId = Number(req.query.Id);

  try {
    const preparation = Number.isInteger(preparationId) && preparationId > 0 ? await startPreparation(preparationId) : null;

    return preparation
      ? res.status(200).json(preparation)
      : res.status(404).json({ message: 'This preparation does not exist, or its run no longer needs it' });
  } catch (error) {
    console.error('Error starting a run preparation:', error);
    res.status(500).json({ error: 'Internal Server Error', details: error.message });
  }
});

// The host reports the end of its installation: Status 'ready' or 'failed', with Reason when it failed.
// Answers with the preparation as it stands - a host whose run was cancelled meanwhile learns it here.
router.post('/complete-run-preparation', async (req, res) => {
  const { Id, Status, Reason } = req.body || {};

  if (Status !== 'ready' && Status !== 'failed') {
    return res.status(400).json({ error: 'Status must be "ready" or "failed".' });
  }

  try {
    const preparation = Number.isInteger(Number(Id)) ? await completePreparation(Number(Id), Status, Reason) : null;

    return preparation
      ? res.status(200).json({ Id: preparation.Id, Role: preparation.Role, Status: preparation.Status, Released: preparation.Status !== 'ready' })
      : res.status(404).json({ message: 'This preparation does not exist' });
  } catch (error) {
    console.error('Error completing a run preparation:', error);
    res.status(500).json({ error: 'Internal Server Error', details: error.message });
  }
});

// What a server asks while it serves a run: Released says that the run has ended and the host is free.
router.get('/run-preparation-state', async (req, res) => {
  try {
    const state = Number.isInteger(Number(req.query.Id)) ? await preparationState(Number(req.query.Id)) : null;

    return state ? res.status(200).json(state) : res.status(404).json({ message: 'This preparation does not exist' });
  } catch (error) {
    console.error('Error reading the state of a run preparation:', error);
    res.status(500).json({ error: 'Internal Server Error', details: error.message });
  }
});

router.get('/get-scheduled-benchmark', async (req, res) => {
  const { BenchmarkResultId } = req.query;

  try {
    // Use a transaction with the highest isolation level to prevent race conditions
    const result = await sequelize.transaction({
      isolationLevel: Sequelize.Transaction.ISOLATION_LEVELS.SERIALIZABLE
    }, async (t) => {
      const queuedBenchmark = await BenchmarkResult.findByPk(BenchmarkResultId, {
        lock: t.LOCK.UPDATE, // Add row-level locking to prevent other transactions from changing this row
        transaction: t
      });

      // A benchmark of a cancelled run is not handed out: its job is gone, and nothing would end it.
      if (!queuedBenchmark || queuedBenchmark.Status === 'canceled') {
        return null;
      }

      // Update the status atomically within the transaction
      queuedBenchmark.Status = 'running';
      queuedBenchmark.ExecutionStartTimestamp = new Date();
      await queuedBenchmark.save({ transaction: t });

      const benchmarksRun = await BenchmarksRun.findOne({
        where: {
          Id: queuedBenchmark.BenchmarksRunId
        },
        transaction: t
      });

      if (!benchmarksRun) {
        return null;
      }

      benchmarksRun.OverallStatus = 'running';
      await benchmarksRun.save({ transaction: t });

      const job = await MicroJobsQueue.findOne({
        where: {
          Type: 'bench',
          ResultId: BenchmarkResultId
        },
        transaction: t
      });

      if (!job) {
        return null;
      }

      job.Status = 'running';
      await job.save({ transaction: t });

      // Retrieve the complete benchmark information with associations
      return BenchmarkResult.findByPk(BenchmarkResultId, {
        include: [
          {
            model: BenchmarksRun,
            as: 'BenchmarksRun'
          },
          {
            model: Benchmark,
            as: 'Benchmark'
          }
        ],
        transaction: t
      }).then(async (benchmarkResult) => {
        // Fetch the repository separately based on the RepositoryName
        if (benchmarkResult && benchmarkResult.BenchmarksRun && benchmarkResult.BenchmarksRun.RepositoryName) {
          const repository = await Repository.findOne({
            where: {
              Name: benchmarkResult.BenchmarksRun.RepositoryName
            },
            transaction: t
          });

          // Add repository info to the response
          if (repository) {
            const plainResult = benchmarkResult.get({ plain: true });
            plainResult.Repository = repository.get({ plain: true });
            return plainResult;
          }
        }
        return benchmarkResult;
      });
    });

    if (!result) {
      return res.status(404).json({ message: 'No queued benchmarks found for this grid' });
    }

    // The first benchmark of a run of a group run starting is what makes the group run 'running'.
    if (result.BenchmarksRun && result.BenchmarksRun.GroupRunId) {
      await refreshGroupRunStatus(result.BenchmarksRun.GroupRunId);
    }

    console.log(result);
    res.status(200).json(result);
  } catch (error) {
    console.error('Error getting next benchmark:', error);
    res.status(500).json({ error: 'Internal Server Error', details: error.message });
  }
});

router.get('/get-scheduled-test', async (req, res) => {
  const { TestResultId } = req.query;

  try {
    // Use a transaction with the highest isolation level to prevent race conditions
    const outcome = await sequelize.transaction({
      isolationLevel: Sequelize.Transaction.ISOLATION_LEVELS.SERIALIZABLE
    }, async (t) => {
      const queuedTest = await TestResult.findByPk(TestResultId, {
        lock: t.LOCK.UPDATE, // Add row-level locking to prevent other transactions from changing this row
        transaction: t
      });

      if (!queuedTest) {
        return { test: null };
      }

      const job = await MicroJobsQueue.findOne({
        where: {
          Type: 'test',
          ResultId: TestResultId
        },
        transaction: t
      });

      // Nothing is changed unless the test really is still waiting. Between "reserve the job" and this
      // call the run may have been cancelled (result 'canceled', job deleted): marking the result
      // 'running' here would leave it running forever in a cancelled run.
      if (queuedTest.Status !== 'queued' || !job) {
        if (job) {
          await job.destroy({ transaction: t });
        }
        return { test: null };
      }

      const testsRun = await TestRun.findOne({
        where: {
          Id: queuedTest.TestRunId
        },
        transaction: t
      });

      if (!testsRun) {
        return { test: null };
      }

      const repository = testsRun.RepositoryName
        ? await Repository.findOne({ where: { Name: testsRun.RepositoryName }, transaction: t })
        : null;

      // No executor can run a test without its repository. It is closed below, outside this transaction.
      if (!repository) {
        return { test: null, missingRepository: testsRun.RepositoryName || '(none)' };
      }

      // Update the status atomically within the transaction
      queuedTest.Status = 'running';
      queuedTest.ExecutionStartTimestamp = new Date();
      queuedTest.Hostname = job.Hostname || null;
      await queuedTest.save({ transaction: t });

      testsRun.OverallStatus = 'running';
      await testsRun.save({ transaction: t });

      job.Status = 'running';
      await job.save({ transaction: t });

      // Retrieve the complete test information with associations
      const testResult = await TestResult.findByPk(TestResultId, {
        include: [
          {
            model: TestRun,
            as: 'TestRun'
          },
          {
            model: Test,
            as: 'Test'
          }
        ],
        transaction: t
      });

      const plainResult = testResult.get({ plain: true });
      plainResult.Repository = repository.get({ plain: true });

      return { test: plainResult };
    });

    if (outcome.missingRepository) {
      const testResult = await TestResult.findByPk(TestResultId);
      if (testResult) {
        await completeTestResult(testResult, 'error', `Repository "${outcome.missingRepository}" is not registered in TestFarm`);
      }
      return res.status(404).json({ message: 'The repository of this test no longer exists; the test was closed as an error' });
    }

    if (!outcome.test) {
      return res.status(404).json({ message: 'No queued tests found for this grid' });
    }

    // The first test of a run that is part of a group run puts the group run under way. Only its status
    // is at stake, so a failure here must not keep the test from the host.
    if (outcome.test.TestRun && outcome.test.TestRun.GroupRunId) {
      await refreshGroupRunStatus(outcome.test.TestRun.GroupRunId)
        .catch(error => console.error('Error refreshing group run status:', error));
    }

    // A test of a client-server run is told who the servers and the clients are.
    if (isClientServer(outcome.test.TestRun)) {
      Object.assign(outcome.test.TestRun, await sidesOfRun(outcome.test.TestRun.Id));
    }

    res.status(200).json(outcome.test);
  } catch (error) {
    console.error('Error getting next test:', error);
    res.status(500).json({ error: 'Internal Server Error', details: error.message });
  }
});

router.post('/complete-benchmark', async (req, res) => {
  const { BenchmarkResultId } = req.body;
  
  try {
    const benchmarkResult = await BenchmarkResult.findByPk(BenchmarkResultId);
    
    if (!benchmarkResult) {
      return res.status(404).json({ message: 'Test result not found' });
    }
    
    // Shared with cancelling (see benchmarks-completion.js): stores the status, drops the queue job and
    // settles the status of the run - and of the group run it may be part of. A result of a cancelled
    // run is left as it is.
    await completeBenchmarkResult(benchmarkResult);

    res.status(200).json(benchmarkResult);
  } catch (error) {
    console.error('Error completing benchmark:', error);
    res.status(500).json({ error: 'Internal Server Error', details: error.message });
  }
});

router.post('/complete-test', async (req, res) => {
  // Reason is optional: a one-line explanation of the status, shown on hover in the results page.
  const { TestResultId, Status, Reason } = req.body;

  try {
    const testResult = await TestResult.findByPk(TestResultId);

    if (!testResult) {
      return res.status(404).json({ message: 'Test result not found' });
    }

    // Shared with every other way a test can end (see tests-completion.js): stores the status and reason,
    // drops the queue job, closes child tests the runner never reported and settles the run's status.
    // A result of a cancelled run is left as it is.
    await completeTestResult(testResult, Status, Reason);

    res.status(200).json(testResult);
  } catch (error) {
    console.error('Error completing test:', error);
    res.status(500).json({ error: 'Internal Server Error', details: error.message });
  }
});

router.post('/complete-child-test', async (req, res) => {
  const { TestResultId, Status } = req.body;

  try {
    const testResult = await TestResult.findByPk(TestResultId);
    
    if (!testResult) {
      return res.status(404).json({ message: 'Test result not found' });
    }
    
    testResult.Status = Status;
    testResult.ExecutionEndTimestamp = new Date();
    await testResult.save();

    // The adapters upload the output of a child test after completing it; the hash follows then (see
    // /upload-output). What is known now - the status - is hashed now.
    await refreshFailureHash(testResult.Id);
    
    res.status(200).json(testResult);
  } catch (error) {
    console.error('Error completing child test:', error);
    res.status(500).json({ error: 'Internal Server Error', details: error.message });
  }
});

const multer = require('multer');
const zlib = require('zlib');
const { Result } = require('pg');

const uploadBenchmarkResults = multer({ 
  dest: 'uploads/',
  limits: { fileSize: 100 * 1024 * 1024 } // 100MB size limit
});

router.post('/upload-benchmark-results', uploadBenchmarkResults.single('report'), async (req, res) => {
  const { BenchmarkResultId } = req.body;
  const reportFile = req.file;

  try {
    const benchmarkResult = await BenchmarkResult.findByPk(BenchmarkResultId);

    if (!benchmarkResult) {
      return res.status(404).json({ message: 'Benchmark result not found' });
    }

    if (!reportFile) {
      return res.status(400).json({ message: 'Report file is required' });
    }

    const filePath = reportFile.path;
    const fileContent = fs.readFileSync(filePath, 'utf8');
    const reportContent = zlib.gzipSync(fileContent).toString('base64');
    fs.unlinkSync(filePath);

    benchmarkResult.Results = reportContent;
    await benchmarkResult.save();

    res.status(201).json({ message: 'Benchmark results uploaded successfully' });
  } catch (error) {
    console.error('Error uploading report:', error);
    res.status(500).json({ error: 'Internal Server Error', details: error.message });
  }
});

const uploadOutput = multer({ 
  dest: 'uploads/',
  limits: { fileSize: 100 * 1024 * 1024 } // 100MB size limit
});

router.post('/upload-output', uploadOutput.single('output'), async (req, res) => {
  const { TestResultId } = req.body;
  const outputFile = req.file;

  try {
    const testResult = await TestResult.findByPk(TestResultId);

    if (!testResult) {
      return res.status(404).json({ message: 'Test result not found' });
    }

    let outputContent = null;
    if (outputFile) {
      const filePath = outputFile.path;
      const fileContent = fs.readFileSync(filePath, 'utf8');
      outputContent = zlib.gzipSync(fileContent).toString('base64');
      fs.unlinkSync(filePath); // Clean up the uploaded file
    }

    testResult.ExecutionOutput = outputContent;
    await testResult.save();

    // An output that arrives after the result ended (a child test's does) is part of its failure.
    if (FAILURE_STATUSES.includes(testResult.Status)) {
      await refreshFailureHash(testResult.Id);
    }

    res.status(201).json({ message: 'Test output uploaded successfully' });
  } catch (error) {
    console.error('Error uploading output:', error);
    res.status(500).json({ error: 'Internal Server Error', details: error.message });
  }
});

const uploadDiff = multer({ 
  dest: 'uploads/',
  limits: { fileSize: 100 * 1024 * 1024 } // 100MB size limit
});

router.post('/upload-diff', uploadDiff.single('report'), async (req, res) => {
  const { TestResultId, Name, Status } = req.body;
  const reportFile = req.file;

  try {
    const testResult = await TestResult.findByPk(TestResultId);

    if (!testResult) {
      return res.status(404).json({ message: 'Test result not found' });
    }

    let reportContent = null;
    // The hash of the report is taken here, while its text is at hand: the failure hash of the result
    // is made of these (see failure-hash.js) and must not have to unpack every report to be computed.
    let reportHash = null;
    if (reportFile) {
      const filePath = reportFile.path;
      const fileContent = fs.readFileSync(filePath, 'utf8');
      reportContent = zlib.gzipSync(fileContent).toString('base64');
      reportHash = hashOfText(fileContent);
      fs.unlinkSync(filePath); // Clean up the uploaded file
    }

    const testResultDiff = await TestResultDiff.create({
      TestResultId,
      Name,
      Status,
      Report: reportContent,
      ReportHash: reportHash
    });

    // Comparisons are uploaded before the result is completed; one that arrives late changes the failure.
    if (FAILURE_STATUSES.includes(testResult.Status)) {
      await refreshFailureHash(testResult.Id);
    }

    res.status(201).json(testResultDiff);
  } catch (error) {
    console.error('Error uploading report:', error);
    res.status(500).json({ error: 'Internal Server Error', details: error.message });
  }
});

const storage = multer.diskStorage({
  destination: (req, file, cb) => {
    cb(null, appSettings.storage.resultsTempDirArchives); // Set the destination directory
  },
  filename: (req, file, cb) => {
    if (!req.body.TestResultId) {
      return cb(new Error('TestResultId is required in the request body'));
    }
    const fileName = `${req.body.TestResultId}.7z`; // Use TestResultId to generate the filename
    cb(null, fileName);
  }
});

const uploadTempDirArchive = multer({ 
  storage,
  limits: { fileSize: 1024 * 1024 * 100 } // 100MB file size limit
}).fields([{ name: 'archive', maxCount: 1 }]);

router.post('/upload-temp-dir-archive', uploadTempDirArchive, async (req, res) => {
  const { TestResultId } = req.body;

  try {
    const testResult = await TestResult.findByPk(TestResultId);

    if (!testResult) {
      return res.status(404).json({ message: 'Test result not found' });
    }

    const archivePath = path.join(appSettings.storage.resultsTempDirArchives, `${TestResultId}.7z`);

    const testResultTempDirArchive = await TestResultsTempDirArchive.create({
      TestResultId,
      ArchivePath: archivePath
    });

    res.status(201).json(testResultTempDirArchive);
  } catch (error) {
    console.error('Error uploading temp dir archive:', error);
    res.status(500).json({ error: 'Internal Server Error', details: error.message });
  }
});

router.get('/download-temp-dir-archive/:TestResultId', async (req, res) => {
  const { TestResultId } = req.params;
  
  try {
    const testResult = await TestResult.findByPk(TestResultId);

    if (!testResult) {
      return res.status(404).json({ message: 'Test result not found' });
    }

    const archivePath = path.join(appSettings.storage.resultsTempDirArchives, `${TestResultId}.7z`);

    if (!fs.existsSync(archivePath)) {
      return res.status(404).json({ message: 'Archive file not found' });
    }
    
    res.download(archivePath);
  } catch (error) {
    console.error('Error downloading temp dir archive:', error);
    res.status(500).json({ error: 'Internal Server Error', details: error.message });
  }
});

router.get('/diff/:id', async (req, res) => {
  const { id } = req.params;

  try {
    const diff = await TestResultDiff.findByPk(id);

    if (diff) {
      res.status(200).json(diff);
    } else {
      res.status(404).json({ message: 'Diff not found' });
    }
  } catch (error) {
    console.error('Error retrieving diff:', error);
    res.status(500).json({ error: 'Internal Server Error', details: error.message });
  }
});

// Get test run statistics for a specific test - useful for charting pass/fail diffs over time
router.get('/test/:testId/statistics', async (req, res) => {
  const { testId } = req.params;

  try {
    // Find the test
    const test = await Test.findByPk(testId);

    if (!test) {
      return res.status(404).json({ message: 'Test not found' });
    }

    // Calculate date 3 months ago
    const threeMonthsAgo = new Date();
    threeMonthsAgo.setMonth(threeMonthsAgo.getMonth() - 3);

    // Get all test results for this test with associated test run and diffs (limited to last 3 months)
    const testResults = await TestResult.findAll({
      where: { TestId: testId },
      include: [
        {
          model: TestRun,
          as: 'TestRun',
          attributes: ['Id', 'Name', 'GridName', 'OverallCreationTimestamp', 'OverallStatus', 'Artifacts', 'RepositoryName', 'SuiteName', 'Kind', 'Branch', 'Revision'],
          where: {
            OverallCreationTimestamp: {
              [Sequelize.Op.gte]: threeMonthsAgo
            }
          }
        },
        {
          model: TestResultDiff,
          as: 'TestsResultsDiffs',
          attributes: ['Id', 'Name', 'Status']
        }
      ],
      order: [[{ model: TestRun, as: 'TestRun' }, 'OverallCreationTimestamp', 'ASC']]
    });

    // Build statistics for each test run
    const statistics = await Promise.all(testResults.map(async (testResult) => {
      const diffs = testResult.TestsResultsDiffs || [];
      const passingDiffs = diffs.filter(d => d.Status === 'passed').length;
      const failingDiffs = diffs.filter(d => d.Status === 'failed').length;
      const totalDiffs = diffs.length;

      // Parse artifacts to get artifact details
      const artifacts = testResult.TestRun.Artifacts || [];
      const artifactDetails = await Promise.all(artifacts.map(async (artifactEntry) => {
        const artifact = await Artifact.findByPk(artifactEntry.Id || artifactEntry.id || artifactEntry);
        if (artifact) {
          return {
            id: artifact.Id,
            buildId: artifact.BuildId,
            buildName: artifact.BuildName,
            repository: artifact.Repository,
            branch: artifact.Branch,
            revision: artifact.Revision
          };
        }
        return { id: artifactEntry.Id || artifactEntry.id || artifactEntry, error: 'Artifact not found' };
      }));

      return {
        testResultId: testResult.Id,
        testResultStatus: testResult.Status,
        executionStartTimestamp: testResult.ExecutionStartTimestamp,
        executionEndTimestamp: testResult.ExecutionEndTimestamp,
        testRun: {
          id: testResult.TestRun.Id,
          name: testResult.TestRun.Name,
          gridName: testResult.TestRun.GridName,
          repositoryName: testResult.TestRun.RepositoryName,
          suiteName: testResult.TestRun.SuiteName,
          kind: testResult.TestRun.Kind,
          branch: testResult.TestRun.Branch,
          revision: testResult.TestRun.Revision,
          overallStatus: testResult.TestRun.OverallStatus,
          timestamp: testResult.TestRun.OverallCreationTimestamp
        },
        artifacts: artifactDetails,
        diffStatistics: {
          total: totalDiffs,
          passing: passingDiffs,
          failing: failingDiffs,
          passingPercentage: totalDiffs > 0 ? Math.round((passingDiffs / totalDiffs) * 100) : null
        },
        diffs: diffs.map(d => ({
          id: d.Id,
          name: d.Name,
          status: d.Status
        }))
      };
    }));

    res.status(200).json({
      test: {
        id: test.Id,
        name: test.Name,
        path: test.Path,
        repositoryName: test.RepositoryName,
        // The test is one test across suites; these are the suites it ran in during the period, oldest
        // first. Each entry of `statistics` carries the suite of its own run.
        suiteNames: [...new Set(statistics.map(entry => entry.testRun.suiteName).filter(Boolean))],
        owner: test.Owner,
        type: test.Type
      },
      totalRuns: statistics.length,
      statistics: statistics
    });
  } catch (error) {
    console.error('Error retrieving test statistics:', error);
    res.status(500).json({ error: 'Internal Server Error', details: error.message });
  }
});

// Get suite-level statistics for test runs - aggregates test and diff pass/fail counts per run
router.get('/suite/statistics', async (req, res) => {
  const { repositoryName, suiteName } = req.query;

  try {
    // Calculate date 3 months ago
    const threeMonthsAgo = new Date();
    threeMonthsAgo.setMonth(threeMonthsAgo.getMonth() - 3);

    // Get all test runs for this suite within the last 3 months
    const testRuns = await TestRun.findAll({
      where: {
        RepositoryName: repositoryName,
        SuiteName: suiteName,
        OverallCreationTimestamp: {
          [Sequelize.Op.gte]: threeMonthsAgo
        }
      },
      include: [
        {
          model: TestResult,
          as: 'TestResults',
          include: [
            {
              model: TestResultDiff,
              as: 'TestsResultsDiffs',
              attributes: ['Id', 'Status']
            }
          ]
        }
      ],
      order: [['OverallCreationTimestamp', 'ASC']]
    });

    if (testRuns.length === 0) {
      return res.status(404).json({ message: 'No test runs found for this suite' });
    }

    // Build statistics for each test run
    const statistics = await Promise.all(testRuns.map(async (testRun) => {
      const testResults = testRun.TestResults || [];

      // Test-level aggregation
      const totalTests = testResults.length;
      const passedTests = testResults.filter(tr => tr.Status === 'passed').length;
      const failedTests = testResults.filter(tr => tr.Status === 'failed').length;
      const queuedTests = testResults.filter(tr => tr.Status === 'queued').length;
      const runningTests = testResults.filter(tr => tr.Status === 'running').length;

      // Diff-level aggregation across all test results in this run
      let totalDiffs = 0;
      let passingDiffs = 0;
      let failingDiffs = 0;

      testResults.forEach(tr => {
        const diffs = tr.TestsResultsDiffs || [];
        totalDiffs += diffs.length;
        passingDiffs += diffs.filter(d => d.Status === 'passed').length;
        failingDiffs += diffs.filter(d => d.Status === 'failed').length;
      });

      // Run duration: earliest test start to latest test end. Left null while any test is still
      // queued/running (the run has not finished yet), consistent with /tests-run-details.
      const startMsValues = testResults
        .filter(tr => tr.ExecutionStartTimestamp)
        .map(tr => new Date(tr.ExecutionStartTimestamp).getTime());
      const endMsValues = testResults
        .filter(tr => tr.ExecutionEndTimestamp)
        .map(tr => new Date(tr.ExecutionEndTimestamp).getTime());

      let durationMs = null;
      let startTimestamp = null;
      let endTimestamp = null;
      if (queuedTests === 0 && runningTests === 0 && startMsValues.length > 0 && endMsValues.length > 0) {
        const minStartMs = Math.min(...startMsValues);
        const maxEndMs = Math.max(...endMsValues);
        durationMs = maxEndMs - minStartMs;
        startTimestamp = new Date(minStartMs);
        endTimestamp = new Date(maxEndMs);
      }

      // Parse artifacts to get artifact details
      const artifacts = testRun.Artifacts || [];
      const artifactDetails = await Promise.all(artifacts.map(async (artifactEntry) => {
        const artifact = await Artifact.findByPk(artifactEntry.Id || artifactEntry.id || artifactEntry);
        if (artifact) {
          return {
            id: artifact.Id,
            buildId: artifact.BuildId,
            buildName: artifact.BuildName,
            repository: artifact.Repository,
            branch: artifact.Branch,
            revision: artifact.Revision
          };
        }
        return { id: artifactEntry.Id || artifactEntry.id || artifactEntry, error: 'Artifact not found' };
      }));

      return {
        testRun: {
          id: testRun.Id,
          name: testRun.Name,
          gridName: testRun.GridName,
          branch: testRun.Branch,
          revision: testRun.Revision,
          overallStatus: testRun.OverallStatus,
          timestamp: testRun.OverallCreationTimestamp
        },
        artifacts: artifactDetails,
        testStatistics: {
          total: totalTests,
          passed: passedTests,
          failed: failedTests,
          queued: queuedTests,
          running: runningTests,
          passedPercentage: totalTests > 0 ? Math.round((passedTests / totalTests) * 100) : null
        },
        diffStatistics: {
          total: totalDiffs,
          passing: passingDiffs,
          failing: failingDiffs,
          passingPercentage: totalDiffs > 0 ? Math.round((passingDiffs / totalDiffs) * 100) : null
        },
        durationStatistics: {
          durationMs: durationMs,
          startTimestamp: startTimestamp,
          endTimestamp: endTimestamp
        }
      };
    }));

    res.status(200).json({
      repositoryName,
      suiteName,
      totalRuns: statistics.length,
      statistics
    });
  } catch (error) {
    console.error('Error retrieving suite statistics:', error);
    res.status(500).json({ error: 'Internal Server Error', details: error.message });
  }
});

module.exports = router;
// Everything that ends a test result, in one place.
//
// A test result can be ended by the executor (/complete-test), by the backend itself when the test can not
// even be handed out (its repository is gone), or when the agent that was running it comes back after a
// restart. All of them must do the same follow-up work - drop the queue job, close child tests the runner
// never reported, settle the status of the whole run and notify - so none of them may do it by hand.

const { MicroJobsQueue, Test, TestRun, TestResult } = require('./database');
const { sendTestRunCompletionMessageToTeams } = require('./notifications');
const { refreshGroupRunStatus } = require('./group-runs');
const { refreshFailureHash } = require('./failure-hash');
const { JOB_TYPE_PREPARE, isClientServer, releasePreparations, requeuePreparationOfJob } = require('./run-preparations');

// Test statuses that make the whole run fail. 'error' is a test that could not be executed at all
// (checkout, pre-step or runner failure): it proved nothing, so the run must not be reported as passed.
const FAILING_TEST_STATUSES = ['failed', 'error'];

// Statuses of a test that still has to produce a result.
const PENDING_TEST_STATUSES = ['queued', 'running'];

// TestsResults.StatusReason is a one-line explanation shown on hover, not a log: the full story is in the
// execution output. The column is 1000 characters wide.
const MAX_STATUS_REASON_LENGTH = 1000;

function normalizeStatusReason(reason) {
  if (reason === undefined || reason === null) {
    return null;
  }

  const text = String(reason).replace(/\s+/g, ' ').trim();
  if (!text) {
    return null;
  }

  return text.length > MAX_STATUS_REASON_LENGTH ? `${text.slice(0, MAX_STATUS_REASON_LENGTH - 1)}\u2026` : text;
}

// Child tests (unit tests, Playwright cases) are registered by the test runner when it discovers them and
// completed one by one. When their parent is finished and some of them never got a result, nothing else
// will ever complete them - and a run with a pending test never finishes.
//  - parent ended in 'error': the runner crashed, timed out or never started, so the children are errors too;
//  - otherwise the runner finished normally and simply did not execute them (filtered out, skipped).
async function closeUnreportedChildTests(parentResult) {
  const children = await TestResult.findAll({
    where: { TestRunId: parentResult.TestRunId, Status: PENDING_TEST_STATUSES },
    include: [{ model: Test, as: 'Test', attributes: ['Id', 'ParentTestId'], where: { ParentTestId: parentResult.TestId }, required: true }]
  });

  const runnerFailed = parentResult.Status === 'error';

  for (const child of children) {
    child.Status = runnerFailed ? 'error' : 'canceled';
    child.StatusReason = runnerFailed
      ? 'Not reported: the test runner did not finish'
      : 'Not executed by the test runner';
    child.ExecutionEndTimestamp = new Date();
    await child.save();

    if (runnerFailed) {
      await refreshFailureHash(child.Id);
    }
  }

  return children.length;
}

// Settles the status of a run once none of its tests is pending. A cancelled run stays cancelled: a test
// that was already executing when the run was cancelled still reports back afterwards.
async function refreshTestsRunStatus(testRunId) {
  const testsRun = await TestRun.findByPk(testRunId);
  if (!testsRun || testsRun.OverallStatus === 'canceled') {
    return testsRun;
  }

  const pendingTests = await TestResult.count({ where: { TestRunId: testRunId, Status: PENDING_TEST_STATUSES } });
  if (pendingTests > 0) {
    return testsRun;
  }

  const failingTests = await TestResult.count({ where: { TestRunId: testRunId, Status: FAILING_TEST_STATUSES } });

  testsRun.OverallStatus = failingTests === 0 ? 'passed' : 'failed';
  await testsRun.save();

  // The servers of a client-server run were held for it; it has ended, so they are free again.
  if (isClientServer(testsRun)) {
    await releasePreparations(testsRun.Id);
  }

  if (testsRun.TeamsNotificationUrl) {
    // Fire and forget, as before: a slow or failing webhook must not delay the executor.
    Promise.resolve(sendTestRunCompletionMessageToTeams(testRunId))
      .catch(error => console.error('Error sending tests run completion message:', error));
  }

  // A run of a group run finishing may finish the group run.
  if (testsRun.GroupRunId) {
    await refreshGroupRunStatus(testsRun.GroupRunId);
  }

  return testsRun;
}

// Cancels a run: its tests that have not finished are cancelled and their jobs leave the queue. A test
// that is executing right now still reports back afterwards; completeTestResult leaves it cancelled.
async function cancelTestsRun(testsRun) {
  await TestResult.update({ Status: 'canceled' }, {
    where: { TestRunId: testsRun.Id, Status: PENDING_TEST_STATUSES }
  });

  await MicroJobsQueue.destroy({ where: { Type: 'test', RunId: testsRun.Id } });

  testsRun.OverallStatus = 'canceled';
  await testsRun.save();

  // A client-server run: hosts that have not installed yet no longer have to, and its servers are free.
  if (isClientServer(testsRun)) {
    await releasePreparations(testsRun.Id);
  }

  if (testsRun.GroupRunId) {
    await refreshGroupRunStatus(testsRun.GroupRunId);
  }

  return testsRun;
}

// Ends a test result with the given status and (optional) reason.
// Returns false when the result was left untouched because its run was cancelled in the meantime.
async function completeTestResult(testResult, status, reason) {
  const wasCanceled = testResult.Status === 'canceled';

  if (!wasCanceled) {
    testResult.Status = status;
    testResult.StatusReason = normalizeStatusReason(reason);
    testResult.ExecutionEndTimestamp = new Date();
    await testResult.save();
  }

  await MicroJobsQueue.destroy({ where: { Type: 'test', ResultId: testResult.Id } });

  if (wasCanceled) {
    return false;
  }

  await closeUnreportedChildTests(testResult);

  // What went wrong as one value, for a result that failed (see failure-hash.js). After the children are
  // closed: the failure of a test runner is made of theirs.
  await refreshFailureHash(testResult.Id);

  await refreshTestsRunStatus(testResult.TestRunId);

  return true;
}

// Called when an agent registers, which it does when it starts. Whatever that host was doing before is
// lost: the process that would have reported the result no longer exists.
//  - a test it was running is closed as an error, so its run can finish;
//  - a job it had only reserved goes back to the queue for any host of the grid.
// Jobs are matched by host name and grid, not by host id: a host that unregisters gets a new id next time.
async function recoverJobsOfRestartedHost(hostname, gridName) {
  if (!hostname) {
    return { closedTests: 0, requeuedJobs: 0 };
  }

  const jobs = await MicroJobsQueue.findAll({ where: { Hostname: hostname, GridName: gridName } });

  let closedTests = 0;
  let requeuedJobs = 0;

  for (const job of jobs) {
    // What the host was installing, or serving, for a client-server run is prepared again by the host -
    // it is running again - rather than lost (see run-preparations.js).
    if (job.Type === JOB_TYPE_PREPARE) {
      if (await requeuePreparationOfJob(job)) {
        requeuedJobs++;
      }
      continue;
    }

    if (job.Type === 'test') {
      const testResult = await TestResult.findByPk(job.ResultId);

      if (testResult && testResult.Status === 'running') {
        await completeTestResult(testResult, 'error', `Agent ${hostname} stopped while the test was running`);
        closedTests++;
        continue;
      }

      if (!testResult || testResult.Status !== 'queued') {
        await job.destroy();
        continue;
      }
    } else if (job.Status !== 'reserved') {
      // Other job types (benchmarks) have no error state to close them with; leave a started one alone.
      continue;
    }

    job.Status = 'queued';
    job.Hostname = null;
    await job.save();
    requeuedJobs++;
  }

  return { closedTests, requeuedJobs };
}

module.exports = {
  FAILING_TEST_STATUSES,
  PENDING_TEST_STATUSES,
  normalizeStatusReason,
  completeTestResult,
  refreshTestsRunStatus,
  cancelTestsRun,
  recoverJobsOfRestartedHost
};

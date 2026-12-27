// The status of a group run: one status for the runs of all the suites of a group.
//
// A group run has no tests or benchmarks of its own. Its status is derived from the runs that carry its id
// (TestsRuns.GroupRunId and BenchmarksRuns.GroupRunId) whenever one of them changes - a test or benchmark
// starts, a run finishes, a run is cancelled - and is stored, so lists can show and filter it without
// reading every run.

const { GroupRun, TestRun, BenchmarksRun } = require('./database');
const { sendGroupRunCompletionMessageToTeams } = require('./notifications');

const GROUP_RUN_PENDING_STATUSES = ['queued', 'running'];

// What a run of a group run is: a tests run or a benchmarks run. Sent with every run of a group run, so a
// caller knows which of the two lists - and which results page - the run belongs to.
const MEMBER_KIND_TESTS = 'tests';
const MEMBER_KIND_BENCHMARKS = 'benchmarks';

// The status of a group run whose runs have the given statuses:
//   queued    nothing has started;
//   running   something has started and something is still to finish;
//   failed    everything has finished and a run failed;
//   canceled  everything has finished, nothing failed, but a run was cancelled - the group did not run as
//             defined, so it did not pass;
//   passed    every run passed.
// A benchmarks run has no verdict - it ends 'completed' - so a completed benchmarks run counts as one that
// did what it was meant to: it never fails a group run, and never keeps one from passing.
function deriveGroupRunStatus(runStatuses) {
  if (runStatuses.length === 0 || runStatuses.every(status => status === 'queued')) {
    return 'queued';
  }
  if (runStatuses.some(status => GROUP_RUN_PENDING_STATUSES.includes(status))) {
    return 'running';
  }
  if (runStatuses.some(status => status === 'failed')) {
    return 'failed';
  }
  if (runStatuses.some(status => status === 'canceled')) {
    return 'canceled';
  }
  return 'passed';
}

// The runs of the given group runs, of both kinds: { testsRuns, benchmarksRuns }.
async function runsOfGroupRuns(groupRunIds, { testsAttributes, benchmarksAttributes } = {}) {
  if (groupRunIds.length === 0) {
    return { testsRuns: [], benchmarksRuns: [] };
  }

  const [testsRuns, benchmarksRuns] = await Promise.all([
    TestRun.findAll({ where: { GroupRunId: groupRunIds }, ...(testsAttributes ? { attributes: testsAttributes } : {}) }),
    BenchmarksRun.findAll({ where: { GroupRunId: groupRunIds }, ...(benchmarksAttributes ? { attributes: benchmarksAttributes } : {}) })
  ]);

  return { testsRuns, benchmarksRuns };
}

// The order the runs of a group run are shown in: the order they were created in, which is the order of the
// group's lines. Tests runs and benchmarks runs are numbered separately, so their ids can not say it.
function compareMembers(a, b) {
  const byCreation = new Date(a.OverallCreationTimestamp).getTime() - new Date(b.OverallCreationTimestamp).getTime();
  if (byCreation !== 0) {
    return byCreation;
  }
  if (a.Kind !== b.Kind) {
    return a.Kind === MEMBER_KIND_TESTS ? -1 : 1;
  }
  return a.Id - b.Id;
}

// Brings the stored status of a group run in line with its runs. A cancelled group run stays cancelled:
// tests that were executing when it was cancelled still report back afterwards.
async function refreshGroupRunStatus(groupRunId) {
  if (!groupRunId) {
    return null;
  }

  const groupRun = await GroupRun.findByPk(groupRunId);
  if (!groupRun || groupRun.OverallStatus === 'canceled') {
    return groupRun;
  }

  const { testsRuns, benchmarksRuns } = await runsOfGroupRuns([groupRunId], {
    testsAttributes: ['Id', 'OverallStatus'], benchmarksAttributes: ['Id', 'OverallStatus']
  });
  const status = deriveGroupRunStatus([...testsRuns, ...benchmarksRuns].map(run => run.OverallStatus));
  const previousStatus = groupRun.OverallStatus;

  if (status === previousStatus) {
    return groupRun;
  }

  const finished = !GROUP_RUN_PENDING_STATUSES.includes(status);

  // Two runs of the group can finish at the same moment. The change is made only by whoever still finds
  // the status it read, so the group run finishes - and is announced - exactly once.
  const [changed] = await GroupRun.update(
    { OverallStatus: status, OverallEndTimestamp: finished ? new Date() : null },
    { where: { Id: groupRunId, OverallStatus: previousStatus } });

  if (changed === 0) {
    return GroupRun.findByPk(groupRunId);
  }

  groupRun.OverallStatus = status;

  if (finished && groupRun.TeamsNotificationUrl) {
    // Fire and forget, as for a single run: a slow or failing webhook must not delay the executor.
    Promise.resolve(sendGroupRunCompletionMessageToTeams(groupRunId))
      .catch(error => console.error('Error sending group run completion message:', error));
  }

  return groupRun;
}

// The most recent run of each of the given groups, by group id.
async function lastRunsOfGroups(groupIds) {
  const lastRunByGroupId = new Map();
  if (groupIds.length === 0) {
    return lastRunByGroupId;
  }

  // Newest first; the first one seen for a group is its last run.
  const groupRuns = await GroupRun.findAll({
    where: { GroupId: groupIds },
    attributes: ['Id', 'GroupId', 'Name', 'OverallStatus', 'OverallCreationTimestamp'],
    order: [['Id', 'DESC']]
  });

  for (const groupRun of groupRuns) {
    if (!lastRunByGroupId.has(groupRun.GroupId)) {
      lastRunByGroupId.set(groupRun.GroupId, {
        Id: groupRun.Id, Name: groupRun.Name, OverallStatus: groupRun.OverallStatus, OverallCreationTimestamp: groupRun.OverallCreationTimestamp
      });
    }
  }

  return lastRunByGroupId;
}

// What a list of runs says about the group run a run is part of: Map(groupRunId -> { Id, GroupId, GroupName,
// Name, OverallStatus, OverallCreationTimestamp }) for the given runs (tests runs or benchmarks runs).
async function groupRunsOfRuns(runs) {
  const groupRunIds = [...new Set(runs.map(run => run.GroupRunId).filter(id => id !== null && id !== undefined))];

  const groupRuns = groupRunIds.length === 0 ? [] : await GroupRun.findAll({
    where: { Id: groupRunIds },
    attributes: ['Id', 'GroupId', 'GroupName', 'Name', 'OverallStatus', 'OverallCreationTimestamp']
  });

  return new Map(groupRuns.map(groupRun => [groupRun.Id, {
    Id: groupRun.Id, GroupId: groupRun.GroupId, GroupName: groupRun.GroupName, Name: groupRun.Name,
    OverallStatus: groupRun.OverallStatus, OverallCreationTimestamp: groupRun.OverallCreationTimestamp
  }]));
}

module.exports = {
  GROUP_RUN_PENDING_STATUSES,
  MEMBER_KIND_TESTS,
  MEMBER_KIND_BENCHMARKS,
  deriveGroupRunStatus,
  runsOfGroupRuns,
  compareMembers,
  refreshGroupRunStatus,
  lastRunsOfGroups,
  groupRunsOfRuns
};

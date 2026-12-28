// The priority of a run: normal or high.
//
// A run carries the word (TestsRuns.Priority, BenchmarksRuns.Priority). Each of its jobs in the queue
// carries the rank of that word (MicroJobsQueue.Priority), so that handing out the next job stays a query
// of the queue alone: the highest rank first, the oldest job first within a rank (see /get-next-job).
//
// The rank of 'normal' is 0, which is also the default of the column: a job that was queued before
// priorities existed, or by code that knows nothing about them, is a normal one.
//
// There used to be a third priority, 'low' (rank -1). It is gone: a run is either in turn or ahead of the
// turn. A row that still says 'low' counts as normal (a migration rewrites them).
//
// Priority only orders jobs that wait. A job a host has already taken is not interrupted.

const { MicroJobsQueue } = require('./database');

const RUN_PRIORITY_NORMAL = 'normal';
const RUN_PRIORITY_HIGH = 'high';

const RUN_PRIORITIES = [RUN_PRIORITY_NORMAL, RUN_PRIORITY_HIGH];
const DEFAULT_RUN_PRIORITY = RUN_PRIORITY_NORMAL;

const RANKS = {
  [RUN_PRIORITY_NORMAL]: 0,
  [RUN_PRIORITY_HIGH]: 1
};

// The priority a caller asked for, in the spelling it is stored in; null when it is not one of the two.
function parseRunPriority(value) {
  if (typeof value !== 'string') {
    return null;
  }

  const priority = value.trim().toLowerCase();
  return RUN_PRIORITIES.includes(priority) ? priority : null;
}

// What a stored priority means today: 'high', or 'normal' for everything else.
function runPriorityOf(value) {
  return value === RUN_PRIORITY_HIGH ? RUN_PRIORITY_HIGH : RUN_PRIORITY_NORMAL;
}

// The rank of a run's jobs in the queue. Anything unknown ranks as normal.
function rankOfRunPriority(priority) {
  return RANKS[runPriorityOf(priority)];
}

// Changes the priority of a run and of its jobs that are in the queue.
//
//   run      a TestRun or a BenchmarksRun;
//   jobType  'test' or 'bench' - the Type of the run's jobs, which together with RunId tells them from
//            the jobs of a run of the other kind with the same id.
//
// The run is saved first: a job handed out between the two statements goes out by the old priority, which
// is as right as the new one for a change made at that very moment.
async function setRunPriority(run, jobType, priority) {
  run.Priority = priority;
  await run.save();

  // The preparations of a client-server run are jobs of that tests run too (see run-preparations.js): a run
  // that goes first is installed first.
  const jobTypes = jobType === 'test' ? ['test', 'prepare'] : [jobType];

  await MicroJobsQueue.update({ Priority: rankOfRunPriority(priority) }, { where: { Type: jobTypes, RunId: run.Id } });

  return run;
}

module.exports = {
  RUN_PRIORITY_NORMAL,
  RUN_PRIORITY_HIGH,
  RUN_PRIORITIES,
  DEFAULT_RUN_PRIORITY,
  parseRunPriority,
  runPriorityOf,
  rankOfRunPriority,
  setRunPriority
};

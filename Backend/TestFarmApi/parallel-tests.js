// Several tests of one run on one host at the same time.
//
// Two things have to agree before a host runs tests side by side:
//
//   - the host: its agent is configured with how many tests it may execute at once
//     (Execution.MaxParallelTests in the agent's config.json) and reports that number when it registers
//     (Hosts.MaxParallelTests; 1 for an agent that says nothing);
//   - the suite: only the author of the tests knows whether they can share a machine, so a suite says so
//     (Suites.Parallel, or "parallel": true on a suite of tests.testfarm). The run takes the answer with it
//     when it is scheduled (TestsRuns.Parallel).
//
// What a host executes at the same time is always tests of ONE run. A run is what installs its artifacts on
// the host, so tests of two runs side by side would be tests against two builds on one machine. Benchmarks
// are never run beside anything: a benchmark measures the machine it has to itself.
//
// How the queue hands jobs out is what keeps this true, and it is deliberately small:
//
//   - a host that is doing nothing asks for the next job of its grid, as it always did;
//   - a host that is executing tests of a run and has room for another asks for a further job of THAT run
//     (/get-next-job with RunId). It gets one only when that job is also the next job of the grid.
//
// The second rule means parallelism never changes the order in which jobs are taken - it only lets a host
// start the next job early when it belongs to the run it is already executing. When the next job of the
// grid belongs to another run (it was scheduled earlier, or its priority was raised), the host gets nothing
// more, finishes what it has, and then takes that job like any idle host.

const { Sequelize, Op } = require('sequelize');

const { sequelize, Host, MicroJobsQueue, TestRun } = require('./database');
const { isServingRun } = require('./run-preparations');

// More than this is a typo rather than a machine: every slot is a work directory, a clone of the tests
// repository and a test using the same installed build.
const MAX_PARALLEL_TESTS_LIMIT = 64;

// Statuses of a job that a host holds: taken from the queue and not yet reported back.
const HELD_JOB_STATUSES = ['reserved', 'running'];

const JOB_TYPE_TEST = 'test';

// What an agent reports as the number of tests it may execute at once, as a number the queue can use:
// 1 when it reports nothing or nonsense, and never more than the limit.
function normalizeMaxParallelTests(value) {
  const number = Number(value);

  if (value === undefined || value === null || value === '' || typeof value === 'boolean' || !Number.isInteger(number) || number < 1) {
    return 1;
  }

  return Math.min(number, MAX_PARALLEL_TESTS_LIMIT);
}

// Whether a suite may be marked parallel, as sent with a request: absent means no.
function parseParallel(value) {
  if (value === undefined || value === null) {
    return false;
  }
  if (typeof value !== 'boolean') {
    return null;
  }
  return value;
}

// How many jobs each of the given hosts holds right now, as a Map from host name to a number. A host that
// holds nothing is not in the map.
async function heldJobsOfHosts(hostnames) {
  const held = new Map();
  if (hostnames.length === 0) {
    return held;
  }

  const rows = await MicroJobsQueue.findAll({
    attributes: ['Hostname', [sequelize.fn('COUNT', sequelize.col('Id')), 'Jobs']],
    where: { Hostname: hostnames, Status: HELD_JOB_STATUSES },
    group: ['Hostname'],
    raw: true
  });

  for (const row of rows) {
    held.set(row.Hostname, Number(row.Jobs));
  }

  return held;
}

// Takes the next job of a grid out of the queue for a host.
//
//   alongsideRunId  null for a host that is doing nothing; the id of the tests run the host is executing
//                   when it asks for a further test of it.
//
// Returns { job } - the reserved job, with RunParallel saying whether the host may ask for more of its run -
// or { job: null, reason } when the host gets nothing.
async function reserveNextJob(gridName, hostname, alongsideRunId = null) {
  return sequelize.transaction({
    // The highest isolation level: two hosts must never be given the same job.
    isolationLevel: Sequelize.Transaction.ISOLATION_LEVELS.SERIALIZABLE
  }, async (t) => {
    // A host that serves a client-server run is taken until that run has ended (see run-preparations.js).
    if (await isServingRun(hostname, t)) {
      return { job: null, reason: 'This host serves a client-server run until that run has ended' };
    }

    // The next job of the grid: of the run with the highest priority, and the oldest among those. The jobs
    // carry the rank of their run's priority, so the queue alone answers this (see run-priority.js). A job
    // that is addressed to a host - the preparation of a client-server run - is a job for that host only.
    const job = await MicroJobsQueue.findOne({
      where: {
        Status: 'queued', GridName: gridName,
        [Op.or]: hostname ? [{ TargetHostname: null }, { TargetHostname: hostname }] : [{ TargetHostname: null }]
      },
      order: [['Priority', 'DESC'], ['Id', 'ASC']],
      lock: t.LOCK.UPDATE,
      transaction: t
    });

    if (!job) {
      return { job: null, reason: 'No queued jobs found for this grid' };
    }

    const testsRun = job.Type === JOB_TYPE_TEST
      ? await TestRun.findByPk(job.RunId, { attributes: ['Id', 'Parallel'], transaction: t })
      : null;
    const runIsParallel = Boolean(testsRun && testsRun.Parallel);

    if (alongsideRunId !== null) {
      if (job.Type !== JOB_TYPE_TEST || job.RunId !== alongsideRunId) {
        return { job: null, reason: 'The next job of this grid belongs to another run; it is taken once this host has finished what it is executing' };
      }

      if (!runIsParallel) {
        return { job: null, reason: 'This run does not allow its tests to run in parallel on one host' };
      }

      if (!hostname) {
        return { job: null, reason: 'Hostname is required to take a further test of a run' };
      }

      const host = await Host.findOne({ where: { Hostname: hostname }, attributes: ['Id', 'MaxParallelTests'], transaction: t });
      const limit = host ? normalizeMaxParallelTests(host.MaxParallelTests) : 1;

      const heldJobs = await MicroJobsQueue.findAll({
        where: { Hostname: hostname, Status: HELD_JOB_STATUSES },
        attributes: ['Id', 'Type', 'RunId'],
        transaction: t
      });

      // Whatever the agent believes, the queue does not put tests of two runs on one host.
      if (heldJobs.some(held => held.Type !== JOB_TYPE_TEST || held.RunId !== alongsideRunId)) {
        return { job: null, reason: 'This host holds a job of another run' };
      }

      if (heldJobs.length >= limit) {
        return { job: null, reason: `This host already executes ${heldJobs.length} of the ${limit} tests it may execute at once` };
      }
    }

    job.Status = 'reserved';
    job.Hostname = hostname || null;
    await job.save({ transaction: t });

    return { job: { ...job.toJSON(), RunParallel: runIsParallel } };
  });
}

module.exports = {
  MAX_PARALLEL_TESTS_LIMIT,
  HELD_JOB_STATUSES,
  normalizeMaxParallelTests,
  parseParallel,
  heldJobsOfHosts,
  reserveNextJob
};

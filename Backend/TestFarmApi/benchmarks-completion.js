// Everything that ends a benchmark result, in one place - the counterpart of tests-completion.js.
//
// A benchmark is ended by the executor (/complete-benchmark) or by a cancel. Both must do the same
// follow-up work - drop the queue job, settle the status of the run and of the group run it may be part
// of - so neither does it by hand.
//
// Benchmarks still have no failed state: a benchmark that ends is 'completed', and so is its run.

const { MicroJobsQueue, BenchmarksRun, BenchmarkResult } = require('./database');
const { refreshGroupRunStatus } = require('./group-runs');

// Statuses of a benchmark that still has to produce a result.
const PENDING_BENCHMARK_STATUSES = ['queued', 'running'];

// Settles the status of a run once none of its benchmarks is pending. A cancelled run stays cancelled: a
// benchmark that was executing when the run was cancelled still reports back afterwards.
async function refreshBenchmarksRunStatus(benchmarksRunId) {
  const benchmarksRun = await BenchmarksRun.findByPk(benchmarksRunId);
  if (!benchmarksRun || benchmarksRun.OverallStatus === 'canceled') {
    return benchmarksRun;
  }

  const pendingBenchmarks = await BenchmarkResult.count({ where: { BenchmarksRunId: benchmarksRunId, Status: PENDING_BENCHMARK_STATUSES } });
  if (pendingBenchmarks > 0) {
    return benchmarksRun;
  }

  benchmarksRun.OverallStatus = 'completed';
  await benchmarksRun.save();

  // A run of a group run finishing may finish the group run.
  if (benchmarksRun.GroupRunId) {
    await refreshGroupRunStatus(benchmarksRun.GroupRunId);
  }

  return benchmarksRun;
}

// Ends a benchmark result. Returns false when the result was left untouched because its run was cancelled
// in the meantime.
async function completeBenchmarkResult(benchmarkResult) {
  const wasCanceled = benchmarkResult.Status === 'canceled';

  if (!wasCanceled) {
    benchmarkResult.Status = 'completed';
    benchmarkResult.ExecutionEndTimestamp = new Date();
    await benchmarkResult.save();
  }

  await MicroJobsQueue.destroy({ where: { Type: 'bench', ResultId: benchmarkResult.Id } });

  if (wasCanceled) {
    return false;
  }

  await refreshBenchmarksRunStatus(benchmarkResult.BenchmarksRunId);
  return true;
}

// Cancels a run: its benchmarks that have not finished are cancelled and their jobs leave the queue. A
// benchmark that is executing right now still reports back afterwards; completeBenchmarkResult leaves it
// cancelled.
async function cancelBenchmarksRun(benchmarksRun) {
  await BenchmarkResult.update({ Status: 'canceled' }, {
    where: { BenchmarksRunId: benchmarksRun.Id, Status: PENDING_BENCHMARK_STATUSES }
  });

  await MicroJobsQueue.destroy({ where: { Type: 'bench', RunId: benchmarksRun.Id } });

  benchmarksRun.OverallStatus = 'canceled';
  await benchmarksRun.save();

  if (benchmarksRun.GroupRunId) {
    await refreshGroupRunStatus(benchmarksRun.GroupRunId);
  }

  return benchmarksRun;
}

module.exports = {
  PENDING_BENCHMARK_STATUSES,
  refreshBenchmarksRunStatus,
  completeBenchmarkResult,
  cancelBenchmarksRun
};

// What scheduling a benchmarks run consists of, shared by everything that schedules one: a single run
// (/schedule-benchmarks-run) and the runs of a group (/schedule-group-run).
//
// As for tests (tests-scheduling.js) the steps are separate: a caller first finds out WHAT would run - from
// a clone of the repository - and may refuse the request with nothing created; only then is the run created.

const fs = require('fs');

const { BenchmarksRun, BenchmarkResult, MicroJobsQueue } = require('./database');
const { rankOfRunPriority } = require('./run-priority');
const { readBenchmarks } = require('./repository-catalog');
const { resolveRulesOnBenchmarks } = require('./suites');
const { findOrCreateBenchmark } = require('./benchmarks-identity');

// The paths of the benchmarks a suite defined in the web selects in the clone.
function selectBenchmarksOfSuite(suite, localRepositoryDir) {
  const { matched } = resolveRulesOnBenchmarks(suite.Rules, readBenchmarks(localRepositoryDir));
  return matched.map(entry => entry.test.path);
}

// The paths a suite of benchmarks.testfarm lists in the clone; empty when the file has no such suite.
function readBenchmarksOfFileSuite(localRepositoryDir, suiteName) {
  const benchmarksConfigPath = `${localRepositoryDir}/benchmarks.testfarm`;
  if (!fs.existsSync(benchmarksConfigPath)) {
    throw Error('benchmarks.testfarm file not found in repository');
  }

  const benchmarksConfig = JSON.parse(fs.readFileSync(benchmarksConfigPath, 'utf8'));
  const requestedSuiteConfig = benchmarksConfig.suites.find(suite => suite.name === suiteName);
  return requestedSuiteConfig ? requestedSuiteConfig.benchmarks : [];
}

// Reads benchmark.testfarm of the benchmark at `benchmarkPath` of the clone. Throws with a message meant
// for whoever scheduled the run when the benchmark can not be registered.
function readBenchmarkDescription(localRepositoryDir, benchmarkPath) {
  const benchmarkConfigPath = `${localRepositoryDir}/${benchmarkPath}/benchmark.testfarm`;
  if (!fs.existsSync(benchmarkConfigPath)) {
    throw Error(`benchmark.testfarm not found in ${benchmarkPath}`);
  }

  let benchmarkConfig;
  try {
    benchmarkConfig = JSON.parse(fs.readFileSync(benchmarkConfigPath, 'utf8'));
  } catch (error) {
    throw Error(`benchmark.testfarm of ${benchmarkPath} is not valid JSON (${error.message})`);
  }

  if (benchmarkConfig === null || typeof benchmarkConfig !== 'object' || typeof benchmarkConfig.name !== 'string' || !benchmarkConfig.name.trim()) {
    throw Error('benchmark.testfarm has no "name"');
  }

  return benchmarkConfig;
}

// Creates a run of the given benchmarks and queues a job per benchmark.
//
//   run                 the columns of the run: RepositoryName, SuiteName, SuiteId, GridName, Name,
//                       TeamsNotificationUrl, Artifacts, GroupRunId;
//   benchmarksPaths     the benchmarks to register, as paths of the repository;
//   localRepositoryDir  the clone their descriptions are read from.
//
// A benchmark that can not be registered is only reported, in `failedRegistrations`. When not a single
// benchmark could be queued nothing would ever complete the run, so it is removed again and `benchmarksRun`
// comes back null.
async function createBenchmarksRun(run, benchmarksPaths, localRepositoryDir) {
  const benchmarksRun = await BenchmarksRun.create({
    ...run,
    OverallCreationTimestamp: new Date(),
    OverallStatus: 'queued'
  });

  let queuedCount = 0;
  const failedRegistrations = [];

  await Promise.all(benchmarksPaths.map(async (benchmarkPath) => {
    try {
      const benchmarkConfig = readBenchmarkDescription(localRepositoryDir, benchmarkPath);

      // One benchmark per path of the repository, whatever suite it is scheduled with (see
      // benchmarks-identity.js).
      const benchmark = await findOrCreateBenchmark(run.RepositoryName, benchmarkPath, benchmarkConfig);

      const result = await BenchmarkResult.create({ BenchmarksRunId: benchmarksRun.Id, BenchmarkId: benchmark.Id, Status: 'queued', ExecutionStartTimestamp: null, ExecutionEndTimestamp: null, ExecutionOutput: null, Results: null });

      await MicroJobsQueue.create({ Type: 'bench', Status: 'queued', GridName: run.GridName, RunId: benchmarksRun.Id, ResultId: result.Id, Priority: rankOfRunPriority(benchmarksRun.Priority) });
      queuedCount++;
    } catch (error) {
      // TODO: Should be in single transaction together with benchmarks run creation, if errors happen anywhere, we can't leave state inconsistent
      console.error(`Failed to register benchmark: ${error}`);
      failedRegistrations.push({ path: benchmarkPath, error: error.message });
    }
  }));

  if (queuedCount === 0) {
    await benchmarksRun.destroy();
    return { benchmarksRun: null, queuedCount, failedRegistrations };
  }

  return { benchmarksRun, queuedCount, failedRegistrations };
}

module.exports = {
  selectBenchmarksOfSuite,
  readBenchmarksOfFileSuite,
  createBenchmarksRun
};

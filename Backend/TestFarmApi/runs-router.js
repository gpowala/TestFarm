// What can be done to a run that has been scheduled, other than cancelling a tests run (which is in
// server.js, where it has always been): changing its priority, and cancelling a benchmarks run.
//
// Like scheduling and cancelling, these are open to callers without a login session, so that a pipeline
// can raise the priority of the run it has just scheduled.

const express = require('express');
const router = express.Router();

const { TestRun, BenchmarksRun } = require('./database');
const { RUN_PRIORITIES, parseRunPriority, setRunPriority } = require('./run-priority');
const { cancelBenchmarksRun } = require('./benchmarks-completion');

// Statuses of a run that still has work in the queue or on a host. Only such a run can be reprioritised
// or cancelled: either would be a lie about a run that has ended.
const ACTIVE_RUN_STATUSES = ['queued', 'running'];

// PUT { Priority: 'normal' | 'high' }. `what` names the run in messages.
function changePriority(model, jobType, what, idParameter) {
  return async (req, res) => {
    const runId = parseInt(req.params[idParameter]);

    try {
      const priority = parseRunPriority(req.body ? req.body.Priority : undefined);
      if (!priority) {
        return res.status(400).json({ error: `Priority must be one of: ${RUN_PRIORITIES.join(', ')}.` });
      }

      const run = Number.isInteger(runId) ? await model.findByPk(runId) : null;
      if (!run) {
        return res.status(404).json({ error: `${what} not found` });
      }

      if (!ACTIVE_RUN_STATUSES.includes(run.OverallStatus)) {
        return res.status(409).json({ error: `${what} has ended (${run.OverallStatus}); its priority can no longer be changed.` });
      }

      await setRunPriority(run, jobType, priority);

      res.status(200).json({ Id: run.Id, Priority: run.Priority });
    } catch (error) {
      console.error(`Error changing the priority of a run:`, error);
      res.status(500).json({ error: 'Internal Server Error', details: error.message });
    }
  };
}

router.put('/tests-run-priority/:testsRunId', changePriority(TestRun, 'test', 'Tests run', 'testsRunId'));
router.put('/benchmarks-run-priority/:benchmarksRunId', changePriority(BenchmarksRun, 'bench', 'Benchmarks run', 'benchmarksRunId'));

// Cancels a benchmarks run, as /cancel-tests-run cancels a tests run: its benchmarks that have not
// finished become 'canceled' and their jobs leave the queue. A benchmark that a host is executing right
// now is not interrupted; when it reports back it stays cancelled.
router.get('/cancel-benchmarks-run/:benchmarksRunId', async (req, res) => {
  const benchmarksRunId = parseInt(req.params.benchmarksRunId);

  try {
    const benchmarksRun = Number.isInteger(benchmarksRunId) ? await BenchmarksRun.findByPk(benchmarksRunId) : null;
    if (!benchmarksRun) {
      return res.status(404).json({ message: 'Benchmarks run not found' });
    }

    // A run that has completed keeps its results and its status.
    if (!ACTIVE_RUN_STATUSES.includes(benchmarksRun.OverallStatus)) {
      return res.status(409).json({ message: `Benchmarks run has ended (${benchmarksRun.OverallStatus}); there is nothing to cancel.` });
    }

    // Its unfinished benchmarks, its queued jobs - and, for a run of a group run, the status of that.
    await cancelBenchmarksRun(benchmarksRun);

    res.status(200).json({ message: 'Benchmarks run canceled successfully' });
  } catch (error) {
    console.error('Error canceling benchmarks run:', error);
    res.status(500).json({ error: 'Internal Server Error', details: error.message });
  }
});

module.exports = router;

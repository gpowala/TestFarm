// Hiding runs.
//
// A tests run, a benchmarks run and a group run can be hidden: a hidden run is left out of the list of
// runs unless hidden ones are asked for ("Show hidden" on the page). It is how a list is kept readable -
// the run that was scheduled by mistake, the twenty attempts at getting a pipeline right - without losing
// anything: a hidden run keeps its results, its page, its links and its place in the history of its tests,
// and showing it again is the same switch.
//
// Hiding a group run hides the runs it consists of in their lists as well, and showing it again shows
// them: somebody who clears a group run out of the way does not expect its six runs to stay behind. A run
// of a group run can still be hidden or shown on its own afterwards.

const { TestRun, BenchmarksRun, GroupRun } = require('./database');

// What the lists are asked with: showHidden=true lists hidden runs beside the others.
function wantsHiddenRuns(value) {
  return value === true || value === 'true' || value === '1';
}

// The value of Hidden as sent with a request: true or false, and null for anything else.
function parseHidden(value) {
  return typeof value === 'boolean' ? value : null;
}

async function setRunHidden(run, hidden) {
  if (Boolean(run.Hidden) !== hidden) {
    run.Hidden = hidden;
    await run.save();
  }
  return run;
}

// Hides or shows a group run together with its runs. Returns how many runs changed with it.
async function setGroupRunHidden(groupRun, hidden) {
  await setRunHidden(groupRun, hidden);

  const [testsRuns] = await TestRun.update({ Hidden: hidden }, { where: { GroupRunId: groupRun.Id, Hidden: !hidden } });
  const [benchmarksRuns] = await BenchmarksRun.update({ Hidden: hidden }, { where: { GroupRunId: groupRun.Id, Hidden: !hidden } });

  return { groupRun, changedRuns: (testsRuns || 0) + (benchmarksRuns || 0) };
}

module.exports = {
  wantsHiddenRuns,
  parseHidden,
  setRunHidden,
  setGroupRunHidden
};

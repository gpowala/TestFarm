const axios = require('axios');

const { sequelize, Grid, Host, TestRun, Test, TestResult, TestResultDiff, Repository, GroupRun, BenchmarksRun, BenchmarkResult } = require('./database');

const { appSettings } = require('./appsettings');
const { RUN_KIND_TEMP, TEMP_RUN_LABEL } = require('./tests-list');

async function sendTestRunCompletionMessageToTeams(testRunId) {
  const testRun = await TestRun.findByPk(testRunId);

  const counts = await TestResult.findAll({
    where: {
      testRunId: testRunId
    },
    attributes: [
      'Status',
      [sequelize.fn('COUNT', sequelize.col('Id')), 'count']
    ],
    group: ['Status']
  });

  const statusCounts = {
    queued: 0,
    running: 0,
    passed: 0,
    failed: 0,
    error: 0
  };

  counts.forEach(result => {
    const status = result.getDataValue('Status');
    const count = parseInt(result.getDataValue('count'), 10);
    if (statusCounts.hasOwnProperty(status)) {
      statusCounts[status] = count;
    }
  });
  
  if (statusCounts['queued'] > 0 || statusCounts['running'] > 0 || testRun.TeamsNotificationUrl === null)
    return;

  console.log(statusCounts);

  // Same rule as the run's OverallStatus (see /complete-test): a test that
  // could not be executed ('error') fails the run just like a failed one.
  const messageHeader = statusCounts.failed + statusCounts.error > 0
    ? `<span style='color:red; font-size:larger;'><b>Test Run FAILED!</b></span><br><br>`
    : `<span style='color:green; font-size:larger;'><b>Test Run PASSED!</b></span><br><br>`;

  let messageBody = '';
  
  messageBody += `<b>Test Run Name:</b> ${testRun.Name}<br>`;
  messageBody += `<b>Creation Timestamp:</b> ${testRun.CreationTimestamp}<br><br>`;

  messageBody += `<b>Grid Name:</b> ${testRun.GridName}<br>`;
  messageBody += `<b>Repository Name:</b> ${testRun.RepositoryName}<br>`;
  // An ad-hoc list of tests has no suite; say so, and how many tests it was.
  const suiteLine = testRun.Kind === RUN_KIND_TEMP
    ? `${TEMP_RUN_LABEL} (${statusCounts['passed'] + statusCounts['failed'] + statusCounts['error']} tests)`
    : testRun.SuiteName;
  messageBody += `<b>Suite Name:</b> ${suiteLine}<br>`;
  messageBody += `<b>Tests Branch:</b> ${testRun.Branch}${testRun.Revision ? ` @ ${testRun.Revision.slice(0, 8)}` : ''}<br><br>`;

  const errorsSummary = statusCounts.error > 0 ? ` | <b>Errors</b>: ${statusCounts.error}` : '';
  messageBody += `<b>Total:</b> ${statusCounts['passed'] + statusCounts['failed'] + statusCounts['error']} | <b>Passed</b>: ${statusCounts['passed']} | <b>Failed</b>: ${statusCounts['failed']}${errorsSummary}<br><br>`;
  messageBody += `Check results: <a href='${appSettings.teams.resultsUrl}/${testRunId}'>${appSettings.teams.resultsUrl}/${testRunId}</a>`;

  const payload = {
    "messages": [
      messageHeader + messageBody
    ]
  };

  try {
    const response = await axios.post(testRun.TeamsNotificationUrl, payload);
    console.log('Teams message sent:', response.status);
  } catch (error) {
    console.error('Error sending Teams message:', error);
  }
}

// Where a group run is shown in the web. Taken from the settings when they say so (teams.groupResultsUrl);
// otherwise it is the page next to the one a single run is shown on.
function groupRunUrl(groupRunId) {
  const base = appSettings.teams.groupResultsUrl
    || String(appSettings.teams.resultsUrl || '').replace(/tests-run-results\/?$/, 'group-runs');
  return `${base}/${groupRunId}`;
}

// Where a benchmarks run is shown in the web: from the settings when they say so
// (teams.benchmarksResultsUrl), otherwise the page next to the one a tests run is shown on.
function benchmarksRunUrl(benchmarksRunId) {
  const base = appSettings.teams.benchmarksResultsUrl
    || String(appSettings.teams.resultsUrl || '').replace(/tests-run-results\/?$/, 'benchmarks-run-results');
  return `${base}/${benchmarksRunId}`;
}

// One message for a whole group run, sent when the last of its runs has finished: the outcome of the group
// and, per suite, where it ran and how it ended. The runs of a group run send no message of their own.
async function sendGroupRunCompletionMessageToTeams(groupRunId) {
  const groupRun = await GroupRun.findByPk(groupRunId);
  if (!groupRun || !groupRun.TeamsNotificationUrl) {
    return;
  }

  const runs = (await TestRun.findAll({ where: { GroupRunId: groupRunId } })).sort((a, b) => a.Id - b.Id);
  const benchmarksRuns = (await BenchmarksRun.findAll({ where: { GroupRunId: groupRunId } })).sort((a, b) => a.Id - b.Id);

  const outcome = { passed: ['green', 'PASSED'], failed: ['red', 'FAILED'], canceled: ['gray', 'CANCELED'] }[groupRun.OverallStatus];
  if (!outcome) {
    return;   // still under way
  }

  let message = `<span style='color:${outcome[0]}; font-size:larger;'><b>Group Run ${outcome[1]}!</b></span><br><br>`;
  message += `<b>Group Run Name:</b> ${groupRun.Name}<br>`;
  message += `<b>Group:</b> ${groupRun.GroupName}<br><br>`;

  for (const run of runs) {
    const results = await TestResult.findAll({ where: { TestRunId: run.Id }, attributes: ['Id', 'Status'] });
    const count = (status) => results.filter(result => result.Status === status).length;
    const errors = count('error');

    message += `<b>${run.SuiteName}</b> (${run.RepositoryName}, ${run.Branch}, grid ${run.GridName}): <b>${String(run.OverallStatus).toUpperCase()}</b>`;
    message += ` - Total: ${count('passed') + count('failed') + errors} | Passed: ${count('passed')} | Failed: ${count('failed')}${errors > 0 ? ` | Errors: ${errors}` : ''}`;
    message += ` - <a href='${appSettings.teams.resultsUrl}/${run.Id}'>results</a><br>`;
  }

  // Benchmarks have no verdict: a run says how many of its benchmarks completed.
  for (const run of benchmarksRuns) {
    const results = await BenchmarkResult.findAll({ where: { BenchmarksRunId: run.Id }, attributes: ['Id', 'Status'] });
    const completed = results.filter(result => result.Status === 'completed').length;

    message += `<b>${run.SuiteName}</b> (${run.RepositoryName}, benchmarks, grid ${run.GridName}): <b>${String(run.OverallStatus).toUpperCase()}</b>`;
    message += ` - Benchmarks: ${results.length} | Completed: ${completed}`;
    message += ` - <a href='${benchmarksRunUrl(run.Id)}'>results</a><br>`;
  }

  const url = groupRunUrl(groupRunId);
  message += `<br>Check the group run: <a href='${url}'>${url}</a>`;

  try {
    const response = await axios.post(groupRun.TeamsNotificationUrl, { messages: [message] });
    console.log('Teams message sent:', response.status);
  } catch (error) {
    console.error('Error sending Teams message:', error);
  }
}

module.exports = {
  sendTestRunCompletionMessageToTeams,
  sendGroupRunCompletionMessageToTeams
};
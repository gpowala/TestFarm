const axios = require('axios');

const { sequelize, Grid, Host, TestRun, Test, TestResult, TestResultDiff, Repository } = require('./database');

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

module.exports = {
  sendTestRunCompletionMessageToTeams
};
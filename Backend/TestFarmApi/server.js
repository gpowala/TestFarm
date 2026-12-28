const { appSettings } = require('./appsettings');

const express = require('express');
const cookieParser = require('cookie-parser');
const { Sequelize } = require('sequelize');
const { sequelize, MicroJobsQueue, Grid, Host, TestRun, Test, TestResult, TestResultDiff, Repository, BenchmarksRun, BenchmarkResult, Benchmark, Artifact, User, GroupRun } = require('./database');
const gridsRouter = require('./grids-router');
const repositoriesRouter = require('./reporitories-router');
const testsRunsRouter = require('./tests-router');
const artifactsRouter = require('./artifacts-router');
const rebaselineRouter = require('./rebaseline-router');
const tagsRouter = require('./tags-router');
const suitesRouter = require('./suites-router');
const groupsRouter = require('./groups-router');
const runsRouter = require('./runs-router');
const notesRouter = require('./notes-router');
const workItemsRouter = require('./work-items-router');
const { runPriorityOf } = require('./run-priority');
const { wantsHiddenRuns } = require('./runs-visibility');
const { TOPOLOGY_SINGLE, isClientServer, preparationsOfRun } = require('./run-preparations');
const { NOTE_SUBJECT_TEST, NOTE_SUBJECT_TEST_RESULT, currentNotesOf, withArtifactNotes } = require('./notes');
const { workItemsOfTests } = require('./work-items');
const { groupRunsOfRuns } = require('./group-runs');
const { cancelTestsRun } = require('./tests-completion');
const { tagsOfTests } = require('./tests-tags');
const authRouter = require('./auth-router');
const swaggerJsdoc = require('swagger-jsdoc');
const swaggerUi = require('swagger-ui-express');
const cors = require('cors');
const app = express();
const port = 3000;

app.use(express.json());
app.use(cookieParser());
app.use(cors({
  origin: true,
  credentials: true
}));

app.use(express.json({ limit: '100mb' }));
app.use(express.urlencoded({ limit: '100mb', extended: true }));

const swaggerOptions = {
  definition: {
    openapi: '3.0.0',
    info: {
      title: 'Test Farm API',
      version: '1.0.0',
      description: 'API for managing test farm',
    },
  },
  apis: ['./grids-router.js', './server.js', './auth-router.js']
};

const { parseBehaveTestsResults, parseSpecFlowTestsResults, unescapeXmlString } = require('./examples/results-parsers');

const axios = require('axios');

async function sendTeamsMessage(webhookUrl, messages, actions) {
	const payload = {
        "type": "message",
        "attachments": [{
              "contentType": "application/vnd.microsoft.card.adaptive",
              "content": {
                "type": "AdaptiveCard",
                "version": "1.2",
                "body": [title, message],
                "actions": actions
              }
            }
        ],
        "sections": [],
        "potentialAction": []
    };

  try {
    const response = await axios.post(webhookUrl, payload);
    console.log('Teams message sent:', response.status);
  } catch (error) {
    console.error('Error sending Teams message:', error);
  }
}

async function notifyTeamsOnNewTestsRunPublished(testRunId, testRunName, testRunResults) {
  if (appSettings.teams.enabled) {
    const failedResultsCount = testRunResults.filter(result => result.status.toLowerCase() !== 'passed').length;

    const title = {
		"type": "TextBlock",
		"weight": "Bolder",
		"text": `Test Run Results: ${testRunName} [${testRunId}]`,
		"color": failedResultsCount > 0 ? "Attention" : "Good",
		"wrap": false
	};
	
	const actions = [
		{
            "type": "Action.OpenUrl",
            "title": "View",
            "url": `${appSettings.teams.resultsUrl}/${testRunId}`
        }
	];
    
	let message = {};
	
    if (failedResultsCount > 0) {
      message = {
		"type": "TextBlock",
		"text": `Failed tests: ${failedResultsCount}/${testRunResults.length}! [view results](${appSettings.teams.resultsUrl}/${testRunId})`,
		"color": "Attention",
		"wrap": false
	  };
    } else {
		message = {
		"type": "TextBlock",
		"text": `All tests passed! Total tests run: ${testRunResults.length}. [view results](${appSettings.teams.resultsUrl}/${testRunId})`,
		"color": "Good",
		"wrap": false
	  };
    }

    return await sendTeamsMessage(appSettings.teams.webhookUrl, title, message);
  }
}

/**
 * @swagger
 * /upload-behave-tests-results:
 *   post:
 *     summary: Upload and process Behave test results
 *     tags: [Tests]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required:
 *               - testRunName
 *               - xmlString
 *             properties:
 *               testRunName:
 *                 type: string
 *                 description: Test run name
 *               xmlString:
 *                 type: string
 *                 description: XML string containing test results (escaped)
 *     responses:
 *       200:
 *         description: Test results uploaded and processed successfully
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 message:
 *                   type: string
 *       400:
 *         description: Bad request
 *       500:
 *         description: Internal server error
 */
app.post('/upload-behave-tests-results', async (req, res) => {
  try {
    const { testRunName, resultsXml } = req.body;

    if (!resultsXml) {
      return res.status(400).send('No XML string provided.');
    }

    let parsedResults = parseBehaveTestsResults(unescapeXmlString(resultsXml));

    const testRun = await TestRun.create({
      Name: testRunName,
      CreationTimestamp: new Date()
    });

    for (const result of parsedResults) {
      let test = await Test.findOne({ where: { Name: result.name } });
      if (!test) {
        test = await Test.create({
          Name: result.name,
          CreationTimestamp: new Date()
        });
      }

      await TestResult.create({
        TestRunId: testRun.Id,
        TestId: test.Id,
        Status: result.status,
        ExecutionTime: new Date(),
        ExecutionOutput: result.executionOutput
      });
    }

    await notifyTeamsOnNewTestsRunPublished(testRun.Id, testRunName, parsedResults);
    res.status(200).json({ message: 'Tests results uploaded and processed successfully' });
  } catch (error) {
    console.error('Error processing tests results:', error);
    res.status(500).send('Error processing tests results');
  }
});

/**
 * @swagger
 * /upload-specflow-tests-results:
 *   post:
 *     summary: Upload and process SpecFlow test results
 *     tags: [Tests]
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required:
 *               - testRunName
 *               - xmlString
 *             properties:
 *               testRunName:
 *                 type: string
 *                 description: Test run name
 *               xmlString:
 *                 type: string
 *                 description: XML string containing test results (escaped)
 *     responses:
 *       200:
 *         description: Test results uploaded and processed successfully
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 message:
 *                   type: string
 *       400:
 *         description: Bad request
 *       500:
 *         description: Internal server error
 */
app.post('/upload-specflow-tests-results', async (req, res) => {
  try {
    const { testRunName, resultsXml } = req.body;

    if (!resultsXml) {
      return res.status(400).send('No XML string provided.');
    }

    let parsedResults = parseSpecFlowTestsResults(unescapeXmlString(resultsXml));

    const testRun = await TestRun.create({
      Name: testRunName,
      CreationTimestamp: new Date()
    });

    for (const result of parsedResults) {
      let test = await Test.findOne({ where: { Name: result.name } });
      if (!test) {
        test = await Test.create({
          Name: result.name,
          CreationTimestamp: new Date()
        });
      }
      console.log('Parsed result:', result.executionOutput);

      await TestResult.create({
        TestRunId: testRun.Id,
        TestId: test.Id,
        Status: result.status,
        ExecutionTime: new Date(),
        ExecutionOutput: result.executionOutput
      });
    }

    await notifyTeamsOnNewTestsRunPublished(testRun.Id, testRunName, parsedResults);
    res.status(200).json({ message: 'Tests results uploaded and processed successfully' });
  } catch (error) {
    console.error('Error processing tests results:', error);
    res.status(500).send('Error processing tests results');
  }
});

/**
 * @swagger
 * /tests-runs/{limit}:
 *   get:
 *     summary: Fetch test runs with optional limit
 *     tags: [Tests]
 *     parameters:
 *       - in: path
 *         name: limit
 *         schema:
 *           type: integer
 *         required: true
 *         description: Number of test runs to return
 *     responses:
 *       200:
 *         description: Successfully retrieved test runs
 *         content:
 *           application/json:
 *             schema:
 *               type: array
 *               items:
 *                 type: object
 *                 properties:
 *                   Id:
 *                     type: integer
 *                   Name:
 *                     type: string
 *                   CreationTimestamp:
 *                     type: string
 *                     format: date-time
 *                   EndTime:
 *                     type: string
 *                     format: date-time
 *       500:
 *         description: Internal server error
 */
// showHidden=true lists hidden runs beside the others (see runs-visibility.js).
app.get('/tests-runs', async (req, res) => {
  try {
    const { name, timespan, result, limit } = req.query;
    
    let whereClause = {};

    if (!wantsHiddenRuns(req.query.showHidden)) {
      whereClause.Hidden = false;
    }
    
    if (name) {
      whereClause.Name = {
        [Sequelize.Op.like]: `%${name}%`
      };
    }

    if (result && result !== 'all') {
      whereClause.OverallStatus = {
        [Sequelize.Op.eq]: result
      };
    }
    
    if (timespan && timespan !== '-1') {
      const timeSpanHours = parseInt(timespan);
      whereClause.OverallCreationTimestamp = {
        [Sequelize.Op.gte]: new Date(Date.now() - timeSpanHours * 60 * 60 * 1000)
      };
    }

    const testRuns = await TestRun.findAll({
      attributes: [
        'Id', 
        'RepositoryName',
        'SuiteName',
        'SuiteId',
        'Kind',
        'SourceTestsRunId',
        'GroupRunId',
        'Branch',
        'Revision',
        'GridName',
        'Priority',
        'Parallel',
        'Hidden',
        'Topology',
        'ServerGridName',
        'Name',
        'OverallCreationTimestamp',
        'OverallStatus'
      ],
      where: whereClause,
      order: [['Id', 'DESC']],
      limit: limit ? parseInt(limit) : 500
    });

    // A run that is part of a group run carries what the list needs to mark it as such: the group run's
    // name and its one status.
    const groupRunsById = await groupRunsOfRuns(testRuns);

    res.status(200).json(testRuns.map(run => ({ ...run.toJSON(), Priority: runPriorityOf(run.Priority), GroupRun: groupRunsById.get(run.GroupRunId) || null })));
  } catch (error) {
    console.error('Error fetching test runs:', error);
    res.status(500).send('Error fetching test runs');
  }
});

// showHidden=true lists hidden runs beside the others, as for tests runs.
app.get('/benchmarks-runs', async (req, res) => {
  try {
    const { name, timespan, result, limit } = req.query;
    
    let whereClause = {};

    if (!wantsHiddenRuns(req.query.showHidden)) {
      whereClause.Hidden = false;
    }
    
    if (name) {
      whereClause.Name = {
        [Sequelize.Op.like]: `%${name}%`
      };
    }

    if (result && result !== 'all') {
      whereClause.OverallStatus = {
        [Sequelize.Op.eq]: result
      };
    }
    
    if (timespan && timespan !== '-1') {
      const timeSpanHours = parseInt(timespan);
      whereClause.OverallCreationTimestamp = {
        [Sequelize.Op.gte]: new Date(Date.now() - timeSpanHours * 60 * 60 * 1000)
      };
    }

    const benchmarksRuns = await BenchmarksRun.findAll({
      attributes: [
        'Id', 
        'RepositoryName',
        'SuiteName',
        'SuiteId',
        'GroupRunId',
        'GridName',
        'Priority',
        'Hidden',
        'Name',
        'OverallCreationTimestamp',
        'OverallStatus'
      ],
      where: whereClause,
      order: [['Id', 'DESC']],
      limit: limit ? parseInt(limit) : 500
    });

    // As for tests runs: a run that is part of a group run carries the group run's name and status.
    const groupRunsById = await groupRunsOfRuns(benchmarksRuns);

    res.status(200).json(benchmarksRuns.map(run => ({ ...run.toJSON(), Priority: runPriorityOf(run.Priority), GroupRun: groupRunsById.get(run.GroupRunId) || null })));
  } catch (error) {
    console.error('Error fetching benchmarks runs:', error);
    res.status(500).send('Error fetching benchmarks runs');
  }
});

app.get('/benchmarks-run-details/:benchmarksRunId', async (req, res) => {
  try {
    const benchmarksRunId = parseInt(req.params.benchmarksRunId);

    const benchmarksRun = await BenchmarksRun.findByPk(benchmarksRunId);
    if (!benchmarksRun) {
      return res.status(404).json({ message: 'Benchmarks run not found' });
    }

    const benchmarksResults = await BenchmarkResult.findAll({
      where: { BenchmarksRunId: benchmarksRunId },
      attributes: ['Id', 'Status', 'ExecutionStartTimestamp', 'ExecutionEndTimestamp']
    });

    const totalBenchmarks = benchmarksResults.length;
    const completedBenchmarks = benchmarksResults.filter(r => r.Status.toLowerCase() === 'completed').length;
    // Benchmarks of a run that was cancelled, on its own or as part of its group run.
    const canceledBenchmarks = benchmarksResults.filter(r => r.Status.toLowerCase() === 'canceled').length;
    const queuedBenchmarks = benchmarksResults.filter(r => r.Status.toLowerCase() === 'queued').length;
    const runningBenchmarks = benchmarksResults.filter(r => r.Status.toLowerCase() === 'running').length;

    // calculate overall start, end and total duration of the tests run
    const startTimes = benchmarksResults
      .filter(r => r.ExecutionStartTimestamp)
      .map(r => new Date(r.ExecutionStartTimestamp).getTime());

    let overallStart, overallEnd, totalDurationMs;

    if (queuedBenchmarks > 0 || runningBenchmarks > 0) {
      const minStartMs = Math.min(...startTimes);
      overallStart = new Date(minStartMs);
      
      // Skip calculating overall end and duration when there are queued or running tests
      overallEnd = null;
      totalDurationMs = null;
    } else {
      const endTimes = benchmarksResults
        .filter(r => r.ExecutionEndTimestamp)
        .map(r => new Date(r.ExecutionEndTimestamp).getTime());

      const minStartMs = Math.min(...startTimes);
      const maxEndMs = Math.max(...endTimes);

      overallStart = new Date(minStartMs);
      overallEnd = new Date(maxEndMs);
      totalDurationMs = maxEndMs - minStartMs;
    }

    const artifacts = await Artifact.findAll({
      where: { Id: { [Sequelize.Op.in]: benchmarksRun.Artifacts || [] } }
    });

    // A run that is part of a group run names it.
    const groupRun = benchmarksRun.GroupRunId
      ? (await groupRunsOfRuns([benchmarksRun])).get(benchmarksRun.GroupRunId) || null
      : null;

    const formattedDetails = {
      Id: benchmarksRun.Id,
      Name: benchmarksRun.Name,
      // Each build with the note people wrote on it.
      Artifacts: await withArtifactNotes(artifacts),
      RepositoryName: benchmarksRun.RepositoryName,
      SuiteName: benchmarksRun.SuiteName,
      // Set when the suite is defined in the web; null for a suite of benchmarks.testfarm.
      SuiteId: benchmarksRun.SuiteId,
      GroupRunId: benchmarksRun.GroupRunId,
      GroupRun: groupRun,
      GridName: benchmarksRun.GridName,
      // 'normal' or 'high': changed with PUT /benchmarks-run-priority/:id while the run has not ended.
      Priority: runPriorityOf(benchmarksRun.Priority),
      // Left out of the list of runs unless hidden ones are asked for (PUT /benchmarks-run-hidden/:id).
      Hidden: Boolean(benchmarksRun.Hidden),
      OverallCreationTimestamp: benchmarksRun.OverallCreationTimestamp,
      OverallStatus: benchmarksRun.OverallStatus,

      OverallExecutionStartTimestamp: overallStart,
      OverallExecutionEndTimestamp: overallEnd,
      TotalDurationMs: totalDurationMs,

      TotalBenchmarks: totalBenchmarks,
      CompletedBenchmarks: completedBenchmarks,
      QueuedBenchmarks: queuedBenchmarks,
      RunningBenchmarks: runningBenchmarks,
      CanceledBenchmarks: canceledBenchmarks
    };

    res.status(200).json(formattedDetails);
  } catch (error) {
    console.error('Error fetching benchmarks run details:', error);
    res.status(500).send('Error fetching benchmarks run details');
  }
});

app.get('/benchmarks-run-results/:benchmarksRunId', async (req, res) => {
  try {
    const benchmarksRunId = parseInt(req.params.benchmarksRunId);

    const benchmarksRun = await BenchmarksRun.findByPk(benchmarksRunId);
    if (!benchmarksRun) {
      return res.status(404).json({ message: 'Benchmarks run not found' });
    }

    const benchmarksResults = await BenchmarkResult.findAll({
      where: { BenchmarksRunId: benchmarksRunId },
      attributes: ['Id', 'BenchmarkId', 'Status', 'ExecutionStartTimestamp', 'ExecutionEndTimestamp'],
      include: [
        {
          model: Benchmark,
          as: 'Benchmark',
          attributes: ['Name', 'RepositoryName', 'SuiteName', 'Path', 'Owner']
        }
      ],
      order: [['ExecutionStartTimestamp', 'ASC']]
    });

    // A benchmark belongs to no suite any more (it is identified by repository and path); the suite of
    // a result is the suite its run - found above - was scheduled with.
    const formattedResults = benchmarksResults.map(result => ({
      Id: result.Id,
      BenchmarkId: result.BenchmarkId,
      BenchmarkName: result.Benchmark.Name,
      BenchmarkRepositoryName: result.Benchmark.RepositoryName,
      BenchmarkSuiteName: benchmarksRun ? benchmarksRun.SuiteName : null,
      BenchmarkPath: result.Benchmark.Path,
      BenchmarkOwner: result.Benchmark.Owner,
      Status: result.Status,
      ExecutionStartTimestamp: result.ExecutionStartTimestamp,
      ExecutionEndTimestamp: result.ExecutionEndTimestamp,
      ExecutionOutput: result.ExecutionOutput
    }));

    res.status(200).json(formattedResults);
  } catch (error) {
    console.error('Error fetching benchmarks results:', error);
    res.status(500).send('Error fetching benchmarks results');
  }
});

app.get('/benchmark-result-details/:benchmarkResultId', async (req, res) => {
  try {
    const benchmarkResultId = parseInt(req.params.benchmarkResultId);

    const benchmarkResult = await BenchmarkResult.findByPk(benchmarkResultId);
    if (!benchmarkResult) {
      return res.status(404).json({ message: 'Benchmark result not found' });
    }

    const formattedResult = {
      Id: benchmarkResult.Id,
      BenchmarkId: benchmarkResult.BenchmarkId,
      Status: benchmarkResult.Status,
      ExecutionStartTimestamp: benchmarkResult.ExecutionStartTimestamp,
      ExecutionEndTimestamp: benchmarkResult.ExecutionEndTimestamp,
      ExecutionOutput: benchmarkResult.ExecutionOutput,
      Results: benchmarkResult.Results
    };

    res.status(200).json(formattedResult);
  } catch (error) {
    console.error('Error fetching benchmark result details:', error);
    res.status(500).send('Error fetching benchmark result details');
  }
});

/**
 * @swagger
 * /tests-run-results/{testsRunId}:
 *   get:
 *     summary: Fetch tests results for a specific tests run
 *     tags: [Tests]
 *     parameters:
 *       - in: path
 *         name: testsRunId
 *         required: true
 *         schema:
 *           type: integer
 *         description: ID of the tests run
 *     responses:
 *       200:
 *         description: Successfully retrieved tests results
 *         content:
 *           application/json:
 *             schema:
 *               type: array
 *               items:
 *                 type: object
 *                 properties:
 *                   Id:
 *                     type: integer
 *                   TestId:
 *                     type: integer
 *                   TestName:
 *                     type: string
 *                   Status:
 *                     type: string
 *                   TestTags:
 *                     type: array
 *                     items:
 *                       type: string
 *                     description: Tags of the test; always empty for a child test
 *                   StatusReason:
 *                     type: string
 *                     nullable: true
 *                     description: One-line explanation of the status, e.g. why the test ended in error
 *                   Hostname:
 *                     type: string
 *                     nullable: true
 *                     description: Host that executed the test
 *                   ExecutionTime:
 *                     type: string
 *                     format: date-time
 *                   ExecutionOutput:
 *                     type: string
 *       404:
 *         description: Tests run not found
 *       500:
 *         description: Internal server error
 */
app.get('/tests-run-results/:testsRunId', async (req, res) => {
  try {
    const testsRunId = parseInt(req.params.testsRunId);
    
    const testsRun = await TestRun.findByPk(testsRunId);
    if (!testsRun) {
      return res.status(404).json({ message: 'Tests run not found' });
    }

    const testsResults = await TestResult.findAll({
      where: { TestRunId: testsRunId },
      attributes: ['Id', 'TestId', 'Status', 'StatusReason', 'FailureHash', 'Hostname', 'ExecutionOutput', 'ExecutionStartTimestamp', 'ExecutionEndTimestamp'],
      include: [
        {
          model: Test,
          as: 'Test',
          attributes: ['Name', 'RepositoryName', 'Path', 'Owner', 'ParentTestId', 'Type']
        },
        {
          model: TestResultDiff,
          as: 'TestsResultsDiffs',
          attributes: ['Id', 'TestResultId', 'Name', 'Status'],
          required: false
        }
      ],
      order: [['ExecutionStartTimestamp', 'ASC']]
    });

    // Tags belong to tests of the repository; a child test has none (its runner is what a suite selects).
    const tagsByTestId = await tagsOfTests(testsResults.filter(result => !result.Test.ParentTestId).map(result => result.TestId));

    // What people attached: a note on this result, a note on the test (the same in every run), and the
    // work items the test is linked to.
    const testIds = testsResults.map(result => result.TestId);
    const resultNotes = await currentNotesOf(NOTE_SUBJECT_TEST_RESULT, testsResults.map(result => result.Id));
    const testNotes = await currentNotesOf(NOTE_SUBJECT_TEST, testIds);
    const workItemsByTestId = await workItemsOfTests(testIds);

    const formattedResults = testsResults.map(result => ({
      Id: result.Id,
      TestId: result.TestId,
      TestTags: tagsByTestId.get(result.TestId) ?? [],
      TestNote: testNotes.get(result.TestId) || null,
      TestWorkItems: workItemsByTestId.get(result.TestId) ?? [],
      Note: resultNotes.get(result.Id) || null,
      TestName: result.Test.Name,
      TestRepositoryName: result.Test.RepositoryName,
      // A test no longer belongs to a suite (it is identified by repository and path); the suite of a
      // result is the one its run was scheduled with - null for a run that was not scheduled from a suite.
      TestSuiteName: testsRun.SuiteName,
      TestPath: result.Test.Path,
      TestOwner: result.Test.Owner,
      TestParentTestId: result.Test.ParentTestId,
      TestType: result.Test.Type,
      Status: result.Status,
      StatusReason: result.StatusReason,
      // What went wrong as one value (see failure-hash.js); null for a result that did not fail.
      FailureHash: result.FailureHash,
      Hostname: result.Hostname,
      ExecutionStartTimestamp: result.ExecutionStartTimestamp,
      ExecutionEndTimestamp: result.ExecutionEndTimestamp,
      ExecutionOutput: result.ExecutionOutput,
      Diffs: result.TestsResultsDiffs
    }));

    res.status(200).json(formattedResults);
  } catch (error) {
    console.error('Error fetching test results:', error);
    res.status(500).send('Error fetching test results');
  }
});

app.get('/cancel-tests-run/:testsRunId', async (req, res) => {
  const testsRunId = parseInt(req.params.testsRunId);

  try {
    const testsRun = await TestRun.findByPk(testsRunId);

    if (!testsRun) {
      return res.status(404).json({ message: 'Test run not found' });
    }

    // Its unfinished tests, its queued jobs - and, for a run of a group run, the status of that.
    await cancelTestsRun(testsRun);

    res.status(200).json({ message: 'Test run canceled successfully' });
  } catch (error) {
    console.error('Error canceling test run:', error);
    res.status(500).json({ error: 'Internal Server Error', details: error.message });
  }
});

app.get('/tests-run-details/:testsRunId', async (req, res) => {
  try {
    const testsRunId = parseInt(req.params.testsRunId);
    
    const testsRun = await TestRun.findByPk(testsRunId);
    if (!testsRun) {
      return res.status(404).json({ message: 'Tests run not found' });
    }

    const testsResults = await TestResult.findAll({
      where: { TestRunId: testsRunId },
      attributes: ['Id', 'Status', 'ExecutionStartTimestamp', 'ExecutionEndTimestamp']
    });

    const totalTests = testsResults.length;
    const passedTests = testsResults.filter(r => r.Status.toLowerCase() === 'passed').length;
    const failedTests = testsResults.filter(r => r.Status.toLowerCase() === 'failed').length;
    // Tests that could not be executed at all (checkout, pre-step or runner failure).
    const errorTests = testsResults.filter(r => r.Status.toLowerCase() === 'error').length;
    const queuedTests = testsResults.filter(r => r.Status.toLowerCase() === 'queued').length;
    const runningTests = testsResults.filter(r => r.Status.toLowerCase() === 'running').length;

    // calculate overall start, end and total duration of the tests run
    const startTimes = testsResults
      .filter(r => r.ExecutionStartTimestamp)
      .map(r => new Date(r.ExecutionStartTimestamp).getTime());

    let overallStart, overallEnd, totalDurationMs;

    if (queuedTests > 0 || runningTests > 0) {
      const minStartMs = Math.min(...startTimes);
      overallStart = new Date(minStartMs);
      
      // Skip calculating overall end and duration when there are queued or running tests
      overallEnd = null;
      totalDurationMs = null;
    } else {
      const endTimes = testsResults
        .filter(r => r.ExecutionEndTimestamp)
        .map(r => new Date(r.ExecutionEndTimestamp).getTime());

      const minStartMs = Math.min(...startTimes);
      const maxEndMs = Math.max(...endTimes);

      overallStart = new Date(minStartMs);
      overallEnd = new Date(maxEndMs);
      totalDurationMs = maxEndMs - minStartMs;
    }

    const artifacts = await Artifact.findAll({
      where: { Id: { [Sequelize.Op.in]: testsRun.Artifacts || [] } }
    });

    // A rerun names the run its tests were picked from; a run lists the reruns made from it.
    const sourceTestsRun = testsRun.SourceTestsRunId
      ? await TestRun.findByPk(testsRun.SourceTestsRunId, { attributes: ['Id', 'Name', 'OverallStatus'] })
      : null;
    const reruns = await TestRun.findAll({
      where: { SourceTestsRunId: testsRun.Id },
      attributes: ['Id', 'Name', 'OverallStatus', 'OverallCreationTimestamp'],
      order: [['Id', 'ASC']]
    });

    // A run that is part of a group run names it.
    const groupRun = testsRun.GroupRunId
      ? await GroupRun.findByPk(testsRun.GroupRunId, { attributes: ['Id', 'Name', 'GroupId', 'GroupName', 'OverallStatus'] })
      : null;

    // A client-server run: the builds of its servers, and how far each host is with installing.
    const serverArtifacts = isClientServer(testsRun)
      ? await Artifact.findAll({ where: { Id: { [Sequelize.Op.in]: testsRun.ServerArtifacts || [] } } })
      : [];

    const formattedDetails = {
      Id: testsRun.Id,
      RepositoryName: testsRun.RepositoryName,
      SuiteName: testsRun.SuiteName,
      GroupRunId: testsRun.GroupRunId,
      GroupRun: groupRun ? { Id: groupRun.Id, Name: groupRun.Name, GroupId: groupRun.GroupId, GroupName: groupRun.GroupName, OverallStatus: groupRun.OverallStatus } : null,
      // Set when the suite is defined in the web; null for a suite of tests.testfarm and for a TEMP run.
      SuiteId: testsRun.SuiteId,
      // 'suite', or 'temp' for an ad-hoc list of tests (SuiteName is then null and the run shows as TEMP).
      Kind: testsRun.Kind,
      // Set for a rerun even when the source run itself is gone (SourceTestsRun is then null).
      SourceTestsRunId: testsRun.SourceTestsRunId,
      SourceTestsRun: sourceTestsRun ? { Id: sourceTestsRun.Id, Name: sourceTestsRun.Name, OverallStatus: sourceTestsRun.OverallStatus } : null,
      Reruns: reruns.map(rerun => ({ Id: rerun.Id, Name: rerun.Name, OverallStatus: rerun.OverallStatus, OverallCreationTimestamp: rerun.OverallCreationTimestamp })),
      Branch: testsRun.Branch,
      Revision: testsRun.Revision,
      Name: testsRun.Name,
      GridName: testsRun.GridName,
      // 'normal' or 'high': changed with PUT /tests-run-priority/:id while the run has not ended.
      Priority: runPriorityOf(testsRun.Priority),
      // Whether hosts may execute several tests of the run at once (see parallel-tests.js).
      Parallel: Boolean(testsRun.Parallel),
      // Left out of the list of runs unless hidden ones are asked for (PUT /tests-run-hidden/:id).
      Hidden: Boolean(testsRun.Hidden),
      // 'single', or 'client-server' (see run-preparations.js): GridName and Artifacts are then the
      // clients', and these are the servers' - with what each host that takes part has to install.
      Topology: testsRun.Topology || TOPOLOGY_SINGLE,
      ServerGridName: testsRun.ServerGridName || null,
      ServerArtifacts: await withArtifactNotes(serverArtifacts),
      Preparations: isClientServer(testsRun) ? await preparationsOfRun(testsRun.Id) : [],
      TeamsNotificationUrl: testsRun.TeamsNotificationUrl,
      OverallCreationTimestamp: testsRun.OverallCreationTimestamp,
      OverallStatus: testsRun.OverallStatus,
      // Each build with the note people wrote on it.
      Artifacts: await withArtifactNotes(artifacts),

      OverallExecutionStartTimestamp: overallStart,
      OverallExecutionEndTimestamp: overallEnd,
      TotalDurationMs: totalDurationMs,

      TotalTests: totalTests,
      PassedTests: passedTests,
      FailedTests: failedTests,
      ErrorTests: errorTests,
      QueuedTests: queuedTests,
      RunningTests: runningTests
    };

    res.status(200).json(formattedDetails);
  } catch (error) {
    console.error('Error fetching tests run details:', error);
    res.status(500).send('Error fetching tests run details');
  }
});

/**
 * @swagger
 * /test-history/{testId}:
 *   get:
 *     summary: Get test history for a specific test sorted by execution time
 *     tags: [Tests]
 *     parameters:
 *       - in: path
 *         name: testId
 *         required: true
 *         schema:
 *           type: integer
 *         description: ID of the test
 *     responses:
 *       200:
 *         description: Test history retrieved successfully
 *         content:
 *           application/json:
 *             schema:
 *               type: array
 *               items:
 *                 type: object
 *                 properties:
 *                   Id:
 *                     type: integer
 *                   TestRunId:
 *                     type: integer
 *                   TestRunName:
 *                     type: string
 *                   TestRunSuiteName:
 *                     type: string
 *                     nullable: true
 *                     description: Suite the run was scheduled with
 *                   TestRunKind:
 *                     type: string
 *                     description: suite, or temp for a run of an ad-hoc list of tests
 *                   TestRunBranch:
 *                     type: string
 *                   TestRunRevision:
 *                     type: string
 *                   Status:
 *                     type: string
 *                   FailureHash:
 *                     type: string
 *                     nullable: true
 *                     description: The same for results that failed in the same way
 *                   ExecutionStartTimestamp:
 *                     type: string
 *                     format: date-time
 *                   ExecutionEndTimestamp:
 *                     type: string
 *                     format: date-time
 *       404:
 *         description: Test not found
 *       500:
 *         description: Internal server error
 */
// Every result of a test, the newest first. An entry carries what a list of results is searched and
// compared by - not the output of the test, which is fetched for one entry at a time
// (/test-result-output/:testResultId): a history of a few hundred outputs is megabytes nobody reads.
app.get('/test-history/:testId', async (req, res) => {
  try {
    const testId = parseInt(req.params.testId);
    
    const test = await Test.findByPk(testId);
    if (!test) {
      return res.status(404).json({ message: 'Test not found' });
    }

    const testHistory = await TestResult.findAll({
      where: { TestId: testId },
      attributes: ['Id', 'TestRunId', 'Status', 'StatusReason', 'FailureHash', 'Hostname', 'ExecutionStartTimestamp', 'ExecutionEndTimestamp'],
      include: [{
        model: TestRun,
        as: 'TestRun',
        attributes: ['Name', 'SuiteName', 'Kind', 'Branch', 'Revision', 'OverallCreationTimestamp']
      }],
      // By id rather than by start time: a result that has not started yet has none, and belongs on top.
      order: [['Id', 'DESC']]
    });

    const resultNotes = await currentNotesOf(NOTE_SUBJECT_TEST_RESULT, testHistory.map(result => result.Id));

    const formattedHistory = testHistory.map(result => ({
      Id: result.Id,
      TestRunId: result.TestRunId,
      TestRunName: result.TestRun.Name,
      // The history of a test spans every suite it ran in, so each entry says which one.
      TestRunSuiteName: result.TestRun.SuiteName,
      TestRunKind: result.TestRun.Kind,
      TestRunBranch: result.TestRun.Branch,
      TestRunRevision: result.TestRun.Revision,
      TestRunCreationTimestamp: result.TestRun.OverallCreationTimestamp,
      Status: result.Status,
      StatusReason: result.StatusReason,
      // The same for results that failed in the same way (see failure-hash.js); null when it did not fail.
      FailureHash: result.FailureHash,
      Hostname: result.Hostname,
      ExecutionStartTimestamp: result.ExecutionStartTimestamp,
      ExecutionEndTimestamp: result.ExecutionEndTimestamp,
      // The note people wrote on this result; null when it has none.
      Note: resultNotes.get(result.Id) || null
    }));

    res.status(200).json(formattedHistory);
  } catch (error) {
    console.error('Error fetching test history:', error);
    res.status(500).send('Error fetching test history');
  }
});

// The output of one test result, as it is stored: gzip, base64 (null when the test wrote none).
app.get('/test-result-output/:testResultId', async (req, res) => {
  try {
    const testResultId = parseInt(req.params.testResultId);

    const testResult = Number.isInteger(testResultId)
      ? await TestResult.findByPk(testResultId, { attributes: ['Id', 'ExecutionOutput'] })
      : null;
    if (!testResult) {
      return res.status(404).json({ message: 'Test result not found' });
    }

    res.status(200).json({ Id: testResult.Id, ExecutionOutput: testResult.ExecutionOutput });
  } catch (error) {
    console.error('Error fetching the output of a test result:', error);
    res.status(500).send('Error fetching the output of a test result');
  }
});

// What a test is, apart from its results: what the page of its history is headed with.
app.get('/test-details/:testId', async (req, res) => {
  try {
    const testId = parseInt(req.params.testId);

    const test = Number.isInteger(testId) ? await Test.findByPk(testId) : null;
    if (!test) {
      return res.status(404).json({ message: 'Test not found' });
    }

    // A child test (a unit test, a Playwright case) is named with the runner it belongs to.
    const parent = test.ParentTestId
      ? await Test.findByPk(test.ParentTestId, { attributes: ['Id', 'Name', 'Path', 'RepositoryName'] })
      : null;

    res.status(200).json({
      Id: test.Id,
      Name: test.Name,
      Path: test.Path,
      RepositoryName: test.RepositoryName || (parent ? parent.RepositoryName : null),
      Owner: test.Owner,
      Type: test.Type,
      ParentTestId: test.ParentTestId,
      ParentTest: parent ? { Id: parent.Id, Name: parent.Name, Path: parent.Path } : null,
      Tags: (await tagsOfTests([test.Id])).get(test.Id) ?? [],
      Note: (await currentNotesOf(NOTE_SUBJECT_TEST, [test.Id])).get(test.Id) || null,
      WorkItems: (await workItemsOfTests([test.Id])).get(test.Id) ?? []
    });
  } catch (error) {
    console.error('Error fetching test details:', error);
    res.status(500).send('Error fetching test details');
  }
});

const azureDevOps = require('azure-devops-node-api');

/**
 * @swagger
 * /integration/azure-devops/story-info/{storyId}:
 *   get:
 *     summary: Get information about a story from Azure DevOps
 *     tags: [Stories]
 *     parameters:
 *       - in: path
 *         name: storyId
 *         required: true
 *         schema:
 *           type: integer
 *         description: The ID of the story
 *     responses:
 *       200:
 *         description: Story information retrieved successfully
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 id:
 *                   type: integer
 *                 title:
 *                   type: string
 *                 state:
 *                   type: string
 *                 description:
 *                   type: string
 *       404:
 *         description: Story not found
 *       500:
 *         description: Internal server error
 */
app.get('/integration/azure-devops/story-info/:storyId', async (req, res) => {
  try {
    const storyId = parseInt(req.params.storyId);
    
    const orgUrl = appSettings.azureDevOps.orgUrl;
    const token = appSettings.azureDevOps.personalAccessToken;
    const authHandler = azureDevOps.getPersonalAccessTokenHandler(token);
    const connection = new azureDevOps.WebApi(orgUrl, authHandler);
    
    const witApi = await connection.getWorkItemTrackingApi();
    
    const workItem = await witApi.getWorkItem(storyId, undefined, undefined, undefined, appSettings.azureDevOps.project);
    
    if (!workItem) {
      return res.status(404).json({ message: 'Story not found' });
    }
    
    const storyInfo = {
      id: workItem.id,
      title: workItem.fields['System.Title'],
      state: workItem.fields['System.State'],
      description: workItem.fields['System.Description']
    };
    
    res.status(200).json(storyInfo);
  } catch (error) {
    console.error('Error fetching story information:', error);
    res.status(500).send('Error fetching story information');
  }
});

/**
 * @swagger
 * /integration/azure-devops/trigger-release/{buildId}:
 *   get:
 *     summary: Trigger a release pipeline in Azure DevOps
 *     tags: [Azure DevOps]
 *     parameters:
 *       - in: path
 *         name: buildId
 *         required: true
 *         schema:
 *           type: integer
 *         description: The artifact build ID to use for the release
 *     responses:
 *       200:
 *         description: Release pipeline triggered successfully
 *         content:
 *           application/json:
 *             schema:
 *               type: object
 *               properties:
 *                 message:
 *                   type: string
 *                 releaseId:
 *                   type: integer
 *       400:
 *         description: Invalid request
 *       500:
 *         description: Internal server error
 */
app.get('/integration/azure-devops/trigger-release/:buildId', async (req, res) => {
  try {
    const buildId = parseInt(req.params.buildId);

    if (isNaN(buildId)) {
      return res.status(400).json({ message: 'Invalid Build ID' });
    }

    const orgUrl = appSettings.azureDevOps.orgUrl;
    const token = appSettings.azureDevOps.personalAccessToken;
    const project = appSettings.azureDevOps.project;
    const releaseDefinitionId = appSettings.azureDevOps.releaseDefinitionId;

    const authHandler = azureDevOps.getPersonalAccessTokenHandler(token);
    const connection = new azureDevOps.WebApi(orgUrl, authHandler);

    const releaseApi = await connection.getReleaseApi();

    const releaseStartMetadata = {
      definitionId: releaseDefinitionId,
      artifacts: [
        {
          alias: '_Build',
          instanceReference: {
            id: buildId.toString(),
            name: null
          }
        }
      ],
      isDraft: false,
      reason: 'none',
      description: 'Triggered from API'
    };

    const createdRelease = await releaseApi.createRelease(releaseStartMetadata, project);

    res.status(200).json({
      message: 'Release pipeline triggered successfully',
      releaseId: createdRelease.id
    });
  } catch (error) {
    console.error('Error triggering release pipeline:', error);
    res.status(500).json({ message: 'Error triggering release pipeline' });
  }
});

/**
 * @swagger
 * /integration/azure-devops/register-build/{project}/{buildId}/{releaseDefinitionId}:
 *   get:
 *     summary: Register a new build for Azure DevOps
 *     tags: [Integration]
 *     parameters:
 *       - in: path
 *         name: project
 *         required: true
 *         schema:
 *           type: string
 *         description: The Azure DevOps project name
 *       - in: path
 *         name: buildId
 *         required: true
 *         schema:
 *           type: integer
 *         description: The ID of the build to register
 *       - in: path
 *         name: releaseDefinitionId
 *         required: true
 *         schema:
 *           type: integer
 *         description: The ID of the release definition
 *     responses:
 *       200:
 *         description: Build registered successfully
 *       400:
 *         description: Invalid request parameters
 *       500:
 *         description: Internal server error
 */
app.get('/integration/azure-devops/register-build/:project/:buildId/:releaseDefinitionId', async (req, res) => {
  try {
    const { project, buildId, releaseDefinitionId } = req.params;

    // Validate input parameters
    if (!project || !buildId || !releaseDefinitionId) {
      return res.status(400).json({ message: 'Missing required parameters' });
    }

    const parsedBuildId = parseInt(buildId);
    const parsedReleaseDefinitionId = parseInt(releaseDefinitionId);

    if (isNaN(parsedBuildId) || isNaN(parsedReleaseDefinitionId)) {
      return res.status(400).json({ message: 'Invalid buildId or releaseDefinitionId' });
    }

    // Here you would typically store this information in your database
    // For this example, we'll just log it and return a success message
    console.log(`Registered new build - Project: ${project}, Build ID: ${parsedBuildId}, Release Definition ID: ${parsedReleaseDefinitionId}`);

    res.status(200).json({
      message: 'Build registered successfully',
      project,
      buildId: parsedBuildId,
      releaseDefinitionId: parsedReleaseDefinitionId
    });
  } catch (error) {
    console.error('Error registering build:', error);
    res.status(500).json({ message: 'Error registering build' });
  }
});

const swaggerSpec = swaggerJsdoc(swaggerOptions);
app.use('/api-docs', swaggerUi.serve, swaggerUi.setup(swaggerSpec));
app.use('/', gridsRouter);
app.use('/', repositoriesRouter);
app.use('/', testsRunsRouter);
app.use('/', artifactsRouter);
app.use('/', rebaselineRouter);
app.use('/', tagsRouter);
app.use('/', suitesRouter);
app.use('/', groupsRouter);
app.use('/', runsRouter);
app.use('/', notesRouter);
app.use('/', workItemsRouter);
app.use('/api/auth', authRouter);

app.listen(port, async () => {
  sequelize.verbose_sync();
  console.log(`Server running on http://localhost:${port}`);
  console.log(`Swagger UI available on http://localhost:${port}/api-docs`);
});

process.on('SIGINT', async () => {
  await sequelize.close();
  process.exit();
});

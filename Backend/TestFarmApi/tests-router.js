const { execSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const { Sequelize } = require('sequelize'); // Add Sequelize import

const express = require('express');
const router = express.Router();

const { appSettings } = require('./appsettings');
const { Artifact, MicroJobsQueue, Benchmark, BenchmarksRun, BenchmarkResult, Test, TestRun, TestResult, TestResultDiff, TestResultsTempDirArchive, Repository, sequelize } = require('./database');
const { sendTestRunCompletionMessageToTeams } = require('./notifications');
const { BranchError, normalizeBranchName, redactRepositorySecrets, newCloneDir, removeDir, cloneBranchSparse } = require('./tests-repository');

cloneSparseRepository = (repository, localRepositoryDir) => {
  if (!fs.existsSync(localRepositoryDir))
    fs.mkdirSync(localRepositoryDir, { recursive: true });

  let connectionString = `https://${repository.User}:${repository.Token}@${repository.Url.replace(/^https?:\/\//, '')}`;
  execSync(`git_clone_sparse.bat "${connectionString}" "${localRepositoryDir}" "testfarm"`, { stdio: 'pipe' });
}

requireFileExists = (testsConfigPath) => {
  if (!fs.existsSync(testsConfigPath))
    throw Error(`${testsConfigPath} file not found in repository`);
}

requireRepositoryExists = (repository) => {
  if (repository == null)
    throw Error('Repository does not exist');
}

router.post('/schedule-benchmarks-run', async (req, res) => {
  console.log('Scheduling benchmarks run:', req.body);

  // TODO: Rename TestRunName to BenchmarksRunName
  const { RepositoryName, SuiteName, GridName, TestRunName, Artifacts, TeamsNotificationUrl } = req.body;
  const localRepositoryDir = `${appSettings.storage.repositories}/${RepositoryName}`;  
  
  try {
    let repository = await Repository.findOne({ where: { Name: RepositoryName } });
    requireRepositoryExists(repository);

    cloneSparseRepository(repository, localRepositoryDir);
    
    const benchmarksConfigPath = `${localRepositoryDir}/benchmarks.testfarm`;
    requireFileExists(benchmarksConfigPath);

    const benchmarksConfig = JSON.parse(fs.readFileSync(benchmarksConfigPath, 'utf8'));
    const requestedSuiteConfig = benchmarksConfig.suites.find(suite => suite.name === SuiteName);
    const requestedBenchmarksPaths = requestedSuiteConfig ? requestedSuiteConfig.benchmarks : [];

    let benchmarksRun = await BenchmarksRun.create({
      RepositoryName: RepositoryName,
      SuiteName: SuiteName,
      GridName: GridName,
      Name: TestRunName,
      TeamsNotificationUrl: TeamsNotificationUrl,
      Artifacts: Artifacts,
      OverallCreationTimestamp: new Date(),
      OverallStatus: 'queued'
    });

    let queuedCount = 0;

    await Promise.all(requestedBenchmarksPaths.map(async (benchmarkPath) => {
      try {
        const benchmarkConfigPath = `${localRepositoryDir}/${benchmarkPath}/benchmark.testfarm`;
        requireFileExists(benchmarkConfigPath);

        let benchmarkConfig = JSON.parse(fs.readFileSync(benchmarkConfigPath, 'utf8'));

        let benchmark = await Benchmark.findOne({ where: {RepositoryName: RepositoryName, SuiteName: SuiteName, Path: benchmarkPath, Name: benchmarkConfig.name} })
                     ?? await Benchmark.create({ RepositoryName: RepositoryName, SuiteName: SuiteName, Path: benchmarkPath,  Name: benchmarkConfig.name, Owner: benchmarkConfig.owner, CreationTimestamp: new Date() });

        let result = await BenchmarkResult.create({ BenchmarksRunId: benchmarksRun.Id, BenchmarkId: benchmark.Id, Status: 'queued', ExecutionStartTimestamp: null, ExecutionEndTimestamp: null, ExecutionOutput: null, Results: null });

        await MicroJobsQueue.create({ Type: 'bench', Status: 'queued', GridName: GridName, RunId: benchmarksRun.Id, ResultId: result.Id });
        queuedCount++;
      }
      catch (error) {
        // TODO: Should be in single transaction together with benchmarks run creation, if errors happen anywhere, we can't leave state inconsistent
        console.error(`Failed to register benchmark: ${error}`);
      }
    }));

    if (queuedCount === 0) {
      await benchmarksRun.destroy();
      return res.status(500).json({ error: 'Failed to queue any benchmarks for the scheduled run' });
    }

    res.status(201).json(benchmarksRun);
  } catch (error) {
    res.status(500).json({ error: `Internal Server Error: ${error}` });
  } finally {
    if (fs.existsSync(localRepositoryDir))
      fs.rmdirSync(localRepositoryDir, { recursive: true });
  }
});

router.post('/schedule-tests-run', async (req, res) => {
  console.log('Scheduling tests run:', req.body);

  const { RepositoryName, SuiteName, GridName, TestRunName, Artifacts, TeamsNotificationUrl } = req.body;

  // Branch is optional: callers that do not send it keep getting the default branch.
  let branch;
  try {
    branch = normalizeBranchName(req.body.Branch);
  } catch (error) {
    return res.status(400).json({ error: error.message });
  }

  let repository = null;
  let localRepositoryDir = null;

  try {
    repository = await Repository.findOne({ where: { Name: RepositoryName } });
    requireRepositoryExists(repository);

    // The suite definition and the tests are read from the requested branch, and the commit that branch
    // points at right now is stored with the run so that every executor runs exactly these sources.
    localRepositoryDir = newCloneDir('schedule', repository);
    const revision = cloneBranchSparse(repository, branch, localRepositoryDir);

    const testsConfigPath = `${localRepositoryDir}/tests.testfarm`;
    requireFileExists(testsConfigPath);

    const testsConfig = JSON.parse(fs.readFileSync(testsConfigPath, 'utf8'));
    const requestedSuiteConfig = testsConfig.suites.find(suite => suite.name === SuiteName);
    const requestedTestsPaths = requestedSuiteConfig ? requestedSuiteConfig.tests : [];

    let testsRun = await TestRun.create({
      RepositoryName: RepositoryName,
      SuiteName: SuiteName,
      Branch: branch,
      Revision: revision,
      GridName: GridName,
      Name: TestRunName,
      TeamsNotificationUrl: TeamsNotificationUrl,
      Artifacts: Artifacts,
      OverallCreationTimestamp: new Date(),
      OverallStatus: 'queued'
    });

    let queuedCount = 0;
    const failedRegistrations = [];

    await Promise.all(requestedTestsPaths.map(async (testPath) => {
      try {
        const testConfigPath = `${localRepositoryDir}/${testPath}/test.testfarm`;
        requireFileExists(testConfigPath);

        let testConfig = JSON.parse(fs.readFileSync(testConfigPath, 'utf8'));

        let test = await Test.findOne({ where: {RepositoryName: RepositoryName, SuiteName: SuiteName, Path: testPath, Name: testConfig.name} })
                ?? await Test.create({ RepositoryName: RepositoryName, SuiteName: SuiteName, Path: testPath,  Name: testConfig.name, Owner: testConfig.owner, Type: testConfig.type || 'native', CreationTimestamp: new Date() });

        let result = await TestResult.create({ TestRunId: testsRun.Id, TestId: test.Id, Status: 'queued', ExecutionStartTimestamp: null, ExecutionEndTimestamp: null, ExecutionOutput: null });

        await MicroJobsQueue.create({ Type: 'test', Status: 'queued', GridName: GridName, RunId: testsRun.Id, ResultId: result.Id });
        queuedCount++;
      }
      catch (error) {
        console.error(`Failed to register test: ${error}`);
        failedRegistrations.push({ path: testPath, error: error.message });
      }
    }));

    if (queuedCount === 0) {
      await testsRun.destroy();
      return res.status(500).json({ error: 'Failed to queue any tests for the scheduled run', failedRegistrations });
    }

    res.status(201).json({ ...testsRun.toJSON(), failedRegistrations });
  } catch (error) {
    if (error instanceof BranchError) {
      return res.status(400).json({ error: error.message });
    }
    // A failed git command carries the clone URL (with the repository token) in its message.
    res.status(500).json({ error: `Internal Server Error: ${redactRepositorySecrets(error, repository)}` });
  } finally {
    removeDir(localRepositoryDir);
  }
});

router.post('/add-child-test-to-run', async (req, res) => {
  console.log('Adding child test to run:', req.body);

  const { ParentTestResultId, Name } = req.body;

  try {
    // Validate that the parent TestResult exists and get related data
    const parentTestResult = await TestResult.findByPk(ParentTestResultId, {
      include: [
        { model: TestRun, as: 'TestRun' },
        { model: Test, as: 'Test' }
      ]
    });

    if (!parentTestResult) {
      return res.status(404).json({ error: 'Parent TestResult not found' });
    }

    const testsRun = parentTestResult.TestRun;
    const parentTest = parentTestResult.Test;

    // Derive all values from parent Test
    const RepositoryName = parentTest.RepositoryName;
    const SuiteName = parentTest.SuiteName;
    const Path = parentTest.Path;
    const Owner = parentTest.Owner;
    const Type = parentTest.Type;
    const ParentTestId = parentTest.Id;

    // Find or create the Test
    let test = await Test.findOne({
      where: { RepositoryName, SuiteName, Path, Name }
    });

    if (!test) {
      test = await Test.create({
        RepositoryName,
        SuiteName,
        Path,
        Name,
        Owner,
        ParentTestId,
        Type,
        CreationTimestamp: new Date()
      });
    }

    // Check if TestResult already exists for this TestRun and Test combination
    const existingTestResult = await TestResult.findOne({
      where: { TestRunId: testsRun.Id, TestId: test.Id }
    });

    if (existingTestResult) {
      return res.status(409).json({
        error: 'TestResult already exists for this Test in the specified TestRun',
        Test: test,
        TestResult: existingTestResult
      });
    }

    // Create the TestResult
    const testResult = await TestResult.create({
      TestRunId: testsRun.Id,
      TestId: test.Id,
      Status: 'queued',
      ExecutionStartTimestamp: null,
      ExecutionEndTimestamp: null,
      ExecutionOutput: null
    });

    res.status(201).json({
      Test: test,
      TestResult: testResult
    });
  } catch (error) {
    console.error('Error adding test to run:', error);
    res.status(500).json({ error: 'Internal Server Error', details: error.message });
  }
});

router.get('/get-next-job', async (req, res) => {
  const { GridName } = req.query;

  try {
    // Use a transaction with the highest isolation level to prevent race conditions
    const nextJob = await sequelize.transaction({
      isolationLevel: Sequelize.Transaction.ISOLATION_LEVELS.SERIALIZABLE
    }, async (t) => {
      // Find the next queued job
      const job = await MicroJobsQueue.findOne({
        where: {
          Status: 'queued',
          GridName: GridName
        },
        order: [
          ['Id', 'ASC'] // Select the oldest queued job
        ],
        lock: t.LOCK.UPDATE, // Add row-level locking to prevent other transactions from changing this row
        transaction: t
      });
      
      if (job) {
        // Update the status atomically within the transaction
        job.Status = 'reserved';
        await job.save({ transaction: t });
      }
      
      return job;
    });

    return nextJob ? res.status(200).json(nextJob) : res.status(404).json({ message: 'No queued jobs found for this grid' });

  } catch (error) {
    console.error('Error getting next job:', error);
    res.status(500).json({ error: 'Internal Server Error', details: error.message });
  }
});

router.get('/get-scheduled-benchmark', async (req, res) => {
  const { BenchmarkResultId } = req.query;

  try {
    // Use a transaction with the highest isolation level to prevent race conditions
    const result = await sequelize.transaction({
      isolationLevel: Sequelize.Transaction.ISOLATION_LEVELS.SERIALIZABLE
    }, async (t) => {
      const queuedBenchmark = await BenchmarkResult.findByPk(BenchmarkResultId, {
        lock: t.LOCK.UPDATE, // Add row-level locking to prevent other transactions from changing this row
        transaction: t
      });

      if (!queuedBenchmark) {
        return null;
      }

      // Update the status atomically within the transaction
      queuedBenchmark.Status = 'running';
      queuedBenchmark.ExecutionStartTimestamp = new Date();
      await queuedBenchmark.save({ transaction: t });

      const benchmarksRun = await BenchmarksRun.findOne({
        where: {
          Id: queuedBenchmark.BenchmarksRunId
        },
        transaction: t
      });

      if (!benchmarksRun) {
        return null;
      }

      benchmarksRun.OverallStatus = 'running';
      await benchmarksRun.save({ transaction: t });

      const job = await MicroJobsQueue.findOne({
        where: {
          Type: 'bench',
          ResultId: BenchmarkResultId
        },
        transaction: t
      });

      if (!job) {
        return null;
      }

      job.Status = 'running';
      await job.save({ transaction: t });

      // Retrieve the complete benchmark information with associations
      return BenchmarkResult.findByPk(BenchmarkResultId, {
        include: [
          {
            model: BenchmarksRun,
            as: 'BenchmarksRun'
          },
          {
            model: Benchmark,
            as: 'Benchmark'
          }
        ],
        transaction: t
      }).then(async (benchmarkResult) => {
        // Fetch the repository separately based on the RepositoryName
        if (benchmarkResult && benchmarkResult.BenchmarksRun && benchmarkResult.BenchmarksRun.RepositoryName) {
          const repository = await Repository.findOne({
            where: {
              Name: benchmarkResult.BenchmarksRun.RepositoryName
            },
            transaction: t
          });

          // Add repository info to the response
          if (repository) {
            const plainResult = benchmarkResult.get({ plain: true });
            plainResult.Repository = repository.get({ plain: true });
            return plainResult;
          }
        }
        return benchmarkResult;
      });
    });

    if (!result) {
      return res.status(404).json({ message: 'No queued benchmarks found for this grid' });
    }
    console.log(result);
    res.status(200).json(result);
  } catch (error) {
    console.error('Error getting next benchmark:', error);
    res.status(500).json({ error: 'Internal Server Error', details: error.message });
  }
});

router.get('/get-scheduled-test', async (req, res) => {
  const { TestResultId } = req.query;
  
  try {
    // Use a transaction with the highest isolation level to prevent race conditions
    const result = await sequelize.transaction({
      isolationLevel: Sequelize.Transaction.ISOLATION_LEVELS.SERIALIZABLE
    }, async (t) => {
      const queuedTest = await TestResult.findByPk(TestResultId, {
        lock: t.LOCK.UPDATE, // Add row-level locking to prevent other transactions from changing this row
        transaction: t
      });
      
      if (!queuedTest) {
        return null;
      }
      
      // Update the status atomically within the transaction
      queuedTest.Status = 'running';
      queuedTest.ExecutionStartTimestamp = new Date();
      await queuedTest.save({ transaction: t });

      const testsRun = await TestRun.findOne({
        where: {
          Id: queuedTest.TestRunId
        },
        transaction: t
      });

      if (!testsRun) {
        return null;
      }

      testsRun.OverallStatus = 'running';
      await testsRun.save({ transaction: t });

      const job = await MicroJobsQueue.findOne({
        where: {
          Type: 'test',
          ResultId: TestResultId
        },
        transaction: t
      });

      if (!job) {
        return null;
      }

      job.Status = 'running';
      await job.save({ transaction: t });

      // Retrieve the complete test information with associations
      return TestResult.findByPk(TestResultId, {
        include: [
          {
            model: TestRun,
            as: 'TestRun'
          },
          {
            model: Test,
            as: 'Test'
          }
        ],
        transaction: t
      }).then(async (benchmarkResult) => {
        // Fetch the repository separately based on the RepositoryName
        if (benchmarkResult && benchmarkResult.TestRun && benchmarkResult.TestRun.RepositoryName) {
          const repository = await Repository.findOne({
            where: { 
              Name: benchmarkResult.TestRun.RepositoryName 
            },
            transaction: t
          });
          
          // Add repository info to the response
          if (repository) {
            const plainResult = benchmarkResult.get({ plain: true });
            plainResult.Repository = repository.get({ plain: true });
            return plainResult;
          }
        }
        return benchmarkResult;
      });
    });

    if (!result) {
      return res.status(404).json({ message: 'No queued tests found for this grid' });
    }
    console.log(result);
    res.status(200).json(result);
  } catch (error) {
    console.error('Error getting next test:', error);
    res.status(500).json({ error: 'Internal Server Error', details: error.message });
  }
});

router.post('/complete-benchmark', async (req, res) => {
  const { BenchmarkResultId } = req.body;
  
  try {
    const benchmarkResult = await BenchmarkResult.findByPk(BenchmarkResultId);
    
    if (!benchmarkResult) {
      return res.status(404).json({ message: 'Test result not found' });
    }
    
    benchmarkResult.Status = 'completed';
    benchmarkResult.ExecutionEndTimestamp = new Date();
    await benchmarkResult.save();
    
    await MicroJobsQueue.destroy({
      where: {
        Type: 'bench',
        ResultId: BenchmarkResultId
      }
    });

    // Check if all benchmarks in this BenchmarkRun are completed
    const benchmarkRun = await BenchmarksRun.findByPk(benchmarkResult.BenchmarksRunId);
    const pendingBenchmarks = await BenchmarkResult.count({
      where: {
        BenchmarksRunId: benchmarkResult.BenchmarksRunId,
        Status: ['queued', 'running']
      }
    });

    // If no more pending benchmarks, send notification
    if (pendingBenchmarks === 0) {
      benchmarkRun.OverallStatus = 'completed';
      await benchmarkRun.save();

      // if (benchmarkRun.TeamsNotificationUrl) {
      //   sendTestRunCompletionMessageToTeams(benchmarkResult.BenchmarksRunId);
      // }
    }
    
    res.status(200).json(benchmarkResult);
  } catch (error) {
    console.error('Error completing benchmark:', error);
    res.status(500).json({ error: 'Internal Server Error', details: error.message });
  }
});

// Test statuses that make the whole run fail. 'error' is a test that could not
// be executed at all (checkout, pre-step or runner failure): it proved nothing,
// so the run must not be reported as passed.
const FAILING_TEST_STATUSES = ['failed', 'error'];

router.post('/complete-test', async (req, res) => {
  const { TestResultId, Status } = req.body;

  try {
    const testResult = await TestResult.findByPk(TestResultId);
    
    if (!testResult) {
      return res.status(404).json({ message: 'Test result not found' });
    }
    
    testResult.Status = Status;
    testResult.ExecutionEndTimestamp = new Date();
    await testResult.save();

    await MicroJobsQueue.destroy({
      where: {
        Type: 'test',
        ResultId: testResult.Id
      }
    });

    // Check if all tests in this TestRun are completed
    const testsRun = await TestRun.findByPk(testResult.TestRunId);
    const pendingTests = await TestResult.count({
      where: {
        TestRunId: testResult.TestRunId,
        Status: ['queued', 'running']
      }
    });

    // If no more pending tests, send notification
    if (pendingTests === 0) {
      const failingTests = await TestResult.count({
        where: {
          TestRunId: testResult.TestRunId,
          Status: FAILING_TEST_STATUSES
        }
      });

      testsRun.OverallStatus = failingTests === 0 ? 'passed' : 'failed';
      await testsRun.save();

      if (testsRun.TeamsNotificationUrl) {
        sendTestRunCompletionMessageToTeams(testResult.TestRunId);
      }
    }
    
    res.status(200).json(testResult);
  } catch (error) {
    console.error('Error completing test:', error);
    res.status(500).json({ error: 'Internal Server Error', details: error.message });
  }
});

router.post('/complete-child-test', async (req, res) => {
  const { TestResultId, Status } = req.body;

  try {
    const testResult = await TestResult.findByPk(TestResultId);
    
    if (!testResult) {
      return res.status(404).json({ message: 'Test result not found' });
    }
    
    testResult.Status = Status;
    testResult.ExecutionEndTimestamp = new Date();
    await testResult.save();
    
    res.status(200).json(testResult);
  } catch (error) {
    console.error('Error completing child test:', error);
    res.status(500).json({ error: 'Internal Server Error', details: error.message });
  }
});

const multer = require('multer');
const zlib = require('zlib');
const { Result } = require('pg');

const uploadBenchmarkResults = multer({ 
  dest: 'uploads/',
  limits: { fileSize: 100 * 1024 * 1024 } // 100MB size limit
});

router.post('/upload-benchmark-results', uploadBenchmarkResults.single('report'), async (req, res) => {
  const { BenchmarkResultId } = req.body;
  const reportFile = req.file;

  try {
    const benchmarkResult = await BenchmarkResult.findByPk(BenchmarkResultId);

    if (!benchmarkResult) {
      return res.status(404).json({ message: 'Benchmark result not found' });
    }

    if (!reportFile) {
      return res.status(400).json({ message: 'Report file is required' });
    }

    const filePath = reportFile.path;
    const fileContent = fs.readFileSync(filePath, 'utf8');
    const reportContent = zlib.gzipSync(fileContent).toString('base64');
    fs.unlinkSync(filePath);

    benchmarkResult.Results = reportContent;
    await benchmarkResult.save();

    res.status(201).json({ message: 'Benchmark results uploaded successfully' });
  } catch (error) {
    console.error('Error uploading report:', error);
    res.status(500).json({ error: 'Internal Server Error', details: error.message });
  }
});

const uploadOutput = multer({ 
  dest: 'uploads/',
  limits: { fileSize: 100 * 1024 * 1024 } // 100MB size limit
});

router.post('/upload-output', uploadOutput.single('output'), async (req, res) => {
  const { TestResultId } = req.body;
  const outputFile = req.file;

  try {
    const testResult = await TestResult.findByPk(TestResultId);

    if (!testResult) {
      return res.status(404).json({ message: 'Test result not found' });
    }

    let outputContent = null;
    if (outputFile) {
      const filePath = outputFile.path;
      const fileContent = fs.readFileSync(filePath, 'utf8');
      outputContent = zlib.gzipSync(fileContent).toString('base64');
      fs.unlinkSync(filePath); // Clean up the uploaded file
    }

    testResult.ExecutionOutput = outputContent;
    await testResult.save();

    res.status(201).json({ message: 'Test output uploaded successfully' });
  } catch (error) {
    console.error('Error uploading output:', error);
    res.status(500).json({ error: 'Internal Server Error', details: error.message });
  }
});

const uploadDiff = multer({ 
  dest: 'uploads/',
  limits: { fileSize: 100 * 1024 * 1024 } // 100MB size limit
});

router.post('/upload-diff', uploadDiff.single('report'), async (req, res) => {
  const { TestResultId, Name, Status } = req.body;
  const reportFile = req.file;

  try {
    const testResult = await TestResult.findByPk(TestResultId);

    if (!testResult) {
      return res.status(404).json({ message: 'Test result not found' });
    }

    let reportContent = null;
    if (reportFile) {
      const filePath = reportFile.path;
      const fileContent = fs.readFileSync(filePath, 'utf8');
      reportContent = zlib.gzipSync(fileContent).toString('base64');
      fs.unlinkSync(filePath); // Clean up the uploaded file
    }

    const testResultDiff = await TestResultDiff.create({
      TestResultId,
      Name,
      Status,
      Report: reportContent
    });

    res.status(201).json(testResultDiff);
  } catch (error) {
    console.error('Error uploading report:', error);
    res.status(500).json({ error: 'Internal Server Error', details: error.message });
  }
});

const storage = multer.diskStorage({
  destination: (req, file, cb) => {
    cb(null, appSettings.storage.resultsTempDirArchives); // Set the destination directory
  },
  filename: (req, file, cb) => {
    if (!req.body.TestResultId) {
      return cb(new Error('TestResultId is required in the request body'));
    }
    const fileName = `${req.body.TestResultId}.7z`; // Use TestResultId to generate the filename
    cb(null, fileName);
  }
});

const uploadTempDirArchive = multer({ 
  storage,
  limits: { fileSize: 1024 * 1024 * 100 } // 100MB file size limit
}).fields([{ name: 'archive', maxCount: 1 }]);

router.post('/upload-temp-dir-archive', uploadTempDirArchive, async (req, res) => {
  const { TestResultId } = req.body;

  try {
    const testResult = await TestResult.findByPk(TestResultId);

    if (!testResult) {
      return res.status(404).json({ message: 'Test result not found' });
    }

    const archivePath = path.join(appSettings.storage.resultsTempDirArchives, `${TestResultId}.7z`);

    const testResultTempDirArchive = await TestResultsTempDirArchive.create({
      TestResultId,
      ArchivePath: archivePath
    });

    res.status(201).json(testResultTempDirArchive);
  } catch (error) {
    console.error('Error uploading temp dir archive:', error);
    res.status(500).json({ error: 'Internal Server Error', details: error.message });
  }
});

router.get('/download-temp-dir-archive/:TestResultId', async (req, res) => {
  const { TestResultId } = req.params;
  
  try {
    const testResult = await TestResult.findByPk(TestResultId);

    if (!testResult) {
      return res.status(404).json({ message: 'Test result not found' });
    }

    const archivePath = path.join(appSettings.storage.resultsTempDirArchives, `${TestResultId}.7z`);

    if (!fs.existsSync(archivePath)) {
      return res.status(404).json({ message: 'Archive file not found' });
    }
    
    res.download(archivePath);
  } catch (error) {
    console.error('Error downloading temp dir archive:', error);
    res.status(500).json({ error: 'Internal Server Error', details: error.message });
  }
});

router.get('/diff/:id', async (req, res) => {
  const { id } = req.params;

  try {
    const diff = await TestResultDiff.findByPk(id);

    if (diff) {
      res.status(200).json(diff);
    } else {
      res.status(404).json({ message: 'Diff not found' });
    }
  } catch (error) {
    console.error('Error retrieving diff:', error);
    res.status(500).json({ error: 'Internal Server Error', details: error.message });
  }
});

// Get test run statistics for a specific test - useful for charting pass/fail diffs over time
router.get('/test/:testId/statistics', async (req, res) => {
  const { testId } = req.params;

  try {
    // Find the test
    const test = await Test.findByPk(testId);

    if (!test) {
      return res.status(404).json({ message: 'Test not found' });
    }

    // Calculate date 3 months ago
    const threeMonthsAgo = new Date();
    threeMonthsAgo.setMonth(threeMonthsAgo.getMonth() - 3);

    // Get all test results for this test with associated test run and diffs (limited to last 3 months)
    const testResults = await TestResult.findAll({
      where: { TestId: testId },
      include: [
        {
          model: TestRun,
          as: 'TestRun',
          attributes: ['Id', 'Name', 'GridName', 'OverallCreationTimestamp', 'OverallStatus', 'Artifacts', 'RepositoryName', 'SuiteName', 'Branch', 'Revision'],
          where: {
            OverallCreationTimestamp: {
              [Sequelize.Op.gte]: threeMonthsAgo
            }
          }
        },
        {
          model: TestResultDiff,
          as: 'TestsResultsDiffs',
          attributes: ['Id', 'Name', 'Status']
        }
      ],
      order: [[{ model: TestRun, as: 'TestRun' }, 'OverallCreationTimestamp', 'ASC']]
    });

    // Build statistics for each test run
    const statistics = await Promise.all(testResults.map(async (testResult) => {
      const diffs = testResult.TestsResultsDiffs || [];
      const passingDiffs = diffs.filter(d => d.Status === 'passed').length;
      const failingDiffs = diffs.filter(d => d.Status === 'failed').length;
      const totalDiffs = diffs.length;

      // Parse artifacts to get artifact details
      const artifacts = testResult.TestRun.Artifacts || [];
      const artifactDetails = await Promise.all(artifacts.map(async (artifactEntry) => {
        const artifact = await Artifact.findByPk(artifactEntry.Id || artifactEntry.id || artifactEntry);
        if (artifact) {
          return {
            id: artifact.Id,
            buildId: artifact.BuildId,
            buildName: artifact.BuildName,
            repository: artifact.Repository,
            branch: artifact.Branch,
            revision: artifact.Revision
          };
        }
        return { id: artifactEntry.Id || artifactEntry.id || artifactEntry, error: 'Artifact not found' };
      }));

      return {
        testResultId: testResult.Id,
        testResultStatus: testResult.Status,
        executionStartTimestamp: testResult.ExecutionStartTimestamp,
        executionEndTimestamp: testResult.ExecutionEndTimestamp,
        testRun: {
          id: testResult.TestRun.Id,
          name: testResult.TestRun.Name,
          gridName: testResult.TestRun.GridName,
          repositoryName: testResult.TestRun.RepositoryName,
          suiteName: testResult.TestRun.SuiteName,
          branch: testResult.TestRun.Branch,
          revision: testResult.TestRun.Revision,
          overallStatus: testResult.TestRun.OverallStatus,
          timestamp: testResult.TestRun.OverallCreationTimestamp
        },
        artifacts: artifactDetails,
        diffStatistics: {
          total: totalDiffs,
          passing: passingDiffs,
          failing: failingDiffs,
          passingPercentage: totalDiffs > 0 ? Math.round((passingDiffs / totalDiffs) * 100) : null
        },
        diffs: diffs.map(d => ({
          id: d.Id,
          name: d.Name,
          status: d.Status
        }))
      };
    }));

    res.status(200).json({
      test: {
        id: test.Id,
        name: test.Name,
        path: test.Path,
        repositoryName: test.RepositoryName,
        suiteName: test.SuiteName,
        owner: test.Owner,
        type: test.Type
      },
      totalRuns: statistics.length,
      statistics: statistics
    });
  } catch (error) {
    console.error('Error retrieving test statistics:', error);
    res.status(500).json({ error: 'Internal Server Error', details: error.message });
  }
});

// Get suite-level statistics for test runs - aggregates test and diff pass/fail counts per run
router.get('/suite/statistics', async (req, res) => {
  const { repositoryName, suiteName } = req.query;

  try {
    // Calculate date 3 months ago
    const threeMonthsAgo = new Date();
    threeMonthsAgo.setMonth(threeMonthsAgo.getMonth() - 3);

    // Get all test runs for this suite within the last 3 months
    const testRuns = await TestRun.findAll({
      where: {
        RepositoryName: repositoryName,
        SuiteName: suiteName,
        OverallCreationTimestamp: {
          [Sequelize.Op.gte]: threeMonthsAgo
        }
      },
      include: [
        {
          model: TestResult,
          as: 'TestResults',
          include: [
            {
              model: TestResultDiff,
              as: 'TestsResultsDiffs',
              attributes: ['Id', 'Status']
            }
          ]
        }
      ],
      order: [['OverallCreationTimestamp', 'ASC']]
    });

    if (testRuns.length === 0) {
      return res.status(404).json({ message: 'No test runs found for this suite' });
    }

    // Build statistics for each test run
    const statistics = await Promise.all(testRuns.map(async (testRun) => {
      const testResults = testRun.TestResults || [];

      // Test-level aggregation
      const totalTests = testResults.length;
      const passedTests = testResults.filter(tr => tr.Status === 'passed').length;
      const failedTests = testResults.filter(tr => tr.Status === 'failed').length;
      const queuedTests = testResults.filter(tr => tr.Status === 'queued').length;
      const runningTests = testResults.filter(tr => tr.Status === 'running').length;

      // Diff-level aggregation across all test results in this run
      let totalDiffs = 0;
      let passingDiffs = 0;
      let failingDiffs = 0;

      testResults.forEach(tr => {
        const diffs = tr.TestsResultsDiffs || [];
        totalDiffs += diffs.length;
        passingDiffs += diffs.filter(d => d.Status === 'passed').length;
        failingDiffs += diffs.filter(d => d.Status === 'failed').length;
      });

      // Run duration: earliest test start to latest test end. Left null while any test is still
      // queued/running (the run has not finished yet), consistent with /tests-run-details.
      const startMsValues = testResults
        .filter(tr => tr.ExecutionStartTimestamp)
        .map(tr => new Date(tr.ExecutionStartTimestamp).getTime());
      const endMsValues = testResults
        .filter(tr => tr.ExecutionEndTimestamp)
        .map(tr => new Date(tr.ExecutionEndTimestamp).getTime());

      let durationMs = null;
      let startTimestamp = null;
      let endTimestamp = null;
      if (queuedTests === 0 && runningTests === 0 && startMsValues.length > 0 && endMsValues.length > 0) {
        const minStartMs = Math.min(...startMsValues);
        const maxEndMs = Math.max(...endMsValues);
        durationMs = maxEndMs - minStartMs;
        startTimestamp = new Date(minStartMs);
        endTimestamp = new Date(maxEndMs);
      }

      // Parse artifacts to get artifact details
      const artifacts = testRun.Artifacts || [];
      const artifactDetails = await Promise.all(artifacts.map(async (artifactEntry) => {
        const artifact = await Artifact.findByPk(artifactEntry.Id || artifactEntry.id || artifactEntry);
        if (artifact) {
          return {
            id: artifact.Id,
            buildId: artifact.BuildId,
            buildName: artifact.BuildName,
            repository: artifact.Repository,
            branch: artifact.Branch,
            revision: artifact.Revision
          };
        }
        return { id: artifactEntry.Id || artifactEntry.id || artifactEntry, error: 'Artifact not found' };
      }));

      return {
        testRun: {
          id: testRun.Id,
          name: testRun.Name,
          gridName: testRun.GridName,
          branch: testRun.Branch,
          revision: testRun.Revision,
          overallStatus: testRun.OverallStatus,
          timestamp: testRun.OverallCreationTimestamp
        },
        artifacts: artifactDetails,
        testStatistics: {
          total: totalTests,
          passed: passedTests,
          failed: failedTests,
          queued: queuedTests,
          running: runningTests,
          passedPercentage: totalTests > 0 ? Math.round((passedTests / totalTests) * 100) : null
        },
        diffStatistics: {
          total: totalDiffs,
          passing: passingDiffs,
          failing: failingDiffs,
          passingPercentage: totalDiffs > 0 ? Math.round((passingDiffs / totalDiffs) * 100) : null
        },
        durationStatistics: {
          durationMs: durationMs,
          startTimestamp: startTimestamp,
          endTimestamp: endTimestamp
        }
      };
    }));

    res.status(200).json({
      repositoryName,
      suiteName,
      totalRuns: statistics.length,
      statistics
    });
  } catch (error) {
    console.error('Error retrieving suite statistics:', error);
    res.status(500).json({ error: 'Internal Server Error', details: error.message });
  }
});

module.exports = router;
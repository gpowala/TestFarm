// What a tests repository contains, as seen from the web: its branches and the tests on a branch.
//
// Two different costs are involved, and the functions here are built around them:
//   - asking the remote what branches exist and where they point ("git ls-remote") is one round trip and
//     needs no clone;
//   - reading the tests of a branch needs the *.testfarm files, that is a clone - seconds, not milliseconds.
// A list of tests only changes when the branch moves, so it is kept per COMMIT: the first request for a
// commit pays for the clone, every later one for the same commit - from any user, on any branch pointing
// at it - is answered from memory after a single ls-remote. Nothing can go stale: a branch that moved has
// another commit and therefore another entry.

const { execFile } = require('child_process');
const fs = require('fs');
const path = require('path');

const { sequelize, Test, TestResult, TestRun } = require('./database');
const { describeTestDescriptionProblems } = require('./test-description');
const {
  BranchError, isValidBranchName, repositoryConnectionString, redactRepositorySecrets,
  newCloneDir, removeDir, cloneBranchSparse
} = require('./tests-repository');

const BRANCH_REF_PREFIX = 'refs/heads/';

// The remote must answer within this time; a hanging credential prompt or a dead host must not hold a
// request (and a connection of the browser) for ever.
const LS_REMOTE_TIMEOUT_MS = 60 * 1000;

// Test lists kept in memory, most recently used last. A list is a few kilobytes per hundred tests.
const MAX_CACHED_LISTS = 40;
const cachedLists = new Map();

// Clones in progress, so that several people opening the same branch share one clone.
const pendingLists = new Map();

// Ids per query: SQL Server accepts at most 2100 parameters in one statement.
const ID_CHUNK = 1000;

// git ls-remote [options] <repository> [patterns]: the refs of the remote matching the patterns.
function lsRemote(repository, options, patterns) {
  return new Promise((resolve, reject) => {
    execFile('git', ['ls-remote', ...options, repositoryConnectionString(repository), ...patterns], {
      encoding: 'utf8',
      timeout: LS_REMOTE_TIMEOUT_MS,
      maxBuffer: 32 * 1024 * 1024,
      // Never wait for somebody to type credentials: fail instead.
      env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never' }
    }, (error, stdout, stderr) => {
      if (error) {
        // git explains itself on the first "fatal:" line; what follows is general advice.
        const lines = (stderr || error.message || '').split(/\r?\n/).map(line => line.trim()).filter(Boolean);
        const detail = (lines.find(line => /^(fatal|error):/i.test(line)) || lines[0] || 'git ls-remote failed').replace(/^(fatal|error):\s*/i, '');
        reject(new Error(`Repository "${repository.Name}" could not be reached: ${redactRepositorySecrets(detail, repository)}`));
        return;
      }
      resolve(stdout);
    });
  });
}

// Branches of the repository with the commit each points at, the default branch first.
// `schedulable` is false for a branch whose name the scheduler does not accept (see tests-repository.js).
async function listBranches(repository) {
  // --symref adds the line that says which branch HEAD - the default branch - points at.
  const output = await lsRemote(repository, ['--symref'], ['HEAD', `${BRANCH_REF_PREFIX}*`]);
  return parseBranches(output);
}

function parseBranches(output) {
  let defaultBranch = null;
  const branches = [];

  for (const line of output.split(/\r?\n/)) {
    // "ref: refs/heads/main\tHEAD" names the default branch; "<sha>\trefs/heads/<name>" is a branch.
    const symref = /^ref:\s+refs\/heads\/(\S+)\s+HEAD$/.exec(line);
    if (symref) {
      defaultBranch = symref[1];
      continue;
    }

    const ref = /^([0-9a-f]{40,64})\s+refs\/heads\/(.+)$/.exec(line);
    if (ref) {
      branches.push({ name: ref[2], revision: ref[1], schedulable: isValidBranchName(ref[2]) });
    }
  }

  branches.sort((a, b) => {
    if (a.name === defaultBranch) return -1;
    if (b.name === defaultBranch) return 1;
    return a.name.localeCompare(b.name);
  });

  return { defaultBranch, branches };
}

// The commit a branch points at right now. Throws BranchError when the repository has no such branch.
async function resolveBranchHead(repository, branch) {
  if (!isValidBranchName(branch)) {
    throw new BranchError(`"${branch}" is not an accepted branch name.`);
  }

  // A pattern matches the tail of a ref name, so the answer can hold more than the one branch asked for.
  const output = await lsRemote(repository, [], [`${BRANCH_REF_PREFIX}${branch}`]);
  const found = parseBranches(output).branches.find(candidate => candidate.name === branch);

  if (!found) {
    throw new BranchError(`Branch "${branch}" does not exist in repository "${repository.Name}".`);
  }

  return found.revision;
}

// Every file called `fileName` (test.testfarm, benchmark.testfarm) below a directory.
function findDescriptionFiles(fileName, currentDir, results = []) {
  for (const entry of fs.readdirSync(currentDir, { withFileTypes: true })) {
    if (entry.name === '.git') {
      continue;
    }

    const entryPath = path.join(currentDir, entry.name);
    if (entry.isDirectory()) {
      findDescriptionFiles(fileName, entryPath, results);
    } else if (entry.isFile() && entry.name === fileName) {
      results.push(entryPath);
    }
  }

  return results;
}

// Every test of a clone: its path in the repository and what its test.testfarm says. A description that
// can not be read or executed is still a test of the branch - it is listed with its `problems`, because
// "why is my test not here" is a worse question to answer than "what is wrong with it".
function readTests(cloneDir) {
  const tests = [];

  for (const descriptionFile of findDescriptionFiles('test.testfarm', cloneDir)) {
    const testPath = path.relative(cloneDir, path.dirname(descriptionFile)).replace(/\\/g, '/');

    let description = null;
    let problems;
    try {
      description = JSON.parse(fs.readFileSync(descriptionFile, 'utf8'));
      problems = describeTestDescriptionProblems(description);
    } catch (error) {
      problems = [`the file is not valid JSON (${error.message})`];
    }

    const text = (value) => (typeof value === 'string' && value.trim() !== '' ? value : null);
    const valid = description !== null && typeof description === 'object' && !Array.isArray(description);

    tests.push({
      path: testPath,
      name: valid ? text(description.name) : null,
      description: valid ? text(description.description) : null,
      owner: valid ? text(description.owner) : null,
      type: valid ? (text(description.type) || 'native') : null,
      problems
    });
  }

  tests.sort((a, b) => a.path.localeCompare(b.path));
  return tests;
}

// Every benchmark of a clone: its path in the repository and what its benchmark.testfarm says. Listed even
// when the description can not be read, with its `problems`, as a test is.
function readBenchmarks(cloneDir) {
  const benchmarks = [];

  for (const descriptionFile of findDescriptionFiles('benchmark.testfarm', cloneDir)) {
    const benchmarkPath = path.relative(cloneDir, path.dirname(descriptionFile)).replace(/\\/g, '/');

    let description = null;
    const problems = [];
    try {
      description = JSON.parse(fs.readFileSync(descriptionFile, 'utf8'));
    } catch (error) {
      problems.push(`the file is not valid JSON (${error.message})`);
    }

    const text = (value) => (typeof value === 'string' && value.trim() !== '' ? value : null);
    const valid = description !== null && typeof description === 'object' && !Array.isArray(description);

    // Without a name a benchmark can not be registered.
    if (problems.length === 0 && (!valid || text(description.name) === null)) {
      problems.push('"name" is missing or empty');
    }

    benchmarks.push({
      path: benchmarkPath,
      name: valid ? text(description.name) : null,
      description: valid ? text(description.description) : null,
      owner: valid ? text(description.owner) : null,
      problems
    });
  }

  benchmarks.sort((a, b) => a.path.localeCompare(b.path));
  return benchmarks;
}

function cacheKey(repository, revision) {
  // The URL is part of the key: a repository that is pointed somewhere else is another repository.
  return `${repository.Id}|${repository.Url}|${revision}`;
}

function remember(key, contents) {
  cachedLists.delete(key);
  cachedLists.set(key, contents);

  while (cachedLists.size > MAX_CACHED_LISTS) {
    cachedLists.delete(cachedLists.keys().next().value);
  }
}

// What a branch holds, as { revision, tests, benchmarks } - both lists come from the same clone, so they
// are read and kept together. The lists are shared with the cache: treat them as read-only.
async function listContents(repository, branch) {
  const head = await resolveBranchHead(repository, branch);
  const key = cacheKey(repository, head);

  if (cachedLists.has(key)) {
    const contents = cachedLists.get(key);
    remember(key, contents); // most recently used
    return { revision: head, ...contents };
  }

  if (pendingLists.has(key)) {
    return pendingLists.get(key);
  }

  const pending = (async () => {
    const cloneDir = newCloneDir('catalog', repository);
    try {
      // The branch may have moved between the ls-remote above and this clone; what was read belongs to
      // the commit the clone is at, so that is the commit it is stored and reported under.
      const revision = cloneBranchSparse(repository, branch, cloneDir);
      const contents = { tests: readTests(cloneDir), benchmarks: readBenchmarks(cloneDir) };
      remember(cacheKey(repository, revision), contents);
      return { revision, ...contents };
    } finally {
      removeDir(cloneDir);
    }
  })();

  pendingLists.set(key, pending);
  try {
    return await pending;
  } finally {
    pendingLists.delete(key);
  }
}

// The tests of a branch, as { revision, tests }.
async function listTests(repository, branch) {
  const { revision, tests } = await listContents(repository, branch);
  return { revision, tests };
}

// The benchmarks of a branch, as { revision, benchmarks }.
async function listBenchmarks(repository, branch) {
  const { revision, benchmarks } = await listContents(repository, branch);
  return { revision, benchmarks };
}

// Adds `testId` to each listed test: the id of its Tests row, or null for a test TestFarm has not
// registered yet (it was never scheduled or tagged).
async function withTestIds(repositoryName, tests) {
  const knownTests = await Test.findAll({
    where: { RepositoryName: repositoryName, ParentTestId: null },
    attributes: ['Id', 'Path']
  });

  // Lower case on both sides: the database compares paths without regard to letter case.
  const testIdByPath = new Map();
  for (const test of knownTests) {
    if (test.Path) {
      const key = test.Path.toLowerCase();
      if (!testIdByPath.has(key) || test.Id < testIdByPath.get(key)) {
        testIdByPath.set(key, test.Id);
      }
    }
  }

  return tests.map(test => ({ ...test, testId: testIdByPath.get(test.path.toLowerCase()) ?? null }));
}

// Adds what TestFarm knows about each listed test: its id (set once it was registered) and its most
// recent result, whatever run and branch that was on.
async function withLastResults(repositoryName, tests) {
  const listed = (await withTestIds(repositoryName, tests)).map(test => ({ ...test, lastResult: null }));
  const testIds = listed.map(test => test.testId).filter(id => id !== null);

  const lastResultByTestId = new Map();

  for (let i = 0; i < testIds.length; i += ID_CHUNK) {
    const chunk = testIds.slice(i, i + ID_CHUNK);

    // The newest result of each test is the one with the highest id; fetch only those.
    const newest = await TestResult.findAll({
      attributes: ['TestId', [sequelize.fn('MAX', sequelize.col('Id')), 'LastResultId']],
      where: { TestId: chunk },
      group: ['TestId'],
      raw: true
    });

    const lastResultIds = newest.map(row => row.LastResultId);
    if (lastResultIds.length === 0) {
      continue;
    }

    const results = await TestResult.findAll({
      where: { Id: lastResultIds },
      attributes: ['Id', 'TestId', 'TestRunId', 'Status', 'StatusReason', 'ExecutionStartTimestamp', 'ExecutionEndTimestamp'],
      include: [{ model: TestRun, as: 'TestRun', attributes: ['Id', 'Name', 'Branch', 'OverallCreationTimestamp'] }]
    });

    for (const result of results) {
      lastResultByTestId.set(result.TestId, {
        testResultId: result.Id,
        status: result.Status,
        statusReason: result.StatusReason,
        timestamp: result.ExecutionEndTimestamp || result.ExecutionStartTimestamp || (result.TestRun ? result.TestRun.OverallCreationTimestamp : null),
        testRunId: result.TestRunId,
        testRunName: result.TestRun ? result.TestRun.Name : null,
        branch: result.TestRun ? result.TestRun.Branch : null
      });
    }
  }

  for (const test of listed) {
    if (test.testId !== null) {
      test.lastResult = lastResultByTestId.get(test.testId) ?? null;
    }
  }

  return listed;
}

module.exports = {
  listBranches,
  parseBranches,
  resolveBranchHead,
  listTests,
  listBenchmarks,
  readTests,
  readBenchmarks,
  withTestIds,
  withLastResults
};

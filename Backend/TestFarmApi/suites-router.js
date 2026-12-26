const fs = require('fs');

const express = require('express');
const router = express.Router();

const { UniqueConstraintError } = require('sequelize');

const { sequelize, Repository, Suite, TestRun } = require('./database');
const { requireSession } = require('./auth-session');
const {
  DEFAULT_BRANCH, BranchError, normalizeBranchName, redactRepositorySecrets, newCloneDir, removeDir, cloneBranchSparse
} = require('./tests-repository');
const { listBranches, listTests } = require('./repository-catalog');
const { RULE_PATH_INCLUDE, SuiteRulesError, normalizeRules } = require('./suite-rules');
const {
  SUITE_KIND_TESTS, SuiteError, normalizeSuiteKind, normalizeSuiteName, normalizeSuiteDescription,
  findSuite, resolveRulesOnTests, describeSuite
} = require('./suites');

// Reading suites is open, like the rest of what the web shows; defining them needs a login session.

// Errors a caller can fix become 400; a suite name that is taken becomes 409.
function answerError(res, error, repository, what) {
  if (error instanceof SuiteError || error instanceof SuiteRulesError || error instanceof BranchError) {
    return res.status(400).json({ error: error.message });
  }
  if (error instanceof UniqueConstraintError) {
    return res.status(409).json({ error: 'A suite with this name already exists in this repository.' });
  }
  // A failed git command carries the clone URL (with the repository token) in its message.
  const details = redactRepositorySecrets(error.message, repository);
  console.error(`Error ${what}:`, details);
  return res.status(500).json({ error: 'Internal Server Error', details });
}

async function branchOrDefault(repository, value) {
  if (value === undefined || value === null || String(value).trim() === '') {
    return (await listBranches(repository)).defaultBranch || DEFAULT_BRANCH;
  }
  return normalizeBranchName(value);
}

// The most recent run made with each of the given suites, by suite id.
async function lastRunsOfSuites(suiteIds) {
  const lastRunBySuiteId = new Map();
  if (suiteIds.length === 0) {
    return lastRunBySuiteId;
  }

  const newest = await TestRun.findAll({
    attributes: ['SuiteId', [sequelize.fn('MAX', sequelize.col('Id')), 'LastRunId']],
    where: { SuiteId: suiteIds },
    group: ['SuiteId'],
    raw: true
  });

  const runs = newest.length === 0 ? [] : await TestRun.findAll({
    where: { Id: newest.map(row => row.LastRunId) },
    attributes: ['Id', 'SuiteId', 'Name', 'Branch', 'OverallStatus', 'OverallCreationTimestamp']
  });

  for (const run of runs) {
    lastRunBySuiteId.set(run.SuiteId, {
      Id: run.Id, Name: run.Name, Branch: run.Branch, OverallStatus: run.OverallStatus, OverallCreationTimestamp: run.OverallCreationTimestamp
    });
  }

  return lastRunBySuiteId;
}

// Suites defined in the web, optionally of one repository, each with its most recent run.
router.get('/suites', async (req, res) => {
  try {
    const where = { Kind: normalizeSuiteKind(req.query.kind), IsDeleted: false };
    if (req.query.repository) {
      where.RepositoryName = req.query.repository;
    }

    const suites = await Suite.findAll({ where, order: [['RepositoryName', 'ASC'], ['Name', 'ASC']] });
    const lastRuns = await lastRunsOfSuites(suites.map(suite => suite.Id));

    res.status(200).json(suites.map(suite => ({ ...describeSuite(suite), LastRun: lastRuns.get(suite.Id) ?? null })));
  } catch (error) {
    answerError(res, error, null, 'fetching suites');
  }
});

// How many tests each suite of a repository selects on a branch (the default branch when none is given).
// One request per repository: the tests of the branch are read once and every suite is applied to them.
router.get('/suites-matches', async (req, res) => {
  const { repository: repositoryName } = req.query;

  if (!repositoryName) {
    return res.status(400).json({ error: 'Repository name is required' });
  }

  let repository = null;
  try {
    repository = await Repository.findOne({ where: { Name: repositoryName } });
    if (!repository) {
      return res.status(404).json({ error: `Repository "${repositoryName}" does not exist.` });
    }

    const branch = await branchOrDefault(repository, req.query.branch);
    const { revision, tests } = await listTests(repository, branch);

    const suites = await Suite.findAll({ where: { RepositoryName: repository.Name, Kind: SUITE_KIND_TESTS, IsDeleted: false } });

    const matches = [];
    for (const suite of suites) {
      const { matched } = await resolveRulesOnTests(suite.Rules, repository.Name, tests);
      matches.push({ Id: suite.Id, Matched: matched.length });
    }

    res.status(200).json({ repositoryName: repository.Name, branch, revision, total: tests.length, suites: matches });
  } catch (error) {
    answerError(res, error, repository, 'counting the tests of suites');
  }
});

router.get('/suites/:suiteId', async (req, res) => {
  try {
    const suite = await Suite.findByPk(parseInt(req.params.suiteId));
    if (!suite || suite.IsDeleted) {
      return res.status(404).json({ error: 'This suite does not exist.' });
    }

    res.status(200).json(describeSuite(suite));
  } catch (error) {
    answerError(res, error, null, 'fetching a suite');
  }
});

// What a set of rules selects on a branch of a repository - for a suite that is being edited, so the
// rules do not have to be saved first. Answers with the tests in the suite (and the rule that brought
// each in) and the tests an excluding rule took out (and which one).
router.post('/suite-preview', async (req, res) => {
  const { RepositoryName } = req.body;

  if (!RepositoryName) {
    return res.status(400).json({ error: 'RepositoryName is required' });
  }

  let repository = null;
  try {
    const rules = normalizeRules(req.body.Rules);

    repository = await Repository.findOne({ where: { Name: RepositoryName } });
    if (!repository) {
      return res.status(404).json({ error: `Repository "${RepositoryName}" does not exist.` });
    }

    const branch = await branchOrDefault(repository, req.body.Branch);
    const { revision, tests } = await listTests(repository, branch);
    const { matched, excluded } = await resolveRulesOnTests(rules, repository.Name, tests);

    const describe = ({ test, includedBy, excludedBy }) => ({
      path: test.path, name: test.name, tags: test.tags, problems: test.problems, includedBy, ...(excludedBy ? { excludedBy } : {})
    });

    res.status(200).json({
      repositoryName: repository.Name,
      branch,
      revision,
      total: tests.length,
      matched: matched.map(describe),
      excluded: excluded.map(describe)
    });
  } catch (error) {
    answerError(res, error, repository, 'previewing a suite');
  }
});

router.post('/suites', requireSession, async (req, res) => {
  try {
    const kind = normalizeSuiteKind(req.body.Kind);
    const name = normalizeSuiteName(req.body.Name);
    const description = normalizeSuiteDescription(req.body.Description);
    const rules = normalizeRules(req.body.Rules);

    const repository = req.body.RepositoryName ? await Repository.findOne({ where: { Name: req.body.RepositoryName } }) : null;
    if (!repository) {
      return res.status(400).json({ error: `Repository "${req.body.RepositoryName || ''}" does not exist.` });
    }

    if (await findSuite(repository.Name, kind, name)) {
      return res.status(409).json({ error: `Repository "${repository.Name}" already has a suite named "${name}".` });
    }

    const now = new Date();
    const suite = await Suite.create({
      RepositoryName: repository.Name, Kind: kind, Name: name, Description: description, Rules: rules, IsDeleted: false,
      CreatedBy: req.user.username, CreationTimestamp: now, UpdatedBy: req.user.username, UpdateTimestamp: now
    });

    res.status(201).json(describeSuite(suite));
  } catch (error) {
    answerError(res, error, null, 'creating a suite');
  }
});

// Changes the name, description and rules of a suite. Its repository and kind are what it is; a suite for
// another repository is another suite.
router.put('/suites/:suiteId', requireSession, async (req, res) => {
  try {
    const suite = await Suite.findByPk(parseInt(req.params.suiteId));
    if (!suite || suite.IsDeleted) {
      return res.status(404).json({ error: 'This suite does not exist.' });
    }

    const name = normalizeSuiteName(req.body.Name);
    const description = normalizeSuiteDescription(req.body.Description);
    const rules = normalizeRules(req.body.Rules);

    const sameName = await findSuite(suite.RepositoryName, suite.Kind, name);
    if (sameName && sameName.Id !== suite.Id) {
      return res.status(409).json({ error: `Repository "${suite.RepositoryName}" already has a suite named "${name}".` });
    }

    suite.Name = name;
    suite.Description = description;
    suite.Rules = rules;
    suite.UpdatedBy = req.user.username;
    suite.UpdateTimestamp = new Date();
    await suite.save();

    res.status(200).json(describeSuite(suite));
  } catch (error) {
    answerError(res, error, null, 'updating a suite');
  }
});

// Hides a suite. Runs that were made with it keep its name and their link to it.
router.delete('/suites/:suiteId', requireSession, async (req, res) => {
  try {
    const suite = await Suite.findByPk(parseInt(req.params.suiteId));
    if (!suite || suite.IsDeleted) {
      return res.status(404).json({ error: 'This suite does not exist.' });
    }

    suite.IsDeleted = true;
    suite.UpdatedBy = req.user.username;
    suite.UpdateTimestamp = new Date();
    await suite.save();

    res.status(200).json({ message: `Suite "${suite.Name}" was deleted.` });
  } catch (error) {
    answerError(res, error, null, 'deleting a suite');
  }
});

// Copies the suites of tests.testfarm of a branch (the default branch when none is given) into the web:
// each becomes a suite with one PATH+ rule per test it lists, so it selects exactly what it selected in
// the file. A suite whose name is already defined in the web is left alone - importing twice changes
// nothing, and a suite somebody already edited here is not overwritten.
router.post('/suites-import', requireSession, async (req, res) => {
  const { RepositoryName } = req.body;

  if (!RepositoryName) {
    return res.status(400).json({ error: 'RepositoryName is required' });
  }

  let repository = null;
  let cloneDir = null;
  try {
    repository = await Repository.findOne({ where: { Name: RepositoryName } });
    if (!repository) {
      return res.status(404).json({ error: `Repository "${RepositoryName}" does not exist.` });
    }

    const branch = await branchOrDefault(repository, req.body.Branch);

    cloneDir = newCloneDir('import', repository);
    cloneBranchSparse(repository, branch, cloneDir);

    const configPath = `${cloneDir}/tests.testfarm`;
    if (!fs.existsSync(configPath)) {
      return res.status(400).json({ error: `Branch ${branch} of "${repository.Name}" has no tests.testfarm, so there is nothing to import.` });
    }

    let config;
    try {
      config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    } catch (error) {
      return res.status(400).json({ error: `tests.testfarm on branch ${branch} is not valid JSON (${error.message}).` });
    }

    const fileSuites = config && Array.isArray(config.suites) ? config.suites : [];
    const created = [];
    const skipped = [];

    for (const fileSuite of fileSuites) {
      const label = fileSuite && typeof fileSuite.name === 'string' ? fileSuite.name : '(unnamed)';

      try {
        const name = normalizeSuiteName(fileSuite ? fileSuite.name : null);

        if (await findSuite(repository.Name, SUITE_KIND_TESTS, name)) {
          skipped.push({ name, reason: 'A suite with this name is already defined in the web.' });
          continue;
        }

        const paths = Array.isArray(fileSuite.tests) ? fileSuite.tests : [];
        if (paths.length === 0) {
          skipped.push({ name, reason: 'It lists no tests.' });
          continue;
        }

        const rules = normalizeRules(paths.map(path => ({ type: RULE_PATH_INCLUDE, value: path })));

        const now = new Date();
        const suite = await Suite.create({
          RepositoryName: repository.Name, Kind: SUITE_KIND_TESTS, Name: name,
          Description: `Imported from tests.testfarm (branch ${branch}).`, Rules: rules, IsDeleted: false,
          CreatedBy: req.user.username, CreationTimestamp: now, UpdatedBy: req.user.username, UpdateTimestamp: now
        });

        created.push({ Id: suite.Id, Name: suite.Name, Rules: rules.length });
      } catch (error) {
        if (error instanceof SuiteError || error instanceof SuiteRulesError) {
          skipped.push({ name: label, reason: error.message });
        } else {
          throw error;
        }
      }
    }

    res.status(200).json({ repositoryName: repository.Name, branch, created, skipped });
  } catch (error) {
    answerError(res, error, repository, 'importing suites');
  } finally {
    removeDir(cloneDir);
  }
});

module.exports = router;

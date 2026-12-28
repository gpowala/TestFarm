const fs = require('fs');

const express = require('express');
const router = express.Router();

const { UniqueConstraintError } = require('sequelize');

const { sequelize, Repository, Suite, TestRun, BenchmarksRun } = require('./database');
const { requireSession } = require('./auth-session');
const {
  DEFAULT_BRANCH, BranchError, normalizeBranchName, redactRepositorySecrets, newCloneDir, removeDir, cloneBranchSparse
} = require('./tests-repository');
const { listBranches, listTests, listBenchmarks } = require('./repository-catalog');
const { RULE_PATH_INCLUDE, SuiteRulesError, normalizeRules } = require('./suite-rules');
const {
  SUITE_KIND_TESTS, SUITE_KIND_BENCHMARKS, SuiteError, normalizeSuiteKind, requireRulesFitKind, normalizeSuiteName, normalizeSuiteDescription,
  normalizeSuiteParallel, normalizeSuiteTopology, findSuite, resolveRulesOnTests, resolveRulesOnBenchmarks, describeSuite
} = require('./suites');
const { groupsUsingSuites } = require('./groups');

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

// What a suite of a kind selects from, on a branch: the tests or the benchmarks found there. Both come back
// as { revision, items }, and `resolve` applies rules to them.
//
// Benchmarks have no branches of their own in TestFarm: a benchmarks run always uses the default branch of
// its repository, so that is the only branch a benchmarks suite is ever applied to.
async function contentsForKind(kind, repository, requestedBranch) {
  if (kind === SUITE_KIND_BENCHMARKS) {
    const branch = await branchOrDefault(repository, null);
    const { revision, benchmarks } = await listBenchmarks(repository, branch);
    return { branch, revision, items: benchmarks, resolve: async (rules) => resolveRulesOnBenchmarks(rules, benchmarks) };
  }

  const branch = await branchOrDefault(repository, requestedBranch);
  const { revision, tests } = await listTests(repository, branch);
  return { branch, revision, items: tests, resolve: (rules) => resolveRulesOnTests(rules, repository.Name, tests) };
}

// The most recent run made with each of the given suites, by suite id. Tests suites are run as tests
// runs, benchmarks suites as benchmarks runs.
async function lastRunsOfSuites(suiteIds, kind = SUITE_KIND_TESTS) {
  const Run = kind === SUITE_KIND_BENCHMARKS ? BenchmarksRun : TestRun;
  const lastRunBySuiteId = new Map();
  if (suiteIds.length === 0) {
    return lastRunBySuiteId;
  }

  const newest = await Run.findAll({
    attributes: ['SuiteId', [sequelize.fn('MAX', sequelize.col('Id')), 'LastRunId']],
    where: { SuiteId: suiteIds },
    group: ['SuiteId'],
    raw: true
  });

  const runs = newest.length === 0 ? [] : await Run.findAll({
    where: { Id: newest.map(row => row.LastRunId) },
    attributes: kind === SUITE_KIND_BENCHMARKS
      ? ['Id', 'SuiteId', 'Name', 'OverallStatus', 'OverallCreationTimestamp']
      : ['Id', 'SuiteId', 'Name', 'Branch', 'OverallStatus', 'OverallCreationTimestamp']
  });

  for (const run of runs) {
    lastRunBySuiteId.set(run.SuiteId, {
      Id: run.Id, Name: run.Name, Branch: run.Branch ?? null, OverallStatus: run.OverallStatus, OverallCreationTimestamp: run.OverallCreationTimestamp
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
    const lastRuns = await lastRunsOfSuites(suites.map(suite => suite.Id), where.Kind);
    const groups = await groupsUsingSuites(suites.map(suite => suite.Id));

    res.status(200).json(suites.map(suite => ({
      ...describeSuite(suite),
      LastRun: lastRuns.get(suite.Id) ?? null,
      // The groups that run the suite: [{ Id, Name }].
      Groups: groups.get(suite.Id) ?? []
    })));
  } catch (error) {
    answerError(res, error, null, 'fetching suites');
  }
});

// How many tests each suite of a repository selects on a branch (the default branch when none is given) -
// or, with kind=benchmarks, how many benchmarks each benchmarks suite selects on the default branch.
// One request per repository: the branch is read once and every suite is applied to what it holds.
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

    const kind = normalizeSuiteKind(req.query.kind);
    const { branch, revision, items, resolve } = await contentsForKind(kind, repository, req.query.branch);

    const suites = await Suite.findAll({ where: { RepositoryName: repository.Name, Kind: kind, IsDeleted: false } });

    const matches = [];
    for (const suite of suites) {
      const { matched } = await resolve(suite.Rules);
      matches.push({ Id: suite.Id, Matched: matched.length });
    }

    res.status(200).json({ repositoryName: repository.Name, branch, revision, total: items.length, suites: matches });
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
    const kind = normalizeSuiteKind(req.body.Kind);
    const rules = normalizeRules(req.body.Rules);
    requireRulesFitKind(kind, rules);

    repository = await Repository.findOne({ where: { Name: RepositoryName } });
    if (!repository) {
      return res.status(404).json({ error: `Repository "${RepositoryName}" does not exist.` });
    }

    const { branch, revision, items, resolve } = await contentsForKind(kind, repository, req.body.Branch);
    const { matched, excluded } = await resolve(rules);

    const describe = ({ test, includedBy, excludedBy }) => ({
      path: test.path, name: test.name, tags: test.tags, problems: test.problems, includedBy, ...(excludedBy ? { excludedBy } : {})
    });

    res.status(200).json({
      repositoryName: repository.Name,
      branch,
      revision,
      total: items.length,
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
    requireRulesFitKind(kind, rules);
    const parallel = normalizeSuiteParallel(kind, req.body.Parallel);
    const topology = normalizeSuiteTopology(kind, req.body.Topology);

    const repository = req.body.RepositoryName ? await Repository.findOne({ where: { Name: req.body.RepositoryName } }) : null;
    if (!repository) {
      return res.status(400).json({ error: `Repository "${req.body.RepositoryName || ''}" does not exist.` });
    }

    if (await findSuite(repository.Name, kind, name)) {
      return res.status(409).json({ error: `Repository "${repository.Name}" already has a suite named "${name}".` });
    }

    const now = new Date();
    const suite = await Suite.create({
      RepositoryName: repository.Name, Kind: kind, Name: name, Description: description, Rules: rules, Parallel: parallel, Topology: topology, IsDeleted: false,
      CreatedBy: req.user.username, CreationTimestamp: now, UpdatedBy: req.user.username, UpdateTimestamp: now
    });

    res.status(201).json(describeSuite(suite));
  } catch (error) {
    answerError(res, error, null, 'creating a suite');
  }
});

// Changes the name, description and rules of a suite, and whether its tests may run in parallel on a host
// (left as it is when Parallel is not sent). Its repository and kind are what it is; a suite for another
// repository is another suite.
router.put('/suites/:suiteId', requireSession, async (req, res) => {
  try {
    const suite = await Suite.findByPk(parseInt(req.params.suiteId));
    if (!suite || suite.IsDeleted) {
      return res.status(404).json({ error: 'This suite does not exist.' });
    }

    const name = normalizeSuiteName(req.body.Name);
    const description = normalizeSuiteDescription(req.body.Description);
    const rules = normalizeRules(req.body.Rules);
    requireRulesFitKind(suite.Kind, rules);
    // A caller that does not know about it (an older page, a script) must not switch it off by saving.
    const parallel = req.body.Parallel === undefined ? Boolean(suite.Parallel) : normalizeSuiteParallel(suite.Kind, req.body.Parallel);
    const topology = req.body.Topology === undefined ? (suite.Topology || 'single') : normalizeSuiteTopology(suite.Kind, req.body.Topology);

    // A group gives each of its suites one grid; a client-server suite needs two.
    if (topology === 'client-server' && suite.Topology !== 'client-server') {
      const groups = (await groupsUsingSuites([suite.Id])).get(suite.Id) || [];
      if (groups.length > 0) {
        return res.status(409).json({
          error: `Suite "${suite.Name}" is part of ${groups.length === 1 ? 'group' : 'groups'} ${groups.map(group => `"${group.Name}"`).join(', ')}, and a client-server suite can not be part of a group yet. Take it out of ${groups.length === 1 ? 'that group' : 'those groups'} first.`,
          groups
        });
      }
    }

    const sameName = await findSuite(suite.RepositoryName, suite.Kind, name);
    if (sameName && sameName.Id !== suite.Id) {
      return res.status(409).json({ error: `Repository "${suite.RepositoryName}" already has a suite named "${name}".` });
    }

    suite.Name = name;
    suite.Description = description;
    suite.Rules = rules;
    suite.Parallel = parallel;
    suite.Topology = topology;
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

    // A group that runs the suite would be left with an entry that can not be run.
    const groups = (await groupsUsingSuites([suite.Id])).get(suite.Id) || [];
    if (groups.length > 0) {
      return res.status(409).json({
        error: `Suite "${suite.Name}" is part of ${groups.length === 1 ? 'group' : 'groups'} ${groups.map(group => `"${group.Name}"`).join(', ')}. Take it out of ${groups.length === 1 ? 'that group' : 'those groups'} first.`,
        groups
      });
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
//
// With Kind 'benchmarks' the same is done for benchmarks.testfarm of the default branch.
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

    const kind = normalizeSuiteKind(req.body.Kind);
    const ofBenchmarks = kind === SUITE_KIND_BENCHMARKS;
    const fileName = ofBenchmarks ? 'benchmarks.testfarm' : 'tests.testfarm';

    const branch = await branchOrDefault(repository, ofBenchmarks ? null : req.body.Branch);

    cloneDir = newCloneDir('import', repository);
    cloneBranchSparse(repository, branch, cloneDir);

    const configPath = `${cloneDir}/${fileName}`;
    if (!fs.existsSync(configPath)) {
      return res.status(400).json({ error: `Branch ${branch} of "${repository.Name}" has no ${fileName}, so there is nothing to import.` });
    }

    let config;
    try {
      config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
    } catch (error) {
      return res.status(400).json({ error: `${fileName} on branch ${branch} is not valid JSON (${error.message}).` });
    }

    const fileSuites = config && Array.isArray(config.suites) ? config.suites : [];
    const created = [];
    const skipped = [];

    for (const fileSuite of fileSuites) {
      const label = fileSuite && typeof fileSuite.name === 'string' ? fileSuite.name : '(unnamed)';

      try {
        const name = normalizeSuiteName(fileSuite ? fileSuite.name : null);

        if (await findSuite(repository.Name, kind, name)) {
          skipped.push({ name, reason: 'A suite with this name is already defined in the web.' });
          continue;
        }

        const listed = ofBenchmarks ? fileSuite.benchmarks : fileSuite.tests;
        const paths = Array.isArray(listed) ? listed : [];
        if (paths.length === 0) {
          skipped.push({ name, reason: `It lists no ${ofBenchmarks ? 'benchmarks' : 'tests'}.` });
          continue;
        }

        const rules = normalizeRules(paths.map(path => ({ type: RULE_PATH_INCLUDE, value: path })));

        const now = new Date();
        const suite = await Suite.create({
          RepositoryName: repository.Name, Kind: kind, Name: name,
          Description: `Imported from ${fileName} (branch ${branch}).`, Rules: rules, IsDeleted: false,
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

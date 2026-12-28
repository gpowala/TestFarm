const express = require('express');
const router = express.Router();

const { Repository, Test } = require('./database');
const { requireSession } = require('./auth-session');
const { DEFAULT_BRANCH, BranchError, normalizeBranchName, redactRepositorySecrets } = require('./tests-repository');
const { TestsListError, normalizeTestsList } = require('./tests-list');
const { listBranches, listTests } = require('./repository-catalog');
const { findOrCreateTest } = require('./tests-identity');
const { TagError, normalizeTags, listRepositoryTags, validateTagChange, changeTags } = require('./tests-tags');

// Tags used in a repository with the number of tests carrying each; what the web suggests when tagging.
router.get('/repository-tags', async (req, res) => {
  const { name } = req.query;

  if (!name) {
    return res.status(400).json({ error: 'Repository name is required' });
  }

  try {
    const repository = await Repository.findOne({ where: { Name: name } });
    if (!repository) {
      return res.status(404).json({ error: `Repository "${name}" does not exist.` });
    }

    res.status(200).json({ repositoryName: repository.Name, tags: await listRepositoryTags(repository.Name) });
  } catch (error) {
    console.error('Error fetching repository tags:', error);
    res.status(500).json({ error: 'Internal Server Error', details: error.message });
  }
});

// Adds and removes tags on tests of one repository. Needs a login session.
//
//   RepositoryName   the repository the tests belong to;
//   Add, Remove      tags to put on / take off every given test;
//   TestIds          tests TestFarm already knows (what a results page has), and/or
//   Paths + Branch   tests by their path on a branch (what the tests view of a repository has). A test
//                    that was never scheduled has no row yet; it is registered here, from its
//                    test.testfarm on that branch, so that it can carry the tag. Without Branch the
//                    repository's default branch is used.
//
// All or nothing: when any given test can not be tagged, nothing is changed and the answer says which.
// Answers with the tags of every given test after the change.
router.post('/tests-tags', requireSession, async (req, res) => {
  const { RepositoryName, TestIds, Paths } = req.body;

  if (!RepositoryName) {
    return res.status(400).json({ error: 'RepositoryName is required' });
  }

  let repository = null;
  try {
    const add = normalizeTags(req.body.Add);
    const remove = normalizeTags(req.body.Remove);
    // Before any test is looked up or registered: a change that makes no sense touches nothing.
    validateTagChange(add, remove);

    const hasIds = Array.isArray(TestIds) && TestIds.length > 0;
    const hasPaths = Paths !== undefined && Paths !== null && !(Array.isArray(Paths) && Paths.length === 0);
    if (!hasIds && !hasPaths) {
      return res.status(400).json({ error: 'No tests were given: send TestIds or Paths.' });
    }

    repository = await Repository.findOne({ where: { Name: RepositoryName } });
    if (!repository) {
      return res.status(404).json({ error: `Repository "${RepositoryName}" does not exist.` });
    }

    // testId -> path, in the order given
    const tests = new Map();
    const problems = [];

    if (hasIds) {
      const ids = [...new Set(TestIds.map(Number))];
      if (ids.some(id => !Number.isInteger(id) || id <= 0)) {
        return res.status(400).json({ error: 'TestIds must be ids of tests.' });
      }

      const rows = await Test.findAll({ where: { Id: ids } });
      const rowById = new Map(rows.map(row => [row.Id, row]));

      for (const id of ids) {
        const test = rowById.get(id);
        if (!test) {
          problems.push({ testId: id, error: 'This test does not exist.' });
        } else if (test.RepositoryName !== repository.Name) {
          problems.push({ testId: id, path: test.Path, error: `This test belongs to repository "${test.RepositoryName}".` });
        } else if (test.ParentTestId !== null && test.ParentTestId !== undefined) {
          problems.push({ testId: id, path: test.Path, error: `"${test.Name}" is a child test; only its parent test can be tagged.` });
        } else {
          tests.set(test.Id, test.Path);
        }
      }
    }

    if (hasPaths) {
      const paths = normalizeTestsList(Paths);

      const branch = req.body.Branch === undefined || req.body.Branch === null || String(req.body.Branch).trim() === ''
        ? ((await listBranches(repository)).defaultBranch || DEFAULT_BRANCH)
        : normalizeBranchName(req.body.Branch);

      const listing = await listTests(repository, branch);
      const listedByPath = new Map(listing.tests.map(test => [test.path.toLowerCase(), test]));

      // Check every path before registering any test: all or nothing.
      const found = [];
      for (const path of paths) {
        const listed = listedByPath.get(path.toLowerCase());
        if (!listed) {
          problems.push({ path, error: `There is no test at this path on branch ${branch}.` });
        } else if (!listed.name) {
          problems.push({ path, error: 'Its test.testfarm has no name, so the test can not be registered.' });
        } else {
          found.push(listed);
        }
      }

      if (problems.length === 0) {
        for (const listed of found) {
          const test = await findOrCreateTest(repository.Name, listed.path, listed, { refreshDescription: branch === DEFAULT_BRANCH });
          tests.set(test.Id, test.Path);
        }
      }
    }

    if (problems.length > 0) {
      return res.status(400).json({ error: `${problems.length} of the given tests can not be tagged; nothing was changed.`, problems });
    }

    const tagsByTestId = await changeTags([...tests.keys()], add, remove, req.user.username);

    res.status(200).json({
      repositoryName: repository.Name,
      tests: [...tests.entries()].map(([testId, path]) => ({ testId, path, tags: tagsByTestId.get(testId) ?? [] }))
    });
  } catch (error) {
    if (error instanceof TagError || error instanceof TestsListError || error instanceof BranchError) {
      return res.status(400).json({ error: error.message });
    }
    const details = redactRepositorySecrets(error.message, repository);
    console.error('Error changing tags of tests:', details);
    res.status(500).json({ error: 'Internal Server Error', details });
  }
});

module.exports = router;

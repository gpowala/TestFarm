// What makes two results "the same test".
//
//   - a test of a repository is identified by its PATH in that repository;
//   - a child test (a unit test or Playwright case reported by a test runner) by its PARENT and its NAME.
//
// The suite a run was scheduled with is not part of it: a test listed in two suites, picked for an ad-hoc
// run or rerun on its own is one test with one history. Neither is the name written in test.testfarm:
// renaming a test keeps its history, the row simply shows the new name.
//
// Every place that needs a Tests row goes through here, and the database enforces the same rule with two
// unique indexes (see the migration that merges the rows the old rule - suite and name included - had
// created for one test). Tests.SuiteName is a leftover of that rule and is no longer read or written.

const { UniqueConstraintError } = require('sequelize');

const { Test } = require('./database');

const DEFAULT_TEST_TYPE = 'native';

// Two requests registering the same new test at the same moment both miss in findOne; the unique index
// lets one of them create the row and the other one finds it here.
async function createOrFindExisting(where, values) {
  try {
    return await Test.create({ ...where, ...values, SuiteName: null, CreationTimestamp: new Date() });
  } catch (error) {
    if (error instanceof UniqueConstraintError) {
      const existing = await Test.findOne({ where, order: [['Id', 'ASC']] });
      if (existing) {
        return existing;
      }
    }
    throw error;
  }
}

// Returns the Tests row of the test at `path` of the repository, creating it when it is seen for the
// first time.
//
// `description` is what test.testfarm says about the test: { name, owner, type }. With
// `refreshDescription` an existing row is brought up to date with it. Callers pass true only for runs on
// the default branch: a branch under development may rename a test, and the name everybody sees should
// not follow whichever branch was scheduled last.
async function findOrCreateTest(repositoryName, path, description, { refreshDescription = false } = {}) {
  const where = { RepositoryName: repositoryName, Path: path, ParentTestId: null };
  const values = {
    Name: description.name,
    Owner: description.owner ?? null,
    Type: description.type || DEFAULT_TEST_TYPE
  };

  // Oldest first: on a database whose duplicates are not merged yet this is the row the merge keeps.
  const test = await Test.findOne({ where, order: [['Id', 'ASC']] });
  if (!test) {
    return createOrFindExisting(where, values);
  }

  if (refreshDescription && (test.Name !== values.Name || (test.Owner ?? null) !== values.Owner || test.Type !== values.Type)) {
    test.Name = values.Name;
    test.Owner = values.Owner;
    test.Type = values.Type;
    await test.save();
  }

  return test;
}

// Returns the Tests row of the child test `name` of `parentTest`, creating it when the runner reports it
// for the first time. A child lives where its parent lives and belongs to whoever owns the parent.
async function findOrCreateChildTest(parentTest, name) {
  const where = { ParentTestId: parentTest.Id, Name: name };

  const test = await Test.findOne({ where, order: [['Id', 'ASC']] });
  if (test) {
    return test;
  }

  return createOrFindExisting(where, {
    RepositoryName: parentTest.RepositoryName,
    Path: parentTest.Path,
    Owner: parentTest.Owner,
    Type: parentTest.Type
  });
}

module.exports = {
  findOrCreateTest,
  findOrCreateChildTest
};

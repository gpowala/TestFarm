// Tags on tests: what a tag is, and reading and changing the tags of tests.
//
// A tag is a short lower-case word people put on a test in the web - "smoke", "flaky", "slow",
// "needs-license" - so that a suite can say "every test tagged smoke" or "everything except flaky".
//
//   - Tags are kept in the database (TestTags), not in test.testfarm: tagging must not need a commit, and
//     a tag is the same on every branch.
//   - Only a test of a repository carries tags. A child test (reported by a test runner) is not something
//     a suite can select - its runner is - so it has none.
//   - Lower case only, so "Smoke" and "smoke" can not become two tags, and a tag never looks like one of
//     the rule keywords of a suite, which are upper case (ALL, PATH+, PATH-, TAG+, TAG-). The words
//     themselves are refused as tags all the same.

const { UniqueConstraintError } = require('sequelize');

const { sequelize, Test, TestTag } = require('./database');

const MAX_TAG_LENGTH = 40;
const TAG_PATTERN = /^[a-z0-9][a-z0-9._-]*$/;
const RESERVED_TAGS = new Set(['all', 'path', 'tag']);

// One request tags a selection of tests with a handful of tags; these keep a mistake small.
const MAX_TAGS_PER_CHANGE = 20;
const MAX_TESTS_PER_CHANGE = 1000;

// Ids per query: SQL Server accepts at most 2100 parameters in one statement.
const ID_CHUNK = 1000;

// Raised for input the caller can fix; routers translate it to HTTP 400.
class TagError extends Error {}

function normalizeTag(value) {
  if (typeof value !== 'string') {
    throw new TagError('A tag must be text.');
  }

  const tag = value.trim().toLowerCase();

  if (tag === '') {
    throw new TagError('A tag must not be empty.');
  }
  if (tag.length > MAX_TAG_LENGTH) {
    throw new TagError(`"${tag}" is longer than ${MAX_TAG_LENGTH} characters.`);
  }
  if (!TAG_PATTERN.test(tag)) {
    throw new TagError(`"${tag}" is not an accepted tag. Use letters, digits, ".", "_" and "-", starting with a letter or a digit.`);
  }
  if (RESERVED_TAGS.has(tag)) {
    throw new TagError(`"${tag}" is a keyword of suite rules and can not be used as a tag.`);
  }

  return tag;
}

// A list of tags as sent by a caller (missing = none), normalized, each once.
function normalizeTags(value) {
  if (value === undefined || value === null) {
    return [];
  }
  if (!Array.isArray(value)) {
    throw new TagError('Tags must be given as a list.');
  }

  return [...new Set(value.map(normalizeTag))];
}

function chunks(values) {
  const result = [];
  for (let i = 0; i < values.length; i += ID_CHUNK) {
    result.push(values.slice(i, i + ID_CHUNK));
  }
  return result;
}

// Tags of the given tests, as a Map from test id to its tags in alphabetical order. A test without tags
// is not in the map.
async function tagsOfTests(testIds) {
  const tagsByTestId = new Map();

  for (const chunk of chunks([...new Set(testIds)])) {
    const rows = await TestTag.findAll({ where: { TestId: chunk }, attributes: ['TestId', 'Tag'], raw: true });

    for (const row of rows) {
      if (!tagsByTestId.has(row.TestId)) {
        tagsByTestId.set(row.TestId, []);
      }
      tagsByTestId.get(row.TestId).push(row.Tag);
    }
  }

  for (const tags of tagsByTestId.values()) {
    tags.sort();
  }

  return tagsByTestId;
}

// Adds `tags` (possibly empty) to each test of a listing. Tests are matched by their `testId`; one that
// was never registered has none.
async function withTags(tests) {
  const tagsByTestId = await tagsOfTests(tests.map(test => test.testId).filter(id => id !== null && id !== undefined));
  return tests.map(test => ({ ...test, tags: tagsByTestId.get(test.testId) ?? [] }));
}

// Every tag used in a repository with the number of tests carrying it, alphabetically. This is what the
// web offers as suggestions, so that the same thing gets the same tag.
async function listRepositoryTags(repositoryName) {
  const tests = await Test.findAll({ where: { RepositoryName: repositoryName, ParentTestId: null }, attributes: ['Id'], raw: true });

  const counts = new Map();
  for (const chunk of chunks(tests.map(test => test.Id))) {
    const rows = await TestTag.findAll({
      attributes: ['Tag', [sequelize.fn('COUNT', sequelize.col('Id')), 'Tests']],
      where: { TestId: chunk },
      group: ['Tag'],
      raw: true
    });

    for (const row of rows) {
      counts.set(row.Tag, (counts.get(row.Tag) || 0) + Number(row.Tests));
    }
  }

  return [...counts.entries()]
    .map(([tag, testsCount]) => ({ tag, tests: testsCount }))
    .sort((a, b) => a.tag.localeCompare(b.tag));
}

// Checks a requested change before anything is touched. Throws TagError when it makes no sense.
function validateTagChange(add, remove) {
  const both = add.filter(tag => remove.includes(tag));
  if (both.length > 0) {
    throw new TagError(`"${both[0]}" can not be added and removed at the same time.`);
  }
  if (add.length + remove.length === 0) {
    throw new TagError('Nothing to change: give tags to add or to remove.');
  }
  if (add.length + remove.length > MAX_TAGS_PER_CHANGE) {
    throw new TagError(`At most ${MAX_TAGS_PER_CHANGE} tags can be changed at once.`);
  }
}

// Adds and removes tags on the given tests and returns their tags afterwards (as tagsOfTests does).
// Adding a tag a test already has, or removing one it does not have, is not an error: the outcome asked
// for is "these tests have / do not have this tag".
async function changeTags(testIds, add, remove, username) {
  const ids = [...new Set(testIds)];

  validateTagChange(add, remove);
  if (ids.length > MAX_TESTS_PER_CHANGE) {
    throw new TagError(`At most ${MAX_TESTS_PER_CHANGE} tests can be tagged at once; ${ids.length} were given.`);
  }

  if (remove.length > 0) {
    for (const chunk of chunks(ids)) {
      await TestTag.destroy({ where: { TestId: chunk, Tag: remove } });
    }
  }

  if (add.length > 0) {
    const existing = await tagsOfTests(ids);

    for (const testId of ids) {
      const has = existing.get(testId) || [];

      for (const tag of add) {
        if (has.includes(tag)) {
          continue;
        }

        try {
          await TestTag.create({ TestId: testId, Tag: tag, CreatedBy: username || null, CreationTimestamp: new Date() });
        } catch (error) {
          // Somebody else added the same tag to the same test a moment ago: that is the outcome wanted.
          if (!(error instanceof UniqueConstraintError)) {
            throw error;
          }
        }
      }
    }
  }

  return tagsOfTests(ids);
}

module.exports = {
  MAX_TAG_LENGTH,
  TagError,
  normalizeTag,
  normalizeTags,
  tagsOfTests,
  withTags,
  listRepositoryTags,
  validateTagChange,
  changeTags
};

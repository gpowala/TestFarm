// The rules of a suite, and which tests they select.
//
// A suite does not list its tests; it says how to find them:
//
//   ALL            every test of the repository
//   PATH+ <path>   the test at that path and every test below it
//   PATH- <path>   except the test at that path and every test below it
//   TAG+ <tag>     every test carrying the tag
//   TAG- <tag>     except every test carrying the tag
//
// How they combine - one rule, so that nobody has to reason about order:
//
//   a test is in the suite when at least one including rule (ALL, PATH+, TAG+) selects it
//   and no excluding rule (PATH-, TAG-) does.
//
// Includes add up; an exclude always wins, wherever it stands in the list.
//
// The rules are applied to the tests of ONE BRANCH at the moment a run is scheduled (or a preview is
// asked for). That is what makes a suite follow a branch: a test added under a PATH+ path on a feature
// branch is in the suite for runs of that branch, and nowhere else. Tags are the same on every branch.
//
// Everything here is plain data in, plain data out - no database, no git - so it can be tested alone.

const { TestsListError, normalizeTestPath } = require('./tests-list');
const { TagError, normalizeTag } = require('./tests-tags');

const RULE_ALL = 'ALL';
const RULE_PATH_INCLUDE = 'PATH+';
const RULE_PATH_EXCLUDE = 'PATH-';
const RULE_TAG_INCLUDE = 'TAG+';
const RULE_TAG_EXCLUDE = 'TAG-';

const RULE_TYPES = [RULE_ALL, RULE_PATH_INCLUDE, RULE_PATH_EXCLUDE, RULE_TAG_INCLUDE, RULE_TAG_EXCLUDE];
const INCLUDING_RULES = [RULE_ALL, RULE_PATH_INCLUDE, RULE_TAG_INCLUDE];

const MAX_RULES = 100;

// Raised for rules the caller can fix; routers translate it to HTTP 400.
class SuiteRulesError extends Error {}

// "PATH+ tests/regression" - how a rule is written wherever it is shown as text.
function describeRule(rule) {
  return rule.type === RULE_ALL ? RULE_ALL : `${rule.type} ${rule.value}`;
}

// Rules as sent by a caller, checked and brought to one spelling: [{ type, value }], each rule once.
function normalizeRules(input) {
  if (!Array.isArray(input)) {
    throw new SuiteRulesError('The rules of a suite must be given as a list.');
  }
  if (input.length > MAX_RULES) {
    throw new SuiteRulesError(`A suite can have at most ${MAX_RULES} rules; ${input.length} were given.`);
  }

  const rules = [];
  const seen = new Set();

  input.forEach((item, index) => {
    const position = `Rule ${index + 1}`;

    if (item === null || typeof item !== 'object') {
      throw new SuiteRulesError(`${position} is not a rule.`);
    }

    const type = typeof item.type === 'string' ? item.type.trim().toUpperCase() : '';
    if (!RULE_TYPES.includes(type)) {
      throw new SuiteRulesError(`${position}: "${item.type}" is not a kind of rule. Use ${RULE_TYPES.join(', ')}.`);
    }

    let value = null;
    try {
      if (type === RULE_PATH_INCLUDE || type === RULE_PATH_EXCLUDE) {
        value = normalizeTestPath(item.value);
      } else if (type === RULE_TAG_INCLUDE || type === RULE_TAG_EXCLUDE) {
        value = normalizeTag(item.value);
      }
    } catch (error) {
      if (error instanceof TestsListError || error instanceof TagError) {
        throw new SuiteRulesError(`${position} (${type}): ${error.message}`);
      }
      throw error;
    }

    const key = `${type} ${value === null ? '' : value.toLowerCase()}`;
    if (!seen.has(key)) {
      seen.add(key);
      rules.push({ type, value });
    }
  });

  if (!rules.some(rule => INCLUDING_RULES.includes(rule.type))) {
    throw new SuiteRulesError(`A suite needs at least one rule that includes tests (${INCLUDING_RULES.join(', ')}); with only excluding rules it selects nothing.`);
  }

  return rules;
}

// Whether a path rule covers a test: the test is at the path, or below it. Letter case is ignored, as the
// database ignores it when it identifies a test by its path.
function pathCovers(rulePath, testPath) {
  const rule = rulePath.toLowerCase();
  const test = testPath.toLowerCase();
  return test === rule || test.startsWith(`${rule}/`);
}

function ruleSelects(rule, test) {
  switch (rule.type) {
    case RULE_ALL:
      return true;
    case RULE_PATH_INCLUDE:
    case RULE_PATH_EXCLUDE:
      return pathCovers(rule.value, test.path);
    case RULE_TAG_INCLUDE:
    case RULE_TAG_EXCLUDE:
      return (test.tags || []).includes(rule.value);
    default:
      return false;
  }
}

// Applies rules to tests ([{ path, tags, ... }]) and says what happened to each test a rule touched:
//
//   matched    tests in the suite, each with `includedBy` - the first including rule that selected it;
//   excluded   tests an including rule selected but an excluding rule took out, each with `includedBy`
//              and `excludedBy`.
//
// Tests no including rule selected are in neither list. Both lists keep the order of `tests`, and every
// entry carries the test it is about unchanged, in `test`.
function resolveSuite(rules, tests) {
  const includes = rules.filter(rule => INCLUDING_RULES.includes(rule.type));
  const excludes = rules.filter(rule => !INCLUDING_RULES.includes(rule.type));

  const matched = [];
  const excluded = [];

  for (const test of tests) {
    const includedBy = includes.find(rule => ruleSelects(rule, test));
    if (!includedBy) {
      continue;
    }

    const excludedBy = excludes.find(rule => ruleSelects(rule, test));
    if (excludedBy) {
      excluded.push({ test, includedBy: describeRule(includedBy), excludedBy: describeRule(excludedBy) });
    } else {
      matched.push({ test, includedBy: describeRule(includedBy) });
    }
  }

  return { matched, excluded };
}

module.exports = {
  RULE_ALL,
  RULE_PATH_INCLUDE,
  RULE_PATH_EXCLUDE,
  RULE_TAG_INCLUDE,
  RULE_TAG_EXCLUDE,
  RULE_TYPES,
  MAX_RULES,
  SuiteRulesError,
  describeRule,
  normalizeRules,
  resolveSuite
};

// The failure hash: one value for "what went wrong" in a test result, so that two results that failed in
// the same way can be recognised without reading them - in the history of a test above all.
//
// It is kept on its own (TestsResults.FailureHash), next to the status, and is NULL for a result that did
// not fail. It is made of what the failure consists of, whichever of the three a result has:
//
//   comparisons   a native test fails by its comparisons with gold files. Each comparison that did not pass
//                 contributes its name, its status ("failed", "no gold file", ...) and the hash of its
//                 report, which is taken when the report is uploaded (TestsResultsDiffs.ReportHash).
//   child tests   a test runner fails by the unit tests / Playwright cases it ran. Each child that failed
//                 contributes its name, its status and its own failure hash.
//   the reason    anything else - above all a test that could not be executed at all ('error') - is what
//                 its one-line reason says. A child test has its output as well: the assertion message and
//                 the stack trace are its failure.
//
// "The same" must survive what differs between two runs without meaning anything, so text is normalised
// before it is hashed (see normalizeFailureText): timestamps, durations, GUIDs, memory addresses and the
// folders of absolute paths are masked. This is a heuristic, on purpose a mild one: it may keep apart two
// failures a person would call the same, and should not merge two a person would tell apart.
//
// The hash changes when the rules do; HASH_VERSION is part of what is hashed, so hashes made by different
// rules can not be mistaken for each other. Results that ended before the hash existed have none.
//
// A hash is refreshed whenever what it is made of changes - not only when the result ends: a test
// adapter completes a child test first and uploads its output afterwards.

const crypto = require('crypto');
const zlib = require('zlib');

const { Test, TestResult, TestResultDiff } = require('./database');

const HASH_VERSION = 'v1';

// Statuses of a result that has a failure to hash.
const FAILURE_STATUSES = ['failed', 'error'];

// A diff status that is not a failure.
const PASSED_DIFF_STATUSES = ['passed', 'pass'];

// Text longer than this is hashed as it is: masking is a handful of passes over the whole text.
const MAX_NORMALIZED_LENGTH = 20 * 1024 * 1024;

function sha256(text) {
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex');
}

// Text as it is compared: without what changes from run to run.
function normalizeFailureText(text) {
  if (text === undefined || text === null) {
    return '';
  }

  let result = String(text);
  if (result.length > MAX_NORMALIZED_LENGTH) {
    return result;
  }

  return result
    .replace(/\r\n?/g, '\n')
    // 3f2504e0-4f89-11d3-9a0c-0305e82c3301
    .replace(/\b[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}\b/g, '<guid>')
    // 2026-12-27T10:15:30.123Z, 2026-12-27 10:15, 2026-12-27
    .replace(/\b\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:[.,]\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?)?/g, '<time>')
    // 27/12/2026, 27.12.2026 - with a clock time after it or without
    .replace(/\b\d{1,2}[./]\d{1,2}[./]\d{4}\b/g, '<time>')
    // 10:15:30, 10:15:30.123
    .replace(/\b\d{1,2}:\d{2}:\d{2}(?:[.,]\d+)?\b/g, '<time>')
    // 12 ms, 0.35s, 3 seconds, 2 min
    .replace(/\b\d+(?:[.,]\d+)?\s?(?:ms|msec|s|sec|secs|seconds?|mins?|minutes?)\b/g, '<duration>')
    // 0x7ffd3a2b1c40
    .replace(/\b0x[0-9a-fA-F]{4,}\b/g, '<addr>')
    // C:\agent\work\42\out\result.txt and /var/tmp/run-42/out/result.txt keep their last segment only
    .replace(/\b[A-Za-z]:[\\/](?:[^\\/:*?"<>|\s]+[\\/])*/g, '<dir>/')
    .replace(/(^|[\s"'(=\[>])\/(?:[^\/\s"'<>]+\/)+/g, '$1<dir>/')
    .replace(/[ \t]+/g, ' ')
    .replace(/ ?\n ?/g, '\n')
    .trim();
}

// The hash of a piece of text: of a diff report, of an output.
function hashOfText(text) {
  return sha256(normalizeFailureText(text));
}

function gunzipBase64(value) {
  if (!value) {
    return '';
  }

  try {
    return zlib.gunzipSync(Buffer.from(value, 'base64')).toString('utf8');
  } catch (error) {
    // Not what /upload-output stores; hash it as it is rather than fail the request that got us here.
    return String(value);
  }
}

// What the failure of a result consists of, as lines; the hash is taken over them. Exported for tests.
async function describeFailure(testResult, test) {
  const lines = [HASH_VERSION, `status ${testResult.Status}`];

  const diffs = await TestResultDiff.findAll({
    where: { TestResultId: testResult.Id },
    attributes: ['Name', 'Status', 'ReportHash'],
    raw: true
  });
  const failedDiffs = diffs
    .filter(diff => !PASSED_DIFF_STATUSES.includes(String(diff.Status).toLowerCase()))
    .map(diff => `diff ${diff.Name} | ${diff.Status} | ${diff.ReportHash || ''}`)
    .sort();

  if (failedDiffs.length > 0) {
    return [...lines, ...failedDiffs];
  }

  const children = await TestResult.findAll({
    where: { TestRunId: testResult.TestRunId, Status: FAILURE_STATUSES },
    attributes: ['Status', 'FailureHash'],
    include: [{ model: Test, as: 'Test', attributes: ['Name'], where: { ParentTestId: testResult.TestId }, required: true }]
  });
  const failedChildren = children
    .map(child => `child ${child.Test.Name} | ${child.Status} | ${child.FailureHash || ''}`)
    .sort();

  if (failedChildren.length > 0) {
    return [...lines, ...failedChildren];
  }

  lines.push(`reason ${normalizeFailureText(testResult.StatusReason)}`);

  if (test && test.ParentTestId !== null && test.ParentTestId !== undefined && testResult.ExecutionOutput) {
    lines.push(`output ${hashOfText(gunzipBase64(testResult.ExecutionOutput))}`);
  }

  return lines;
}

// Brings the failure hash of a result in line with the result as it is now, and that of its parent
// test's result when this one is a child. Never throws: a hash is an aid, and must not be the reason a
// test can not be completed.
async function refreshFailureHash(testResultId) {
  try {
    const testResult = await TestResult.findByPk(testResultId);
    if (!testResult) {
      return null;
    }

    const test = await Test.findByPk(testResult.TestId, { attributes: ['Id', 'ParentTestId'] });

    const hash = FAILURE_STATUSES.includes(testResult.Status)
      ? sha256((await describeFailure(testResult, test)).join('\n'))
      : null;

    if (testResult.FailureHash !== hash) {
      await TestResult.update({ FailureHash: hash }, { where: { Id: testResult.Id } });
    }

    // The runner's result is made of its children's: when it has already ended, it follows.
    if (test && test.ParentTestId !== null && test.ParentTestId !== undefined) {
      const parentResult = await TestResult.findOne({
        where: { TestRunId: testResult.TestRunId, TestId: test.ParentTestId, Status: FAILURE_STATUSES },
        attributes: ['Id']
      });

      if (parentResult) {
        await refreshFailureHash(parentResult.Id);
      }
    }

    return hash;
  } catch (error) {
    console.error(`Error refreshing the failure hash of test result ${testResultId}:`, error);
    return null;
  }
}

module.exports = {
  HASH_VERSION,
  FAILURE_STATUSES,
  normalizeFailureText,
  hashOfText,
  describeFailure,
  refreshFailureHash
};

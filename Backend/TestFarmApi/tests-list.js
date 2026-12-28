// An ad-hoc list of tests: what a caller sends instead of a suite name to schedule a "TEMP" run.
//
// The list is paths of tests in the repository, as a suite of tests.testfarm would list them. Unlike a
// suite - which the repository's owners wrote and the backend takes as it is - this comes from a request,
// so it is checked and brought to one spelling before anything touches the file system:
//   - "tests\login\" and "./tests/login" are the same test as "tests/login", and must find the same Tests
//     row (a test is identified by repository + path, see tests-identity.js);
//   - a path must stay inside the repository clone.

const RUN_KIND_SUITE = 'suite';
const RUN_KIND_TEMP = 'temp';

// Shown wherever a run's suite would be shown.
const TEMP_RUN_LABEL = 'TEMP';

// A run is one request, one sparse clone and one notification; this keeps a mistake from queueing a
// repository's worth of jobs.
const MAX_TESTS_IN_LIST = 500;

// Tests.Path is 255 characters wide.
const MAX_TEST_PATH_LENGTH = 255;

// Characters Windows does not allow in a file name (":" also rules out drive letters and URLs), plus
// control characters.
const FORBIDDEN_PATH_CHARACTERS = /[<>:"|?*\u0000-\u001f]/;

// Raised for a list the caller can fix; routers translate it to HTTP 400.
class TestsListError extends Error {}

function normalizeTestPath(value) {
  if (typeof value !== 'string') {
    throw new TestsListError('Every test must be given as its path in the repository (a string).');
  }

  const raw = value.trim();
  if (raw === '') {
    throw new TestsListError('A test path must not be empty.');
  }

  if (FORBIDDEN_PATH_CHARACTERS.test(raw)) {
    throw new TestsListError(`"${raw}" is not a path of a test in the repository.`);
  }

  const slashed = raw.replace(/\\/g, '/');
  if (slashed.startsWith('/')) {
    throw new TestsListError(`"${raw}" must be relative to the root of the repository.`);
  }

  const segments = slashed.split('/').filter(segment => segment !== '' && segment !== '.');
  if (segments.length === 0 || segments.includes('..')) {
    throw new TestsListError(`"${raw}" is not a path of a test in the repository.`);
  }

  const normalized = segments.join('/');
  if (normalized.length > MAX_TEST_PATH_LENGTH) {
    throw new TestsListError(`"${raw}" is longer than ${MAX_TEST_PATH_LENGTH} characters.`);
  }

  return normalized;
}

// Returns the list as normalized paths, in the order given, each test once.
function normalizeTestsList(value) {
  if (!Array.isArray(value)) {
    throw new TestsListError('Tests must be a list of test paths.');
  }

  if (value.length === 0) {
    throw new TestsListError('Tests must list at least one test.');
  }

  const paths = [];
  const seen = new Set();

  for (const item of value) {
    const path = normalizeTestPath(item);

    // The same test is one job however often - and in whatever letter case - it was listed.
    const key = path.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      paths.push(path);
    }
  }

  if (paths.length > MAX_TESTS_IN_LIST) {
    throw new TestsListError(`A run can list at most ${MAX_TESTS_IN_LIST} tests; ${paths.length} were sent.`);
  }

  return paths;
}

module.exports = {
  RUN_KIND_SUITE,
  RUN_KIND_TEMP,
  TEMP_RUN_LABEL,
  MAX_TESTS_IN_LIST,
  TestsListError,
  normalizeTestPath,
  normalizeTestsList
};

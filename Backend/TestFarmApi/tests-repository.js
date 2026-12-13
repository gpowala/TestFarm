// Git access to tests repositories for branch-aware tests runs.
//
// Kept apart from the routers so that scheduling and rebaseline share one definition of what a valid
// branch name is, how a branch is cloned and how credentials are kept out of API responses.

const { execSync, execFileSync } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

const { appSettings } = require('./appsettings');

const DEFAULT_BRANCH = 'main';
const BRANCH_REF_PREFIX = 'refs/heads/';

// Raised for problems the caller can fix by sending a different branch (bad name, branch does not exist).
// Routers translate it to HTTP 400 instead of the generic 500.
class BranchError extends Error {}

// Deliberately narrower than what git itself accepts: the name ends up on a command line (cmd.exe for the
// sparse clone), so only characters that need no escaping there are allowed. No spaces, quotes, "&", "%",
// "!", "^", "~", ":" etc.
const BRANCH_NAME_PATTERN = /^[A-Za-z0-9._#+/-]+$/;

function isValidBranchName(branch) {
  if (branch.length === 0 || branch.length > 255) return false;
  if (!BRANCH_NAME_PATTERN.test(branch)) return false;
  if (branch.startsWith('-')) return false;           // would be read by git as an option
  if (branch.includes('..')) return false;            // git revision-range syntax
  if (branch.endsWith('.')) return false;

  // Rules git applies to every "/"-separated component of a ref name.
  return branch.split('/').every(part =>
    part.length > 0 &&                                // no leading, trailing or doubled "/"
    !part.startsWith('.') &&
    !part.endsWith('.lock')
  );
}

// Turns the Branch value of a request into a plain branch name.
//  - missing / empty           -> the default branch
//  - "refs/heads/feature/x"    -> "feature/x" (CI systems such as Azure DevOps send the full ref)
//  - any other "refs/..." ref  -> rejected (pull request and tag refs are not branches)
function normalizeBranchName(value) {
  if (value === undefined || value === null) return DEFAULT_BRANCH;
  if (typeof value !== 'string') throw new BranchError('Branch must be a string.');

  let branch = value.trim();
  if (branch === '') return DEFAULT_BRANCH;

  if (branch.startsWith(BRANCH_REF_PREFIX)) {
    branch = branch.slice(BRANCH_REF_PREFIX.length);
  } else if (branch.startsWith('refs/')) {
    throw new BranchError(`"${branch}" is not a branch. Only branches (refs/heads/...) can be tested.`);
  }

  if (!isValidBranchName(branch)) {
    throw new BranchError(`"${branch}" is not an accepted branch name. Allowed characters: letters, digits, ".", "_", "-", "#", "+" and "/".`);
  }

  return branch;
}

function repositoryConnectionString(repository) {
  return `https://${repository.User}:${repository.Token}@${repository.Url.replace(/^https?:\/\//, '')}`;
}

// git prints the remote URL - credentials included - in its error messages, and Node adds the whole command
// line to the error of a failed child process. Strip both before any of that text leaves the server.
function redactRepositorySecrets(text, repository) {
  let redacted = String(text).replace(/(https?:\/\/)[^/\s@"']+@/gi, '$1***@');
  if (repository && repository.Token) {
    redacted = redacted.split(repository.Token).join('***');
  }
  return redacted;
}

// A folder no other request uses. Requests for the same repository used to share one folder, so two runs
// scheduled at the same time (now likely: one per branch) broke each other's clone.
function newCloneDir(purpose, repository) {
  const unique = `${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
  return path.join(appSettings.storage.repositories, `${purpose}_${repository.Id}_${unique}`);
}

function removeDir(dir) {
  if (dir && fs.existsSync(dir)) {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch (e) {
      console.error(`Failed to remove directory ${dir}: ${e.message}`);
    }
  }
}

function git(cwd, args) {
  return execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', stdio: 'pipe' }).trim();
}

function isBranchNotFound(error) {
  const output = `${error.stderr || ''}${error.stdout || ''}${error.message || ''}`;
  return /Remote branch .* not found/i.test(output) || /Could not find remote branch/i.test(output);
}

// Checks out only the *.testfarm description files of one branch into targetDir and returns the commit the
// branch points at. Reading the commit from this very clone guarantees that the recorded revision is the
// one the list of tests was read from.
function cloneBranchSparse(repository, branch, targetDir) {
  if (!isValidBranchName(branch)) {
    throw new BranchError(`"${branch}" is not an accepted branch name.`);
  }

  fs.mkdirSync(appSettings.storage.repositories, { recursive: true });

  const script = path.join(__dirname, 'git_clone_sparse.bat');
  try {
    execSync(`"${script}" "${repositoryConnectionString(repository)}" "${targetDir}" "testfarm" "${branch}"`, { stdio: 'pipe' });
  } catch (error) {
    if (isBranchNotFound(error)) {
      throw new BranchError(`Branch "${branch}" does not exist in repository "${repository.Name}".`);
    }
    throw error;
  }

  // "git clone --branch" also accepts a tag and leaves HEAD detached. A tag cannot be rebaselined (there is
  // nothing to push to), so only a real branch is accepted.
  let checkedOutBranch = null;
  try {
    checkedOutBranch = git(targetDir, ['symbolic-ref', '--short', '-q', 'HEAD']);
  } catch (e) {
    checkedOutBranch = null;
  }
  if (checkedOutBranch !== branch) {
    throw new BranchError(`"${branch}" is not a branch of repository "${repository.Name}".`);
  }

  return git(targetDir, ['rev-parse', 'HEAD']);
}

module.exports = {
  DEFAULT_BRANCH,
  BranchError,
  normalizeBranchName,
  isValidBranchName,
  repositoryConnectionString,
  redactRepositorySecrets,
  newCloneDir,
  removeDir,
  cloneBranchSparse
};

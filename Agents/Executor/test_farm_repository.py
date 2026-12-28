"""Brings the local clone of a tests repository to the sources a job must run on.

Kept free of service / win32 imports so it can be exercised on its own.

A host keeps ONE clone per repository and reuses it for every job. Since tests runs can target any
branch, "pull whatever is checked out" is no longer enough:
  * a tests run names the exact commit to use (pinned when the run was scheduled), so every test of
    a run executes on the same sources even if the branch moves or is force-pushed meanwhile;
  * a job without a pinned commit gets the head of its branch, or of the repository's default branch;
  * when the clone has to move to another commit, leftovers of the previous one are removed -
    otherwise files written by tests of one branch would be visible to tests of another.
"""

import logging
import os
import re
import subprocess
import time
from typing import List, Optional

logger = logging.getLogger(__name__)

_CREDENTIALS_IN_URL = re.compile(r"(https?://)[^/\s@'\"]+@", re.IGNORECASE)
_COMMIT_ID = re.compile(r"^[0-9a-fA-F]{7,64}$")

_FETCH_ATTEMPTS = 3
_FETCH_RETRY_DELAY = 10  # seconds


class RepositoryCheckoutError(RuntimeError):
    """The clone could not be brought to the requested sources. The message is safe to show to users."""


def _redact(text: str) -> str:
    # git echoes the remote URL - credentials included - in its messages.
    return _CREDENTIALS_IN_URL.sub(r"\1***@", text)


def _git(args: List[str], cwd: Optional[str] = None, check: bool = True) -> subprocess.CompletedProcess:
    env = os.environ.copy()
    # The agent runs as a service: never let git wait for somebody to type credentials.
    env["GIT_TERMINAL_PROMPT"] = "0"
    env["GCM_INTERACTIVE"] = "never"

    result = subprocess.run(["git", *args], cwd=cwd, env=env, capture_output=True,
                            text=True, encoding="utf-8", errors="replace")

    if check and result.returncode != 0:
        raise RepositoryCheckoutError(
            f"git {_redact(' '.join(args))} failed (exit code {result.returncode}): {_redact(result.stderr.strip())}")

    return result


def _fetch(local_dir: str) -> None:
    for attempt in range(1, _FETCH_ATTEMPTS + 1):
        try:
            _git(["fetch", "--prune", "origin"], cwd=local_dir)
            return
        except RepositoryCheckoutError as e:
            if attempt == _FETCH_ATTEMPTS:
                raise
            logger.warning(f"Fetch failed (attempt {attempt} of {_FETCH_ATTEMPTS}), retrying in {_FETCH_RETRY_DELAY}s: {e}")
            time.sleep(_FETCH_RETRY_DELAY)


def _commit_id(local_dir: str, rev: str) -> Optional[str]:
    """Full id of the commit `rev` names, or None when the clone does not have it."""
    result = _git(["rev-parse", "--verify", "--quiet", f"{rev}^{{commit}}"], cwd=local_dir, check=False)
    return result.stdout.strip() if result.returncode == 0 and result.stdout.strip() else None


def _resolve_target(local_dir: str, branch: Optional[str], revision: Optional[str]) -> str:
    if revision:
        if not _COMMIT_ID.match(revision):
            raise RepositoryCheckoutError(f"'{revision}' is not a commit id.")

        target = _commit_id(local_dir, revision)
        if target is None:
            # Not reachable from any branch any more (force-push, deleted branch). Servers usually
            # still hand such a commit out when it is asked for by id.
            _git(["fetch", "origin", revision], cwd=local_dir, check=False)
            target = _commit_id(local_dir, revision)

        if target is None:
            raise RepositoryCheckoutError(
                f"Commit {revision} of branch '{branch}' is no longer available in the repository. "
                f"The branch was probably force-pushed or deleted after the run was scheduled.")
        return target

    if branch:
        target = _commit_id(local_dir, f"refs/remotes/origin/{branch}")
        if target is None:
            raise RepositoryCheckoutError(f"Branch '{branch}' does not exist in the repository.")
        return target

    # No branch requested: the repository's default branch, whatever it is called.
    _git(["remote", "set-head", "origin", "--auto"], cwd=local_dir, check=False)
    target = _commit_id(local_dir, "refs/remotes/origin/HEAD")
    if target is None:
        raise RepositoryCheckoutError("Could not determine the default branch of the repository.")
    return target


def checkout_repository(local_dir: str, connection_string: str,
                        branch: Optional[str] = None, revision: Optional[str] = None) -> str:
    """Makes `local_dir` a clone of the repository checked out at the requested sources.

    revision - commit to check out (takes precedence over branch)
    branch   - branch whose current head to check out when no revision is given;
               None means the repository's default branch

    Returns the id of the commit that is checked out.
    """
    if os.path.isdir(os.path.join(local_dir, ".git")):
        logger.info("Repository already exists. Fetching latest changes...")
        _git(["remote", "set-url", "origin", connection_string], cwd=local_dir)
        _fetch(local_dir)
    else:
        logger.info("Repository does not exist. Cloning new repository...")
        os.makedirs(local_dir, exist_ok=True)
        _git(["clone", connection_string, local_dir])

    target = _resolve_target(local_dir, branch, revision)

    if _commit_id(local_dir, "HEAD") == target:
        # Same sources as the previous job: leave the working tree exactly as it is.
        logger.info(f"Repository is already at commit {target}")
        return target

    logger.info(f"Checking out commit {target}...")
    # Detached on purpose: the clone follows commits, not a local branch that could diverge from the
    # remote one. --force drops local modifications of tracked files, clean removes untracked files
    # and directories left behind by tests of the previous commit (ignored files are kept).
    _git(["checkout", "--force", "--detach", target], cwd=local_dir)
    _git(["clean", "-fd"], cwd=local_dir)

    return target

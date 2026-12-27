import { Note } from './note';
import { WorkItemLink } from './work-item';

/** A branch of a tests repository and the commit it points at. */
export interface RepositoryBranch {
  name: string;
  revision: string;
  /** False when TestFarm does not accept the branch name; such a branch can not be listed or scheduled. */
  schedulable: boolean;
}

export interface RepositoryBranchesResponse {
  repositoryName: string;
  /** The repository's default branch; null when the remote does not say. */
  defaultBranch: string | null;
  /** Default branch first, then by name. */
  branches: RepositoryBranch[];
}

/** The most recent result of a test, on whatever run and branch that was. */
export interface RepositoryTestLastResult {
  testResultId: number;
  status: string;
  statusReason: string | null;
  /** When it finished - or started, or was scheduled, whichever is the latest that is known. */
  timestamp: string | null;
  testRunId: number;
  testRunName: string | null;
  branch: string | null;
}

/** A test found on a branch of a repository: a directory with a test.testfarm. */
export interface RepositoryTest {
  /** Path of the test in the repository - what identifies it. */
  path: string;
  /** From test.testfarm; null when the file could not be read. */
  name: string | null;
  description: string | null;
  owner: string | null;
  type: string | null;
  /** What is wrong with the description, if anything: such a test can not be executed. */
  problems: string[];
  /** Set once the test is registered (scheduled or tagged for the first time); gives access to its history and statistics. */
  testId: number | null;
  /** Tags put on the test in the web, alphabetical. The same on every branch. */
  tags: string[];
  /** The note on the test; null without one, and for a test that is not registered yet. */
  note?: Note | null;
  /** Work items of a tracker the test is linked to. */
  workItems?: WorkItemLink[];
  lastResult: RepositoryTestLastResult | null;
}

export interface RepositoryTestsResponse {
  repositoryName: string;
  branch: string;
  /** Commit of the branch the list was read from. */
  revision: string;
  tests: RepositoryTest[];
}

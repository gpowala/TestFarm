import { Artifact } from './artifact';

/**
 * What a line of a group makes when the group is run, and so what a run of a group run is: a tests run (of a
 * tests suite) or a benchmarks run (of a benchmarks suite).
 */
export type GroupMemberKind = 'tests' | 'benchmarks';

/** One thing a group runs: a suite, and the grid that executes it. */
export interface GroupEntryDraft {
  SuiteId: number;
  GridName: string;
}

/** An entry as the backend sends it: with the suite it stands for. */
export interface GroupEntry extends GroupEntryDraft {
  /** Null when the suite no longer exists. */
  SuiteName: string | null;
  RepositoryName: string | null;
  /** The kind of the suite; null when the suite no longer exists. */
  Kind: GroupMemberKind | null;
  /** Why the entry can not be run right now (its suite was deleted); null when it can. */
  Problem: string | null;
}

/**
 * A group: several suites that are run together, each on the grid that executes it. The suites can belong
 * to different repositories and be tests suites or benchmarks suites, and one suite can be in a group on more
 * than one grid.
 */
export interface Group {
  Id: number;
  Name: string;
  Description: string | null;
  Entries: GroupEntry[];
  CreatedBy: string | null;
  CreationTimestamp: string;
  UpdatedBy: string | null;
  UpdateTimestamp: string;
}

export interface GroupLastRun {
  Id: number;
  Name: string;
  OverallStatus: string;
  OverallCreationTimestamp: string;
}

/** A group as the list of groups carries it. */
export interface GroupListEntry extends Group {
  LastRun: GroupLastRun | null;
}

/** What is sent to create or change a group. */
export interface GroupDraft {
  Name: string;
  Description: string | null;
  Entries: GroupEntryDraft[];
}

/** One run of a group: what ties the runs of its suites together, with one status for all of them. */
export interface GroupRunDescription {
  Id: number;
  /** Null when the group was removed from the database; GroupName is the name it had. */
  GroupId: number | null;
  GroupName: string;
  Name: string;
  /** queued, running, passed, failed or canceled. */
  OverallStatus: string;
  OverallCreationTimestamp: string;
  /** When the last run finished or the group run was cancelled; null while it is under way. */
  OverallEndTimestamp: string | null;
  /** Left out of the list of group runs unless hidden ones are asked for. Hiding it hides its runs too. */
  Hidden?: boolean;
}

/**
 * What a list of runs - tests runs or benchmarks runs - carries about the group run a run is part of: enough
 * to mark the run and to lead to the group run's page.
 */
export interface GroupRunReference {
  Id: number;
  GroupId: number | null;
  GroupName: string;
  Name: string;
  OverallStatus: string;
  OverallCreationTimestamp?: string;
}

/** A run of one suite inside a group run: a tests run or a benchmarks run - Kind says which. */
export interface GroupRunMemberSummary {
  Kind: GroupMemberKind;
  /** Id of the tests run or of the benchmarks run; the two are numbered separately. */
  Id: number;
  Name: string;
  RepositoryName: string;
  SuiteName: string;
  SuiteId: number | null;
  /** The tests branch; null for a benchmarks run, which has none. */
  Branch: string | null;
  Revision: string | null;
  GridName: string;
  /** For a benchmarks run: queued, running, completed or canceled. */
  OverallStatus: string;
  OverallCreationTimestamp: string;
  /** Left out of the list of runs of its kind unless hidden ones are asked for. */
  Hidden?: boolean;
}

/** The same with its numbers: those of its tests for a tests run, of its benchmarks for a benchmarks run. */
export interface GroupRunMember extends GroupRunMemberSummary {
  TotalTests?: number;
  PassedTests?: number;
  FailedTests?: number;
  ErrorTests?: number;
  QueuedTests?: number;
  RunningTests?: number;
  CanceledTests?: number;

  TotalBenchmarks?: number;
  CompletedBenchmarks?: number;
  QueuedBenchmarks?: number;
  RunningBenchmarks?: number;
  CanceledBenchmarks?: number;
}

/** A group run as the list of group runs carries it: with the runs it consists of. */
export interface GroupRunListEntry extends GroupRunDescription {
  Runs: GroupRunMemberSummary[];
}

export interface GroupRunDetails extends GroupRunDescription {
  TeamsNotificationUrl: string | null;
  Artifacts: Artifact[];
  Runs: GroupRunMember[];
}

/** Where the page of a run of a group run is. */
export function memberRunLink(member: { Kind: GroupMemberKind; Id: number }): (string | number)[] {
  return [member.Kind === 'benchmarks' ? '/benchmarks-run-results' : '/tests-run-results', member.Id];
}

export interface ScheduleGroupRunRequest {
  GroupId: number;
  GroupRunName: string;
  /**
   * Tests branch per repository; a repository that is not named runs on its default branch. Benchmarks suites
   * always run on the default branch.
   */
  Branches?: { [repositoryName: string]: string };
  /** Ids of the builds every run installs first. */
  Artifacts?: number[];
  TeamsNotificationUrl?: string;
}

/** Why a suite of a group could not be run, or was left out of a group run. */
export interface GroupRunProblem {
  suiteId: number;
  suiteName: string | null;
  repositoryName: string | null;
  kind?: GroupMemberKind | null;
  gridName: string;
  error: string;
}

export interface ScheduleGroupRunResponse extends GroupRunDescription {
  Runs: { Kind: GroupMemberKind; Id: number; Name: string; SuiteName: string; RepositoryName: string; GridName: string; Branch: string }[];
  /** Suites whose run could not be created because none of their tests or benchmarks could be queued. */
  failedRuns: GroupRunProblem[];
}

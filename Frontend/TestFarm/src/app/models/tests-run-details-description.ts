import { Artifact } from "./artifact";
import { RunPriority } from "./run-priority";

/** Enough of a run to link to it. */
export interface TestsRunLink {
  Id: number;
  Name: string;
  OverallStatus: string;
}

export interface TestsRunDetailsDescription {
  Id: number;
  Name: string;
  Artifacts: Artifact[];
  GridName: string;
  /** Which of the runs waiting for the grid goes first; it can be changed while the run has not ended. */
  Priority?: RunPriority;
  /** Whether hosts may execute several tests of the run at once; taken from the suite when it was scheduled. */
  Parallel?: boolean;
  /** Left out of the list of runs unless hidden ones are asked for. */
  Hidden?: boolean;
  RepositoryName: string;
  /** Suite the run was scheduled from; null for a TEMP run. */
  SuiteName: string | null;
  /** Id of the suite when it is defined in the web; null for a suite of tests.testfarm and for a TEMP run. */
  SuiteId?: number | null;
  /** 'suite', or 'temp' for a run of an ad-hoc list of tests - see tests-run-kind.ts. */
  Kind?: string;
  /** Set when the run is one of the runs of a group run. */
  GroupRunId?: number | null;
  /** That group run; null when the run is not part of one. */
  GroupRun?: { Id: number; Name: string; GroupId: number | null; GroupName: string; OverallStatus: string } | null;
  /** Set when this run is a rerun of tests picked from another run. */
  SourceTestsRunId?: number | null;
  /** The run this one is a rerun of; null when this is not a rerun or the source run no longer exists. */
  SourceTestsRun?: TestsRunLink | null;
  /** Reruns made from this run, oldest first. */
  Reruns?: TestsRunLink[];
  /** Branch of the tests repository the run was scheduled for. */
  Branch?: string;
  /** Commit of that branch the run is pinned to; null for runs scheduled before commits were recorded. */
  Revision?: string | null;

  OverallCreationTimestamp: string;
  OverallExecutionStartTimestamp: string;
  OverallExecutionEndTimestamp: string | null;
  TotalDurationMs: number | null;

  OverallStatus: string;

  QueuedTests: number;
  RunningTests: number;
  PassedTests: number;
  FailedTests: number;
  /** Tests that could not be executed at all. Missing from a backend that predates the field. */
  ErrorTests?: number;
  TotalTests: number;

  TeamsNotificationUrl: string;
}

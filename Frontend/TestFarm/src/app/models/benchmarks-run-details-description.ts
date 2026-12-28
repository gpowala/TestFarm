import { Artifact } from "./artifact";
import { GroupRunReference } from "./group";
import { RunPriority } from "./run-priority";

export interface BenchmarksRunDetailsDescription {
  Id: number;
  Name: string;
  Artifacts: Artifact[];
  GridName: string;
  /** Which of the runs waiting for the grid goes first; it can be changed while the run has not ended. */
  Priority?: RunPriority;
  /** Left out of the list of runs unless hidden ones are asked for. */
  Hidden?: boolean;
  RepositoryName: string;
  SuiteName: string;
  /** Id of the suite when it is defined in the web; null for a suite of benchmarks.testfarm. */
  SuiteId?: number | null;
  /** Set when the run is one of the runs of a group run; GroupRun then says which. */
  GroupRunId?: number | null;
  GroupRun?: GroupRunReference | null;

  OverallCreationTimestamp: string;
  OverallExecutionStartTimestamp: string;
  OverallExecutionEndTimestamp: string | null;
  TotalDurationMs: number | null;

  OverallStatus: string;

  QueuedBenchmarks: number;
  RunningBenchmarks: number;
  CompletedBenchmarks: number;
  /** Benchmarks that were cancelled, with the run or with the group run it is part of. */
  CanceledBenchmarks?: number;
  TotalBenchmarks: number;

  TeamsNotificationUrl: string;
}

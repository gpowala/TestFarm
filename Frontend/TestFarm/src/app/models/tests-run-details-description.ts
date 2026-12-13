import { Artifact } from "./artifact";

export interface TestsRunDetailsDescription {
  Id: number;
  Name: string;
  Artifacts: Artifact[];
  GridName: string;
  RepositoryName: string;
  SuiteName: string;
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

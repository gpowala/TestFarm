import { TestsRunDescription } from './tests-run-description';

/**
 * What is sent to schedule a tests run. What to run is either a suite (SuiteName) or an ad-hoc list of
 * test paths (Tests) - never both.
 */
export interface ScheduleTestsRunRequest {
  RepositoryName: string;
  /** Branch of the tests repository; the backend uses its default branch when none is sent. */
  Branch?: string;
  SuiteName?: string;
  Tests?: string[];
  GridName: string;
  TestRunName: string;
  /** Ids of the builds the hosts install before the tests. */
  Artifacts?: number[];
  /**
   * For a client-server suite: the grid whose hosts the servers are installed on, and the ids of the builds
   * installed there. GridName and Artifacts are then the clients'.
   */
  ServerGridName?: string;
  ServerArtifacts?: number[];
  TeamsNotificationUrl?: string;
}

/** A test that could not be registered or run, with the reason. */
export interface ScheduleTestProblem {
  path: string;
  error: string;
}

export interface ScheduleTestsRunResponse extends TestsRunDescription {
  /** Tests of a suite that are part of the run as an 'error' result, or could not be registered at all. */
  failedRegistrations?: ScheduleTestProblem[];
}

/** What is sent to schedule a benchmarks run: a benchmarks suite of a repository, on a grid. */
export interface ScheduleBenchmarksRunRequest {
  RepositoryName: string;
  SuiteName: string;
  GridName: string;
  /** The name of the run; the field is called as it is for a tests run. */
  TestRunName: string;
  Artifacts?: number[];
  TeamsNotificationUrl?: string;
}

export interface ScheduleBenchmarksRunResponse {
  Id: number;
  Name: string;
  /** Benchmarks of the suite that could not be queued. */
  failedRegistrations?: ScheduleTestProblem[];
}

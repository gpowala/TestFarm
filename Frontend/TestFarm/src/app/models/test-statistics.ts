import { Artifact } from "./artifact";
import { TestsRunResultDiffShallowDescription } from "./tests-run-result-diff-shallow-description";

export interface TestInfo {
    id: number;
    name: string;
    path: string;
    repositoryName: string;
    /** Suites the test ran in during the period. A test is one test across suites. */
    suiteNames?: string[];
    owner: string;
    type: string;
}

export interface TestRunInfo {
    id: number;
    name: string;
    gridName: string;
    repositoryName: string;
    /** Suite the run was scheduled with; null for a run that was not scheduled from a suite. */
    suiteName: string | null;
    /** 'suite', or 'temp' for a run of an ad-hoc list of tests. */
    kind?: string;
    /** Tests branch and pinned commit of the run. */
    branch?: string;
    revision?: string | null;
    overallStatus: string;
    timestamp: string;
}

export interface DiffStatistics {
    total: number;
    passing: number;
    failing: number;
    passingPercentage: number;
}

export interface TestStatisticsEntry {
    testResultId: number;
    testResultStatus: string;
    executionStartTimestamp: string;
    executionEndTimestamp: string;
    testRun: TestRunInfo;
    artifacts: Artifact[];
    diffStatistics: DiffStatistics;
    diffs: TestsRunResultDiffShallowDescription[];
}

export interface TestStatisticsResponse {
    test: TestInfo;
    totalRuns: number;
    statistics: TestStatisticsEntry[];
}

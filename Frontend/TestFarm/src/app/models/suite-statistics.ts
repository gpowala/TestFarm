export interface SuiteRunArtifact {
    id: number;
    buildId: number;
    buildName: string;
    repository: string;
    branch: string;
    revision: string;
}

export interface SuiteTestStatistics {
    total: number;
    passed: number;
    failed: number;
    queued: number;
    running: number;
    passedPercentage: number;
}

export interface SuiteDiffStatistics {
    total: number;
    passing: number;
    failing: number;
    passingPercentage: number | null;
}

export interface SuiteDurationStatistics {
    durationMs: number | null;
    startTimestamp: string | null;
    endTimestamp: string | null;
}

export interface SuiteTestRunInfo {
    id: number;
    name: string;
    gridName: string;
    /** Tests branch and pinned commit of the run (not the branch of the tested build - see artifacts). */
    branch?: string;
    revision?: string | null;
    overallStatus: string;
    timestamp: string;
}

export interface SuiteStatisticsEntry {
    testRun: SuiteTestRunInfo;
    artifacts: SuiteRunArtifact[];
    testStatistics: SuiteTestStatistics;
    diffStatistics: SuiteDiffStatistics;
    durationStatistics?: SuiteDurationStatistics;
}

export interface SuiteStatisticsResponse {
    repositoryName: string;
    suiteName: string;
    totalRuns: number;
    statistics: SuiteStatisticsEntry[];
}

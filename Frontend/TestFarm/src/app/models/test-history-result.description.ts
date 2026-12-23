export interface TestHistoryResult {
    Id: number;
    TestRunId: number;
    TestRunName: string;
    /** Suite the run was scheduled with; null for a run that was not scheduled from a suite. */
    TestRunSuiteName?: string | null;
    /** 'suite', or 'temp' for a run of an ad-hoc list of tests. */
    TestRunKind?: string;
    TestRunBranch?: string;
    TestRunRevision?: string | null;
    Status: string;
    /** One-line explanation of the status, when the executor or the backend recorded one. */
    StatusReason?: string | null;
    ExecutionTime: string;
    ExecutionOutput: string;

    ShowDetails?: boolean
}

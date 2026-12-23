export interface TestHistoryResult {
    Id: number;
    TestRunId: number;
    TestRunName: string;
    TestRunBranch?: string;
    TestRunRevision?: string | null;
    Status: string;
    /** One-line explanation of the status, when the executor or the backend recorded one. */
    StatusReason?: string | null;
    ExecutionTime: string;
    ExecutionOutput: string;

    ShowDetails?: boolean
}

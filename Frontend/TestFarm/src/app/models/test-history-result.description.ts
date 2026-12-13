export interface TestHistoryResult {
    Id: number;
    TestRunId: number;
    TestRunName: string;
    TestRunBranch?: string;
    TestRunRevision?: string | null;
    Status: string;
    ExecutionTime: string;
    ExecutionOutput: string;

    ShowDetails?: boolean
}

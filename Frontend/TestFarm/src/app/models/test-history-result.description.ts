import { Note } from './note';
import { WorkItemLink } from './work-item';

/** One result of a test in its history. The output of the result is fetched on its own, when it is opened. */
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
    /** When the run was scheduled; what a result that has not started yet is dated by. */
    TestRunCreationTimestamp?: string | null;
    Status: string;
    /** One-line explanation of the status, when the executor or the backend recorded one. */
    StatusReason?: string | null;
    /** The same for results that failed in the same way; null for a result that did not fail. */
    FailureHash?: string | null;
    /** Host that executed the test. */
    Hostname?: string | null;
    ExecutionStartTimestamp?: string | null;
    ExecutionEndTimestamp?: string | null;
    /** The note people wrote on this result. */
    Note?: Note | null;
}

/** What a test is, apart from its results. */
export interface TestDetails {
    Id: number;
    Name: string;
    Path: string | null;
    RepositoryName: string | null;
    Owner: string | null;
    Type: string;
    ParentTestId: number | null;
    /** The runner a child test (a unit test, a Playwright case) belongs to. */
    ParentTest: { Id: number; Name: string; Path: string | null } | null;
    Tags: string[];
    Note: Note | null;
    WorkItems: WorkItemLink[];
}

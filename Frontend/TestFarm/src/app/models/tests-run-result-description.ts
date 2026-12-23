import { TestsRunResultDiffShallowDescription } from "./tests-run-result-diff-shallow-description";

export interface TestsRunResultDescription {
    Id: number,
    TestId: number,
    TestName: string,
    TestRepositoryName: string,
    /** Suite of the run this result belongs to (a test itself is not tied to a suite). */
    TestSuiteName: string | null,
    TestPath: string,
    TestOwner: string,
    Status: string,
    /** One-line explanation of the status (why a test ended in error, how many comparisons failed). */
    StatusReason?: string | null,
    /** Host that executed the test. */
    Hostname?: string | null,
    ExecutionStartTimestamp: string,
    ExecutionEndTimestamp: string,
    ExecutionOutput: string,
    Diffs?: TestsRunResultDiffShallowDescription[],

    ShowDetails?: boolean,
    ShowDiffs?: boolean,
    ShowHistory?: boolean
}

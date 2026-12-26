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
    /** Set for a child test (a unit test or Playwright case reported by a test runner): the runner's test. */
    TestParentTestId?: number | null,
    TestType?: string,
    /** Tags of the test, alphabetical; always empty for a child test. */
    TestTags?: string[],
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

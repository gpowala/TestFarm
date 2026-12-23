export interface TestsRunDescription {
    Id: number,
    Name: string,
    RepositoryName?: string,
    /** Suite the run was scheduled from; null for a TEMP run. */
    SuiteName?: string | null,
    /** 'suite', or 'temp' for a run of an ad-hoc list of tests - see tests-run-kind.ts. */
    Kind?: string,
    /** Set when the run is a rerun of tests picked from another run. */
    SourceTestsRunId?: number | null,
    /** Branch of the tests repository the run was scheduled for. */
    Branch?: string,
    /** Commit of that branch the run is pinned to; null for runs scheduled before commits were recorded. */
    Revision?: string | null,
    GridName?: string,
    OverallCreationTimestamp: string,
    OverallStatus: string
}

export interface TestsRunDescription {
    Id: number,
    Name: string,
    RepositoryName?: string,
    SuiteName?: string,
    /** Branch of the tests repository the run was scheduled for. */
    Branch?: string,
    /** Commit of that branch the run is pinned to; null for runs scheduled before commits were recorded. */
    Revision?: string | null,
    GridName?: string,
    OverallCreationTimestamp: string,
    OverallStatus: string
}

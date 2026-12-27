import { GroupRunReference } from './group';

export interface BenchmarksRunDescription {
    Id: number,
    Name: string,
    RepositoryName?: string,
    SuiteName?: string,
    /** Set when the run is one of the runs of a group run; GroupRun then says which. */
    GroupRunId?: number | null,
    GroupRun?: GroupRunReference | null,
    GridName?: string,
    OverallCreationTimestamp: string,
    OverallStatus: string
}

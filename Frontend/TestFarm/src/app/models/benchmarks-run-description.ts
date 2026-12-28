import { GroupRunReference } from './group';
import { RunPriority } from './run-priority';

export interface BenchmarksRunDescription {
    Id: number,
    Name: string,
    RepositoryName?: string,
    SuiteName?: string,
    /** Set when the run is one of the runs of a group run; GroupRun then says which. */
    GroupRunId?: number | null,
    GroupRun?: GroupRunReference | null,
    GridName?: string,
    /** Which of the runs waiting for a grid goes first; missing from a backend that predates priorities. */
    Priority?: RunPriority,
    /** Left out of the list unless hidden runs are asked for. */
    Hidden?: boolean,
    OverallCreationTimestamp: string,
    OverallStatus: string
}

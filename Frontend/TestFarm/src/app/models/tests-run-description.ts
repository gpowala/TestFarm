import { GroupRunReference } from './group';
import { RunPriority } from './run-priority';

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
    /** Set when the run is one of the runs of a group run; GroupRun then says which. */
    GroupRunId?: number | null,
    GroupRun?: GroupRunReference | null,
    /** Branch of the tests repository the run was scheduled for. */
    Branch?: string,
    /** Commit of that branch the run is pinned to; null for runs scheduled before commits were recorded. */
    Revision?: string | null,
    GridName?: string,
    /** Which of the runs waiting for a grid goes first; missing from a backend that predates priorities. */
    Priority?: RunPriority,
    /** Whether hosts may execute several tests of the run at once; taken from the suite when it was scheduled. */
    Parallel?: boolean,
    /** Left out of the list unless hidden runs are asked for. */
    Hidden?: boolean,
    /** 'single', or 'client-server': GridName is then the clients' grid and ServerGridName the servers'. */
    Topology?: string,
    ServerGridName?: string | null,
    OverallCreationTimestamp: string,
    OverallStatus: string
}

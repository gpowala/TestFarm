export interface HostDescription {
    Id: number,
    GridId: number,
    Type: string,
    Status: string,
    Hostname: string,
    Cores: number,
    RAM: number,
    /** How many tests of one run the host executes at the same time, as its agent is configured; 1 when it says nothing. */
    MaxParallelTests?: number,
    /** How many jobs the host holds right now. */
    RunningJobs?: number,
    CreationTimestamp: string,
    LastUpdateTimestamp: string
}

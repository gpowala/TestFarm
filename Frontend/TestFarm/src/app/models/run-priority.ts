/**
 * Priority of a tests run or a benchmarks run: normal, or high - its waiting jobs go to the grid before
 * those of the normal runs. Nothing that is executing is interrupted.
 */
export type RunPriority = 'normal' | 'high';

export const DEFAULT_RUN_PRIORITY: RunPriority = 'normal';

/** Anything that is not high is a normal run: a backend that predates priorities sends none. */
export function runPriorityOf(value: string | null | undefined): RunPriority {
  return value === 'high' ? 'high' : DEFAULT_RUN_PRIORITY;
}

/** Statuses of a run that still has work waiting or executing - the only ones whose priority matters. */
export function isRunActive(status: string | null | undefined): boolean {
  return status === 'queued' || status === 'running';
}

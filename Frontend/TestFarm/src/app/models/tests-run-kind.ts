/**
 * What a tests run was scheduled from.
 *
 *  - 'suite': a suite of tests.testfarm; the run's SuiteName says which one.
 *  - 'temp':  an ad-hoc list of tests picked for that run only. It has no suite (SuiteName is null) and is
 *             shown as "TEMP" wherever a suite name would be.
 *
 * Runs returned by a backend that predates the field have no kind and are suite runs.
 */
export const TEMP_RUN_KIND = 'temp';

/** Shown in place of a suite name. */
export const TEMP_RUN_LABEL = 'TEMP';

/** Explains the label on hover. */
export const TEMP_RUN_HINT = 'Ad-hoc list of tests, not a suite';

export function isTempRun(kind: string | null | undefined): boolean {
  return kind === TEMP_RUN_KIND;
}

/** Text standing for a run's suite, for sorting, searching and plain-text places such as chart tooltips. */
export function describeRunSuite(suiteName: string | null | undefined, kind: string | null | undefined): string {
  return isTempRun(kind) ? TEMP_RUN_LABEL : (suiteName ?? '');
}

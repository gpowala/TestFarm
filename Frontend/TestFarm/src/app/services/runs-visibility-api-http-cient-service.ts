import { Injectable } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { environment } from 'src/environments/environment';

/** The kinds of run that can be hidden from their list. */
export type HideableRunKind = 'tests' | 'benchmarks' | 'group';

export interface RunHiddenResponse {
  Id: number;
  Hidden: boolean;
  /** For a group run: how many of its runs were hidden or shown with it. */
  ChangedRuns?: number;
}

const HIDDEN_ENDPOINTS: Record<HideableRunKind, string> = {
  'tests': 'tests-run-hidden',
  'benchmarks': 'benchmarks-run-hidden',
  'group': 'group-run-hidden'
};

/**
 * Hides a run from the list of runs, or shows it again. A hidden run keeps everything - its results, its
 * page, its place in the history of its tests - and is only left out of the list unless "Show hidden" is
 * on. Hiding a group run hides its runs with it.
 *
 * Only accepted from a logged-in user, so the request carries the session cookie (withCredentials).
 */
@Injectable({
  providedIn: 'root'
})
export class RunsVisibilityApiHttpClientService {
  constructor(private http: HttpClient) {}

  setHidden(kind: HideableRunKind, runId: number | string, hidden: boolean) {
    return this.http.put<RunHiddenResponse>(`${environment.baseApiUrl}/${HIDDEN_ENDPOINTS[kind]}/${runId}`, { Hidden: hidden }, { withCredentials: true });
  }
}

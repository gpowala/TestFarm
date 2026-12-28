import { Injectable } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { BehaviorSubject, Observable, of } from 'rxjs';
import { catchError, shareReplay } from 'rxjs/operators';
import { environment } from 'src/environments/environment';
import { Integration, IntegrationsResponse, WorkItem, WorkItemDetails, WorkItemLink, WorkItemTracker } from '../models/work-item';

/**
 * Work item trackers (integrations) and the work items linked to tests.
 *
 * Everything but the list of trackers in use needs the login session, so the session cookie travels with
 * every request here.
 */
@Injectable({
    providedIn: 'root'
  })
export class WorkItemsApiHttpClientService {
    /** How long what a tracker said about an item is shown again without asking. */
    private static readonly DETAILS_MAX_AGE_MS = 60 * 1000;

    private readonly trackersSubject = new BehaviorSubject<WorkItemTracker[]>([]);
    private trackersLoaded = false;

    private readonly details = new Map<number, { at: number; request: Observable<WorkItemDetails> }>();

    constructor(private http: HttpClient) { }

    /**
     * The trackers tests can be linked to right now. Read once and kept: every row of every table asks.
     * An app without any integration gets an empty list and shows nothing about work items.
     */
    get trackers$(): Observable<WorkItemTracker[]> {
      if (!this.trackersLoaded) {
        this.refreshTrackers();
      }
      return this.trackersSubject.asObservable();
    }

    /** Reads the trackers again: after an integration was saved. */
    refreshTrackers(): void {
      this.trackersLoaded = true;
      this.details.clear();
      this.http.get<WorkItemTracker[]>(`${environment.baseApiUrl}/work-item-trackers`).pipe(
        // Work items are an extra: a backend without them leaves the pages as they were.
        catchError(() => of([] as WorkItemTracker[]))
      ).subscribe(trackers => this.trackersSubject.next(trackers));
    }

    getIntegrations() {
      return this.http.get<IntegrationsResponse>(`${environment.baseApiUrl}/integrations`, { withCredentials: true });
    }

    /** Saves an integration. A secret left empty keeps the stored one. */
    saveIntegration(pluginId: string, enabled: boolean, settings: Record<string, string>) {
      return this.http.put<Integration>(`${environment.baseApiUrl}/integrations/${encodeURIComponent(pluginId)}`,
        { Enabled: enabled, Settings: settings }, { withCredentials: true });
    }

    /** Tries the settings as the form has them, without saving. */
    testIntegration(pluginId: string, settings: Record<string, string>) {
      return this.http.post<{ ok: boolean; message: string }>(`${environment.baseApiUrl}/integrations/${encodeURIComponent(pluginId)}/test`,
        { Settings: settings }, { withCredentials: true });
    }

    /** Links a test to the work item the user named (an id, an address). */
    link(testId: number, pluginId: string, reference: string) {
      return this.http.post<{ link: WorkItemLink; item: WorkItem }>(`${environment.baseApiUrl}/test-work-items`,
        { TestId: testId, PluginId: pluginId, Reference: reference }, { withCredentials: true });
    }

    unlink(linkId: number) {
      this.details.delete(linkId);
      return this.http.delete<WorkItemLink>(`${environment.baseApiUrl}/test-work-items/${linkId}`, { withCredentials: true });
    }

    /** What the tracker says about the item of a link. Asked once for a card that is opened again and again. */
    getDetails(linkId: number): Observable<WorkItemDetails> {
      const known = this.details.get(linkId);
      if (known && Date.now() - known.at < WorkItemsApiHttpClientService.DETAILS_MAX_AGE_MS) {
        return known.request;
      }

      const request = this.http.get<WorkItemDetails>(`${environment.baseApiUrl}/work-items/${linkId}`, { withCredentials: true }).pipe(
        shareReplay(1)
      );
      this.details.set(linkId, { at: Date.now(), request });
      // A failure is not kept: the next look asks again.
      request.subscribe({ error: () => this.details.delete(linkId) });
      return request;
    }
}

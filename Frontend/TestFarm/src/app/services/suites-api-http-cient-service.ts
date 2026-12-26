import { Injectable } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { environment } from 'src/environments/environment';
import {
  Suite, SuiteDraft, SuiteImportResponse, SuiteListEntry, SuiteMatchesResponse, SuitePreviewResponse, SuiteRule
} from '../models/suite';

/**
 * Suites defined in the web. Reading them is open; defining, changing, deleting and importing them is only
 * accepted from a logged-in user, so those requests carry the session cookie (withCredentials).
 */
@Injectable({
    providedIn: 'root'
  })
export class SuitesApiHttpClientService {
    constructor(private http: HttpClient) { }

    getSuites(repositoryName?: string | null) {
      const params: { [key: string]: string } = {};
      if (repositoryName) {
        params['repository'] = repositoryName;
      }
      return this.http.get<SuiteListEntry[]>(`${environment.baseApiUrl}/suites`, { params });
    }

    getSuite(suiteId: number) {
      return this.http.get<Suite>(`${environment.baseApiUrl}/suites/${suiteId}`);
    }

    /** How many tests each suite of a repository selects on its default branch (or the given one). */
    getSuitesMatches(repositoryName: string, branch?: string | null) {
      const params: { [key: string]: string } = { repository: repositoryName };
      if (branch) {
        params['branch'] = branch;
      }
      return this.http.get<SuiteMatchesResponse>(`${environment.baseApiUrl}/suites-matches`, { params });
    }

    /** What rules select on a branch, without saving them. */
    previewSuite(repositoryName: string, branch: string | null, rules: SuiteRule[]) {
      return this.http.post<SuitePreviewResponse>(`${environment.baseApiUrl}/suite-preview`, {
        RepositoryName: repositoryName, Branch: branch, Rules: rules
      });
    }

    createSuite(draft: SuiteDraft) {
      return this.http.post<Suite>(`${environment.baseApiUrl}/suites`, draft, { withCredentials: true });
    }

    updateSuite(suiteId: number, draft: SuiteDraft) {
      return this.http.put<Suite>(`${environment.baseApiUrl}/suites/${suiteId}`, draft, { withCredentials: true });
    }

    deleteSuite(suiteId: number) {
      return this.http.delete<{ message: string }>(`${environment.baseApiUrl}/suites/${suiteId}`, { withCredentials: true });
    }

    /** Copies the suites of tests.testfarm of a branch (the default branch when none is given) into the web. */
    importSuites(repositoryName: string, branch?: string | null) {
      return this.http.post<SuiteImportResponse>(`${environment.baseApiUrl}/suites-import`, {
        RepositoryName: repositoryName, Branch: branch || null
      }, { withCredentials: true });
    }
}

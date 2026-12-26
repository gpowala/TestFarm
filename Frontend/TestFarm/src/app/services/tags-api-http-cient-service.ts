import { Injectable } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { environment } from 'src/environments/environment';
import { ChangeTagsRequest, ChangeTagsResponse, RepositoryTagsResponse } from '../models/test-tags';

@Injectable({
    providedIn: 'root'
  })
export class TagsApiHttpClientService {
    constructor(private http: HttpClient) { }

    /** Tags used in a repository with the number of tests carrying each. */
    getRepositoryTags(repositoryName: string) {
      return this.http.get<RepositoryTagsResponse>(`${environment.baseApiUrl}/repository-tags`, {
        params: { name: repositoryName }
      });
    }

    /**
     * Adds and removes tags on tests. The backend only accepts this from a logged-in user, so the session
     * cookie has to travel with the request - which, to another origin, it only does when asked to.
     */
    changeTags(request: ChangeTagsRequest) {
      return this.http.post<ChangeTagsResponse>(`${environment.baseApiUrl}/tests-tags`, request, { withCredentials: true });
    }
}

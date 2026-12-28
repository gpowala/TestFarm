import { Injectable } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { environment } from 'src/environments/environment';
import { RepositoryDescription } from '../models/repository-description';
import { ConfirmationMessageDescription } from '../models/confirmation-message-description';
import { RepositoryBranchesResponse, RepositoryTestsResponse } from '../models/repository-tests';

@Injectable({
    providedIn: 'root'
  })
export class RepositoriesApiHttpClientService {
    constructor(private http: HttpClient) { }

    getAllRepositoriesData() {
      return this.http.get<RepositoryDescription[]>(`${environment.baseApiUrl}/repositories`);
    }

    /** Branches of a repository and the commit each points at. Fast: no clone is involved. */
    getRepositoryBranches(name: string) {
      return this.http.get<RepositoryBranchesResponse>(`${environment.baseApiUrl}/repository-branches`, {
        params: { name }
      });
    }

    /**
     * Tests of a repository on a branch (its default branch when none is given), with the last result of
     * each. The first request for a commit takes as long as a clone; later ones are answered from memory.
     */
    getRepositoryTests(name: string, branch?: string | null) {
      const params: { [key: string]: string } = { name };
      if (branch) {
        params['branch'] = branch;
      }
      return this.http.get<RepositoryTestsResponse>(`${environment.baseApiUrl}/repository-tests`, { params });
    }

    getRepositoryByName(name: string) {
      return this.http.get<RepositoryDescription[]>(`${environment.baseApiUrl}/repositories`, {
        params: { name }
      });
    }

    addRepository(name: string, url: string, user: string, token: string) {
      return this.http.post<RepositoryDescription>(`${environment.baseApiUrl}/add-repository`, {
        name,
        url,
        user,
        token
      });
    }

    updateRepository(id: number, name: string, url: string, user: string, token: string) {
      return this.http.put<RepositoryDescription>(`${environment.baseApiUrl}/update-repository`, {
        id,
        name,
        url,
        user,
        token
      });
    }

    removeRepository(repositoryId: number) {
      return this.http.get<ConfirmationMessageDescription>(`${environment.baseApiUrl}/remove-repository`, {
        params: {
          id: repositoryId
        }
      });
    }
}

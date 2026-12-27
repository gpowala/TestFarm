import { Injectable } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { environment } from 'src/environments/environment';
import { ArtifactDefinition } from '../models/artifact-definition';
import { Artifact } from '../models/artifact';

@Injectable({
    providedIn: 'root'
  })
export class ArtifactsApiHttpClientService {
    constructor(private http: HttpClient) { }

    getAllArtifactsDefinitions() {
      return this.http.get<ArtifactDefinition[]>(`${environment.baseApiUrl}/artifacts-definitions`);
    }

    getArtifactDefinitionById(id: number) {
      return this.http.get<ArtifactDefinition>(`${environment.baseApiUrl}/artifact-definition`, {
        params: {
          id: id
        }
      });
    }

    addArtifactDefinition(name: string, installScript: string, tags: string[]) {
      return this.http.post<ArtifactDefinition>(`${environment.baseApiUrl}/artifact-definition`, {
        Name: name,
        InstallScript: installScript,
        Tags: tags
      });
    }

    updateArtifactDefinition(id: number, name: string, installScript: string, tags: string[]) {
      return this.http.put<ArtifactDefinition>(`${environment.baseApiUrl}/artifact-definition`, {
        Id: id,
        Name: name,
        InstallScript: installScript,
        Tags: tags
      });
    }

    removeArtifactDefinition(artifactId: number) {
      return this.http.delete(`${environment.baseApiUrl}/artifact-definition`, {
        params: {
          id: artifactId
        }
      });
    }

    getArtifactsByDefinitionId(definitionId: number) {
      return this.http.get<Artifact[]>(`${environment.baseApiUrl}/artifacts-by-definition-id`, {
        params: {
          id: definitionId
        }
      });
    }

    /** Registers a build by hand. commitMessage is optional: what the commit the build was made from says. */
    addArtifact(artifactDefinitionId: number, buildId: number, buildName: string, repository: string, branch: string, revision: string, workItemUrl: string, buildPageUrl: string, tags: string[], commitMessage?: string) {
      return this.http.post<ArtifactDefinition>(`${environment.baseApiUrl}/artifact`, {
        ArtifactDefinitionId: artifactDefinitionId,
        BuildId: buildId,
        BuildName: buildName,
        Repository: repository,
        Branch: branch,
        Revision: revision,
        CommitMessage: commitMessage,
        WorkItemUrl: workItemUrl,
        BuildPageUrl: buildPageUrl,
        Tags: tags
      });
    }
}

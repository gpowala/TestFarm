import { Note } from './note';

export interface Artifact {
  Id: number;
  ArtifactDefinitionId: number;
  BuildId: number;
  BuildName: string;
  Repository: string;
  Branch: string;
  Revision: string;
  /** Message of the commit the build was made from; null when the build was registered without one. */
  CommitMessage?: string | null;
  WorkItemUrl?: string;
  BuildPageUrl?: string;
  Tags: string[];
  CreationTimestamp: Date;
  /** The note people wrote on the build; sent with the lists that show notes. */
  Note?: Note | null;
}

/** First line of a commit message - its subject - which is what a list has room for. */
export function commitSubject(message: string | null | undefined): string {
  return (message ?? '').split('\n', 1)[0].trim();
}

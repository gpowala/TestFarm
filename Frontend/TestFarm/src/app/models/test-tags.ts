/** A tag used in a repository and the number of tests carrying it. */
export interface RepositoryTag {
  tag: string;
  tests: number;
}

export interface RepositoryTagsResponse {
  repositoryName: string;
  /** Alphabetical. */
  tags: RepositoryTag[];
}

/**
 * Tags to add to and remove from tests of one repository. Tests are given by id when TestFarm knows
 * them, or by their path on a branch when they were never scheduled (they are registered on the way).
 */
export interface ChangeTagsRequest {
  RepositoryName: string;
  TestIds?: number[];
  Paths?: string[];
  Branch?: string | null;
  Add?: string[];
  Remove?: string[];
}

export interface ChangeTagsResponse {
  repositoryName: string;
  /** Every given test with its tags after the change. */
  tests: { testId: number; path: string; tags: string[] }[];
}

/** What a tag may look like - the backend decides (tests-tags.js); this mirrors it for early feedback. */
export const TAG_PATTERN = /^[a-z0-9][a-z0-9._-]*$/;
export const MAX_TAG_LENGTH = 40;
export const RESERVED_TAGS = ['all', 'path', 'tag'];

/**
 * A suite defined in the web: a name for "these tests of this repository", given as rules.
 *
 * A test is in the suite when at least one including rule (ALL, PATH+, TAG+) selects it and no excluding
 * rule (PATH-, TAG-) does. Includes add up; an exclude always wins, wherever it stands. The rules are applied
 * to the tests of the branch a run is scheduled for, so a suite follows the branch.
 */
export type SuiteRuleType = 'ALL' | 'PATH+' | 'PATH-' | 'TAG+' | 'TAG-';

export interface SuiteRule {
  type: SuiteRuleType;
  /** The path (PATH+, PATH-) or the tag (TAG+, TAG-); null for ALL. */
  value: string | null;
}

/**
 * The kinds of rule, in the order they are offered. `label` is what the keyword means, worded so that it
 * reads on into the value beside it: "PATH- except under" [tests/regression/export].
 */
export const SUITE_RULE_TYPES: { type: SuiteRuleType; label: string; takes: 'nothing' | 'path' | 'tag' }[] = [
  { type: 'ALL', label: 'every test', takes: 'nothing' },
  { type: 'PATH+', label: 'tests under', takes: 'path' },
  { type: 'PATH-', label: 'except under', takes: 'path' },
  { type: 'TAG+', label: 'tests tagged', takes: 'tag' },
  { type: 'TAG-', label: 'except tagged', takes: 'tag' }
];

export function isIncludingRule(type: SuiteRuleType): boolean {
  return type === 'ALL' || type === 'PATH+' || type === 'TAG+';
}

/** "PATH+ tests/regression" - a rule as it is written wherever it is shown as text. */
export function describeSuiteRule(rule: SuiteRule): string {
  return rule.type === 'ALL' ? 'ALL' : `${rule.type} ${rule.value ?? ''}`.trim();
}

export interface Suite {
  Id: number;
  RepositoryName: string;
  /** 'tests' or 'benchmarks'. */
  Kind: string;
  Name: string;
  Description: string | null;
  Rules: SuiteRule[];
  CreatedBy: string | null;
  CreationTimestamp: string;
  UpdatedBy: string | null;
  UpdateTimestamp: string;
}

export interface SuiteLastRun {
  Id: number;
  Name: string;
  Branch: string | null;
  OverallStatus: string;
  OverallCreationTimestamp: string;
}

/** A suite as the list of suites carries it. */
export interface SuiteListEntry extends Suite {
  LastRun: SuiteLastRun | null;
}

/** What is sent to create or change a suite. Repository and kind are set once, at creation. */
export interface SuiteDraft {
  RepositoryName?: string;
  Kind?: string;
  Name: string;
  Description: string | null;
  Rules: SuiteRule[];
}

/** How many tests each suite of a repository selects on a branch. */
export interface SuiteMatchesResponse {
  repositoryName: string;
  branch: string;
  revision: string;
  /** Number of tests on the branch. */
  total: number;
  suites: { Id: number; Matched: number }[];
}

export interface SuitePreviewTest {
  path: string;
  name: string | null;
  tags: string[];
  problems: string[];
  /** The rule that brought the test in. */
  includedBy: string;
  /** For a test that was taken out: the rule that did. */
  excludedBy?: string;
}

/** What a set of rules selects on a branch. */
export interface SuitePreviewResponse {
  repositoryName: string;
  branch: string;
  revision: string;
  /** Number of tests on the branch. */
  total: number;
  matched: SuitePreviewTest[];
  /** Tests an including rule selected and an excluding rule took out. */
  excluded: SuitePreviewTest[];
}

export interface SuiteImportResponse {
  repositoryName: string;
  branch: string;
  created: { Id: number; Name: string; Rules: number }[];
  skipped: { name: string; reason: string }[];
}

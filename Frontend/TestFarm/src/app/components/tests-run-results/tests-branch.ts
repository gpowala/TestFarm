import { MultiSelectOption } from '../shared/multi-select/multi-select.component';

/** Runs scheduled before branches were recorded all came from the default branch. */
export const DEFAULT_TESTS_BRANCH = 'main';

/** Options for a tests-branch filter: every branch present in the data, the default branch first. */
export function branchFilterOptions(branches: (string | null | undefined)[]): MultiSelectOption[] {
  const unique = Array.from(new Set(branches.map(branch => branch ?? DEFAULT_TESTS_BRANCH)));

  unique.sort((a, b) => {
    if (a === DEFAULT_TESTS_BRANCH) return -1;
    if (b === DEFAULT_TESTS_BRANCH) return 1;
    return a.localeCompare(b);
  });

  return unique.map(branch => ({ value: branch, label: branch }));
}

/** "feature/x @ 1a2b3c4d" - the branch and, when the run is pinned to one, the short commit id. */
export function describeTestsBranch(branch: string | null | undefined, revision: string | null | undefined): string {
  const name = branch ?? DEFAULT_TESTS_BRANCH;
  return revision ? `${name} @ ${revision.slice(0, 8)}` : name;
}

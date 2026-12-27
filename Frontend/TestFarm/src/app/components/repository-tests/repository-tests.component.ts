import { Component, HostListener, OnDestroy, OnInit } from '@angular/core';
import { ActivatedRoute, Router } from '@angular/router';
import { Subscription, combineLatest } from 'rxjs';
import { RepositoriesApiHttpClientService } from '../../services/repositories-api-http-cient-service';
import { RepositoryBranch, RepositoryTest } from '../../models/repository-tests';
import { ChangeTagsResponse } from '../../models/test-tags';
import { MultiSelectOption } from '../shared/multi-select/multi-select.component';
import { TagsDialogTest } from '../shared/tags-dialog/tags-dialog.component';

/** Filter value standing for "tests without any tag". Not a possible tag: tags have no spaces. */
const UNTAGGED = '(no tags)';

class RepositoryTestRow {
  showHistory = false;
  selected = false;

  constructor(public test: RepositoryTest) {}
}

type SortColumn = 'path' | 'name' | 'owner' | 'result';

/**
 * A tests repository as TestFarm sees it: the tests on one of its branches, each with its last result.
 *
 * Reached from the Repositories list. The branch is part of the address (?branch=), so a link to
 * "the tests of feature/x" can be shared; without it the repository's default branch is shown.
 */
@Component({
  selector: 'app-repository-tests',
  templateUrl: './repository-tests.component.html',
  styleUrls: ['./repository-tests.component.css']
})
export class RepositoryTestsComponent implements OnInit, OnDestroy {
  repositoryName = '';

  branches: RepositoryBranch[] = [];
  defaultBranch: string | null = null;
  /** Why the branch list could not be read; the tests of the default branch may still load. */
  branchesError: string | null = null;

  /** Branch whose tests are shown; null until the first answer says which one is the default. */
  branch: string | null = null;
  /** Commit of that branch the list was read from. */
  revision: string | null = null;

  rows: RepositoryTestRow[] = [];
  filteredRows: RepositoryTestRow[] = [];

  loading = false;
  error: string | null = null;

  searchTerm = '';
  sortColumn: SortColumn = 'path';
  sortDirection: 'asc' | 'desc' = 'asc';

  showBranchMenu = false;
  branchFilter = '';

  /** Tags present on the listed tests, plus "(no tags)"; which of them are shown. */
  tagOptions: MultiSelectOption[] = [];
  selectedTags: string[] = [];

  showActionsMenu = false;

  // Tags dialog
  showTagsDialog = false;
  tagsDialogTests: TagsDialogTest[] = [];

  // Statistics dialog
  showStatisticsDialog = false;
  statisticsTestId: number | null = null;
  statisticsTestName = '';

  private routeSubscription: Subscription | null = null;
  private testsSubscription: Subscription | null = null;
  private branchesSubscription: Subscription | null = null;

  constructor(
    private route: ActivatedRoute,
    private router: Router,
    private repositoriesApi: RepositoriesApiHttpClientService
  ) {}

  ngOnInit(): void {
    // The repository and the branch both come from the address, and both can change while this
    // component stays (another branch is picked, the back button is used).
    this.routeSubscription = combineLatest([this.route.paramMap, this.route.queryParamMap]).subscribe(([params, query]) => {
      const repositoryName = params.get('repositoryName') || '';

      // Whatever was open belongs to the list that is about to be replaced (the back button can change
      // the branch underneath an open dialog).
      this.closeStatistics();
      this.closeTagsDialog();
      this.showBranchMenu = false;
      this.showActionsMenu = false;

      if (repositoryName !== this.repositoryName) {
        this.repositoryName = repositoryName;
        this.branches = [];
        this.defaultBranch = null;
        this.fetchBranches();
      }

      this.fetchTests(query.get('branch'));
    });
  }

  ngOnDestroy(): void {
    this.routeSubscription?.unsubscribe();
    this.testsSubscription?.unsubscribe();
    this.branchesSubscription?.unsubscribe();
  }

  // --- data -------------------------------------------------------------------

  private fetchBranches(): void {
    this.branchesSubscription?.unsubscribe();
    this.branchesError = null;

    this.branchesSubscription = this.repositoriesApi.getRepositoryBranches(this.repositoryName).subscribe({
      next: response => {
        this.branches = response.branches;
        this.defaultBranch = response.defaultBranch;
      },
      error: error => {
        console.error('Error fetching repository branches:', error);
        this.branchesError = this.describeError(error, 'The branches of the repository could not be read.');
      }
    });
  }

  private fetchTests(branch: string | null): void {
    this.testsSubscription?.unsubscribe();

    this.loading = true;
    this.error = null;
    this.branch = branch;
    this.revision = null;
    this.rows = [];
    this.filteredRows = [];

    this.testsSubscription = this.repositoriesApi.getRepositoryTests(this.repositoryName, branch).subscribe({
      next: response => {
        this.branch = response.branch;
        this.revision = response.revision;
        this.rows = response.tests.map(test => new RepositoryTestRow({ ...test, tags: test.tags ?? [] }));
        this.loading = false;
        this.rebuildTagOptions(true);
        this.applyFilterAndSort();
      },
      error: error => {
        console.error('Error fetching repository tests:', error);
        this.error = this.describeError(error, 'The tests of the repository could not be read.');
        this.loading = false;
      }
    });
  }

  /** The backend explains what went wrong in `error` (a request it refuses) or `details` (a failure). */
  private describeError(error: any, fallback: string): string {
    const body = error?.error;
    if (body && typeof body === 'object') {
      return body.details || body.error || fallback;
    }
    return fallback;
  }

  retry(): void {
    if (this.branches.length === 0) {
      this.fetchBranches();
    }
    this.fetchTests(this.route.snapshot.queryParamMap.get('branch'));
  }

  // --- branch -----------------------------------------------------------------

  toggleBranchMenu(): void {
    this.showBranchMenu = !this.showBranchMenu;
    this.branchFilter = '';
  }

  get filteredBranches(): RepositoryBranch[] {
    const filter = this.branchFilter.trim().toLowerCase();
    return filter ? this.branches.filter(branch => branch.name.toLowerCase().includes(filter)) : this.branches;
  }

  selectBranch(branch: RepositoryBranch): void {
    if (!branch.schedulable) {
      return;
    }
    this.showBranchMenu = false;

    // The address carries the branch; the list reloads through the query parameter subscription.
    this.router.navigate([], { relativeTo: this.route, queryParams: { branch: branch.name } });
  }

  @HostListener('document:click', ['$event'])
  onDocumentClick(event: MouseEvent): void {
    if (!(event.target as HTMLElement).closest('.tf-dropdown')) {
      this.showBranchMenu = false;
      this.showActionsMenu = false;
    }
  }

  @HostListener('document:keydown.escape')
  onEscape(): void {
    this.showBranchMenu = false;
    this.showActionsMenu = false;
  }

  // --- selection --------------------------------------------------------------

  /** A test can be tagged once it can be registered, and that needs the name from its test.testfarm. */
  canTag(test: RepositoryTest): boolean {
    return !!test.name;
  }

  get selectedRows(): RepositoryTestRow[] {
    return this.filteredRows.filter(row => row.selected);
  }

  get selectedCount(): number {
    return this.selectedRows.length;
  }

  get selectableRows(): RepositoryTestRow[] {
    return this.filteredRows.filter(row => this.canTag(row.test));
  }

  get allRowsSelected(): boolean {
    const selectable = this.selectableRows;
    return selectable.length > 0 && selectable.every(row => row.selected);
  }

  toggleSelectAll(event: Event): void {
    const checked = (event.target as HTMLInputElement).checked;
    this.selectableRows.forEach(row => row.selected = checked);
  }

  toggleActionsMenu(): void {
    this.showActionsMenu = !this.showActionsMenu;
    this.showBranchMenu = false;
  }

  // --- running ----------------------------------------------------------------

  /**
   * Hands the selected tests to the scheduling page, which asks for the rest (grid, artifacts, name). The
   * list travels as navigation state: hundreds of paths do not belong in an address.
   */
  runSelected(): void {
    this.showActionsMenu = false;

    const tests = this.selectedRows.map(row => row.test.path);
    if (tests.length === 0) {
      return;
    }

    this.router.navigate(['/runs/new'], {
      queryParams: { repository: this.repositoryName, branch: this.branch },
      state: { tests }
    });
  }

  // --- tags -------------------------------------------------------------------

  tagSelected(): void {
    this.showActionsMenu = false;
    this.openTagsDialog(this.selectedRows);
  }

  openTagsDialog(rows: RepositoryTestRow[]): void {
    const taggable = rows.filter(row => this.canTag(row.test));
    if (taggable.length === 0) {
      return;
    }

    this.tagsDialogTests = taggable.map(row => ({
      testId: row.test.testId,
      path: row.test.path,
      name: this.displayName(row.test),
      tags: row.test.tags
    }));
    this.showTagsDialog = true;
  }

  closeTagsDialog(): void {
    this.showTagsDialog = false;
    this.tagsDialogTests = [];
  }

  /** The backend answered with the tags of every changed test - and the id of each, new for a test it just registered. */
  onTagsChanged(response: ChangeTagsResponse): void {
    const changed = new Map(response.tests.map(test => [test.path.toLowerCase(), test]));

    for (const row of this.rows) {
      const update = changed.get(row.test.path.toLowerCase());
      if (update) {
        row.test.tags = update.tags;
        row.test.testId = update.testId;
      }
    }

    this.rebuildTagOptions(false);
    this.applyFilterAndSort();
  }

  /**
   * Rebuilds the tag filter from the tags the listed tests carry. A fresh list shows everything; after a
   * change the user's choice is kept and tags that are new are shown too, so a test does not vanish at
   * the moment it is tagged.
   */
  private rebuildTagOptions(reset: boolean): void {
    const before = new Set(this.tagOptions.map(option => option.value));
    const showedAll = this.selectedTags.length === this.tagOptions.length;

    const tags = Array.from(new Set(this.rows.flatMap(row => row.test.tags))).sort();
    this.tagOptions = [...tags.map(tag => ({ value: tag, label: tag })), { value: UNTAGGED, label: UNTAGGED }];

    if (reset || showedAll) {
      this.selectedTags = this.tagOptions.map(option => option.value);
    } else {
      const available = new Set(this.tagOptions.map(option => option.value));
      this.selectedTags = [
        ...this.selectedTags.filter(tag => available.has(tag)),
        ...this.tagOptions.map(option => option.value).filter(tag => !before.has(tag))
      ];
    }
  }

  onTagFilterChange(selected: string[]): void {
    this.selectedTags = selected;
    this.applyFilterAndSort();
  }

  private matchesTagFilter(test: RepositoryTest): boolean {
    if (this.selectedTags.length === this.tagOptions.length) {
      return true;
    }
    return test.tags.length === 0
      ? this.selectedTags.includes(UNTAGGED)
      : test.tags.some(tag => this.selectedTags.includes(tag));
  }

  // --- table ------------------------------------------------------------------

  onSearchChange(): void {
    this.applyFilterAndSort();
  }

  sortBy(column: SortColumn): void {
    if (this.sortColumn === column) {
      this.sortDirection = this.sortDirection === 'asc' ? 'desc' : 'asc';
    } else {
      this.sortColumn = column;
      this.sortDirection = 'asc';
    }
    this.applyFilterAndSort();
  }

  /** Value for aria-sort on a column header. */
  ariaSort(column: SortColumn): 'ascending' | 'descending' | 'none' {
    if (this.sortColumn !== column) {
      return 'none';
    }
    return this.sortDirection === 'asc' ? 'ascending' : 'descending';
  }

  private applyFilterAndSort(): void {
    const term = this.searchTerm.trim().toLowerCase();

    const rows = this.rows.filter(row =>
      this.matchesTagFilter(row.test) && (!term || this.searchText(row.test).includes(term)));

    // What is hidden is not selected: an action on "the selected tests" must not reach tests out of sight.
    const visible = new Set(rows);
    this.rows.forEach(row => { if (!visible.has(row)) { row.selected = false; } });

    const direction = this.sortDirection === 'asc' ? 1 : -1;
    rows.sort((a, b) => {
      const left = this.sortValue(a.test);
      const right = this.sortValue(b.test);
      if (left < right) return -direction;
      if (left > right) return direction;
      // Equal values keep the order of the repository.
      return a.test.path.localeCompare(b.test.path);
    });

    this.filteredRows = rows;
  }

  private searchText(test: RepositoryTest): string {
    return [test.path, test.name, test.owner, test.type, test.lastResult?.status, ...test.tags]
      .filter(value => !!value)
      .join(' ')
      .toLowerCase();
  }

  private sortValue(test: RepositoryTest): string {
    switch (this.sortColumn) {
      case 'name': return (test.name || '').toLowerCase();
      case 'owner': return (test.owner || '').toLowerCase();
      // Tests that never ran sort together, after every status.
      case 'result': return test.lastResult ? test.lastResult.status.toLowerCase() : '\uffff';
      default: return test.path.toLowerCase();
    }
  }

  get testsWithProblems(): number {
    return this.rows.filter(row => row.test.problems.length > 0).length;
  }

  /** Folders of a path, so the template can allow a line break after each slash. */
  pathSegments(path: string): string[] {
    return path.split('/');
  }

  /** Name to show for a test: what test.testfarm says, or its folder when that could not be read. */
  displayName(test: RepositoryTest): string {
    return test.name || test.path.split('/').pop() || test.path;
  }

  describeProblems(test: RepositoryTest): string {
    return `This test can not be executed: ${test.problems.join('; ')}`;
  }

  /** Hover text of the last result: the reason when there is one, and where it ran. */
  describeLastResult(test: RepositoryTest): string | null {
    const result = test.lastResult;
    if (!result) {
      return null;
    }
    const where = `${result.testRunName || 'Run #' + result.testRunId}${result.branch ? ' on ' + result.branch : ''}`;
    return result.statusReason ? `${result.statusReason} - ${where}` : where;
  }

  trackByPath(_index: number, row: RepositoryTestRow): string {
    return row.test.path;
  }

  // --- statistics -------------------------------------------------------------

  openStatistics(test: RepositoryTest): void {
    if (test.testId === null) {
      return;
    }
    this.statisticsTestId = test.testId;
    this.statisticsTestName = this.displayName(test);
    this.showStatisticsDialog = true;
  }

  closeStatistics(): void {
    this.showStatisticsDialog = false;
    this.statisticsTestId = null;
  }
}

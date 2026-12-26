import { Component, HostListener, OnDestroy, OnInit } from '@angular/core';
import { ActivatedRoute, Router } from '@angular/router';
import { Subscription, combineLatest } from 'rxjs';
import { RepositoriesApiHttpClientService } from '../../services/repositories-api-http-cient-service';
import { RepositoryBranch, RepositoryTest } from '../../models/repository-tests';

class RepositoryTestRow {
  showHistory = false;

  constructor(public test: RepositoryTest) {}
}

type SortColumn = 'path' | 'name' | 'owner' | 'type' | 'result';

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
      this.showBranchMenu = false;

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
        this.rows = response.tests.map(test => new RepositoryTestRow(test));
        this.loading = false;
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
    }
  }

  @HostListener('document:keydown.escape')
  onEscape(): void {
    this.showBranchMenu = false;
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

    const rows = term
      ? this.rows.filter(row => this.searchText(row.test).includes(term))
      : [...this.rows];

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
    return [test.path, test.name, test.owner, test.type, test.lastResult?.status]
      .filter(value => !!value)
      .join(' ')
      .toLowerCase();
  }

  private sortValue(test: RepositoryTest): string {
    switch (this.sortColumn) {
      case 'name': return (test.name || '').toLowerCase();
      case 'owner': return (test.owner || '').toLowerCase();
      case 'type': return (test.type || '').toLowerCase();
      // Tests that never ran sort together, after every status.
      case 'result': return test.lastResult ? test.lastResult.status.toLowerCase() : '\uffff';
      default: return test.path.toLowerCase();
    }
  }

  get testsWithProblems(): number {
    return this.rows.filter(row => row.test.problems.length > 0).length;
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

import { Component, HostListener, OnDestroy, OnInit } from '@angular/core';
import { Subscription } from 'rxjs';
import { RepositoriesApiHttpClientService } from '../../services/repositories-api-http-cient-service';
import { SuitesApiHttpClientService } from '../../services/suites-api-http-cient-service';
import { RepositoryDescription } from '../../models/repository-description';
import { SuiteImportResponse, SuiteListEntry, SuiteRule, describeSuiteRule, isIncludingRule } from '../../models/suite';

/** How many tests a suite selects on the default branch of its repository - or why that is not known. */
interface SuiteMatches {
  loading: boolean;
  matched: number | null;
  total: number | null;
  branch: string | null;
  error: string | null;
}

class SuiteRow {
  matches: SuiteMatches = { loading: true, matched: null, total: null, branch: null, error: null };

  constructor(public suite: SuiteListEntry) {}
}

type SortColumn = 'name' | 'repository' | 'tests' | 'updated';

/** Rules shown per suite in the list before the rest is folded into "+N". */
const RULES_SHOWN = 3;

/**
 * The suites defined in the web: what each is called, which repository it belongs to, the rules that select
 * its tests, how many tests that is on the default branch right now, and its most recent run.
 */
@Component({
  selector: 'app-suites',
  templateUrl: './suites.component.html',
  styleUrls: ['./suites.component.css']
})
export class SuitesComponent implements OnInit, OnDestroy {
  rows: SuiteRow[] = [];
  filteredRows: SuiteRow[] = [];

  loading = true;
  error: string | null = null;

  searchTerm = '';
  /** Repository whose suites are shown; null shows every repository. */
  repositoryFilter: string | null = null;
  showRepositoryMenu = false;

  sortColumn: SortColumn = 'name';
  sortDirection: 'asc' | 'desc' = 'asc';

  repositories: RepositoryDescription[] = [];

  // Delete confirmation
  suiteToDelete: SuiteListEntry | null = null;
  deleting = false;
  deleteError: string | null = null;

  // Import dialog
  showImportDialog = false;
  importRepository = '';
  importBranch = '';
  importing = false;
  importError: string | null = null;
  importResult: SuiteImportResponse | null = null;

  readonly rulesShown = RULES_SHOWN;

  private subscriptions = new Subscription();

  constructor(
    private suitesApi: SuitesApiHttpClientService,
    private repositoriesApi: RepositoriesApiHttpClientService
  ) {}

  ngOnInit(): void {
    this.fetchSuites();

    this.subscriptions.add(this.repositoriesApi.getAllRepositoriesData().subscribe({
      next: repositories => { this.repositories = repositories; },
      // Only the import dialog needs them; the list of suites works without.
      error: error => console.error('Error fetching repositories:', error)
    }));
  }

  ngOnDestroy(): void {
    this.subscriptions.unsubscribe();
  }

  // --- data -------------------------------------------------------------------

  fetchSuites(): void {
    this.loading = true;
    this.error = null;

    this.subscriptions.add(this.suitesApi.getSuites().subscribe({
      next: suites => {
        this.rows = suites.map(suite => new SuiteRow(suite));
        this.loading = false;
        this.applyFilterAndSort();
        this.fetchMatches();
      },
      error: error => {
        console.error('Error fetching suites:', error);
        this.error = this.describeError(error, 'The suites could not be read.');
        this.loading = false;
      }
    }));
  }

  /**
   * Counts what each suite selects. One request per repository: the backend reads the tests of the default
   * branch once and applies every suite of the repository to them. A repository that can not be reached
   * only leaves its own suites without a number.
   */
  private fetchMatches(): void {
    const repositories = Array.from(new Set(this.rows.map(row => row.suite.RepositoryName)));

    for (const repository of repositories) {
      const rows = this.rows.filter(row => row.suite.RepositoryName === repository);

      this.subscriptions.add(this.suitesApi.getSuitesMatches(repository).subscribe({
        next: response => {
          const matchedById = new Map(response.suites.map(entry => [entry.Id, entry.Matched]));
          for (const row of rows) {
            row.matches = {
              loading: false, matched: matchedById.get(row.suite.Id) ?? null, total: response.total, branch: response.branch, error: null
            };
          }
          if (this.sortColumn === 'tests') {
            this.applyFilterAndSort();
          }
        },
        error: error => {
          console.error(`Error counting the tests of the suites of ${repository}:`, error);
          const reason = this.describeError(error, 'The tests of the repository could not be read.');
          for (const row of rows) {
            row.matches = { loading: false, matched: null, total: null, branch: null, error: reason };
          }
        }
      }));
    }
  }

  private describeError(error: any, fallback: string): string {
    const body = error?.error;
    if (body && typeof body === 'object') {
      return body.details || body.error || fallback;
    }
    return fallback;
  }

  // --- list -------------------------------------------------------------------

  get repositoryNames(): string[] {
    return Array.from(new Set(this.rows.map(row => row.suite.RepositoryName))).sort((a, b) => a.localeCompare(b));
  }

  onSearchChange(): void {
    this.applyFilterAndSort();
  }

  toggleRepositoryMenu(): void {
    this.showRepositoryMenu = !this.showRepositoryMenu;
  }

  selectRepository(repository: string | null): void {
    this.repositoryFilter = repository;
    this.showRepositoryMenu = false;
    this.applyFilterAndSort();
  }

  @HostListener('document:click', ['$event'])
  onDocumentClick(event: MouseEvent): void {
    if (!(event.target as HTMLElement).closest('.tf-dropdown')) {
      this.showRepositoryMenu = false;
    }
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

  ariaSort(column: SortColumn): 'ascending' | 'descending' | 'none' {
    if (this.sortColumn !== column) {
      return 'none';
    }
    return this.sortDirection === 'asc' ? 'ascending' : 'descending';
  }

  private applyFilterAndSort(): void {
    const term = this.searchTerm.trim().toLowerCase();

    const rows = this.rows.filter(row =>
      (this.repositoryFilter === null || row.suite.RepositoryName === this.repositoryFilter) &&
      (!term || this.searchText(row.suite).includes(term)));

    const direction = this.sortDirection === 'asc' ? 1 : -1;
    rows.sort((a, b) => {
      const left = this.sortValue(a);
      const right = this.sortValue(b);
      if (left < right) return -direction;
      if (left > right) return direction;
      return a.suite.Name.localeCompare(b.suite.Name);
    });

    this.filteredRows = rows;
  }

  private searchText(suite: SuiteListEntry): string {
    return [suite.Name, suite.RepositoryName, suite.Description, ...suite.Rules.map(describeSuiteRule)]
      .filter(value => !!value)
      .join(' ')
      .toLowerCase();
  }

  private sortValue(row: SuiteRow): string | number {
    switch (this.sortColumn) {
      case 'repository': return row.suite.RepositoryName.toLowerCase();
      // Suites whose number is not known sort after every number.
      case 'tests': return row.matches.matched ?? Number.MAX_SAFE_INTEGER;
      case 'updated': return row.suite.UpdateTimestamp;
      default: return row.suite.Name.toLowerCase();
    }
  }

  describeRule(rule: SuiteRule): string {
    return describeSuiteRule(rule);
  }

  isExcluding(rule: SuiteRule): boolean {
    return !isIncludingRule(rule.type);
  }

  /** Every rule of a suite, one per line - the hover text behind "+N". */
  describeAllRules(suite: SuiteListEntry): string {
    return suite.Rules.map(describeSuiteRule).join('\n');
  }

  describeMatches(row: SuiteRow): string {
    if (row.matches.error) {
      return row.matches.error;
    }
    if (row.matches.matched === null) {
      return '';
    }
    return `${row.matches.matched} of the ${row.matches.total} tests on ${row.matches.branch}`;
  }

  trackById(_index: number, row: SuiteRow): number {
    return row.suite.Id;
  }

  // --- delete -----------------------------------------------------------------

  askDelete(suite: SuiteListEntry): void {
    this.suiteToDelete = suite;
    this.deleteError = null;
  }

  cancelDelete(): void {
    if (this.deleting) {
      return;
    }
    this.suiteToDelete = null;
  }

  confirmDelete(): void {
    const suite = this.suiteToDelete;
    if (!suite || this.deleting) {
      return;
    }

    this.deleting = true;
    this.deleteError = null;

    this.subscriptions.add(this.suitesApi.deleteSuite(suite.Id).subscribe({
      next: () => {
        this.deleting = false;
        this.suiteToDelete = null;
        this.rows = this.rows.filter(row => row.suite.Id !== suite.Id);
        this.applyFilterAndSort();
      },
      error: error => {
        console.error('Error deleting suite:', error);
        this.deleting = false;
        this.deleteError = this.describeError(error, 'The suite could not be deleted.');
      }
    }));
  }

  // --- import -----------------------------------------------------------------

  openImportDialog(): void {
    this.importRepository = this.repositoryFilter || (this.repositories.length === 1 ? this.repositories[0].Name : '');
    this.importBranch = '';
    this.importError = null;
    this.importResult = null;
    this.importing = false;
    this.showImportDialog = true;
  }

  closeImportDialog(): void {
    if (this.importing) {
      return;
    }
    this.showImportDialog = false;

    if (this.importResult && this.importResult.created.length > 0) {
      this.fetchSuites();
    }
  }

  confirmImport(): void {
    if (!this.importRepository || this.importing) {
      return;
    }

    this.importing = true;
    this.importError = null;
    this.importResult = null;

    this.subscriptions.add(this.suitesApi.importSuites(this.importRepository, this.importBranch.trim()).subscribe({
      next: response => {
        this.importing = false;
        this.importResult = response;
      },
      error: error => {
        console.error('Error importing suites:', error);
        this.importing = false;
        this.importError = this.describeError(error, 'The suites could not be imported.');
      }
    }));
  }
}

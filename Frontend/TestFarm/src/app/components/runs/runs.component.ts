import { Component, OnInit, HostListener } from '@angular/core';
import { TestsApiHttpClientService } from '../../services/tests-api-http-cient-service';
import { TestsRunDescription } from '../../models/tests-run-description';
import { describeRunSuite } from '../../models/tests-run-kind';
import { catchError, of, tap } from 'rxjs';

class TestsRunDescriptionRow {
  active: boolean = false;
  checked: boolean = false;
  hovering: boolean = false;

  constructor(public testsRun: TestsRunDescription) {}
}

@Component({
  selector: 'app-runs',
  templateUrl: './runs.component.html',
  styleUrls: ['./runs.component.css']
})
export class RunsComponent implements OnInit {
  testsRuns: TestsRunDescription[] = [];
  testsRunsRows: TestsRunDescriptionRow[] = [];
  filteredTestsRunsRows: TestsRunDescriptionRow[] = [];
  sortDirection: { [key: string]: 'asc' | 'desc' } = {};
  searchTerm: string = '';

  public timespanPresets: { [key: string]: string } = {
    '1d': 'Last 24 hours',
    '7d': 'Last 7 days',
    '30d': 'Last 30 days',
    'all': 'All time'
  };
  public selectedTimespan: string = '7d';

  public resultPresets: { [key: string]: string } = {
    'passed': 'Passed',
    'failed': 'Failed',
    'running': 'Running',
    'queued': 'Queued',
    'all': 'All'
  };
  public selectedResult: string = 'all';

  public searchName: string = '';
  public fromDate: string = '';
  public toDate: string = '';
  public limit: number = 40;

  /** Lists hidden runs beside the others. */
  showHidden = false;
  /** The run that was hidden last, while it is gone from the list: what the "Show again" line is about. */
  lastHidden: { id: number; name: string } | null = null;

  constructor(private testsApiHttpClientService: TestsApiHttpClientService) {}

  ngOnInit() {
    this.fetchTestsRuns();
  }

  private getTimespanInHours(timespan: string): number {
    switch (timespan) {
      case '1d':
        return 24;
      case '7d':
        return 24 * 7;
      case '30d':
        return 24 * 30;
      case 'all':
        return -1;
      default:
        return 24 * 7;
    }
  }

  openFilter: 'timespan' | 'result' | null = null;

  toggleFilter(name: 'timespan' | 'result'): void {
    this.openFilter = this.openFilter === name ? null : name;
  }

  selectTimespan(key: string): void {
    this.selectedTimespan = key;
    this.openFilter = null;
    this.fetchTestsRuns();
  }

  selectResult(key: string): void {
    this.selectedResult = key;
    this.openFilter = null;
    this.fetchTestsRuns();
  }

  @HostListener('document:click', ['$event'])
  onDocumentClick(event: MouseEvent): void {
    const target = event.target as HTMLElement;
    if (!target.closest('.tf-dropdown')) {
      this.openFilter = null;
    }
  }

  fetchTestsRuns() {
    this.testsApiHttpClientService.getAllTestsRunsData(this.searchName, this.getTimespanInHours(this.selectedTimespan), this.selectedResult, this.limit, this.showHidden).pipe(
      tap({
        next: (data: TestsRunDescription[]) => {
          this.lastHidden = null;
          this.testsRuns = data;
          this.testsRunsRows = data.map(testsRun => new TestsRunDescriptionRow(testsRun));
          this.filteredTestsRunsRows = [...this.testsRunsRows];

          this.resetSortIndicators();
        }
      }),
      catchError((error: any) => {
        console.error('Error fetching tests runs data:', error);
        return of([]);
      })
    ).subscribe();
  }

  // --- hidden runs ------------------------------------------------------------

  /** A run was hidden or shown from its row. A run that is hidden leaves a list that does not show hidden ones. */
  onHiddenChange(row: TestsRunDescriptionRow, hidden: boolean): void {
    row.testsRun.Hidden = hidden;
    this.lastHidden = null;

    if (hidden && !this.showHidden) {
      this.testsRuns = this.testsRuns.filter(run => run !== row.testsRun);
      this.testsRunsRows = this.testsRunsRows.filter(other => other !== row);
      this.filteredTestsRunsRows = this.filteredTestsRunsRows.filter(other => other !== row);
      this.lastHidden = { id: row.testsRun.Id, name: row.testsRun.Name };
    }
  }

  /** "Show again" was used: the run is back among the others. */
  onHidingUndone(): void {
    this.lastHidden = null;
    this.fetchTestsRuns();
  }

  // --- reviewed rows ----------------------------------------------------------

  /** Clicking a row marks it reviewed (checked) and current (active); the class also carries the hover. */
  rowClass(row: TestsRunDescriptionRow): string {
    const state = row.checked && row.active ? 'row-checked-and-active'
      : row.checked ? 'row-checked'
      : row.active ? 'row-active'
      : 'row-inactive';
    return row.hovering ? `${state}-hovering` : state;
  }

  markRowReviewed(row: TestsRunDescriptionRow, event: MouseEvent): void {
    row.checked = true;

    this.testsRunsRows.forEach(row => row.active = false);
    row.active = true;
  }

  removeRowFromReviewed(row: TestsRunDescriptionRow, event: MouseEvent): void {
    row.checked = false;
    this.testsRunsRows.forEach(row => row.active = false);
  }

  sortTable(column: string): void {
    const isCurrentSort = this.sortDirection[column];
    const direction: 'asc' | 'desc' = isCurrentSort === 'asc' ? 'desc' : 'asc';
    this.sortDirection = { [column]: direction };

    this.filteredTestsRunsRows.sort((a, b) => {
      let aValue: any;
      let bValue: any;

      // Get the values to compare based on column
      switch (column) {
        case 'id':
          aValue = a.testsRun.Id;
          bValue = b.testsRun.Id;
          break;
        case 'name':
          aValue = a.testsRun.Name;
          bValue = b.testsRun.Name;
          break;
        case 'repository':
          aValue = a.testsRun.RepositoryName;
          bValue = b.testsRun.RepositoryName;
          break;
        case 'branch':
          aValue = a.testsRun.Branch ?? '';
          bValue = b.testsRun.Branch ?? '';
          break;
        case 'suite':
          // TEMP runs have no suite; they sort and search as "TEMP", which is what the column shows.
          aValue = describeRunSuite(a.testsRun.SuiteName, a.testsRun.Kind);
          bValue = describeRunSuite(b.testsRun.SuiteName, b.testsRun.Kind);
          break;
        case 'grid':
          aValue = a.testsRun.GridName;
          bValue = b.testsRun.GridName;
          break;
        default:
          aValue = '';
          bValue = '';
      }

      if (typeof aValue === 'string') {
        aValue = aValue.toLowerCase();
        bValue = bValue.toLowerCase();
      }

      if (aValue < bValue) return direction === 'asc' ? -1 : 1;
      if (aValue > bValue) return direction === 'asc' ? 1 : -1;
      return 0;
    });

    this.updateSortIndicators(column, direction);
  }

  updateSortIndicators(activeColumn: string, direction: 'asc' | 'desc'): void {
    document.querySelectorAll('#testsRunsTable .column-sortable svg').forEach(svg => {
      (svg as HTMLElement).style.opacity = '0.5';
      svg.innerHTML = '<path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M7 16V4m0 0L3 8m4-4l4 4m6 0v12m0 0l4-4m-4 4l-4-4"></path>';
    });

    const activeSortSvg = document.querySelector(`#testsRunsTable [data-sort="${activeColumn}"] svg`);
    if (activeSortSvg) {
      (activeSortSvg as HTMLElement).style.opacity = '1';
      activeSortSvg.innerHTML = direction === 'asc'
        ? '<path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M5 15l7-7 7 7"></path>'
        : '<path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M19 9l-7 7-7-7"></path>';
    }
  }

  resetSortIndicators(): void {
    this.sortDirection = {};
    // Use setTimeout to ensure DOM is rendered
    setTimeout(() => {
      document.querySelectorAll('.column-sortable svg').forEach(svg => {
        (svg as HTMLElement).style.opacity = '0.5';
        svg.innerHTML = '<path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M7 16V4m0 0L3 8m4-4l4 4m6 0v12m0 0l4-4m-4 4l-4-4"></path>';
      });
    }, 0);
  }

  /** Hover text of the Branch cell: the full branch name and the commit the run is pinned to. */
  describeBranch(testsRun: TestsRunDescription): string {
    if (!testsRun.Branch) {
      return '';
    }
    return testsRun.Revision ? `${testsRun.Branch} @ ${testsRun.Revision}` : testsRun.Branch;
  }

  onSearchChange(event: any): void {
    this.searchTerm = event.target.value.toLowerCase();
    this.filterData();
  }

  filterData(): void {
    if (!this.searchTerm.trim()) {
      this.filteredTestsRunsRows = [...this.testsRunsRows];
    } else {
      this.filteredTestsRunsRows = this.testsRunsRows.filter(row => {
        const testsRun = row.testsRun;

        // Search across all relevant fields
        const searchableContent = [
          testsRun.Id?.toString() || '',
          testsRun.Name || '',
          // A run of a group run is also found by the group run and the group it is marked with
          testsRun.GroupRun?.Name || '',
          testsRun.GroupRun?.GroupName || '',
          testsRun.RepositoryName || '',
          describeRunSuite(testsRun.SuiteName, testsRun.Kind),
          testsRun.Branch || '',
          testsRun.GridName || ''
        ].join(' ').toLowerCase();

        return searchableContent.includes(this.searchTerm);
      });
    }
  }

  increaseLimit() {
    this.limit += 20;
    this.fetchTestsRuns();
  }
}

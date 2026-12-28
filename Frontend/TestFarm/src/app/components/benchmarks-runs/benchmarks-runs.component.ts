import { Component, OnInit, HostListener } from '@angular/core';
import { BenchmarksApiHttpClientService } from '../../services/benchmarks-api-http-cient-service';
import { BenchmarksRunDescription } from '../../models/benchmarks-run-description';
import { catchError, of, tap } from 'rxjs';

class BenchmarksRunDescriptionRow {
  active: boolean = false;
  checked: boolean = false;
  hovering: boolean = false;

  constructor(public benchmarksRun: BenchmarksRunDescription) {}
}

@Component({
  selector: 'app-runs',
  templateUrl: './benchmarks-runs.component.html',
  styleUrls: ['./benchmarks-runs.component.css']
})
export class BenchmarksRunsComponent implements OnInit {
  benchmarksRuns: BenchmarksRunDescription[] = [];
  benchmarksRunsRows: BenchmarksRunDescriptionRow[] = [];
  filteredBenchmarksRunsRows: BenchmarksRunDescriptionRow[] = [];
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

  constructor(private benchmarksApiHttpClientService: BenchmarksApiHttpClientService) {}

  ngOnInit() {
    this.fetchBenchmarksRuns();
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
    this.fetchBenchmarksRuns();
  }

  selectResult(key: string): void {
    this.selectedResult = key;
    this.openFilter = null;
    this.fetchBenchmarksRuns();
  }

  @HostListener('document:click', ['$event'])
  onDocumentClick(event: MouseEvent): void {
    const target = event.target as HTMLElement;
    if (!target.closest('.tf-dropdown')) {
      this.openFilter = null;
    }
  }

  fetchBenchmarksRuns() {
    this.benchmarksApiHttpClientService.getAllBenchmarksRuns(this.searchName, this.getTimespanInHours(this.selectedTimespan), this.selectedResult, this.limit, this.showHidden).pipe(
      tap({
        next: (data: BenchmarksRunDescription[]) => {
          this.lastHidden = null;
          this.benchmarksRuns = data;
          this.benchmarksRunsRows = data.map(benchmarksRun => new BenchmarksRunDescriptionRow(benchmarksRun));
          this.filteredBenchmarksRunsRows = [...this.benchmarksRunsRows];

          this.resetSortIndicators();
        }
      }),
      catchError((error: any) => {
        console.error('Error fetching tests runs data:', error);
        return of([]);
      })
    ).subscribe();
  }

  /** Clicking a row marks it reviewed (checked) and current (active); the class also carries the hover. */
  rowClass(row: BenchmarksRunDescriptionRow): string {
    const state = row.checked && row.active ? 'row-checked-and-active'
      : row.checked ? 'row-checked'
      : row.active ? 'row-active'
      : 'row-inactive';
    return row.hovering ? `${state}-hovering` : state;
  }

  /** A run was hidden or shown from its row. A run that is hidden leaves a list that does not show hidden ones. */
  onHiddenChange(row: BenchmarksRunDescriptionRow, hidden: boolean): void {
    row.benchmarksRun.Hidden = hidden;
    this.lastHidden = null;

    if (hidden && !this.showHidden) {
      this.benchmarksRuns = this.benchmarksRuns.filter(run => run !== row.benchmarksRun);
      this.benchmarksRunsRows = this.benchmarksRunsRows.filter(other => other !== row);
      this.filteredBenchmarksRunsRows = this.filteredBenchmarksRunsRows.filter(other => other !== row);
      this.lastHidden = { id: row.benchmarksRun.Id, name: row.benchmarksRun.Name };
    }
  }

  /** "Show again" was used: the run is back among the others. */
  onHidingUndone(): void {
    this.lastHidden = null;
    this.fetchBenchmarksRuns();
  }

  markRowReviewed(row: BenchmarksRunDescriptionRow, event: MouseEvent): void {
    row.checked = true;

    this.benchmarksRunsRows.forEach(row => row.active = false);
    row.active = true;
  }

  removeRowFromReviewed(row: BenchmarksRunDescriptionRow, event: MouseEvent): void {
    row.checked = false;
    this.benchmarksRunsRows.forEach(row => row.active = false);
  }

  sortTable(column: string): void {
    const isCurrentSort = this.sortDirection[column];
    const direction: 'asc' | 'desc' = isCurrentSort === 'asc' ? 'desc' : 'asc';
    this.sortDirection = { [column]: direction };

    this.filteredBenchmarksRunsRows.sort((a, b) => {
      let aValue: any;
      let bValue: any;

      // Get the values to compare based on column
      switch (column) {
        case 'id':
          aValue = a.benchmarksRun.Id;
          bValue = b.benchmarksRun.Id;
          break;
        case 'name':
          aValue = a.benchmarksRun.Name;
          bValue = b.benchmarksRun.Name;
          break;
        case 'repository':
          aValue = a.benchmarksRun.RepositoryName;
          bValue = b.benchmarksRun.RepositoryName;
          break;
        case 'suite':
          aValue = a.benchmarksRun.SuiteName;
          bValue = b.benchmarksRun.SuiteName;
          break;
        case 'grid':
          aValue = a.benchmarksRun.GridName;
          bValue = b.benchmarksRun.GridName;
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
    document.querySelectorAll('#benchmarksRunsTable .column-sortable svg').forEach(svg => {
      (svg as HTMLElement).style.opacity = '0.5';
      svg.innerHTML = '<path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M7 16V4m0 0L3 8m4-4l4 4m6 0v12m0 0l4-4m-4 4l-4-4"></path>';
    });

    const activeSortSvg = document.querySelector(`#benchmarksRunsTable [data-sort="${activeColumn}"] svg`);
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

  onSearchChange(event: any): void {
    this.searchTerm = event.target.value.toLowerCase();
    this.filterData();
  }

  filterData(): void {
    if (!this.searchTerm.trim()) {
      this.filteredBenchmarksRunsRows = [...this.benchmarksRunsRows];
    } else {
      this.filteredBenchmarksRunsRows = this.benchmarksRunsRows.filter(row => {
        const benchmarksRun = row.benchmarksRun;

        // Search across all relevant fields
        const searchableContent = [
          benchmarksRun.Id?.toString() || '',
          benchmarksRun.Name || '',
          // A run of a group run is also found by the group run and the group it is marked with
          benchmarksRun.GroupRun?.Name || '',
          benchmarksRun.GroupRun?.GroupName || '',
          benchmarksRun.RepositoryName || '',
          benchmarksRun.SuiteName || '',
          benchmarksRun.GridName || ''
        ].join(' ').toLowerCase();

        return searchableContent.includes(this.searchTerm);
      });
    }
  }

  increaseLimit() {
    this.limit += 20;
    this.fetchBenchmarksRuns();
  }
}

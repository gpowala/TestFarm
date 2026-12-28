import * as pako from 'pako';

import { Component, OnInit, OnDestroy, HostListener } from '@angular/core';
import { ActivatedRoute, Router } from '@angular/router';
import { TestsRunResultDescription } from '../../models/tests-run-result-description';
import { TestsApiHttpClientService } from '../../services/tests-api-http-cient-service';
import { catchError, retry, tap, throwError, of, Subscription } from 'rxjs';
import { TestsRunResultDiffDescription } from 'src/app/models/tests-run-result-diff-description';
import { RunPreparation, TestsRunDetailsDescription } from 'src/app/models/tests-run-details-description';
import { StatusSegment } from 'src/app/charts';
import { AuthService } from 'src/app/services/auth.service';
import { RebaselineProgressEvent } from 'src/app/models/rebaseline-progress-event';
import { ChangeTagsResponse } from 'src/app/models/test-tags';
import { TagsDialogTest } from '../shared/tags-dialog/tags-dialog.component';
import { RunPriority } from 'src/app/models/run-priority';
import { Note } from 'src/app/models/note';
import { WorkItemLink } from 'src/app/models/work-item';
import { RepositoryBranch } from 'src/app/models/repository-tests';
import { RepositoriesApiHttpClientService } from 'src/app/services/repositories-api-http-cient-service';


/** How often a client-server run is read again while its hosts are installing. */
const PREPARATION_REFRESH_MS = 5000;

class TestsRunResultDescriptionRow {
  active: boolean = false;
  checked: boolean = false;
  selected: boolean = false;

  showDetails: boolean = false;
  showDiffs: boolean = false;
  showHistory: boolean = false;

  constructor(public result: TestsRunResultDescription) {}
}

type RebaselineItemStatus = 'pending' | 'running' | 'rebaselined' | 'passed' | 'nothing' | 'error';

class RebaselineItemProgress {
  status: RebaselineItemStatus = 'pending';
  detail: string = '';
  replacedCount: number = 0;

  constructor(public testResultId: number, public testName: string) {}
}

@Component({
  selector: 'app-tests-run-results',
  templateUrl: './tests-run-results.component.html',
  styleUrls: ['./tests-run-results.component.css']
})
export class TestsRunResultsComponent implements OnInit, OnDestroy {
  testsRunId: string | null = null;

  testsRunDetails: TestsRunDetailsDescription | null = null;

  testsRunResults: TestsRunResultDescription[] = [];

  testsRunResultsRows: TestsRunResultDescriptionRow[] = [];
  filteredTestsRunResultsRows: TestsRunResultDescriptionRow[] = [];

  sortDirection: { [key: string]: 'asc' | 'desc' } = {};

  searchTerm: string = '';

  /** Tests by state, for the ring in the Results island (first one is the headline). */
  statusSegments: StatusSegment[] = [];

  showColumnSelector: boolean = false;
  columnVisibility = {
    path: true,
    name: true,
    status: true,
    progress: true,
    duration: true,
    actions: true,
    download: true
  };
  private readonly COLUMN_VISIBILITY_KEY = 'testsRunResults_columnVisibility';

  // Confirmation dialog properties
  showConfirmationDialog: boolean = false;
  confirmationMessage: string = '';

  /** Why the last change of priority did not happen. */
  priorityError: string = '';

  // Statistics dialog properties
  showStatisticsDialog: boolean = false;
  selectedTestIdForStatistics: number | null = null;
  selectedTestNameForStatistics: string = '';

  // Suite Statistics dialog properties
  showSuiteStatisticsDialog: boolean = false;

  // Actions dropdown (bulk actions above the table)
  showActionsMenu: boolean = false;

  // Rebaseline dialog / live progress
  showRebaselineDialog: boolean = false;
  rebaselineInProgress: boolean = false;
  rebaselineFinished: boolean = false;
  rebaselineItems: RebaselineItemProgress[] = [];
  rebaselineStatusMessages: string[] = [];
  rebaselineErrorMessage: string | null = null;
  rebaselineSummary: string = '';
  private rebaselineSubscription: any = null;

  // Rerun dialog
  showRerunDialog: boolean = false;
  /** Rows that will run again: the selection, with child tests replaced by their parent, each test once. */
  rerunRows: TestsRunResultDescriptionRow[] = [];
  /** Selected tests left out because they have not finished in this run. */
  rerunSkippedPending: number = 0;
  /** True when a selected child test was replaced by its parent. */
  rerunReplacedChildren: boolean = false;
  /** Which sources the tests run on: the commit of this run, the head of its branch, or another branch. */
  rerunRevision: 'same' | 'latest' | 'branch' = 'same';
  /** The other branch, when that is what was chosen. */
  rerunBranch: string | null = null;
  /** The branches of the tests repository other than this run's; read when the dialog opens. */
  rerunBranches: RepositoryBranch[] = [];
  rerunBranchesState: 'loading' | 'ready' | 'failed' = 'loading';
  /** The builds chosen in the dialog; null until the picker has said what it holds. */
  rerunArtifactIds: number[] | null = null;
  rerunArtifactsIncomplete: boolean = false;
  rerunName: string = '';
  rerunInProgress: boolean = false;
  rerunErrorMessage: string | null = null;
  /** Tests the backend refused, with the reason for each. */
  rerunProblems: { path: string; error?: string; name?: string }[] = [];

  // Tags dialog
  showTagsDialog: boolean = false;
  tagsDialogTests: TagsDialogTest[] = [];
  /** Selected rows left out of the tags dialog because they are child tests. */
  tagsDialogSkippedChildren: number = 0;

  private routeSubscription: Subscription | null = null;
  private rerunBranchesSubscription: Subscription | null = null;
  /** Reads the run again while hosts of a client-server run are still installing. */
  private preparationTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private route: ActivatedRoute,
    private router: Router,
    private testsApiHttpClientService: TestsApiHttpClientService,
    private repositoriesApiHttpClientService: RepositoriesApiHttpClientService,
    private authService: AuthService
  ) {}

  ngOnInit() {
    this.loadColumnVisibilityPreferences();

    // One instance of this component serves every run: following a link from a run to its rerun (or
    // back) only changes the route parameter, so the page is loaded from the parameter stream and not
    // from a snapshot taken once.
    this.routeSubscription = this.route.paramMap.subscribe(params => {
      this.testsRunId = params.get('testsRunId');

      this.resetRunState();
      this.fetchTestsRunDetailsData();
      this.fetchTestsRunResultsData();
    });
  }

  /** Clears everything that belongs to the run that was shown before. */
  private resetRunState(): void {
    this.testsRunDetails = null;
    this.testsRunResults = [];
    this.testsRunResultsRows = [];
    this.filteredTestsRunResultsRows = [];
    this.statusSegments = [];
    this.searchTerm = '';
    this.priorityError = '';
    this.stopWatchingPreparation();

    this.showActionsMenu = false;
    this.showColumnSelector = false;
    this.showStatisticsDialog = false;
    this.showSuiteStatisticsDialog = false;
    this.showRerunDialog = false;
    this.showTagsDialog = false;
  }

  ngOnDestroy() {
    if (this.routeSubscription) {
      this.routeSubscription.unsubscribe();
      this.routeSubscription = null;
    }
    if (this.rebaselineSubscription) {
      this.rebaselineSubscription.unsubscribe();
      this.rebaselineSubscription = null;
    }
    this.rerunBranchesSubscription?.unsubscribe();
    this.stopWatchingPreparation();
  }

  private unpackResults(results: TestsRunResultDescription[]): TestsRunResultDescription[] | null {
      if (!results || results.length === 0) {
        return null;
      }

      try {
        for (let result of results) {
          if (result.ExecutionOutput) {
            let compressedOutput = result.ExecutionOutput;

            const binaryString = atob(compressedOutput);

            // Convert binary string to Uint8Array
            const len = binaryString.length;
            const bytes = new Uint8Array(len);
            for (let i = 0; i < len; i++) {
              bytes[i] = binaryString.charCodeAt(i);
            }

            result.ExecutionOutput = pako.ungzip(bytes, { to: 'string' }) as string;
          }
        }

        return results;
      } catch (error) {
        console.error('Error processing benchmark measurements:', error);
        return null;
      }
    }

  private fetchTestsRunResultsData() {
    if (this.testsRunId) {
      this.testsApiHttpClientService.getAllTestsRunResultsData(this.testsRunId).pipe(
        tap({
          next: (data: TestsRunResultDescription[]) => {
            this.testsRunResults = this.unpackResults(data) || [];
            this.testsRunResultsRows = data.map(result => new TestsRunResultDescriptionRow(result));
            this.filteredTestsRunResultsRows = [...this.testsRunResultsRows];
          }
        }),
        catchError((error: any) => {
          console.error('Error fetching tests run results data:', error);
          return of([]);
        })
      ).subscribe();


      // this.testsApiHttpClientService.getAllTestsRunResultsData(this.testsRunId).subscribe(
      //   (data: TestsRunResultDescription[]) => {
      //     this.testsRunResults = data;
      //   },
      //   (error: any) => {
      //     console.error('Error fetching tests run results data:', error);
      //   }
      // );
    }
  }

  private fetchTestsRunDetailsData() {
    if (this.testsRunId) {
      this.testsApiHttpClientService.getTestsRunDetails(this.testsRunId).subscribe(
        (data: TestsRunDetailsDescription) => {
          const wasPreparing = this.preparing;
          this.testsRunDetails = data;
          console.log('Fetched tests run details:', this.testsRunDetails);

          // A client-server run that is being prepared changes without anybody touching the page: read
          // it again in a few seconds, and once the last host is done read its tests too - they are in
          // the queue now, or were closed because an installation failed.
          this.stopWatchingPreparation();
          if (this.preparing) {
            this.preparationTimer = setTimeout(() => this.fetchTestsRunDetailsData(), PREPARATION_REFRESH_MS);
          } else if (wasPreparing) {
            this.fetchTestsRunResultsData();
          }

          this.statusSegments = [
            { label: 'Passed', status: 'pass', value: data.PassedTests },
            { label: 'Failed', status: 'fail', value: data.FailedTests },
            { label: 'Errored', status: 'error', value: data.ErrorTests ?? 0 },
            { label: 'Running', status: 'run', value: data.RunningTests },
            { label: 'Queued', status: 'queue', value: data.QueuedTests }
          ];
        },
        (error: any) => {
          console.error('Error fetching tests run details data:', error);
        }
      );
    }
  }

  // --- client-server runs -------------------------------------------------------

  /** Whether this run installs servers on one grid and runs its tests on the clients of another. */
  get clientServer(): boolean {
    return this.testsRunDetails?.Topology === 'client-server';
  }

  get preparations(): RunPreparation[] {
    return this.testsRunDetails?.Preparations ?? [];
  }

  /** True while a host has not finished installing: the tests of the run are still waiting for it. */
  get preparing(): boolean {
    return this.clientServer && this.preparations.some(preparation => preparation.Status === 'queued' || preparation.Status === 'installing');
  }

  private stopWatchingPreparation(): void {
    if (this.preparationTimer !== null) {
      clearTimeout(this.preparationTimer);
      this.preparationTimer = null;
    }
  }

  /** Where the preparation of the run stands, in a line. */
  get preparationSummary(): string {
    const all = this.preparations;
    const failed = all.filter(preparation => preparation.Status === 'failed');

    if (failed.length > 0) {
      return `Installation failed on ${failed.map(preparation => preparation.Hostname).join(', ')}; the tests were not run.`;
    }
    if (this.preparing) {
      const done = all.filter(preparation => preparation.Status === 'ready').length;
      return `${done} of ${all.length} hosts ready. The tests start when all of them are; this updates every few seconds.`;
    }
    if (all.some(preparation => preparation.Status === 'canceled')) {
      return 'The run was cancelled before every host had installed.';
    }
    return all.some(preparation => preparation.Role === 'server' && preparation.Status === 'ready')
      ? 'Every host is ready. The servers stay with the run until it has ended.'
      : 'Every host was ready; the servers were released when the run ended.';
  }

  /** What a host's installation is called. A server that is ready is serving the run. */
  preparationStatusWord(preparation: RunPreparation): string {
    return preparation.Role === 'server' && preparation.Status === 'ready' ? 'serving' : preparation.Status;
  }

  /** The status colour of an installation, from the ones every status of the app uses. */
  preparationStatusClass(preparation: RunPreparation): string {
    switch (preparation.Status) {
      case 'installing': return 'running';
      case 'ready': return 'passed';
      case 'failed': return 'failed';
      case 'released': return 'completed';
      case 'canceled': return 'canceled';
      default: return 'queued';
    }
  }

  preparationStatusHint(preparation: RunPreparation): string | null {
    switch (preparation.Status) {
      case 'queued': return 'Waiting for the host to take it';
      case 'installing': return 'The host is installing its builds';
      case 'ready': return preparation.Role === 'server' ? 'Installed; the host stays with the run until it has ended' : 'Installed';
      case 'released': return 'Served the run until it ended';
      case 'canceled': return 'Never installed: the run ended first';
      default: return null;
    }
  }

  downloadTempDirArchive(testResultId: number) {
    this.testsApiHttpClientService.downloadTempDirArchive(testResultId).subscribe(
      (response: Blob) => {
        const blob = new Blob([response], { type: 'application/zip' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `temp_dir_${testResultId}.7z`;
        document.body.appendChild(a);
        a.click();
        URL.revokeObjectURL(url);
        a.remove();
      },
      (error: any) => {
        console.error('Error downloading archive:', error);
      }
    );
  }

  renderAllRows(): void {
    // Use setTimeout to ensure DOM has been updated
    setTimeout(() => {
      // Get all table rows and update their styles based on current state
      const tableRows = document.querySelectorAll('#testsRunsTable tbody tr#result');
      tableRows.forEach((rowElement, index) => {
        if (index < this.filteredTestsRunResultsRows.length) {
          const row = this.filteredTestsRunResultsRows[index];
          this.updateRowClass(rowElement as HTMLElement, row, false);
        }
      });
    }, 0);
  }

  updateRowClass(element: HTMLElement, row: TestsRunResultDescriptionRow, isHovering: boolean): void {
    if (row.checked && row.active) {
      element.className = isHovering ? 'row-checked-and-active-hovering' : 'row-checked-and-active';
    } else if (row.checked && !row.active) {
      element.className = isHovering ? 'row-checked-hovering' : 'row-checked';
    } else if (!row.checked && row.active) {
      element.className = isHovering ? 'row-active-hovering' : 'row-active';
    } else {
      element.className = isHovering ? 'row-inactive-hovering' : 'row-inactive';
    }
  }

  markRowReviewed(row: TestsRunResultDescriptionRow, event: MouseEvent): void {
    row.checked = true;

    this.filteredTestsRunResultsRows.forEach(row => row.active = false);
    row.active = true;

    this.renderAllRows();
  }

  removeRowFromReviewed(row: TestsRunResultDescriptionRow, event: MouseEvent): void {
    row.checked = false;
    this.filteredTestsRunResultsRows.forEach(row => row.active = false);

    this.renderAllRows();
  }

  onRowMouseOver(row: TestsRunResultDescriptionRow, event: MouseEvent): void {
    this.updateRowClass(event.currentTarget as HTMLElement, row, true);
  }

  onRowMouseOut(row: TestsRunResultDescriptionRow, event: MouseEvent): void {
    this.updateRowClass(event.currentTarget as HTMLElement, row, false);
  }

  sortTable(column: string): void {
    const isCurrentSort = this.sortDirection[column];
    const direction: 'asc' | 'desc' = isCurrentSort === 'asc' ? 'desc' : 'asc';
    this.sortDirection = { [column]: direction };

    this.filteredTestsRunResultsRows.sort((a, b) => {
      let aValue: any;
      let bValue: any;

      // Get the values to compare based on column
      switch (column) {
        case 'name':
          aValue = a.result.TestName;
          bValue = b.result.TestName;
          break;
        case 'path':
          aValue = a.result.TestPath;
          bValue = b.result.TestPath;
          break;
        case 'status':
          aValue = a.result.Status;
          bValue = b.result.Status;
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

    this.renderAllRows();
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

  onSearchChange(event: any): void {
    this.searchTerm = event.target.value.toLowerCase();
    this.filterData();
  }

  filterData(): void {
    if (!this.searchTerm.trim()) {
      this.filteredTestsRunResultsRows = [...this.testsRunResultsRows];
    } else {
      this.filteredTestsRunResultsRows = this.testsRunResultsRows.filter(row => {
        const testsRun = row.result;

        // Search across all relevant fields: what the test is, and what people and the farm attached to it
        const searchableContent = [
          testsRun.TestPath || '',
          testsRun.TestName || '',
          ...(testsRun.TestTags || []),
          testsRun.Status || '',
          testsRun.FailureHash || '',
          testsRun.TestNote?.Text || '',
          testsRun.Note?.Text || '',
          ...(testsRun.TestWorkItems || []).map(item => `${item.Label} ${item.Title || ''}`)
        ].join(' ').toLowerCase();

        return searchableContent.includes(this.searchTerm);
      });
    }

    this.renderAllRows();
  }

  calculateExecutionTime(result: TestsRunResultDescription): string {
    if (result.ExecutionStartTimestamp == null || result.ExecutionEndTimestamp == null) {
      return 'N/A';
    }
    const startTime = new Date(result.ExecutionStartTimestamp);
    const endTime = new Date(result.ExecutionEndTimestamp);

    const duration = endTime.getTime() - startTime.getTime();

    const seconds = Math.floor((duration / 1000) % 60);
    const minutes = Math.floor((duration / (1000 * 60)) % 60);

    return `${minutes}m ${seconds}s`;
  }

  calculateDiffProgress(result: TestsRunResultDescription): { percentage: number; passed: number; total: number } {
    if (!result.Diffs || result.Diffs.length === 0) {
      return { percentage: 0, passed: 0, total: 0 };
    }

    const total = result.Diffs.length;
    const passed = result.Diffs.filter(diff => diff.Status === 'passed' || diff.Status === 'pass').length;
    // Rounding must not claim "all" or "none" when that is not the case
    const exact = (passed / total) * 100;
    const percentage = passed === total ? 100 : passed === 0 ? 0 : Math.min(99, Math.max(1, Math.round(exact)));

    return { percentage, passed, total };
  }


  showReport(testResultDiffId: number) {
    this.testsApiHttpClientService.getDiff(testResultDiffId).subscribe(
      (data: TestsRunResultDiffDescription) => {
        let report = data.Report;
        if (report && report.length > 0) {
          try {
            // Decode base64
            const decodedReport = atob(report);

            // Convert the decoded string to a Uint8Array
            const binaryString = atob(report);
            const len = binaryString.length;
            const bytes = new Uint8Array(len);
            for (let i = 0; i < len; i++) {
              bytes[i] = binaryString.charCodeAt(i);
            }

            // Decompress the zipped content using pako
            const decompressedReport = pako.ungzip(bytes, { to: 'string' });

            // Determine the content type (assuming HTML or plain text)
            const isHtml = decompressedReport.trim().startsWith('<');
            const mimeType = isHtml ? 'text/html' : 'text/plain';

            // Create a blob from the decompressed report
            const blob = new Blob([decompressedReport], { type: mimeType });

            // Create a URL for the blob
            const url = URL.createObjectURL(blob);

            // Open the URL in a new window
            window.open(url, '_blank');

            // Clean up by revoking the object URL after a delay
            setTimeout(() => {
              URL.revokeObjectURL(url);
            }, 1000);
          } catch (error) {
            console.error('Error processing report:', error);
          }
        }
      },
      (error: any) => {
        console.error('Error fetching diff data:', error);
      }
    );
  }

  /** The "!" beside the run's name changed the priority. */
  onPriorityChanged(priority: RunPriority): void {
    this.priorityError = '';
    if (this.testsRunDetails) {
      this.testsRunDetails = { ...this.testsRunDetails, Priority: priority };
    }
  }

  /** The backend refused the change - usually because the run ended in the meantime: show it as it is now. */
  onPriorityRefused(reason: string): void {
    this.priorityError = reason;
    this.fetchTestsRunDetailsData();
  }

  testsRunningOrQueued(): boolean {
    return this.filteredTestsRunResultsRows.some(row => row.result.Status === 'running' || row.result.Status === 'queued');
  }

  enableCancelButton(): boolean {
    return this.testsRunId !== null && this.testsRunningOrQueued();
  }

  cancelTestsRun(): void {
    if (this.testsRunId !== null && this.testsRunningOrQueued()) {
      this.confirmationMessage = 'Are you sure you want to cancel this tests run?';
      this.showConfirmationDialog = true;
    }
  }

  confirmCancel(): void {
    this.showConfirmationDialog = false;
    if (this.testsRunId !== null && this.testsRunningOrQueued()) {
      this.testsApiHttpClientService.cancelTestsRun(this.testsRunId).subscribe(
        (response: { message: string }) => {
          console.log('Tests run cancelled successfully:', response);
          this.fetchTestsRunDetailsData();
          this.fetchTestsRunResultsData();
        },
        (error) => {
          console.error('Error cancelling tests run:', error);
          // Handle error (e.g., show an error notification)
        }
      );
    }
  }

  dismissConfirmation(): void {
    this.showConfirmationDialog = false;
    this.confirmationMessage = '';
  }

  openStatisticsDialog(testId: number, testName: string, event: MouseEvent): void {
    event.stopPropagation();
    this.selectedTestIdForStatistics = testId;
    this.selectedTestNameForStatistics = testName;
    this.showStatisticsDialog = true;
  }

  closeStatisticsDialog(): void {
    this.showStatisticsDialog = false;
    this.selectedTestIdForStatistics = null;
    this.selectedTestNameForStatistics = '';
  }

  openSuiteStatisticsDialog(event: MouseEvent): void {
    event.stopPropagation();
    this.showSuiteStatisticsDialog = true;
  }

  closeSuiteStatisticsDialog(): void {
    this.showSuiteStatisticsDialog = false;
  }

  // --- Bulk selection ---------------------------------------------------------

  onRowSelectionToggle(event: Event): void {
    // Prevent the row click handler (mark-as-reviewed) from firing when using the checkbox.
    event.stopPropagation();
  }

  get selectedRows(): TestsRunResultDescriptionRow[] {
    return this.filteredTestsRunResultsRows.filter(row => row.selected);
  }

  get selectedCount(): number {
    return this.selectedRows.length;
  }

  get allRowsSelected(): boolean {
    return this.filteredTestsRunResultsRows.length > 0 &&
           this.filteredTestsRunResultsRows.every(row => row.selected);
  }

  toggleSelectAll(event: Event): void {
    const checked = (event.target as HTMLInputElement).checked;
    this.filteredTestsRunResultsRows.forEach(row => row.selected = checked);
  }

  toggleActionsMenu(): void {
    this.showActionsMenu = !this.showActionsMenu;
    this.showColumnSelector = false;
  }

  @HostListener('document:click', ['$event'])
  onDocumentClick(event: MouseEvent): void {
    const target = event.target as HTMLElement;
    if (!target.closest('.tf-dropdown')) {
      this.showActionsMenu = false;
      this.showColumnSelector = false;
    }
  }

  // --- Tags -------------------------------------------------------------------

  /** Opens the tags dialog for the selected rows (Actions menu) or for one row (its Tags action). */
  openTagsDialog(rows: TestsRunResultDescriptionRow[] = this.selectedRows): void {
    this.showActionsMenu = false;

    if (rows.length === 0) {
      return;
    }

    // A tag goes on a test of the repository. A child test (a unit test or Playwright case) is not
    // something a suite can select, so it has none - and tagging its parent because a child was ticked
    // would be a surprise, so children are simply left out.
    const taggable = rows.filter(row => !row.result.TestParentTestId);

    // Each test once, however many of its rows were selected.
    const byTestId = new Map<number, TestsRunResultDescriptionRow>();
    taggable.forEach(row => byTestId.set(row.result.TestId, row));

    this.tagsDialogSkippedChildren = rows.length - taggable.length;
    this.tagsDialogTests = Array.from(byTestId.values()).map(row => ({
      testId: row.result.TestId,
      path: row.result.TestPath,
      name: row.result.TestName,
      tags: row.result.TestTags || []
    }));
    this.showTagsDialog = true;
  }

  closeTagsDialog(): void {
    this.showTagsDialog = false;
    this.tagsDialogTests = [];
  }

  onTagsChanged(response: ChangeTagsResponse): void {
    const tagsByTestId = new Map(response.tests.map(test => [test.testId, test.tags]));

    for (const row of this.testsRunResultsRows) {
      const tags = tagsByTestId.get(row.result.TestId);
      if (tags && !row.result.TestParentTestId) {
        row.result.TestTags = tags;
      }
    }
  }

  // --- Descriptions, notes and work items -------------------------------------

  /** The description of a test is on every row of that test (a child test's parent is another test). */
  onTestNoteChanged(testId: number, note: Note | null): void {
    for (const row of this.testsRunResultsRows) {
      if (row.result.TestId === testId) {
        row.result.TestNote = note;
      }
    }
  }

  onTestWorkItemsChanged(testId: number, items: WorkItemLink[]): void {
    for (const row of this.testsRunResultsRows) {
      if (row.result.TestId === testId) {
        row.result.TestWorkItems = items;
      }
    }
  }

  // --- Rerun ------------------------------------------------------------------

  /** Opens the rerun dialog for the selected rows. */
  openRerunDialog(): void {
    this.showActionsMenu = false;

    const selected = this.selectedRows;
    if (selected.length === 0) {
      return;
    }

    // A child test (a unit test or Playwright case) can not run on its own: its runner is the parent test,
    // so a selected child stands for its parent. Each test is rerun once however it was selected.
    const byTestId = new Map<number, TestsRunResultDescriptionRow>();
    this.rerunReplacedChildren = false;

    for (const row of selected) {
      const runnable = this.findRunnableRow(row);
      if (runnable !== row) {
        this.rerunReplacedChildren = true;
      }
      byTestId.set(runnable.result.TestId, runnable);
    }

    const tests = Array.from(byTestId.values());
    const finished = tests.filter(row => !this.isPending(row));

    this.rerunRows = finished;
    this.rerunSkippedPending = tests.length - finished.length;
    this.rerunRevision = this.testsRunDetails?.Revision ? 'same' : 'latest';
    this.rerunBranch = null;
    this.rerunArtifactIds = null;
    this.rerunArtifactsIncomplete = false;
    this.rerunName = this.defaultRerunName();
    this.rerunInProgress = false;
    this.rerunErrorMessage = null;
    this.rerunProblems = [];
    this.showRerunDialog = true;

    this.loadRerunBranches();
  }

  /** The branches the tests could run on instead of this run's. Only "Another branch" needs them. */
  private loadRerunBranches(): void {
    this.rerunBranchesSubscription?.unsubscribe();
    this.rerunBranches = [];
    this.rerunBranchesState = 'loading';

    const repositoryName = this.testsRunDetails?.RepositoryName;
    if (!repositoryName) {
      this.rerunBranchesState = 'failed';
      return;
    }

    this.rerunBranchesSubscription = this.repositoriesApiHttpClientService.getRepositoryBranches(repositoryName).subscribe({
      next: response => {
        const own = this.testsRunDetails?.Branch;
        this.rerunBranches = response.branches.filter(branch => branch.schedulable && branch.name !== own);
        this.rerunBranchesState = 'ready';
      },
      error: error => {
        console.error('Error fetching repository branches:', error);
        this.rerunBranchesState = 'failed';
      }
    });
  }

  /** Choosing a branch in the list is choosing "Another branch". */
  onRerunBranchChange(): void {
    if (this.rerunBranch) {
      this.rerunRevision = 'branch';
    }
  }

  onRerunArtifactsChange(artifactIds: number[]): void {
    this.rerunArtifactIds = artifactIds;
  }

  /** The builds this run installed, in the order they were given. */
  private get runArtifactIds(): number[] {
    return (this.testsRunDetails?.Artifacts ?? []).map(artifact => artifact.Id);
  }

  /** True when the dialog holds other builds than this run installed. */
  get rerunArtifactsChanged(): boolean {
    const chosen = this.rerunArtifactIds;
    const own = this.runArtifactIds;
    return chosen !== null && (chosen.length !== own.length || chosen.some((id, index) => id !== own[index]));
  }

  /** Why the rerun can not be scheduled yet; null when it can. */
  get rerunBlockedReason(): string | null {
    if (this.rerunRevision === 'branch' && !this.rerunBranch) {
      return 'Choose the branch to run on.';
    }
    if (this.rerunArtifactsIncomplete) {
      return 'An artifact has no build chosen; choose one or remove the row.';
    }
    return null;
  }

  /** What the new run differs in from this one, for the line under the heading. */
  get rerunSummary(): string {
    const sources = this.rerunRevision === 'same'
      ? 'the same tests sources'
      : this.rerunRevision === 'latest'
        ? `the latest commit of ${this.testsRunDetails?.Branch || 'its branch'}`
        : (this.rerunBranch ? `branch ${this.rerunBranch}` : 'another branch');
    const builds = this.rerunArtifactsChanged
      ? ((this.rerunArtifactIds ?? []).length === 0 ? 'no build installed' : 'other builds')
      : (this.runArtifactIds.length === 0 ? 'no build installed' : 'the same builds');

    return `On ${sources}, with ${builds}, on the same grid.`;
  }

  /** The row of the test that actually runs: the row itself, or the top-most parent of a child test. */
  private findRunnableRow(row: TestsRunResultDescriptionRow): TestsRunResultDescriptionRow {
    let current = row;
    for (let depth = 0; current.result.TestParentTestId && depth < 10; depth++) {
      const parent = this.testsRunResultsRows.find(candidate => candidate.result.TestId === current.result.TestParentTestId);
      if (!parent) {
        break; // parent is not in this run's results; the backend resolves it
      }
      current = parent;
    }
    return current;
  }

  private isPending(row: TestsRunResultDescriptionRow): boolean {
    const status = (row.result.Status || '').toLowerCase();
    return status === 'queued' || status === 'running';
  }

  private defaultRerunName(): string {
    const name = this.testsRunDetails?.Name || `Run ${this.testsRunId}`;
    return /\(rerun\)$/.test(name) ? name : `${name} (rerun)`;
  }

  get rerunCommit(): string {
    return (this.testsRunDetails?.Revision || '').slice(0, 8);
  }

  confirmRerun(): void {
    if (this.rerunRows.length === 0 || this.rerunInProgress || this.rerunBlockedReason) {
      return;
    }

    this.rerunInProgress = true;
    this.rerunErrorMessage = null;
    this.rerunProblems = [];

    const testResultIds = this.rerunRows.map(row => row.result.Id);

    this.testsApiHttpClientService.rerunTests(testResultIds, {
      // Another branch is always run at its head.
      revision: this.rerunRevision === 'same' ? 'same' : 'latest',
      branch: this.rerunRevision === 'branch' ? this.rerunBranch : null,
      // Sent only when they differ: left out, the backend takes the builds of this run as they are.
      artifacts: this.rerunArtifactsChanged ? this.rerunArtifactIds : null,
      testRunName: this.rerunName.trim()
    }).subscribe({
      next: (testsRun) => {
        this.rerunInProgress = false;
        this.showRerunDialog = false;
        // Straight to the new run: that is where the tests can be watched.
        this.router.navigate(['/tests-run-results', testsRun.Id]);
      },
      error: (error: any) => {
        console.error('Error rerunning tests:', error);
        this.rerunInProgress = false;
        this.rerunErrorMessage = error?.error?.error || 'The tests could not be scheduled.';
        this.rerunProblems = error?.error?.invalidTests || error?.error?.pendingTests || [];
      }
    });
  }

  closeRerunDialog(): void {
    if (this.rerunInProgress) {
      return; // the request is on its way; the dialog closes when it answers
    }
    this.showRerunDialog = false;
    this.rerunBranchesSubscription?.unsubscribe();
  }

  // --- Rebaseline -------------------------------------------------------------

  startRebaseline(): void {
    this.showActionsMenu = false;

    const selected = this.selectedRows;
    if (selected.length === 0) {
      return;
    }

    const user = this.authService.getUser();
    if (!user) {
      this.rebaselineErrorMessage = 'You must be logged in to rebaseline.';
      this.rebaselineFinished = true;
      this.showRebaselineDialog = true;
      return;
    }

    // Initialise the dialog with one entry per selected test.
    this.rebaselineItems = selected.map(row => new RebaselineItemProgress(row.result.Id, row.result.TestName));
    this.rebaselineStatusMessages = [];
    this.rebaselineErrorMessage = null;
    this.rebaselineSummary = '';
    this.rebaselineFinished = false;
    this.rebaselineInProgress = true;
    this.showRebaselineDialog = true;

    const testResultIds = selected.map(row => row.result.Id);

    this.rebaselineSubscription = this.testsApiHttpClientService
      .rebaseline(testResultIds, { Username: user.username, Email: user.email })
      .subscribe({
        next: (event: RebaselineProgressEvent) => this.handleRebaselineEvent(event),
        error: (error: any) => {
          console.error('Rebaseline stream error:', error);
          this.rebaselineErrorMessage = error?.message || 'Rebaseline failed unexpectedly.';
          this.rebaselineInProgress = false;
          this.rebaselineFinished = true;
        },
        complete: () => {
          this.rebaselineInProgress = false;
          this.rebaselineFinished = true;
        }
      });
  }

  private findRebaselineItem(testResultId?: number): RebaselineItemProgress | undefined {
    if (testResultId == null) { return undefined; }
    return this.rebaselineItems.find(item => item.testResultId === testResultId);
  }

  private handleRebaselineEvent(event: RebaselineProgressEvent): void {
    switch (event.type) {
      case 'run-start':
        this.rebaselineStatusMessages.push(`Rebaselining ${event.total} test(s) in ${event.repositoryName}...`);
        break;
      case 'clone':
        if (event.message) { this.rebaselineStatusMessages.push(event.message); }
        break;
      case 'test-start': {
        const item = this.findRebaselineItem(event.testResultId);
        if (item) { item.status = 'running'; }
        break;
      }
      case 'test-passed': {
        const item = this.findRebaselineItem(event.testResultId);
        if (item) {
          item.status = 'passed';
          item.detail = 'Test passed — nothing to do.';
        }
        break;
      }
      case 'test-rebaselined': {
        const item = this.findRebaselineItem(event.testResultId);
        if (item) {
          item.status = 'rebaselined';
          item.replacedCount = event.replacedCount || 0;
          item.detail = `${item.replacedCount} gold file(s) updated.`;
        }
        break;
      }
      case 'test-nothing-to-rebaseline': {
        const item = this.findRebaselineItem(event.testResultId);
        if (item) {
          item.status = 'nothing';
          item.detail = event.reason || 'Failed, but nothing to rebaseline.';
        }
        break;
      }
      case 'diff-replaced':
        // Individual file updates are summarised on the test row; no separate action needed.
        break;
      case 'commit':
      case 'push':
        if (event.message) { this.rebaselineStatusMessages.push(event.message); }
        break;
      case 'complete':
        this.rebaselineSummary = event.message || 'Rebaseline complete.';
        this.rebaselineStatusMessages.push(this.rebaselineSummary);
        break;
      case 'error':
        this.rebaselineErrorMessage = event.message || 'Rebaseline failed.';
        break;
    }
  }

  closeRebaselineDialog(): void {
    if (this.rebaselineInProgress) {
      return; // don't allow closing mid-run
    }
    this.showRebaselineDialog = false;
    if (this.rebaselineSubscription) {
      this.rebaselineSubscription.unsubscribe();
      this.rebaselineSubscription = null;
    }
  }

  toggleColumnSelector(): void {
    this.showColumnSelector = !this.showColumnSelector;
    this.showActionsMenu = false;
  }

  toggleColumn(column: keyof typeof this.columnVisibility): void {
    this.columnVisibility[column] = !this.columnVisibility[column];
    this.saveColumnVisibilityPreferences();
  }

  onColumnVisibilityChange(): void {
    this.saveColumnVisibilityPreferences();
  }

  isAnyColumnVisible(): boolean {
    return Object.values(this.columnVisibility).some(visible => visible);
  }

  private loadColumnVisibilityPreferences(): void {
    try {
      const saved = localStorage.getItem(this.COLUMN_VISIBILITY_KEY);
      if (saved) {
        const parsed = JSON.parse(saved);
        this.columnVisibility = { ...this.columnVisibility, ...parsed };
      }
    } catch (error) {
      console.error('Error loading column visibility preferences:', error);
    }
  }

  private saveColumnVisibilityPreferences(): void {
    try {
      localStorage.setItem(this.COLUMN_VISIBILITY_KEY, JSON.stringify(this.columnVisibility));
    } catch (error) {
      console.error('Error saving column visibility preferences:', error);
    }
  }
}

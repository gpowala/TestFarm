import { Component, Input, OnChanges, OnDestroy, SimpleChanges } from '@angular/core';
import { Subscription } from 'rxjs';
import { TestHistoryResult } from '../../models/test-history-result.description';
import { TestsApiHttpClientService } from '../../services/tests-api-http-cient-service';
import { ungzipBase64 } from '../../utils/gzip';

/** A result in the history, with what the view keeps for it. */
interface HistoryRow {
  entry: TestHistoryResult;
  /** Everything the search looks through, lower case. */
  haystack: string;
  /** The start of the failure hash, as it is shown. */
  hashLabel: string;
  /** 1..HASH_COLOURS for a hash that several results share; 0 for one that occurs once, or none. */
  hashGroup: number;
  /** How many results of the history have this hash. */
  hashCount: number;
  showOutput: boolean;
  /** Null until the output has been fetched. */
  output: string | null;
  outputLoading: boolean;
  outputError: string;
}

/** A failure that occurred more than once: its hash, its colour and how often. */
interface HashGroup {
  hash: string;
  label: string;
  group: number;
  count: number;
  /** When it was seen first and last, as the results are dated. */
  first: string | null;
  last: string | null;
}

/** How many colours tell repeated failures apart; a history with more of them shows the rest in grey. */
const HASH_COLOURS = 6;
/** How much of a hash is shown. Enough to tell the failures of one test apart at a glance. */
const HASH_LABEL_LENGTH = 8;
/** Rows drawn at first; a long history grows by this much on request. */
const PAGE_SIZE = 50;

/**
 * The history of a test: every result it had, the newest first.
 *
 *   <app-test-history [testId]="result.TestId" [currentResultId]="result.Id"></app-test-history>
 *
 * It is the same component in a row of a table and on a page of its own (`standalone`, see
 * TestHistoryPageComponent), which is opened in a separate window by the icon in its toolbar.
 *
 * Failures carry the start of their failure hash. Results that failed in the same way have the same hash,
 * and a hash that occurs more than once gets a colour - on its chip and on the edge of its rows - so a
 * failure that keeps coming back, and the day it began, can be seen without opening a single output. The
 * repeated failures are also listed above the table; a click on one (or on a chip) shows only its results.
 *
 * The search looks through what a result is known by: its run, suite, branch and commit, status and
 * reason, hash, host, date and note. The output of a result is fetched when it is opened, one at a time.
 */
@Component({
  selector: 'app-test-history',
  templateUrl: './test-history.component.html',
  styleUrls: ['./test-history.component.css']
})
export class TestHistoryComponent implements OnChanges, OnDestroy {
  @Input() testId: number | null = null;
  /** The result this history was opened from: its row is marked, and its failure is counted. */
  @Input() currentResultId: number | null = null;
  /** On a page of its own: no icon to open that page, and the table is not held to a height. */
  @Input() standalone = false;

  rows: HistoryRow[] = [];
  filteredRows: HistoryRow[] = [];
  hashGroups: HashGroup[] = [];

  loading = false;
  error = '';

  searchTerm = '';
  /** The hash whose results are shown alone; empty for all. */
  hashFilter = '';
  /** How many of the filtered rows are drawn. */
  shown = PAGE_SIZE;

  private subscription: Subscription | null = null;
  private outputSubscriptions = new Subscription();

  constructor(private testsApiHttpClientService: TestsApiHttpClientService) {}

  ngOnChanges(changes: SimpleChanges): void {
    if (changes['testId']) {
      this.fetchTestHistory();
    }
  }

  ngOnDestroy(): void {
    this.subscription?.unsubscribe();
    this.outputSubscriptions.unsubscribe();
  }

  fetchTestHistory(): void {
    this.subscription?.unsubscribe();
    this.rows = [];
    this.filteredRows = [];
    this.hashGroups = [];
    this.hashFilter = '';
    this.error = '';

    if (!this.testId) {
      return;
    }

    this.loading = true;
    this.subscription = this.testsApiHttpClientService.getTestHistory(this.testId.toString()).subscribe({
      next: (data: TestHistoryResult[]) => {
        this.loading = false;
        this.buildRows(data);
        this.applyFilter();
      },
      error: (error: any) => {
        console.error('Error fetching test history:', error);
        this.loading = false;
        this.error = 'The history of this test could not be read.';
      }
    });
  }

  private buildRows(entries: TestHistoryResult[]): void {
    // How often each hash occurs, and when: the history is newest first, so the first one met is the last seen.
    const groups = new Map<string, HashGroup>();
    for (const entry of entries) {
      if (!entry.FailureHash) {
        continue;
      }
      const when = this.dateOf(entry);
      const known = groups.get(entry.FailureHash);
      if (known) {
        known.count++;
        known.first = when;
      } else {
        groups.set(entry.FailureHash, { hash: entry.FailureHash, label: entry.FailureHash.slice(0, HASH_LABEL_LENGTH), group: 0, count: 1, first: when, last: when });
      }
    }

    // Colours go to the repeated failures in the order they are met: the most recent ones are told apart
    // first, and a failure keeps its colour while the list is searched.
    let next = 1;
    this.hashGroups = [];
    for (const group of groups.values()) {
      if (group.count > 1) {
        group.group = next <= HASH_COLOURS ? next++ : 0;
        this.hashGroups.push(group);
      }
    }

    this.rows = entries.map(entry => {
      const group = entry.FailureHash ? groups.get(entry.FailureHash) : undefined;
      return {
        entry,
        haystack: this.haystackOf(entry),
        hashLabel: entry.FailureHash ? entry.FailureHash.slice(0, HASH_LABEL_LENGTH) : '',
        hashGroup: group ? group.group : 0,
        hashCount: group ? group.count : 0,
        showOutput: false,
        output: null,
        outputLoading: false,
        outputError: ''
      };
    });
  }

  /** When a result happened: when it started, or - not started yet - when its run was scheduled. */
  dateOf(entry: TestHistoryResult): string | null {
    return entry.ExecutionStartTimestamp || entry.ExecutionEndTimestamp || entry.TestRunCreationTimestamp || null;
  }

  private haystackOf(entry: TestHistoryResult): string {
    const when = this.dateOf(entry);
    const date = when ? new Date(when) : null;
    const pad = (value: number) => String(value).padStart(2, '0');
    // As the date column writes it, so that "27/12" finds the day.
    const written = date && !isNaN(date.getTime())
      ? `${pad(date.getDate())}/${pad(date.getMonth() + 1)}/${date.getFullYear()} ${pad(date.getHours())}:${pad(date.getMinutes())}`
      : '';

    return [
      entry.TestRunName, `#${entry.TestRunId}`, entry.TestRunSuiteName, entry.TestRunKind === 'temp' ? 'temp' : '',
      entry.TestRunBranch, entry.TestRunRevision, entry.Status, entry.StatusReason, entry.FailureHash, entry.Hostname,
      written, entry.Note ? entry.Note.Text : ''
    ].filter(part => !!part).join('\n').toLowerCase();
  }

  // --- Search ---------------------------------------------------------------------------------------

  onSearchChange(): void {
    this.applyFilter();
  }

  /** Shows the results of one failure alone; the same hash again shows all. */
  toggleHashFilter(hash: string | null | undefined, event?: Event): void {
    event?.stopPropagation();
    if (!hash) {
      return;
    }
    this.hashFilter = this.hashFilter === hash ? '' : hash;
    this.applyFilter();
  }

  clearFilters(): void {
    this.searchTerm = '';
    this.hashFilter = '';
    this.applyFilter();
  }

  private applyFilter(): void {
    // Every word has to be found somewhere in the result: "main failed" is the failures on main.
    const words = this.searchTerm.toLowerCase().split(/\s+/).filter(word => word !== '');

    this.filteredRows = this.rows.filter(row =>
      (!this.hashFilter || row.entry.FailureHash === this.hashFilter) && words.every(word => row.haystack.includes(word)));
    this.shown = PAGE_SIZE;
  }

  get visibleRows(): HistoryRow[] {
    return this.filteredRows.slice(0, this.shown);
  }

  showMore(): void {
    this.shown += PAGE_SIZE * 2;
  }

  get filtered(): boolean {
    return this.searchTerm.trim() !== '' || this.hashFilter !== '';
  }

  get hashFilterLabel(): string {
    return this.hashFilter.slice(0, HASH_LABEL_LENGTH);
  }

  // --- The failure this history was opened from -----------------------------------------------------

  /** The row of the result the history was opened from, when it is in the history. */
  get currentRow(): HistoryRow | null {
    return this.currentResultId === null ? null : this.rows.find(row => row.entry.Id === this.currentResultId) || null;
  }

  /** The failure of that result, when other results share it. */
  get currentGroup(): HashGroup | null {
    const hash = this.currentRow?.entry.FailureHash;
    return hash ? this.hashGroups.find(group => group.hash === hash) || null : null;
  }

  // --- Rows -----------------------------------------------------------------------------------------

  trackByRow(_index: number, row: HistoryRow): number {
    return row.entry.Id;
  }

  durationOf(entry: TestHistoryResult): string {
    if (!entry.ExecutionStartTimestamp || !entry.ExecutionEndTimestamp) {
      return '';
    }
    const ms = new Date(entry.ExecutionEndTimestamp).getTime() - new Date(entry.ExecutionStartTimestamp).getTime();
    if (isNaN(ms) || ms < 0) {
      return '';
    }
    const seconds = Math.floor(ms / 1000);
    return seconds >= 3600
      ? `${Math.floor(seconds / 3600)}h ${Math.floor((seconds % 3600) / 60)}m`
      : `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
  }

  hashTitle(row: HistoryRow): string {
    const times = row.hashCount > 1 ? `${row.hashCount} results of this test failed in this way.` : 'No other result of this test failed in this way.';
    return `Failure ${row.entry.FailureHash}\n${times}\nClick to show ${this.hashFilter === row.entry.FailureHash ? 'all results' : 'only these'}.`;
  }

  toggleOutput(row: HistoryRow): void {
    row.showOutput = !row.showOutput;

    if (!row.showOutput || row.output !== null || row.outputLoading) {
      return;
    }

    row.outputLoading = true;
    row.outputError = '';
    this.outputSubscriptions.add(this.testsApiHttpClientService.getTestResultOutput(row.entry.Id).subscribe({
      next: response => {
        row.outputLoading = false;
        row.output = ungzipBase64(response.ExecutionOutput);
      },
      error: error => {
        console.error('Error fetching the output of a test result:', error);
        row.outputLoading = false;
        row.outputError = 'The output could not be read.';
      }
    }));
  }

  // --- A window of its own --------------------------------------------------------------------------

  /** The address of this history as a page. Hash routing: everything after the "#". */
  get pageUrl(): string {
    const result = this.currentResultId !== null ? `?result=${this.currentResultId}` : '';
    return `${window.location.pathname}${window.location.search}#/test-history/${this.testId}${result}`;
  }

  /**
   * Opens the history in a window of its own, to be put beside the page it came from. The link is a real
   * one, so "open in new tab" works on it too; a plain click asks for a window.
   */
  openWindow(event: MouseEvent): void {
    if (event.ctrlKey || event.metaKey || event.shiftKey || event.button !== 0) {
      return; // the browser does what was asked for
    }

    const width = Math.min(1360, window.screen.availWidth - 80);
    const height = Math.min(900, window.screen.availHeight - 80);
    const opened = window.open(this.pageUrl, `testfarm-test-history-${this.testId}`, `popup=yes,width=${width},height=${height},noopener=no`);

    if (opened) {
      event.preventDefault();
      opened.focus();
    }
    // Refused by the browser: the link is followed as a link, in a new tab.
  }
}

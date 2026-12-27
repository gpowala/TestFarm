import { Component, EventEmitter, Input, OnChanges, OnDestroy, Output } from '@angular/core';
import { Subscription } from 'rxjs';
import { SuitesApiHttpClientService } from '../../../services/suites-api-http-cient-service';
import { GridDescription } from '../../../models/grid-description';
import { GroupEntryDraft } from '../../../models/group';
import { SuiteKind, SuiteListEntry, suiteItemsWord, suiteKindOf } from '../../../models/suite';

/** How many tests (or benchmarks) the suites of a repository select on a branch - or why that is not known. */
interface RepositoryMatches {
  loading: boolean;
  branch: string | null;
  revision: string | null;
  matchedBySuiteId: Map<number, number>;
  error: string | null;
}

/** One line of the plan: a run the group would make. */
interface PlanRow {
  entry: GroupEntryDraft;
  suite: SuiteListEntry | null;
  matches: RepositoryMatches | null;
  /** Hosts registered in the entry's grid right now; null when the grid has none (or is not known). */
  hosts: number | null;
}

/**
 * What running a group amounts to: one line per suite of the group - how many tests or benchmarks it selects
 * on the branch it would run on, and the grid that would execute them. The same picture is shown where a
 * group is defined (on the default branches) and where it is run (on the branches chosen there).
 *
 * A benchmarks suite always runs on the default branch of its repository: the branches chosen are for tests.
 *
 *   <app-group-plan [entries]="entries" [suites]="suites" [grids]="grids" [branches]="{ 'repo': 'feature/x' }"
 *                   (blockedChange)="blocked = $event"></app-group-plan>
 */
@Component({
  selector: 'app-group-plan',
  templateUrl: './group-plan.component.html',
  styleUrls: ['./group-plan.component.css']
})
export class GroupPlanComponent implements OnChanges, OnDestroy {
  /** The entries of the group; one without a suite or a grid yet is left out. */
  @Input() entries: GroupEntryDraft[] = [];
  /** Every suite an entry can name: tests suites and benchmarks suites. */
  @Input() suites: SuiteListEntry[] = [];
  /** False while that list is still on its way: a suite that is not in it yet is not a suite that is gone. */
  @Input() suitesLoaded = true;
  @Input() grids: GridDescription[] = [];
  /** Tests branch per repository; a repository that is not named is planned on its default branch. */
  @Input() branches: { [repositoryName: string]: string | null } = {};

  /**
   * How many lines can not be run as they are (the suite is gone, or selects nothing on the branch) - a
   * group run would be refused. Lines that are still being counted are not blocked.
   */
  @Output() blockedChange = new EventEmitter<number>();
  /** True while tests and benchmarks are still being counted. */
  @Output() loadingChange = new EventEmitter<boolean>();

  rows: PlanRow[] = [];

  /** Answers so far, per "kind|repository|branch"; a change of the entries does not ask again. */
  private matches = new Map<string, RepositoryMatches>();
  private subscriptions = new Subscription();

  constructor(private suitesApi: SuitesApiHttpClientService) {}

  ngOnChanges(): void {
    this.rebuild();
  }

  ngOnDestroy(): void {
    this.subscriptions.unsubscribe();
  }

  private rebuild(): void {
    const suitesById = new Map(this.suites.map(suite => [suite.Id, suite]));
    const hostsByGrid = new Map(this.grids.map(grid => [grid.Name, grid.Hosts?.length ?? 0]));

    this.rows = this.entries
      .filter(entry => entry.SuiteId > 0 && entry.GridName.trim() !== '')
      .map(entry => {
        const suite = suitesById.get(entry.SuiteId) ?? null;
        return {
          entry,
          suite,
          matches: suite ? this.matchesOf(suite.RepositoryName, suiteKindOf(suite.Kind)) : null,
          hosts: hostsByGrid.get(entry.GridName) || null
        };
      });

    this.report();
  }

  /** The branch the suites of a kind run on; null is the repository's default branch. */
  private branchOf(repositoryName: string, kind: SuiteKind): string | null {
    return kind === 'benchmarks' ? null : (this.branches[repositoryName] || null);
  }

  /** The counts for the suites of a kind of a repository on their branch, asked for the first time they are needed. */
  private matchesOf(repositoryName: string, kind: SuiteKind): RepositoryMatches {
    const branch = this.branchOf(repositoryName, kind);
    const key = `${kind}|${repositoryName}|${branch ?? ''}`;

    const known = this.matches.get(key);
    if (known) {
      return known;
    }

    const matches: RepositoryMatches = { loading: true, branch, revision: null, matchedBySuiteId: new Map(), error: null };
    this.matches.set(key, matches);

    this.subscriptions.add(this.suitesApi.getSuitesMatches(repositoryName, branch, kind).subscribe({
      next: response => {
        matches.loading = false;
        matches.branch = response.branch;
        matches.revision = response.revision;
        matches.matchedBySuiteId = new Map(response.suites.map(entry => [entry.Id, entry.Matched]));
        this.report();
      },
      error: error => {
        console.error(`Error counting the ${kind} of the suites of ${repositoryName}:`, error);
        matches.loading = false;
        const body = error?.error;
        matches.error = (body && typeof body === 'object' && (body.details || body.error)) || `The ${kind} of the repository could not be read.`;
        this.report();
      }
    }));

    return matches;
  }

  /** Tests or benchmarks the suite of a line selects; null while unknown. */
  matched(row: PlanRow): number | null {
    if (!row.suite || !row.matches || row.matches.loading || row.matches.error) {
      return null;
    }
    return row.matches.matchedBySuiteId.get(row.suite.Id) ?? null;
  }

  /** Why a line can not be run as it is; null when it can (or when that is not known yet). */
  problem(row: PlanRow): string | null {
    if (!row.suite) {
      return this.suitesLoaded ? 'This suite no longer exists. Take it out of the group.' : null;
    }
    if (row.matches?.error) {
      return row.matches.error;
    }
    if (this.matched(row) === 0) {
      return `The suite selects no ${suiteItemsWord(this.kindOf(row), 1)} on ${row.matches?.branch ?? 'this branch'}; a run of the group would be refused.`;
    }
    return null;
  }

  kindOf(row: PlanRow): SuiteKind {
    return suiteKindOf(row.suite?.Kind);
  }

  /** "12 tests", "1 benchmark" - what the suite of a line selects, in words. */
  describeMatched(row: PlanRow): string {
    const count = this.matched(row) ?? 0;
    return `${count} ${suiteItemsWord(this.kindOf(row), count)}`;
  }

  private totalOf(kind: SuiteKind): number {
    return this.rows.filter(row => this.kindOf(row) === kind).reduce((sum, row) => sum + (this.matched(row) ?? 0), 0);
  }

  /** "14 tests and 5 benchmarks" - everything the lines select; a kind the group has no suite of is left out. */
  get totals(): string {
    const kinds: SuiteKind[] = ['tests', 'benchmarks'];
    const parts = kinds
      .filter(kind => this.rows.some(row => row.suite && this.kindOf(row) === kind))
      .map(kind => `${this.totalOf(kind)} ${suiteItemsWord(kind, this.totalOf(kind))}`);
    return parts.join(' and ');
  }

  /**
   * Tells the page what it needs for its own decisions. Not in the middle of the page's change detection
   * (this runs from ngOnChanges): the page shows these values, and Angular refuses a value that changes
   * while it is being rendered.
   */
  private report(): void {
    const blocked = this.rows.filter(row => this.problem(row) !== null).length;
    const loading = this.counting;

    Promise.resolve().then(() => {
      this.blockedChange.emit(blocked);
      this.loadingChange.emit(loading);
    });
  }

  get counting(): boolean {
    return !this.suitesLoaded || this.rows.some(row => row.matches?.loading);
  }

  trackByEntry(_index: number, row: PlanRow): string {
    return `${row.entry.SuiteId}|${row.entry.GridName}`;
  }
}

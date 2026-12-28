import { Component, OnDestroy, OnInit } from '@angular/core';
import { ActivatedRoute, Router } from '@angular/router';
import { Subscription, forkJoin } from 'rxjs';
import { GridsApiHttpClientService } from '../../services/grids-api-http-cient-service';
import { GroupsApiHttpClientService } from '../../services/groups-api-http-cient-service';
import { SuitesApiHttpClientService } from '../../services/suites-api-http-cient-service';
import { GridDescription } from '../../models/grid-description';
import { Group, GroupEntryDraft } from '../../models/group';
import { SuiteKind, SuiteListEntry } from '../../models/suite';

/** An entry while it is being edited: the suite or the grid may still be missing. */
interface EntryRow {
  suiteId: number | null;
  gridName: string;
}

/** The suites of one kind of one repository, for the suite select. */
interface RepositorySuites {
  repositoryName: string;
  kind: SuiteKind;
  /** What the select shows above them: "payroll-engine - benchmarks". */
  label: string;
  suites: SuiteListEntry[];
}

/**
 * Defines a group: its name and what it runs - suites, each with the grid that executes it. Tests suites and
 * benchmarks suites can stand side by side. Beside the form is what a run of the group would do right now:
 * how many tests or benchmarks each suite selects on the default branch of its repository, and whether its
 * grid has a host.
 *
 * Serves three addresses: /groups/new, /groups/new?copy=<id> and /groups/<id>.
 */
@Component({
  selector: 'app-group-editor',
  templateUrl: './group-editor.component.html',
  styleUrls: ['./group-editor.component.css']
})
export class GroupEditorComponent implements OnInit, OnDestroy {
  /** Id of the group being edited; null for a new one. */
  groupId: number | null = null;
  /** Name the group had when it was loaded - the title of the page while its name is being edited. */
  originalName = '';

  name = '';
  description = '';
  entries: EntryRow[] = [{ suiteId: null, gridName: '' }];

  suites: SuiteListEntry[] = [];
  suitesLoaded = false;
  suitesByRepository: RepositorySuites[] = [];

  grids: GridDescription[] = [];
  gridsLoaded = false;

  loading = false;
  loadError: string | null = null;

  saving = false;
  saveError: string | null = null;

  /** What the plan beside the form is drawn from: the entries that are complete. */
  planEntries: GroupEntryDraft[] = [];
  /** Entries of the loaded group whose suite no longer exists, by suite id: kept visible until taken out. */
  private goneSuites = new Map<number, string>();

  private subscriptions = new Subscription();

  constructor(
    private route: ActivatedRoute,
    private router: Router,
    private groupsApi: GroupsApiHttpClientService,
    private suitesApi: SuitesApiHttpClientService,
    private gridsApi: GridsApiHttpClientService
  ) {}

  ngOnInit(): void {
    // Both kinds: a group can run tests suites and benchmarks suites.
    this.subscriptions.add(forkJoin([this.suitesApi.getSuites(null, 'tests'), this.suitesApi.getSuites(null, 'benchmarks')]).subscribe({
      next: ([testsSuites, benchmarksSuites]) => {
        this.suites = [...testsSuites, ...benchmarksSuites];
        this.suitesLoaded = true;

        // Per repository its tests suites, then its benchmarks suites: the two kinds have names of their own.
        const repositories = Array.from(new Set(this.suites.map(suite => suite.RepositoryName))).sort((a, b) => a.localeCompare(b));
        const kinds: SuiteKind[] = ['tests', 'benchmarks'];
        this.suitesByRepository = repositories
          .flatMap(repositoryName => kinds.map(kind => ({
            repositoryName,
            kind,
            label: `${repositoryName} - ${kind}`,
            suites: this.suites.filter(suite => suite.RepositoryName === repositoryName && suite.Kind === kind).sort((a, b) => a.Name.localeCompare(b.Name))
          })))
          .filter(group => group.suites.length > 0);
        this.refreshPlan();
      },
      error: error => {
        console.error('Error fetching suites:', error);
        this.suitesLoaded = true;
      }
    }));

    this.subscriptions.add(this.gridsApi.getAllGridsData().subscribe({
      next: grids => {
        this.grids = [...grids].sort((a, b) => a.Name.localeCompare(b.Name));
        this.gridsLoaded = true;
      },
      error: error => {
        console.error('Error fetching grids:', error);
        this.gridsLoaded = true;
      }
    }));

    const idParameter = this.route.snapshot.paramMap.get('groupId');
    const copyParameter = this.route.snapshot.queryParamMap.get('copy');

    if (idParameter) {
      this.groupId = Number(idParameter);
      this.loadGroup(this.groupId, false);
    } else if (copyParameter) {
      this.loadGroup(Number(copyParameter), true);
    }
  }

  ngOnDestroy(): void {
    this.subscriptions.unsubscribe();
  }

  get isNew(): boolean {
    return this.groupId === null;
  }

  get title(): string {
    return this.isNew ? 'New group' : (this.originalName || 'Group');
  }

  private loadGroup(groupId: number, asCopy: boolean): void {
    this.loading = true;
    this.loadError = null;

    this.subscriptions.add(this.groupsApi.getGroup(groupId).subscribe({
      next: (group: Group) => {
        this.loading = false;
        this.originalName = asCopy ? '' : group.Name;
        this.name = asCopy ? `Copy of ${group.Name}` : group.Name;
        this.description = group.Description || '';
        this.entries = group.Entries.map(entry => ({ suiteId: entry.SuiteId, gridName: entry.GridName }));
        this.goneSuites = new Map(group.Entries.filter(entry => !!entry.Problem).map(entry => [entry.SuiteId, entry.SuiteName ?? `Suite #${entry.SuiteId}`]));
        this.refreshPlan();
      },
      error: error => {
        console.error('Error fetching group:', error);
        this.loading = false;
        this.loadError = this.describeError(error, 'The group could not be read.');
      }
    }));
  }

  private describeError(error: any, fallback: string): string {
    const body = error?.error;
    if (body && typeof body === 'object') {
      return body.details || body.error || fallback;
    }
    return fallback;
  }

  // --- entries ----------------------------------------------------------------

  addEntry(): void {
    // The next suite of a group usually runs where the last one does.
    const last = this.entries[this.entries.length - 1];
    this.entries.push({ suiteId: null, gridName: last ? last.gridName : '' });
    this.refreshPlan();
  }

  removeEntry(index: number): void {
    this.entries.splice(index, 1);
    this.refreshPlan();
  }

  onEntryChange(): void {
    this.saveError = null;
    this.refreshPlan();
  }

  /** The name of a suite an entry points at that no longer exists; null for a suite that does. */
  goneSuiteName(row: EntryRow): string | null {
    return row.suiteId !== null && this.suitesLoaded && !this.suites.some(suite => suite.Id === row.suiteId)
      ? (this.goneSuites.get(row.suiteId) ?? `Suite #${row.suiteId}`)
      : null;
  }

  /** A grid an entry names that has no host registered right now: still what the group says. */
  gridIsUnknown(row: EntryRow): boolean {
    return !!row.gridName && this.gridsLoaded && !this.grids.some(grid => grid.Name === row.gridName);
  }

  describeGrid(grid: GridDescription): string {
    const hosts = grid.Hosts?.length ?? 0;
    return `${grid.Name} (${hosts} ${hosts === 1 ? 'host' : 'hosts'})`;
  }

  private completeEntries(): GroupEntryDraft[] {
    return this.entries
      .filter(row => row.suiteId !== null && row.gridName.trim() !== '')
      .map(row => ({ SuiteId: row.suiteId as number, GridName: row.gridName.trim() }));
  }

  private refreshPlan(): void {
    this.planEntries = this.completeEntries();
  }

  get incompleteEntries(): number {
    return this.entries.length - this.completeEntries().length;
  }

  /** The same suite on the same grid twice would be the same run twice. */
  get hasDuplicateEntries(): boolean {
    const keys = this.completeEntries().map(entry => `${entry.SuiteId}|${entry.GridName.toLowerCase()}`);
    return new Set(keys).size !== keys.length;
  }

  get hasGoneSuites(): boolean {
    return this.entries.some(row => this.goneSuiteName(row) !== null);
  }

  // --- saving -----------------------------------------------------------------

  /** Why Save is not available, in the order somebody would fix it. */
  get saveHint(): string | null {
    if (this.name.trim() === '') {
      return 'Give the group a name.';
    }
    if (this.entries.length === 0) {
      return 'Add at least one suite with its grid.';
    }
    if (this.incompleteEntries > 0) {
      return this.incompleteEntries === 1 ? 'One line has no suite or no grid yet.' : `${this.incompleteEntries} lines have no suite or no grid yet.`;
    }
    if (this.hasGoneSuites) {
      return 'Take out the suite that no longer exists.';
    }
    if (this.hasDuplicateEntries) {
      return 'A suite is listed twice on the same grid.';
    }
    return null;
  }

  get canSave(): boolean {
    return !this.saving && this.saveHint === null;
  }

  save(): void {
    if (!this.canSave) {
      return;
    }

    this.saving = true;
    this.saveError = null;

    const draft = {
      Name: this.name.trim(),
      Description: this.description.trim() || null,
      Entries: this.completeEntries()
    };

    const request = this.groupId === null ? this.groupsApi.createGroup(draft) : this.groupsApi.updateGroup(this.groupId, draft);

    this.subscriptions.add(request.subscribe({
      next: () => {
        this.saving = false;
        this.router.navigate(['/groups']);
      },
      error: error => {
        console.error('Error saving group:', error);
        this.saving = false;
        this.saveError = this.describeError(error, 'The group could not be saved.');
      }
    }));
  }

  cancel(): void {
    this.router.navigate(['/groups']);
  }
}

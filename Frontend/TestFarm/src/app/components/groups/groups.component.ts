import { Component, OnDestroy, OnInit } from '@angular/core';
import { Subscription } from 'rxjs';
import { GroupsApiHttpClientService } from '../../services/groups-api-http-cient-service';
import { GroupEntry, GroupListEntry } from '../../models/group';

type SortColumn = 'name' | 'suites' | 'updated';

/** Entries shown per group in the list before the rest is folded into "+N". */
const ENTRIES_SHOWN = 4;

/**
 * The groups: what each runs - its suites, each with the grid that executes it - and how its last run
 * ended. A group is run from here; its runs are listed in Group Runs.
 */
@Component({
  selector: 'app-groups',
  templateUrl: './groups.component.html',
  styleUrls: ['./groups.component.css']
})
export class GroupsComponent implements OnInit, OnDestroy {
  groups: GroupListEntry[] = [];
  filteredGroups: GroupListEntry[] = [];

  loading = true;
  error: string | null = null;

  searchTerm = '';
  sortColumn: SortColumn = 'name';
  sortDirection: 'asc' | 'desc' = 'asc';

  // Delete confirmation
  groupToDelete: GroupListEntry | null = null;
  deleting = false;
  deleteError: string | null = null;

  readonly entriesShown = ENTRIES_SHOWN;

  private subscriptions = new Subscription();

  constructor(private groupsApi: GroupsApiHttpClientService) {}

  ngOnInit(): void {
    this.fetchGroups();
  }

  ngOnDestroy(): void {
    this.subscriptions.unsubscribe();
  }

  fetchGroups(): void {
    this.loading = true;
    this.error = null;

    this.subscriptions.add(this.groupsApi.getGroups().subscribe({
      next: groups => {
        this.groups = groups;
        this.loading = false;
        this.applyFilterAndSort();
      },
      error: error => {
        console.error('Error fetching groups:', error);
        this.error = this.describeError(error, 'The groups could not be read.');
        this.loading = false;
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

  // --- list -------------------------------------------------------------------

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

  ariaSort(column: SortColumn): 'ascending' | 'descending' | 'none' {
    if (this.sortColumn !== column) {
      return 'none';
    }
    return this.sortDirection === 'asc' ? 'ascending' : 'descending';
  }

  private applyFilterAndSort(): void {
    const term = this.searchTerm.trim().toLowerCase();
    const groups = this.groups.filter(group => !term || this.searchText(group).includes(term));

    const direction = this.sortDirection === 'asc' ? 1 : -1;
    groups.sort((a, b) => {
      const left = this.sortValue(a);
      const right = this.sortValue(b);
      if (left < right) return -direction;
      if (left > right) return direction;
      return a.Name.localeCompare(b.Name);
    });

    this.filteredGroups = groups;
  }

  private searchText(group: GroupListEntry): string {
    return [group.Name, group.Description, ...group.Entries.flatMap(entry => [entry.SuiteName, entry.RepositoryName, entry.GridName])]
      .filter(value => !!value)
      .join(' ')
      .toLowerCase();
  }

  private sortValue(group: GroupListEntry): string | number {
    switch (this.sortColumn) {
      case 'suites': return group.Entries.length;
      case 'updated': return group.UpdateTimestamp;
      default: return group.Name.toLowerCase();
    }
  }

  /** "smoke of payroll-engine, on grid-win" - the hover text of an entry. */
  describeEntry(entry: GroupEntry): string {
    if (entry.Problem) {
      return entry.Problem;
    }
    return `${entry.Kind === 'benchmarks' ? 'Benchmarks suite' : 'Tests suite'} ${entry.SuiteName} of ${entry.RepositoryName}, executed by grid ${entry.GridName}`;
  }

  /** Every entry of a group, one per line - the hover text behind "+N". */
  describeAllEntries(group: GroupListEntry): string {
    return group.Entries.map(entry => `${entry.SuiteName ?? 'Suite #' + entry.SuiteId} on ${entry.GridName}`).join('\n');
  }

  /** A group with an entry that can not be run can not be run as a whole. */
  hasProblem(group: GroupListEntry): boolean {
    return group.Entries.some(entry => !!entry.Problem);
  }

  trackById(_index: number, group: GroupListEntry): number {
    return group.Id;
  }

  // --- delete -----------------------------------------------------------------

  askDelete(group: GroupListEntry): void {
    this.groupToDelete = group;
    this.deleteError = null;
  }

  cancelDelete(): void {
    if (this.deleting) {
      return;
    }
    this.groupToDelete = null;
  }

  confirmDelete(): void {
    const group = this.groupToDelete;
    if (!group || this.deleting) {
      return;
    }

    this.deleting = true;
    this.deleteError = null;

    this.subscriptions.add(this.groupsApi.deleteGroup(group.Id).subscribe({
      next: () => {
        this.deleting = false;
        this.groupToDelete = null;
        this.groups = this.groups.filter(other => other.Id !== group.Id);
        this.applyFilterAndSort();
      },
      error: error => {
        console.error('Error deleting group:', error);
        this.deleting = false;
        this.deleteError = this.describeError(error, 'The group could not be deleted.');
      }
    }));
  }
}

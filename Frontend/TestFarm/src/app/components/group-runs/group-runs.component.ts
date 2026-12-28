import { Component, HostListener, OnDestroy, OnInit } from '@angular/core';
import { Subscription } from 'rxjs';
import { GroupsApiHttpClientService } from '../../services/groups-api-http-cient-service';
import { GroupMemberKind, GroupRunListEntry, GroupRunMemberSummary, memberRunLink } from '../../models/group';

type SortColumn = 'id' | 'name' | 'group';

/**
 * The runs of groups, newest first: each with its one status, and - when its line is opened - the runs it
 * consists of, tests runs and benchmarks runs alike. Those runs are also listed where their kind is listed
 * (Tests Runs, Benchmarks Runs), marked with their group; this is the one list that has them together.
 *
 * Address: /group-runs.
 */
@Component({
  selector: 'app-group-runs',
  templateUrl: './group-runs.component.html',
  styleUrls: ['./group-runs.component.css']
})
export class GroupRunsComponent implements OnInit, OnDestroy {
  groupRuns: GroupRunListEntry[] = [];
  filteredGroupRuns: GroupRunListEntry[] = [];

  loading = true;
  error: string | null = null;

  searchTerm = '';
  /** Null: the order the backend sends - newest first. */
  sortColumn: SortColumn | null = null;
  sortDirection: 'asc' | 'desc' = 'asc';

  readonly timespanPresets: { key: string; label: string; hours: number }[] = [
    { key: '1d', label: 'Last 24 hours', hours: 24 },
    { key: '7d', label: 'Last 7 days', hours: 24 * 7 },
    { key: '30d', label: 'Last 30 days', hours: 24 * 30 },
    { key: 'all', label: 'All time', hours: -1 }
  ];
  selectedTimespan = '7d';

  readonly resultPresets: { key: string; label: string }[] = [
    { key: 'all', label: 'All' },
    { key: 'passed', label: 'Passed' },
    { key: 'failed', label: 'Failed' },
    { key: 'running', label: 'Running' },
    { key: 'queued', label: 'Queued' },
    { key: 'canceled', label: 'Canceled' }
  ];
  selectedResult = 'all';

  openFilter: 'timespan' | 'result' | null = null;

  readonly limit = 100;

  /** Lists hidden group runs beside the others. */
  showHidden = false;
  /** The group run that was hidden last, while it is gone from the list: what the "Show again" line is about. */
  lastHidden: { id: number; name: string } | null = null;

  /** Ids of the group runs whose runs are listed. */
  private openGroupRuns = new Set<number>();
  private subscription: Subscription | null = null;

  readonly memberRunLink = memberRunLink;

  constructor(private groupsApi: GroupsApiHttpClientService) {}

  ngOnInit(): void {
    this.fetchGroupRuns();
  }

  ngOnDestroy(): void {
    this.subscription?.unsubscribe();
  }

  // --- filters ----------------------------------------------------------------

  get timespanLabel(): string {
    return this.timespanPresets.find(preset => preset.key === this.selectedTimespan)?.label ?? '';
  }

  get resultLabel(): string {
    return this.resultPresets.find(preset => preset.key === this.selectedResult)?.label ?? '';
  }

  toggleFilter(name: 'timespan' | 'result'): void {
    this.openFilter = this.openFilter === name ? null : name;
  }

  selectTimespan(key: string): void {
    this.selectedTimespan = key;
    this.openFilter = null;
    this.fetchGroupRuns();
  }

  selectResult(key: string): void {
    this.selectedResult = key;
    this.openFilter = null;
    this.fetchGroupRuns();
  }

  @HostListener('document:click', ['$event'])
  onDocumentClick(event: MouseEvent): void {
    if (!(event.target as HTMLElement).closest('.tf-dropdown')) {
      this.openFilter = null;
    }
  }

  // --- list -------------------------------------------------------------------

  fetchGroupRuns(): void {
    this.subscription?.unsubscribe();
    this.loading = true;
    this.error = null;

    const hours = this.timespanPresets.find(preset => preset.key === this.selectedTimespan)?.hours ?? -1;

    this.subscription = this.groupsApi.getGroupRuns(hours, this.selectedResult, this.limit, null, this.showHidden).subscribe({
      next: groupRuns => {
        this.lastHidden = null;
        this.groupRuns = groupRuns;
        this.loading = false;
        this.applyFilterAndSort();
      },
      error: error => {
        console.error('Error fetching group runs:', error);
        this.loading = false;
        const body = error?.error;
        this.error = (body && typeof body === 'object' && (body.details || body.error)) || 'The group runs could not be read.';
      }
    });
  }

  onSearchChange(): void {
    this.applyFilterAndSort();
  }

  /**
   * A group run was hidden or shown from its row; its runs went with it. A group run that is hidden leaves a
   * list that does not show hidden ones.
   */
  onHiddenChange(groupRun: GroupRunListEntry, hidden: boolean): void {
    groupRun.Hidden = hidden;
    groupRun.Runs.forEach(member => member.Hidden = hidden);
    this.lastHidden = null;

    if (hidden && !this.showHidden) {
      this.groupRuns = this.groupRuns.filter(other => other !== groupRun);
      this.applyFilterAndSort();
      this.lastHidden = { id: groupRun.Id, name: groupRun.Name };
    }
  }

  /** "Show again" was used: the group run is back among the others. */
  onHidingUndone(): void {
    this.lastHidden = null;
    this.fetchGroupRuns();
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
    const groupRuns = this.groupRuns.filter(groupRun => !term || this.searchText(groupRun).includes(term));

    if (this.sortColumn) {
      const direction = this.sortDirection === 'asc' ? 1 : -1;
      groupRuns.sort((a, b) => {
        const left = this.sortValue(a);
        const right = this.sortValue(b);
        if (left < right) return -direction;
        if (left > right) return direction;
        return b.Id - a.Id;
      });
    }

    this.filteredGroupRuns = groupRuns;
  }

  /** A group run is found by its own name and group, and by what its runs are: suite, repository, grid. */
  private searchText(groupRun: GroupRunListEntry): string {
    return [
      String(groupRun.Id), groupRun.Name, groupRun.GroupName, groupRun.OverallStatus,
      ...groupRun.Runs.flatMap(run => [run.SuiteName, run.RepositoryName, run.GridName, run.Branch, run.Kind])
    ].filter(value => !!value).join(' ').toLowerCase();
  }

  private sortValue(groupRun: GroupRunListEntry): string | number {
    switch (this.sortColumn) {
      case 'name': return groupRun.Name.toLowerCase();
      case 'group': return groupRun.GroupName.toLowerCase();
      default: return groupRun.Id;
    }
  }

  trackById(_index: number, groupRun: GroupRunListEntry): number {
    return groupRun.Id;
  }

  trackByMember(_index: number, member: GroupRunMemberSummary): string {
    return `${member.Kind}-${member.Id}`;
  }

  // --- the runs of a group run ------------------------------------------------

  isOpen(groupRun: GroupRunListEntry): boolean {
    return this.openGroupRuns.has(groupRun.Id);
  }

  toggle(groupRun: GroupRunListEntry): void {
    if (!this.openGroupRuns.delete(groupRun.Id)) {
      this.openGroupRuns.add(groupRun.Id);
    }
  }

  /** How many of its runs are of a kind. */
  count(groupRun: GroupRunListEntry, kind: GroupMemberKind): number {
    return groupRun.Runs.filter(run => run.Kind === kind).length;
  }

  /** Runs that have reached their end, whatever it was. */
  finished(groupRun: GroupRunListEntry): number {
    return groupRun.Runs.filter(run => run.OverallStatus !== 'queued' && run.OverallStatus !== 'running').length;
  }

  isPending(groupRun: GroupRunListEntry): boolean {
    return groupRun.OverallStatus === 'queued' || groupRun.OverallStatus === 'running';
  }

  describeCount(groupRun: GroupRunListEntry, kind: GroupMemberKind): string {
    const count = this.count(groupRun, kind);
    return `${count} ${kind} ${count === 1 ? 'run' : 'runs'}`;
  }

  /** Hover text of a run's branch: the commit it is pinned to. */
  describeBranch(member: GroupRunMemberSummary): string {
    if (!member.Branch) {
      return 'Benchmarks run on the default branch of their repository';
    }
    return member.Revision ? `${member.Branch} @ ${member.Revision}` : member.Branch;
  }
}

import { Component, OnDestroy, OnInit } from '@angular/core';
import { ActivatedRoute } from '@angular/router';
import { Subscription, timer } from 'rxjs';
import { GroupsApiHttpClientService } from '../../services/groups-api-http-cient-service';
import { GroupRunDetails, GroupRunMember, memberRunLink } from '../../models/group';

/** How often the page asks again while the group run is under way. */
const REFRESH_INTERVAL_MS = 10000;

/**
 * One run of a group: its one status, and the runs of its suites with their numbers. Each of those runs is
 * an ordinary tests run or benchmarks run with its own page; this page is what holds them together - and
 * where the whole group run is cancelled.
 *
 * Address: /group-runs/<group run id>.
 */
@Component({
  selector: 'app-group-run',
  templateUrl: './group-run.component.html',
  styleUrls: ['./group-run.component.css']
})
export class GroupRunComponent implements OnInit, OnDestroy {
  groupRunId = 0;
  groupRun: GroupRunDetails | null = null;

  loading = true;
  error: string | null = null;

  // Cancel confirmation
  showCancelDialog = false;
  canceling = false;
  cancelError: string | null = null;

  readonly memberRunLink = memberRunLink;

  private routeSubscription: Subscription | null = null;
  private refreshSubscription: Subscription | null = null;
  private requestSubscription: Subscription | null = null;

  constructor(private route: ActivatedRoute, private groupsApi: GroupsApiHttpClientService) {}

  ngOnInit(): void {
    this.routeSubscription = this.route.paramMap.subscribe(params => {
      this.groupRunId = Number(params.get('groupRunId'));
      this.groupRun = null;
      this.loading = true;
      this.error = null;
      this.showCancelDialog = false;
      this.startRefreshing();
    });
  }

  ngOnDestroy(): void {
    this.routeSubscription?.unsubscribe();
    this.refreshSubscription?.unsubscribe();
    this.requestSubscription?.unsubscribe();
  }

  /** Reads the group run now and then again every few seconds, until it has finished. */
  private startRefreshing(): void {
    this.refreshSubscription?.unsubscribe();
    this.refreshSubscription = timer(0, REFRESH_INTERVAL_MS).subscribe(() => this.fetch());
  }

  private fetch(): void {
    this.requestSubscription?.unsubscribe();

    this.requestSubscription = this.groupsApi.getGroupRunDetails(this.groupRunId).subscribe({
      next: groupRun => {
        this.groupRun = groupRun;
        this.loading = false;
        this.error = null;

        if (!this.isPending) {
          this.refreshSubscription?.unsubscribe();
        }
      },
      error: error => {
        console.error('Error fetching group run:', error);
        this.loading = false;
        // A failed refresh of a page that already shows the group run is not worth replacing it.
        if (!this.groupRun) {
          const body = error?.error;
          this.error = (body && typeof body === 'object' && (body.details || body.error)) || 'The group run could not be read.';
          this.refreshSubscription?.unsubscribe();
        }
      }
    });
  }

  retry(): void {
    this.loading = true;
    this.error = null;
    this.startRefreshing();
  }

  get isPending(): boolean {
    return !!this.groupRun && (this.groupRun.OverallStatus === 'queued' || this.groupRun.OverallStatus === 'running');
  }

  // --- numbers ----------------------------------------------------------------

  private sum(pick: (run: GroupRunMember) => number): number {
    return (this.groupRun?.Runs ?? []).reduce((total, run) => total + pick(run), 0);
  }

  get totalTests(): number { return this.sum(run => run.TotalTests ?? 0); }
  get passedTests(): number { return this.sum(run => run.PassedTests ?? 0); }
  get failedTests(): number { return this.sum(run => run.FailedTests ?? 0); }
  get errorTests(): number { return this.sum(run => run.ErrorTests ?? 0); }

  get totalBenchmarks(): number { return this.sum(run => run.TotalBenchmarks ?? 0); }
  get completedBenchmarks(): number { return this.sum(run => run.CompletedBenchmarks ?? 0); }

  /** Tests and benchmarks that have not reached their end. */
  get pending(): number {
    return this.sum(run => (run.QueuedTests ?? 0) + (run.RunningTests ?? 0) + (run.QueuedBenchmarks ?? 0) + (run.RunningBenchmarks ?? 0));
  }

  get hasTestsRuns(): boolean {
    return (this.groupRun?.Runs ?? []).some(run => run.Kind !== 'benchmarks');
  }

  get hasBenchmarksRuns(): boolean {
    return (this.groupRun?.Runs ?? []).some(run => run.Kind === 'benchmarks');
  }

  /** Runs that have reached their end, whatever it was. */
  get finishedRuns(): number {
    return (this.groupRun?.Runs ?? []).filter(run => run.OverallStatus !== 'queued' && run.OverallStatus !== 'running').length;
  }

  // The bar of a run: tests that passed of its tests, or - benchmarks have no verdict - benchmarks that
  // completed of its benchmarks.

  total(run: GroupRunMember): number {
    return (run.Kind === 'benchmarks' ? run.TotalBenchmarks : run.TotalTests) ?? 0;
  }

  done(run: GroupRunMember): number {
    return (run.Kind === 'benchmarks' ? run.CompletedBenchmarks : run.PassedTests) ?? 0;
  }

  /** Share of the bar that is filled; null when the run has nothing in it. */
  share(run: GroupRunMember): number | null {
    return this.total(run) > 0 ? Math.round((this.done(run) / this.total(run)) * 100) : null;
  }

  describeShare(run: GroupRunMember): string {
    return run.Kind === 'benchmarks'
      ? `${this.done(run)} of ${this.total(run)} benchmarks completed`
      : `${this.done(run)} of ${this.total(run)} tests passed`;
  }

  /** Hover text of a run's branch: the commit it is pinned to. */
  describeBranch(run: GroupRunMember): string {
    if (!run.Branch) {
      return 'Benchmarks run on the default branch of their repository';
    }
    return run.Revision ? `${run.Branch} @ ${run.Revision}` : run.Branch;
  }

  get artifactNames(): string {
    return (this.groupRun?.Artifacts ?? []).map(artifact => artifact.BuildName).join(', ');
  }

  /** Tests runs and benchmarks runs are numbered separately: an id alone does not tell two runs apart. */
  trackByRun(_index: number, run: GroupRunMember): string {
    return `${run.Kind}-${run.Id}`;
  }

  // --- cancel -----------------------------------------------------------------

  askCancel(): void {
    this.cancelError = null;
    this.showCancelDialog = true;
  }

  closeCancelDialog(): void {
    if (!this.canceling) {
      this.showCancelDialog = false;
    }
  }

  confirmCancel(): void {
    if (this.canceling) {
      return;
    }

    this.canceling = true;
    this.cancelError = null;

    this.groupsApi.cancelGroupRun(this.groupRunId).subscribe({
      next: () => {
        this.canceling = false;
        this.showCancelDialog = false;
        this.fetch();
      },
      error: error => {
        console.error('Error canceling group run:', error);
        this.canceling = false;
        const body = error?.error;
        this.cancelError = (body && typeof body === 'object' && (body.details || body.error)) || 'The group run could not be canceled.';
      }
    });
  }
}

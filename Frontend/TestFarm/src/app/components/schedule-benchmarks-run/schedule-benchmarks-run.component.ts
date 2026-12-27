import { Component, OnDestroy, OnInit } from '@angular/core';
import { ActivatedRoute, Router } from '@angular/router';
import { Observable, Subject, Subscription, of } from 'rxjs';
import { catchError, switchMap, tap } from 'rxjs/operators';
import { BenchmarksApiHttpClientService } from '../../services/benchmarks-api-http-cient-service';
import { GridsApiHttpClientService } from '../../services/grids-api-http-cient-service';
import { RepositoriesApiHttpClientService } from '../../services/repositories-api-http-cient-service';
import { SuitesApiHttpClientService } from '../../services/suites-api-http-cient-service';
import { GridDescription } from '../../models/grid-description';
import { RepositoryDescription } from '../../models/repository-description';
import { ScheduleBenchmarksRunRequest, ScheduleBenchmarksRunResponse } from '../../models/schedule-run';
import { SuiteListEntry, SuitePreviewResponse } from '../../models/suite';

/** A list of benchmarks that could not be read, with the reason. */
interface ContentFailure {
  failed: string;
}

/**
 * Schedules a benchmarks run: a benchmarks suite of a repository, on a grid, with the builds to install, under
 * a name. Beside the form are the benchmarks the suite selects.
 *
 * Simpler than a tests run on purpose: benchmarks have no branch of their own (a run uses the default branch
 * of the repository) and are not picked one by one.
 *
 * Address: /benchmarks-runs/new. ?repository=<name>&suite=<suite id>&grid=<name> preset the form.
 */
@Component({
  selector: 'app-schedule-benchmarks-run',
  templateUrl: './schedule-benchmarks-run.component.html',
  styleUrls: ['./schedule-benchmarks-run.component.css']
})
export class ScheduleBenchmarksRunComponent implements OnInit, OnDestroy {
  repositories: RepositoryDescription[] = [];
  repositoryName = '';

  /** Benchmarks suites of the repository that are defined in the web. */
  suites: SuiteListEntry[] = [];
  suitesLoaded = false;
  suiteId: number | null = null;

  grids: GridDescription[] = [];
  gridsLoaded = false;
  gridName = '';

  artifactIds: number[] = [];
  artifactsIncomplete = false;

  name = '';
  /** True once the name was typed by hand; until then it follows the suite. */
  nameEdited = false;

  teamsNotificationUrl = '';

  // What will run
  contentLoading = false;
  contentError: string | null = null;
  preview: SuitePreviewResponse | null = null;

  submitting = false;
  submitError: string | null = null;
  /** The run that was just scheduled, kept on the page only when some of its benchmarks could not be queued. */
  scheduled: ScheduleBenchmarksRunResponse | null = null;

  private presetSuiteId: number | null = null;

  private contentRequests = new Subject<SuiteListEntry | null>();
  private subscriptions = new Subscription();
  private repositorySubscriptions = new Subscription();

  constructor(
    private route: ActivatedRoute,
    private router: Router,
    private repositoriesApi: RepositoriesApiHttpClientService,
    private suitesApi: SuitesApiHttpClientService,
    private gridsApi: GridsApiHttpClientService,
    private benchmarksApi: BenchmarksApiHttpClientService
  ) {}

  ngOnInit(): void {
    // Only the answer to the latest question counts: switchMap drops the one the form has moved on from.
    this.subscriptions.add(this.contentRequests.pipe(
      tap(suite => {
        this.contentError = null;
        this.contentLoading = suite !== null;
        this.preview = null;
      }),
      switchMap((suite): Observable<SuitePreviewResponse | ContentFailure | null> => suite === null
        ? of(null)
        : this.suitesApi.previewSuite(suite.RepositoryName, null, suite.Rules, 'benchmarks').pipe(
            catchError(error => of({ failed: this.describeError(error, 'The benchmarks of the repository could not be read.') }))))
    ).subscribe(result => {
      this.contentLoading = false;
      if (result === null) {
        return;
      }
      if ('failed' in result) {
        this.contentError = result.failed;
      } else {
        this.preview = result;
      }
    }));

    const query = this.route.snapshot.queryParamMap;
    const presetSuite = Number(query.get('suite'));
    this.presetSuiteId = Number.isInteger(presetSuite) && presetSuite > 0 ? presetSuite : null;
    this.gridName = query.get('grid') || '';

    this.subscriptions.add(this.repositoriesApi.getAllRepositoriesData().subscribe({
      next: repositories => {
        this.repositories = repositories;
        if (!this.repositoryName && repositories.length === 1) {
          this.repositoryName = repositories[0].Name;
          this.loadRepository();
        }
      },
      error: error => console.error('Error fetching repositories:', error)
    }));

    this.subscriptions.add(this.gridsApi.getAllGridsData().subscribe({
      next: grids => {
        this.grids = [...grids].sort((a, b) => a.Name.localeCompare(b.Name));
        this.gridsLoaded = true;
        if (!this.gridName && this.grids.length === 1) {
          this.gridName = this.grids[0].Name;
        }
      },
      error: error => {
        console.error('Error fetching grids:', error);
        this.gridsLoaded = true;
      }
    }));

    const presetRepository = query.get('repository') || '';
    if (presetRepository) {
      this.repositoryName = presetRepository;
      this.loadRepository();
    }
  }

  ngOnDestroy(): void {
    this.subscriptions.unsubscribe();
    this.repositorySubscriptions.unsubscribe();
  }

  private describeError(error: any, fallback: string): string {
    const body = error?.error;
    if (body && typeof body === 'object') {
      return body.details || body.error || fallback;
    }
    return fallback;
  }

  // --- repository and suite ---------------------------------------------------

  onRepositoryChange(): void {
    this.presetSuiteId = null;
    this.loadRepository();
  }

  private loadRepository(): void {
    this.repositorySubscriptions.unsubscribe();
    this.repositorySubscriptions = new Subscription();

    this.suites = [];
    this.suitesLoaded = false;
    this.suiteId = null;
    this.submitError = null;
    this.contentRequests.next(null);
    this.updateName();

    const repository = this.repositoryName;
    if (!repository) {
      return;
    }

    this.repositorySubscriptions.add(this.suitesApi.getSuites(repository, 'benchmarks').subscribe({
      next: suites => {
        this.suites = [...suites].sort((a, b) => a.Name.localeCompare(b.Name));
        this.suitesLoaded = true;

        const preset = this.presetSuiteId;
        this.presetSuiteId = null;
        if (preset !== null && this.suites.some(suite => suite.Id === preset)) {
          this.suiteId = preset;
        } else if (this.suites.length === 1) {
          this.suiteId = this.suites[0].Id;
        }
        this.onSuiteChange();
      },
      error: error => {
        console.error('Error fetching suites:', error);
        this.suitesLoaded = true;
      }
    }));
  }

  get selectedSuite(): SuiteListEntry | null {
    return this.suites.find(suite => suite.Id === this.suiteId) ?? null;
  }

  onSuiteChange(): void {
    this.submitError = null;
    this.contentRequests.next(this.selectedSuite);
    this.updateName();
  }

  retryContent(): void {
    this.contentRequests.next(this.selectedSuite);
  }

  // --- grid and name ----------------------------------------------------------

  describeGrid(grid: GridDescription): string {
    const hosts = grid.Hosts?.length ?? 0;
    return `${grid.Name} (${hosts} ${hosts === 1 ? 'host' : 'hosts'})`;
  }

  /** A grid named in the address that no host is registered in right now: still a valid choice. */
  get gridIsUnknown(): boolean {
    return !!this.gridName && this.gridsLoaded && !this.grids.some(grid => grid.Name === this.gridName);
  }

  onNameInput(): void {
    // An emptied field goes back to following the suite.
    this.nameEdited = this.name.trim() !== '';
  }

  private updateName(): void {
    if (!this.nameEdited) {
      this.name = this.selectedSuite ? `${this.selectedSuite.Name} benchmarks` : '';
    }
  }

  // --- scheduling -------------------------------------------------------------

  /** Why the run can not be scheduled yet, in the order somebody would fix it; null when it can. */
  get scheduleHint(): string | null {
    if (!this.repositoryName) {
      return 'Choose the repository of the benchmarks.';
    }
    if (!this.selectedSuite) {
      return this.suitesLoaded && this.suites.length === 0 ? 'This repository has no benchmarks suite defined in the web.' : 'Choose the suite to run.';
    }
    if (this.contentLoading) {
      return 'Reading the benchmarks of the repository…';
    }
    if (this.contentError) {
      return 'The benchmarks of the repository could not be read.';
    }
    if (!this.preview || this.preview.matched.length === 0) {
      return 'The suite selects no benchmark.';
    }
    if (!this.gridName) {
      return 'Choose the grid that executes the run.';
    }
    if (this.artifactsIncomplete) {
      return 'An artifact has no build chosen; choose one or remove the row.';
    }
    if (this.name.trim() === '') {
      return 'Give the run a name.';
    }
    return null;
  }

  get canSchedule(): boolean {
    return !this.submitting && !this.scheduled && this.scheduleHint === null;
  }

  schedule(): void {
    const suite = this.selectedSuite;
    if (!this.canSchedule || !suite) {
      return;
    }

    const request: ScheduleBenchmarksRunRequest = {
      RepositoryName: this.repositoryName,
      SuiteName: suite.Name,
      GridName: this.gridName,
      TestRunName: this.name.trim()
    };
    if (this.artifactIds.length > 0) {
      request.Artifacts = this.artifactIds;
    }
    if (this.teamsNotificationUrl.trim() !== '') {
      request.TeamsNotificationUrl = this.teamsNotificationUrl.trim();
    }

    this.submitting = true;
    this.submitError = null;

    this.subscriptions.add(this.benchmarksApi.scheduleBenchmarksRun(request).subscribe({
      next: run => {
        this.submitting = false;

        if (run.failedRegistrations && run.failedRegistrations.length > 0) {
          this.scheduled = run;
        } else {
          this.router.navigate(['/benchmarks-run-results', run.Id]);
        }
      },
      error: error => {
        console.error('Error scheduling benchmarks run:', error);
        this.submitting = false;
        this.submitError = this.describeError(error, 'The run could not be scheduled.');
      }
    }));
  }

  cancel(): void {
    this.router.navigate(['/benchmarks-runs']);
  }
}

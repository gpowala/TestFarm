import { Component, OnDestroy, OnInit } from '@angular/core';
import { ActivatedRoute, Router } from '@angular/router';
import { Observable, Subject, Subscription, of } from 'rxjs';
import { catchError, map, switchMap, tap } from 'rxjs/operators';
import { GridsApiHttpClientService } from '../../services/grids-api-http-cient-service';
import { RepositoriesApiHttpClientService } from '../../services/repositories-api-http-cient-service';
import { SuitesApiHttpClientService } from '../../services/suites-api-http-cient-service';
import { TestsApiHttpClientService } from '../../services/tests-api-http-cient-service';
import { GridDescription } from '../../models/grid-description';
import { RepositoryDescription } from '../../models/repository-description';
import { RepositoryBranch, RepositoryTest, RepositoryTestsResponse } from '../../models/repository-tests';
import { ScheduleTestProblem, ScheduleTestsRunRequest, ScheduleTestsRunResponse } from '../../models/schedule-run';
import { SuiteListEntry, SuitePreviewResponse, isClientServer } from '../../models/suite';

/** What a run is made of: the tests a suite selects, or tests picked one by one (a TEMP run). */
type RunContent = 'suite' | 'tests';

/** What the right-hand side is asked to show; a change of any part asks again. */
interface ContentRequest {
  repositoryName: string;
  branch: string | null;
  /** The suite whose selection is wanted; null asks for every test of the branch, to pick from. */
  suite: SuiteListEntry | null;
}

type ContentResult =
  | { kind: 'suite'; preview: SuitePreviewResponse }
  | { kind: 'tests'; tests: RepositoryTestsResponse }
  | { kind: 'failed'; reason: string };

/** The backend's limit on the tests of one ad-hoc run (MAX_TESTS_IN_LIST). */
const MAX_PICKED_TESTS = 500;

/**
 * Schedules a tests run: which repository and branch, what to run (a suite, or tests picked from the
 * branch), on which grid, with which builds installed, and under which name. Beside the form are the tests
 * the run will consist of - a suite is never scheduled blind.
 *
 * Address: /runs/new. Query parameters preset the form, so other pages can link here:
 *   ?repository=<name>&branch=<name>&suite=<suite id>&grid=<name>
 * Tests picked elsewhere (the repository's tests view) arrive as navigation state: { tests: string[] }.
 */
@Component({
  selector: 'app-schedule-run',
  templateUrl: './schedule-run.component.html',
  styleUrls: ['./schedule-run.component.css']
})
export class ScheduleRunComponent implements OnInit, OnDestroy {
  readonly maxPickedTests = MAX_PICKED_TESTS;

  repositories: RepositoryDescription[] = [];
  repositoryName = '';

  branches: RepositoryBranch[] = [];
  defaultBranch: string | null = null;
  /** Branch to run on; null is the repository's default branch. */
  branch: string | null = null;

  content: RunContent = 'suite';

  /** Suites of the repository that are defined in the web. */
  suites: SuiteListEntry[] = [];
  suitesLoaded = false;
  suiteId: number | null = null;

  grids: GridDescription[] = [];
  gridsLoaded = false;
  gridName = '';

  artifactIds: number[] = [];
  artifactsIncomplete = false;

  /** For a client-server suite: the grid of the servers and the builds installed on its hosts. */
  serverGridName = '';
  serverArtifactIds: number[] = [];
  serverArtifactsIncomplete = false;

  name = '';
  /** True once the name was typed by hand; until then it follows what is being scheduled. */
  nameEdited = false;

  teamsNotificationUrl = '';

  // What will run
  contentLoading = false;
  contentError: string | null = null;
  suitePreview: SuitePreviewResponse | null = null;
  testsOnBranch: RepositoryTestsResponse | null = null;

  // Picking individual tests
  picked = new Set<string>();
  pickSearch = '';
  pickedOnly = false;
  shownTests: RepositoryTest[] = [];
  /** Tests that were picked - elsewhere, or on another branch - and can not run on this one. */
  leftOut: string[] = [];

  submitting = false;
  submitError: string | null = null;
  invalidTests: ScheduleTestProblem[] = [];
  /** The run that was just scheduled, kept on the page only when some of its tests need a word. */
  scheduled: ScheduleTestsRunResponse | null = null;

  /** Tests handed over by the page that linked here; applied to the first list of tests that arrives. */
  private presetTests: string[] | null = null;
  private presetSuiteId: number | null = null;

  private contentRequests = new Subject<ContentRequest | null>();
  private subscriptions = new Subscription();
  private repositorySubscriptions = new Subscription();

  constructor(
    private route: ActivatedRoute,
    private router: Router,
    private repositoriesApi: RepositoriesApiHttpClientService,
    private suitesApi: SuitesApiHttpClientService,
    private gridsApi: GridsApiHttpClientService,
    private testsApi: TestsApiHttpClientService
  ) {
    // Navigation state is only readable while the navigation that carries it is under way; after a
    // reload the browser still has it in history.state.
    const state = this.router.getCurrentNavigation()?.extras.state ?? history.state;
    if (state && Array.isArray(state['tests'])) {
      const tests = state['tests'].filter((path: unknown) => typeof path === 'string');
      this.presetTests = tests.length > 0 ? tests : null;
    }
  }

  ngOnInit(): void {
    // Only the answer to the latest question counts: switchMap drops the one the form has moved on from.
    this.subscriptions.add(this.contentRequests.pipe(
      tap(request => {
        this.contentError = null;
        this.contentLoading = request !== null;
        this.suitePreview = null;
        this.testsOnBranch = null;
      }),
      switchMap((request): Observable<ContentResult | null> => {
        if (request === null) {
          return of(null);
        }
        const answer: Observable<ContentResult> = request.suite
          ? this.suitesApi.previewSuite(request.repositoryName, request.branch, request.suite.Rules).pipe(
              map(preview => ({ kind: 'suite' as const, preview })))
          : this.repositoriesApi.getRepositoryTests(request.repositoryName, request.branch).pipe(
              map(tests => ({ kind: 'tests' as const, tests })));

        return answer.pipe(catchError(error => of({
          kind: 'failed' as const, reason: this.describeError(error, 'The tests of the branch could not be read.')
        })));
      })
    ).subscribe(result => {
      this.contentLoading = false;
      if (result === null) {
        return;
      }
      if (result.kind === 'failed') {
        this.contentError = result.reason;
      } else if (result.kind === 'suite') {
        this.suitePreview = result.preview;
      } else {
        this.testsOnBranch = { ...result.tests, tests: result.tests.tests.map(test => ({ ...test, tags: test.tags ?? [] })) };
        this.reconcilePicked();
      }
      this.updateName();
    }));

    const query = this.route.snapshot.queryParamMap;
    const presetRepository = query.get('repository') || '';
    const presetSuite = Number(query.get('suite'));
    this.presetSuiteId = Number.isInteger(presetSuite) && presetSuite > 0 ? presetSuite : null;
    this.branch = query.get('branch') || null;
    this.gridName = query.get('grid') || '';

    if (this.presetTests) {
      this.content = 'tests';
    }

    this.subscriptions.add(this.repositoriesApi.getAllRepositoriesData().subscribe({
      next: repositories => {
        this.repositories = repositories;
        // With one repository there is nothing to choose.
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

  // --- repository and branch --------------------------------------------------

  /** Another repository was chosen by hand: nothing of the previous one applies. */
  onRepositoryChange(): void {
    this.branch = null;
    this.presetSuiteId = null;
    this.presetTests = null;
    this.picked.clear();
    this.leftOut = [];
    this.loadRepository();
  }

  /** Everything that belongs to the repository: its branches and its suites. */
  private loadRepository(): void {
    this.repositorySubscriptions.unsubscribe();
    this.repositorySubscriptions = new Subscription();

    this.branches = [];
    this.defaultBranch = null;
    this.suites = [];
    this.suitesLoaded = false;
    this.suiteId = null;
    this.clearOutcome();

    const repository = this.repositoryName;
    if (!repository) {
      this.requestContent();
      return;
    }

    this.repositorySubscriptions.add(this.repositoriesApi.getRepositoryBranches(repository).subscribe({
      next: response => {
        this.branches = response.branches.filter(branch => branch.schedulable);
        this.defaultBranch = response.defaultBranch;
      },
      error: error => console.error('Error fetching repository branches:', error)
    }));

    this.repositorySubscriptions.add(this.suitesApi.getSuites(repository).subscribe({
      next: suites => {
        this.suites = suites.filter(suite => suite.Kind === 'tests').sort((a, b) => a.Name.localeCompare(b.Name));
        this.suitesLoaded = true;

        const preset = this.presetSuiteId;
        this.presetSuiteId = null;
        if (preset !== null && this.suites.some(suite => suite.Id === preset)) {
          this.suiteId = preset;
          this.content = 'suite';
        } else if (this.suites.length === 1) {
          this.suiteId = this.suites[0].Id;
        }

        if (this.content === 'suite') {
          this.requestContent();
        }
      },
      error: error => {
        console.error('Error fetching suites:', error);
        this.suitesLoaded = true;
      }
    }));

    // The tests can be asked for right away; a suite's selection waits for the suites to arrive.
    this.requestContent();
  }

  onBranchChange(): void {
    this.clearOutcome();
    this.requestContent();
  }

  hasBranch(name: string): boolean {
    return this.branches.some(branch => branch.name === name);
  }

  /** The branch the tests beside the form were read from - what the run is scheduled on. */
  get resolvedBranch(): string | null {
    return this.suitePreview?.branch ?? this.testsOnBranch?.branch ?? null;
  }

  get resolvedRevision(): string | null {
    return this.suitePreview?.revision ?? this.testsOnBranch?.revision ?? null;
  }

  // --- what to run ------------------------------------------------------------

  onContentChange(): void {
    this.clearOutcome();
    this.requestContent();
  }

  onSuiteChange(): void {
    this.clearOutcome();
    this.requestContent();
  }

  get selectedSuite(): SuiteListEntry | null {
    return this.suites.find(suite => suite.Id === this.suiteId) ?? null;
  }

  private requestContent(): void {
    if (!this.repositoryName) {
      this.contentRequests.next(null);
    } else if (this.content === 'tests') {
      this.contentRequests.next({ repositoryName: this.repositoryName, branch: this.branch, suite: null });
    } else {
      const suite = this.selectedSuite;
      this.contentRequests.next(suite ? { repositoryName: this.repositoryName, branch: this.branch, suite } : null);
    }
    this.updateName();
  }

  retryContent(): void {
    this.requestContent();
  }

  // --- picking tests ----------------------------------------------------------

  /** A test can run when its description could be read and has nothing wrong with it. */
  canRun(test: RepositoryTest): boolean {
    return !!test.name && test.problems.length === 0;
  }

  describeProblems(test: RepositoryTest): string {
    return test.problems.length > 0
      ? `This test can not be executed: ${test.problems.join('; ')}`
      : 'This test can not be executed: its test.testfarm could not be read';
  }

  /**
   * Brings what was picked in line with the tests of the branch that just arrived: tests handed over by
   * another page are picked, and whatever does not exist here, or can not run, is left out - and named.
   */
  private reconcilePicked(): void {
    const tests = this.testsOnBranch?.tests ?? [];
    const runnable = new Map(tests.filter(test => this.canRun(test)).map(test => [test.path.toLowerCase(), test.path]));

    const wanted = this.presetTests ?? Array.from(this.picked);
    this.presetTests = null;

    this.picked = new Set<string>();
    this.leftOut = [];
    for (const path of wanted) {
      const known = runnable.get(path.toLowerCase());
      if (known) {
        this.picked.add(known);
      } else {
        this.leftOut.push(path);
      }
    }

    this.applyPickFilter();
  }

  onPickSearchChange(): void {
    this.applyPickFilter();
  }

  togglePickedOnly(): void {
    this.pickedOnly = !this.pickedOnly;
    this.applyPickFilter();
  }

  private applyPickFilter(): void {
    const term = this.pickSearch.trim().toLowerCase();
    const tests = this.testsOnBranch?.tests ?? [];

    this.shownTests = tests.filter(test =>
      (!this.pickedOnly || this.picked.has(test.path)) &&
      (!term || [test.path, test.name, test.owner, ...test.tags].filter(value => !!value).join(' ').toLowerCase().includes(term)));
  }

  togglePicked(test: RepositoryTest): void {
    if (!this.canRun(test)) {
      return;
    }
    if (this.picked.has(test.path)) {
      this.picked.delete(test.path);
    } else {
      this.picked.add(test.path);
    }
    this.leftOut = [];
    this.clearOutcome();
    this.updateName();
  }

  private get shownRunnable(): RepositoryTest[] {
    return this.shownTests.filter(test => this.canRun(test));
  }

  get allShownPicked(): boolean {
    const runnable = this.shownRunnable;
    return runnable.length > 0 && runnable.every(test => this.picked.has(test.path));
  }

  toggleAllShown(event: Event): void {
    const checked = (event.target as HTMLInputElement).checked;
    for (const test of this.shownRunnable) {
      if (checked) {
        this.picked.add(test.path);
      } else {
        this.picked.delete(test.path);
      }
    }
    this.leftOut = [];
    this.clearOutcome();
    this.updateName();
  }

  clearPicked(): void {
    this.picked.clear();
    this.leftOut = [];
    this.pickedOnly = false;
    this.applyPickFilter();
    this.clearOutcome();
    this.updateName();
  }

  trackByPath(_index: number, test: RepositoryTest): string {
    return test.path;
  }

  // --- grid, artifacts, name --------------------------------------------------

  describeGrid(grid: GridDescription): string {
    const hosts = grid.Hosts?.length ?? 0;
    return `${grid.Name} (${hosts} ${hosts === 1 ? 'host' : 'hosts'})`;
  }

  /** A grid named in the address that no host is registered in right now: still a valid choice. */
  get gridIsUnknown(): boolean {
    return !!this.gridName && this.gridsLoaded && !this.grids.some(grid => grid.Name === this.gridName);
  }

  onArtifactsChange(artifactIds: number[]): void {
    this.artifactIds = artifactIds;
  }

  /** Whether what is about to be scheduled needs servers on a second grid: the chosen suite says so. */
  get clientServer(): boolean {
    return this.content === 'suite' && isClientServer(this.selectedSuite);
  }

  onNameInput(): void {
    // An emptied field goes back to following the form.
    this.nameEdited = this.name.trim() !== '';
  }

  /** The name a run of what is chosen right now would naturally have. */
  private get suggestedName(): string {
    const branch = this.resolvedBranch ?? this.branch;
    const where = branch ? ` on ${branch}` : '';

    if (this.content === 'suite') {
      const suite = this.selectedSuite;
      return suite ? `${suite.Name}${where}` : '';
    }

    if (this.picked.size === 0) {
      return '';
    }
    if (this.picked.size === 1) {
      const path = Array.from(this.picked)[0];
      const test = this.testsOnBranch?.tests.find(candidate => candidate.path === path);
      return `${test?.name || path}${where}`;
    }
    return `${this.picked.size} tests${where}`;
  }

  private updateName(): void {
    if (!this.nameEdited) {
      this.name = this.suggestedName;
    }
  }

  // --- scheduling -------------------------------------------------------------

  /** Why the run can not be scheduled yet, in the order somebody would fix it; null when it can. */
  get scheduleHint(): string | null {
    if (!this.repositoryName) {
      return 'Choose the repository of the tests.';
    }
    if (this.content === 'suite' && !this.selectedSuite) {
      return 'Choose the suite to run.';
    }
    if (this.contentLoading) {
      return 'Reading the tests of the branch…';
    }
    if (this.contentError) {
      return 'The tests of the branch could not be read.';
    }
    if (this.content === 'suite' && (!this.suitePreview || this.suitePreview.matched.length === 0)) {
      return 'The suite selects no test on this branch.';
    }
    if (this.content === 'tests' && this.picked.size === 0) {
      return 'Pick at least one test.';
    }
    if (this.content === 'tests' && this.picked.size > MAX_PICKED_TESTS) {
      return `A run can list at most ${MAX_PICKED_TESTS} tests; ${this.picked.size} are picked.`;
    }
    if (this.clientServer && !this.serverGridName) {
      return 'Choose the grid the servers are installed on.';
    }
    if (!this.gridName) {
      return this.clientServer ? 'Choose the grid of the clients, which execute the tests.' : 'Choose the grid that executes the run.';
    }
    if (this.clientServer && this.serverGridName === this.gridName) {
      return 'The servers and the clients need a grid each.';
    }
    if (this.artifactsIncomplete || (this.clientServer && this.serverArtifactsIncomplete)) {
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

  private clearOutcome(): void {
    this.submitError = null;
    this.invalidTests = [];
  }

  schedule(): void {
    if (!this.canSchedule) {
      return;
    }

    const request: ScheduleTestsRunRequest = {
      RepositoryName: this.repositoryName,
      GridName: this.gridName,
      TestRunName: this.name.trim()
    };

    // The branch the tests beside the form were read from, by name: "the default branch" is resolved by
    // the repository there, and the run must be of what was shown.
    const branch = this.resolvedBranch ?? this.branch;
    if (branch) {
      request.Branch = branch;
    }

    if (this.content === 'suite') {
      request.SuiteName = (this.selectedSuite as SuiteListEntry).Name;
    } else {
      request.Tests = Array.from(this.picked).sort();
    }

    if (this.artifactIds.length > 0) {
      request.Artifacts = this.artifactIds;
    }
    if (this.clientServer) {
      request.ServerGridName = this.serverGridName;
      if (this.serverArtifactIds.length > 0) {
        request.ServerArtifacts = this.serverArtifactIds;
      }
    }
    if (this.teamsNotificationUrl.trim() !== '') {
      request.TeamsNotificationUrl = this.teamsNotificationUrl.trim();
    }

    this.submitting = true;
    this.clearOutcome();

    this.subscriptions.add(this.testsApi.scheduleTestsRun(request).subscribe({
      next: run => {
        this.submitting = false;

        // Tests that could not become a job are the one thing the run page does not say by itself.
        if (run.failedRegistrations && run.failedRegistrations.length > 0) {
          this.scheduled = run;
        } else {
          this.router.navigate(['/tests-run-results', run.Id]);
        }
      },
      error: error => {
        console.error('Error scheduling tests run:', error);
        this.submitting = false;
        this.submitError = this.describeError(error, 'The run could not be scheduled.');
        this.invalidTests = Array.isArray(error?.error?.invalidTests) ? error.error.invalidTests : [];
      }
    }));
  }

  cancel(): void {
    this.router.navigate(['/runs']);
  }
}

import { Component, OnDestroy, OnInit } from '@angular/core';
import { ActivatedRoute, Router } from '@angular/router';
import { Observable, Subject, Subscription, of } from 'rxjs';
import { catchError, debounceTime, switchMap, tap } from 'rxjs/operators';
import { RepositoriesApiHttpClientService } from '../../services/repositories-api-http-cient-service';
import { SuitesApiHttpClientService } from '../../services/suites-api-http-cient-service';
import { TagsApiHttpClientService } from '../../services/tags-api-http-cient-service';
import { RepositoryDescription } from '../../models/repository-description';
import { RepositoryBranch } from '../../models/repository-tests';
import {
  SUITE_RULE_TYPES, Suite, SuiteKind, SuitePreviewResponse, SuiteRule, SuiteRuleType, SuiteTopology, describeSuiteRule, isIncludingRule,
  suiteItemsWord, suiteKindOf, suiteRuleTypesFor
} from '../../models/suite';

/** A rule while it is being edited: the value may still be empty. */
interface RuleRow {
  type: SuiteRuleType;
  value: string;
}

/** What the preview is asked for; a change of any part asks again. */
interface PreviewRequest {
  repositoryName: string;
  branch: string | null;
  rules: SuiteRule[];
  kind: SuiteKind;
}

/** A preview that could not be made, with the reason. */
interface PreviewFailure {
  failed: string;
}

/** Time the rules have to rest before the preview is asked for; typing a path should not ask per letter. */
const PREVIEW_DELAY_MS = 400;

/**
 * Defines a suite: its name, its repository and the rules that select its tests - with, beside them, the
 * tests those rules select on a branch right now, so the rules are never written blind.
 *
 * Serves three addresses: /suites/new (a new suite), /suites/new?copy=<id> (a new suite starting as a copy)
 * and /suites/<id> (an existing suite; its repository can no longer be changed).
 *
 * A new suite is a tests suite unless the address says ?kind=benchmarks; an existing one is what it is. A
 * benchmarks suite selects benchmarks instead of tests: by path only, and always on the default branch.
 */
@Component({
  selector: 'app-suite-editor',
  templateUrl: './suite-editor.component.html',
  styleUrls: ['./suite-editor.component.css']
})
export class SuiteEditorComponent implements OnInit, OnDestroy {
  /** What the suite selects: tests or benchmarks. Set once - by the address for a new suite, by the suite itself otherwise. */
  kind: SuiteKind = 'tests';
  /** The kinds of rule a suite of this kind can have. */
  ruleTypes = SUITE_RULE_TYPES;

  /** Id of the suite being edited; null for a new one. */
  suiteId: number | null = null;
  /** Name the suite had when it was loaded - the title of the page while its name is being edited. */
  originalName = '';

  name = '';
  repositoryName = '';
  description = '';
  /** Whether hosts may execute several tests of the suite at the same time. Tests suites only. */
  parallel = false;
  /** Whether a run of the suite needs servers on a second grid (Topology 'client-server'). Tests suites only. */
  clientServer = false;
  rules: RuleRow[] = [{ type: 'ALL', value: '' }];

  repositories: RepositoryDescription[] = [];

  loading = false;
  loadError: string | null = null;

  saving = false;
  saveError: string | null = null;

  // Preview
  branches: RepositoryBranch[] = [];
  /** Branch the preview is for; null means the repository's default branch. */
  previewBranch: string | null = null;
  preview: SuitePreviewResponse | null = null;
  previewLoading = false;
  previewError: string | null = null;
  showExcluded = false;

  /** Suggestions for the value of a rule: folders of the repository, and tags used in it. */
  pathSuggestions: string[] = [];
  tagSuggestions: string[] = [];

  private previewRequests = new Subject<PreviewRequest | null>();
  private subscriptions = new Subscription();
  private repositorySubscriptions = new Subscription();

  constructor(
    private route: ActivatedRoute,
    private router: Router,
    private suitesApi: SuitesApiHttpClientService,
    private repositoriesApi: RepositoriesApiHttpClientService,
    private tagsApi: TagsApiHttpClientService
  ) {}

  ngOnInit(): void {
    // Only the answer to the latest question counts: switchMap drops the request the rules have moved on from.
    this.subscriptions.add(this.previewRequests.pipe(
      tap(request => {
        this.previewError = null;
        this.previewLoading = request !== null;
        if (request === null) {
          this.preview = null;
        }
      }),
      debounceTime(PREVIEW_DELAY_MS),
      switchMap((request): Observable<SuitePreviewResponse | PreviewFailure | null> => request === null
        ? of(null)
        : this.suitesApi.previewSuite(request.repositoryName, request.branch, request.rules, request.kind).pipe(
            catchError(error => of({ failed: this.describeError(error, `The ${suiteItemsWord(request.kind, 2)} the rules select could not be read.`) }))))
    ).subscribe(result => {
      this.previewLoading = false;
      if (result === null) {
        return;
      }
      if ('failed' in result) {
        this.previewError = result.failed;
        this.preview = null;
      } else {
        this.preview = result;
      }
    }));

    this.subscriptions.add(this.repositoriesApi.getAllRepositoriesData().subscribe({
      next: repositories => {
        this.repositories = repositories;
        // With one repository there is nothing to choose.
        if (this.suiteId === null && !this.repositoryName && repositories.length === 1) {
          this.repositoryName = repositories[0].Name;
          this.onRepositoryChange();
        }
      },
      error: error => console.error('Error fetching repositories:', error)
    }));

    const idParameter = this.route.snapshot.paramMap.get('suiteId');
    const copyParameter = this.route.snapshot.queryParamMap.get('copy');
    this.setKind(suiteKindOf(this.route.snapshot.queryParamMap.get('kind')));

    if (idParameter) {
      this.suiteId = Number(idParameter);
      this.loadSuite(this.suiteId, false);
    } else if (copyParameter) {
      this.loadSuite(Number(copyParameter), true);
    }
  }

  ngOnDestroy(): void {
    this.subscriptions.unsubscribe();
    this.repositorySubscriptions.unsubscribe();
  }

  get isNew(): boolean {
    return this.suiteId === null;
  }

  get title(): string {
    return this.isNew ? (this.isBenchmarks ? 'New benchmarks suite' : 'New suite') : (this.originalName || 'Suite');
  }

  private setKind(kind: SuiteKind): void {
    this.kind = kind;
    this.ruleTypes = suiteRuleTypesFor(kind);
  }

  get isBenchmarks(): boolean {
    return this.kind === 'benchmarks';
  }

  /** "test" / "tests" or "benchmark" / "benchmarks": what the suite selects. */
  itemsWord(count: number): string {
    return suiteItemsWord(this.kind, count);
  }

  /** Where the list of suites of this kind is. */
  get listQuery(): { kind?: string } {
    return this.isBenchmarks ? { kind: 'benchmarks' } : {};
  }

  // --- loading ----------------------------------------------------------------

  private loadSuite(suiteId: number, asCopy: boolean): void {
    this.loading = true;
    this.loadError = null;

    this.subscriptions.add(this.suitesApi.getSuite(suiteId).subscribe({
      next: (suite: Suite) => {
        this.loading = false;
        this.setKind(suiteKindOf(suite.Kind));
        this.originalName = asCopy ? '' : suite.Name;
        this.name = asCopy ? `Copy of ${suite.Name}` : suite.Name;
        this.repositoryName = suite.RepositoryName;
        this.description = suite.Description || '';
        this.parallel = !!suite.Parallel;
        this.clientServer = suite.Topology === 'client-server';
        this.rules = suite.Rules.map(rule => ({ type: rule.type, value: rule.value || '' }));
        this.onRepositoryChange();
      },
      error: error => {
        console.error('Error fetching suite:', error);
        this.loading = false;
        this.loadError = this.describeError(error, 'The suite could not be read.');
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

  // --- repository and branch --------------------------------------------------

  /** Everything beside the rules belongs to the repository: its branches, its folders, its tags. */
  onRepositoryChange(): void {
    this.repositorySubscriptions.unsubscribe();
    this.repositorySubscriptions = new Subscription();

    this.branches = [];
    this.previewBranch = null;
    this.pathSuggestions = [];
    this.tagSuggestions = [];

    if (!this.repositoryName) {
      this.requestPreview();
      return;
    }

    const repository = this.repositoryName;

    this.repositorySubscriptions.add(this.repositoriesApi.getRepositoryBranches(repository).subscribe({
      next: response => { this.branches = response.branches.filter(branch => branch.schedulable); },
      error: error => console.error('Error fetching repository branches:', error)
    }));

    // Benchmarks carry no tags, so their suites have nothing to suggest - and no rule to suggest it for.
    if (!this.isBenchmarks) {
      this.repositorySubscriptions.add(this.tagsApi.getRepositoryTags(repository).subscribe({
        next: response => { this.tagSuggestions = response.tags.map(entry => entry.tag); },
        error: error => console.error('Error fetching repository tags:', error)
      }));
    }

    this.fetchPathSuggestions();
    this.requestPreview();
  }

  onPreviewBranchChange(): void {
    this.fetchPathSuggestions();
    this.requestPreview();
  }

  /** Every folder that has a test in or below it on the previewed branch: what a PATH rule can name. */
  private fetchPathSuggestions(): void {
    const repository = this.repositoryName;
    if (!repository) {
      return;
    }

    const suggest = (paths: string[]) => {
      const folders = new Set<string>();
      for (const path of paths) {
        const segments = path.split('/');
        for (let length = 1; length <= segments.length; length++) {
          folders.add(segments.slice(0, length).join('/'));
        }
      }
      this.pathSuggestions = Array.from(folders).sort();
    };

    // Suggestions are a convenience; the preview reports what is wrong with the repository.
    if (this.isBenchmarks) {
      // Every benchmark of the repository is what the rule ALL selects.
      this.repositorySubscriptions.add(this.suitesApi.previewSuite(repository, null, [{ type: 'ALL', value: null }], 'benchmarks').subscribe({
        next: response => suggest(response.matched.map(benchmark => benchmark.path)),
        error: error => console.error('Error fetching repository benchmarks:', error)
      }));
    } else {
      this.repositorySubscriptions.add(this.repositoriesApi.getRepositoryTests(repository, this.previewBranch).subscribe({
        next: response => suggest(response.tests.map(test => test.path)),
        error: error => console.error('Error fetching repository tests:', error)
      }));
    }
  }

  // --- rules ------------------------------------------------------------------

  takes(type: SuiteRuleType): 'nothing' | 'path' | 'tag' {
    return this.ruleTypes.find(entry => entry.type === type)?.takes ?? 'nothing';
  }

  isExcluding(type: SuiteRuleType): boolean {
    return !isIncludingRule(type);
  }

  addRule(): void {
    // The first rule of a suite selects; after that the usual next step is to narrow it down.
    const hasInclude = this.rules.some(rule => isIncludingRule(rule.type));
    this.rules.push({ type: hasInclude ? 'PATH-' : 'PATH+', value: '' });
    this.requestPreview();
  }

  removeRule(index: number): void {
    this.rules.splice(index, 1);
    this.requestPreview();
  }

  onRuleTypeChange(rule: RuleRow): void {
    // A path is not a tag: the value of the other kind makes no sense in the new one.
    rule.value = '';
    this.requestPreview();
  }

  onRuleValueChange(): void {
    this.requestPreview();
  }

  /** The rules that are complete: a rule whose value is still being typed is not sent anywhere. */
  private completeRules(): SuiteRule[] {
    return this.rules
      .filter(rule => this.takes(rule.type) === 'nothing' || rule.value.trim() !== '')
      .map(rule => ({ type: rule.type, value: this.takes(rule.type) === 'nothing' ? null : rule.value.trim() }));
  }

  get incompleteRules(): number {
    return this.rules.length - this.completeRules().length;
  }

  get hasIncludingRule(): boolean {
    return this.completeRules().some(rule => isIncludingRule(rule.type));
  }

  describeRule(rule: SuiteRule): string {
    return describeSuiteRule(rule);
  }

  // --- preview ----------------------------------------------------------------

  private requestPreview(): void {
    const rules = this.completeRules();

    if (!this.repositoryName || !rules.some(rule => isIncludingRule(rule.type))) {
      this.previewRequests.next(null);
      return;
    }

    this.previewRequests.next({ repositoryName: this.repositoryName, branch: this.isBenchmarks ? null : this.previewBranch, rules, kind: this.kind });
  }

  retryPreview(): void {
    this.requestPreview();
  }

  // --- saving -----------------------------------------------------------------

  get canSave(): boolean {
    return !this.saving && this.name.trim() !== '' && !!this.repositoryName && this.hasIncludingRule && this.incompleteRules === 0;
  }

  /** Why Save is not available, in the order somebody would fix it. */
  get saveHint(): string | null {
    if (this.name.trim() === '') {
      return 'Give the suite a name.';
    }
    if (!this.repositoryName) {
      return `Choose the repository whose ${this.itemsWord(2)} the suite selects.`;
    }
    if (this.incompleteRules > 0) {
      return this.incompleteRules === 1 ? 'One rule has no value yet.' : `${this.incompleteRules} rules have no value yet.`;
    }
    if (!this.hasIncludingRule) {
      return this.isBenchmarks ? 'Add a rule that includes benchmarks (ALL or PATH+).' : 'Add a rule that includes tests (ALL, PATH+ or TAG+).';
    }
    return null;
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
      Rules: this.completeRules(),
      Parallel: this.isBenchmarks ? false : this.parallel,
      Topology: (!this.isBenchmarks && this.clientServer ? 'client-server' : 'single') as SuiteTopology
    };

    const request = this.suiteId === null
      ? this.suitesApi.createSuite({ ...draft, RepositoryName: this.repositoryName, Kind: this.kind })
      : this.suitesApi.updateSuite(this.suiteId, draft);

    this.subscriptions.add(request.subscribe({
      next: () => {
        this.saving = false;
        this.router.navigate(['/suites'], { queryParams: this.listQuery });
      },
      error: error => {
        console.error('Error saving suite:', error);
        this.saving = false;
        this.saveError = this.describeError(error, 'The suite could not be saved.');
      }
    }));
  }

  cancel(): void {
    this.router.navigate(['/suites'], { queryParams: this.listQuery });
  }
}

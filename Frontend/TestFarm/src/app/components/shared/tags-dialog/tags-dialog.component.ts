import { Component, EventEmitter, Input, OnDestroy, OnInit, Output } from '@angular/core';
import { Subscription } from 'rxjs';
import { TagsApiHttpClientService } from '../../../services/tags-api-http-cient-service';
import { ChangeTagsResponse, MAX_TAG_LENGTH, RESERVED_TAGS, TAG_PATTERN } from '../../../models/test-tags';

/** A test whose tags the dialog edits. */
export interface TagsDialogTest {
  /** Set when TestFarm knows the test; otherwise it is registered from its path on `branch`. */
  testId: number | null;
  path: string;
  name: string;
  tags: string[];
}

interface CurrentTag {
  tag: string;
  /** Number of the selected tests that carry it. */
  count: number;
  /** Marked to be taken off every selected test. */
  removed: boolean;
}

/**
 * Edits the tags of one test or of a selection of tests of one repository.
 *
 * Shows the tags the selection carries (with "3 of 5" when only some tests have one) and lets the user take
 * tags off all of them and add tags to all of them. The dialog makes the change itself and reports the
 * outcome through `changed`; the page that opened it only has to show the new tags.
 */
@Component({
  selector: 'app-tags-dialog',
  templateUrl: './tags-dialog.component.html',
  styleUrls: ['./tags-dialog.component.css']
})
export class TagsDialogComponent implements OnInit, OnDestroy {
  @Input() repositoryName = '';
  @Input() tests: TagsDialogTest[] = [];
  /** Branch on which tests without an id are looked up; null means the repository's default branch. */
  @Input() branch: string | null = null;
  /** Selected rows that were left out because they are child tests. */
  @Input() skippedChildTests = 0;

  @Output() closed = new EventEmitter<void>();
  @Output() changed = new EventEmitter<ChangeTagsResponse>();

  currentTags: CurrentTag[] = [];
  addedTags: string[] = [];
  /** Tags already used in the repository, offered while typing. */
  suggestions: string[] = [];

  newTag = '';
  inputError: string | null = null;

  saving = false;
  errorMessage: string | null = null;
  problems: { path?: string; error: string }[] = [];

  private suggestionsSubscription: Subscription | null = null;
  private saveSubscription: Subscription | null = null;

  constructor(private tagsApi: TagsApiHttpClientService) {}

  ngOnInit(): void {
    const counts = new Map<string, number>();
    for (const test of this.tests) {
      for (const tag of test.tags) {
        counts.set(tag, (counts.get(tag) || 0) + 1);
      }
    }
    this.currentTags = Array.from(counts.entries())
      .map(([tag, count]) => ({ tag, count, removed: false }))
      .sort((a, b) => a.tag.localeCompare(b.tag));

    this.suggestionsSubscription = this.tagsApi.getRepositoryTags(this.repositoryName).subscribe({
      next: response => { this.suggestions = response.tags.map(entry => entry.tag); },
      // Suggestions are a convenience; tagging works without them.
      error: error => console.error('Error fetching repository tags:', error)
    });
  }

  ngOnDestroy(): void {
    this.suggestionsSubscription?.unsubscribe();
    this.saveSubscription?.unsubscribe();
  }

  get title(): string {
    return this.tests.length === 1 ? `Tags of ${this.tests[0].name}` : `Tags of ${this.tests.length} tests`;
  }

  /** Suggestions that would change something: not already on every selected test, not already added. */
  get openSuggestions(): string[] {
    const onAll = new Set(this.currentTags.filter(entry => entry.count === this.tests.length && !entry.removed).map(entry => entry.tag));
    return this.suggestions.filter(tag => !onAll.has(tag) && !this.addedTags.includes(tag));
  }

  get hasChanges(): boolean {
    return this.addedTags.length > 0 || this.currentTags.some(entry => entry.removed);
  }

  toggleRemoved(entry: CurrentTag): void {
    if (this.saving) {
      return;
    }
    entry.removed = !entry.removed;
  }

  addTag(): void {
    // Several at once is natural to type: "smoke, nightly".
    const typed = this.newTag.split(/[\s,;]+/).map(tag => tag.trim().toLowerCase()).filter(tag => tag !== '');
    if (typed.length === 0) {
      return;
    }

    for (const tag of typed) {
      const problem = this.checkTag(tag);
      if (problem) {
        this.inputError = problem;
        return;
      }
    }

    for (const tag of typed) {
      const current = this.currentTags.find(entry => entry.tag === tag);
      if (current && current.removed) {
        // Typing a tag that was just marked for removal means "keep it after all".
        current.removed = false;
      }
      if (current && current.count === this.tests.length) {
        continue; // every selected test already has it
      }
      if (!this.addedTags.includes(tag)) {
        this.addedTags.push(tag);
      }
    }

    this.addedTags.sort();
    this.newTag = '';
    this.inputError = null;
  }

  private checkTag(tag: string): string | null {
    if (tag.length > MAX_TAG_LENGTH) {
      return `"${tag}" is longer than ${MAX_TAG_LENGTH} characters.`;
    }
    if (!TAG_PATTERN.test(tag)) {
      return `"${tag}" is not an accepted tag. Use letters, digits, ".", "_" and "-".`;
    }
    if (RESERVED_TAGS.includes(tag)) {
      return `"${tag}" is a keyword of suite rules and can not be a tag.`;
    }
    return null;
  }

  removeAdded(tag: string): void {
    this.addedTags = this.addedTags.filter(added => added !== tag);
  }

  onInputKeyDown(event: KeyboardEvent): void {
    if (event.key === 'Enter') {
      event.preventDefault();
      this.addTag();
    }
  }

  apply(): void {
    // Something still typed but not added is meant to be added.
    if (this.newTag.trim() !== '') {
      this.addTag();
      if (this.inputError) {
        return;
      }
    }
    if (!this.hasChanges || this.saving) {
      return;
    }

    this.saving = true;
    this.errorMessage = null;
    this.problems = [];

    const known = this.tests.filter(test => test.testId !== null);
    const unknown = this.tests.filter(test => test.testId === null);

    this.saveSubscription = this.tagsApi.changeTags({
      RepositoryName: this.repositoryName,
      TestIds: known.map(test => test.testId as number),
      Paths: unknown.map(test => test.path),
      Branch: unknown.length > 0 ? this.branch : undefined,
      Add: this.addedTags,
      Remove: this.currentTags.filter(entry => entry.removed).map(entry => entry.tag)
    }).subscribe({
      next: response => {
        this.saving = false;
        this.changed.emit(response);
        this.closed.emit();
      },
      error: error => {
        console.error('Error changing tags:', error);
        this.saving = false;
        const body = error?.error;
        this.errorMessage = (body && typeof body === 'object' && (body.error || body.details)) || 'The tags could not be changed.';
        this.problems = (body && Array.isArray(body.problems)) ? body.problems : [];
      }
    });
  }

  close(): void {
    if (this.saving) {
      return; // the request is on its way; the dialog closes when it answers
    }
    this.closed.emit();
  }
}

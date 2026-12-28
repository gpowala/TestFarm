import { Component, EventEmitter, Input, OnDestroy, Output } from '@angular/core';
import { Subscription } from 'rxjs';
import { HideableRunKind, RunsVisibilityApiHttpClientService } from '../../../services/runs-visibility-api-http-cient-service';

/**
 * Hides a run from the list of runs, or shows it again - a tests run, a benchmarks run or a group run.
 *
 * As a mark beside the run's name it is one of the small actions of a row (.inline-action): an eye with a
 * stroke through it hides the run; on a hidden run the mark is lit and one click shows the run again.
 *
 *   <app-run-hidden-toggle kind="tests" [runId]="run.Id" [(hidden)]="run.Hidden"></app-run-hidden-toggle>
 *
 * With `labelled` it is a button that says what it does, for where there is room for words: the line that
 * offers to take a hiding back.
 *
 * The component makes the call itself, like the priority mark. When the backend refuses, the reason is on
 * the mark.
 */
@Component({
  selector: 'app-run-hidden-toggle',
  template: `
    <button *ngIf="!labelled; else words" type="button" class="inline-action" [class.on]="hidden" [class.failed]="error"
            [disabled]="saving" [attr.aria-pressed]="hidden" [attr.title]="error || hint" [attr.aria-label]="hint"
            (click)="toggle($event)">
      <app-icon [name]="hidden ? 'eye' : 'eye-off'"></app-icon>
    </button>
    <ng-template #words>
      <button type="button" class="btn btn-secondary" [disabled]="saving" [attr.title]="error || null" (click)="toggle($event)">
        <app-icon class="icon-btn" [name]="hidden ? 'eye' : 'eye-off'"></app-icon>
        {{ saving ? 'Saving…' : (hidden ? showLabel : hideLabel) }}
      </button>
    </ng-template>
  `,
  styles: [`
    :host {
      display: inline-flex;
      flex-shrink: 0;
      vertical-align: middle;
    }

    .inline-action:disabled {
      cursor: progress;
    }

    /* The change was refused; the reason is on hover */
    .inline-action.failed {
      color: var(--tf-fail);
      opacity: 1;
    }
  `]
})
export class RunHiddenToggleComponent implements OnDestroy {
  /** Which kind of run `runId` names. */
  @Input() kind: HideableRunKind = 'tests';
  @Input() runId: number | string | null | undefined;
  @Input() hidden: boolean | null | undefined = false;
  /** A button with words instead of a mark. */
  @Input() labelled = false;
  @Input() showLabel = 'Show again';
  @Input() hideLabel = 'Hide';

  /** Whether the run is hidden, after a change the backend accepted. */
  @Output() hiddenChange = new EventEmitter<boolean>();

  saving = false;
  error = '';

  private subscription: Subscription | null = null;

  constructor(private visibilityApi: RunsVisibilityApiHttpClientService) {}

  ngOnDestroy(): void {
    this.subscription?.unsubscribe();
  }

  get hint(): string {
    const what = this.kind === 'group' ? 'group run and its runs' : 'run';
    return this.hidden
      ? `Hidden from the list. Click to show this ${what} again.`
      : `Hide this ${what} from the list. Nothing is deleted: it stays under "Show hidden".`;
  }

  toggle(event: Event): void {
    // The mark sits in rows that react to clicks themselves.
    event.stopPropagation();

    if (this.saving || this.runId === null || this.runId === undefined) {
      return;
    }

    this.saving = true;
    this.error = '';

    this.subscription = this.visibilityApi.setHidden(this.kind, this.runId, !this.hidden).subscribe({
      next: response => {
        this.saving = false;
        this.hidden = response.Hidden;
        this.hiddenChange.emit(response.Hidden);
      },
      error: error => {
        this.saving = false;
        this.error = error?.error?.error || (error?.status === 401
          ? 'Log in to hide or show runs.'
          : 'The run could not be hidden.');
      }
    });
  }
}

import { Component, EventEmitter, Input, OnDestroy, Output } from '@angular/core';
import { Subscription } from 'rxjs';
import { RunPriority, isRunActive, runPriorityOf } from '../../../models/run-priority';
import { TestsApiHttpClientService } from '../../../services/tests-api-http-cient-service';
import { BenchmarksApiHttpClientService } from '../../../services/benchmarks-api-http-cient-service';

/**
 * The priority of a run, as a "!" beside the run's name: grey for a normal run, red for a high one.
 *
 * While the run has not ended the mark is a switch - one click makes the run high, another makes it
 * normal again - so the state and the way to change it are one small thing, and it sits wherever the
 * run is named: in the lists of runs and on the run's page.
 *
 *   <app-run-priority-toggle kind="tests" [runId]="run.Id" [status]="run.OverallStatus"
 *                            [(priority)]="run.Priority"></app-run-priority-toggle>
 *
 * A run that has ended can not be reprioritised: a high one keeps its red mark as a fact, a normal one
 * shows nothing.
 *
 * The component makes the call itself. When the backend refuses - usually because the run ended a moment
 * ago - it says why on the mark and tells the page through `refused`, so that the page can show the run
 * as it is now.
 */
@Component({
  selector: 'app-run-priority-toggle',
  template: `
    <button *ngIf="active; else ended" type="button" class="bang"
            [class.high]="high" [class.failed]="error"
            [attr.aria-pressed]="high" [disabled]="saving"
            [attr.title]="error || hint" [attr.aria-label]="hint"
            (click)="toggle($event)">!</button>
    <ng-template #ended>
      <span *ngIf="high" class="bang high fixed" role="img" title="This run had high priority" aria-label="High priority">!</span>
    </ng-template>
  `,
  styles: [`
    :host {
      display: inline-flex;
      flex-shrink: 0;
      vertical-align: middle;
    }

    :host(.is-empty) {
      display: none;
    }

    .bang {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      width: 20px;
      height: 20px;
      padding: 0;
      border: 1px solid transparent;
      border-radius: var(--tf-radius-sm);
      background: var(--tf-surface-3);
      color: var(--tf-text-3);
      font-family: var(--tf-font-sans);
      font-size: var(--tf-fs-sm);
      font-weight: 800;
      line-height: 1;
      cursor: pointer;
      transition: background 0.15s ease, color 0.15s ease, border-color 0.15s ease;
    }

    button.bang:hover:not(:disabled) {
      border-color: var(--tf-border-strong);
      color: var(--tf-text);
    }

    .bang:focus-visible {
      outline: none;
      box-shadow: 0 0 0 3px var(--tf-accent-ring);
    }

    /* High: the one place outside a status where red is used, because that is what was asked for -
       a solid square, so it can not be taken for the soft pill of a failed run. */
    .bang.high {
      background: var(--tf-fail-mark);
      color: var(--tf-accent-on);
    }

    button.bang.high:hover:not(:disabled) {
      border-color: transparent;
      color: var(--tf-accent-on);
      filter: brightness(0.92);
    }

    .bang.fixed {
      cursor: default;
    }

    /* A change is being saved */
    .bang:disabled {
      cursor: progress;
      opacity: 0.6;
    }

    /* The change was refused; the reason is on hover */
    .bang.failed {
      border-color: var(--tf-fail);
    }
  `],
  host: {
    '[class.is-empty]': '!active && !high'
  }
})
export class RunPriorityToggleComponent implements OnDestroy {
  /** Which kind of run `runId` names. */
  @Input() kind: 'tests' | 'benchmarks' = 'tests';
  @Input() runId: number | string | null | undefined;
  /** OverallStatus of the run: only a queued or running run can be reprioritised. */
  @Input() status: string | null | undefined;
  @Input() priority: RunPriority | string | null | undefined;

  /** The priority after a change the backend accepted. */
  @Output() priorityChange = new EventEmitter<RunPriority>();
  /** The backend refused the change; the text says why. */
  @Output() refused = new EventEmitter<string>();

  saving = false;
  error = '';

  private subscription: Subscription | null = null;

  constructor(
    private testsApi: TestsApiHttpClientService,
    private benchmarksApi: BenchmarksApiHttpClientService
  ) {}

  ngOnDestroy(): void {
    this.subscription?.unsubscribe();
  }

  get high(): boolean {
    return runPriorityOf(this.priority) === 'high';
  }

  get active(): boolean {
    return isRunActive(this.status);
  }

  get hint(): string {
    return this.high
      ? 'High priority: its waiting jobs go to the grid first. Click to make it a normal run.'
      : 'Normal priority. Click to make it a high priority run: its waiting jobs go to the grid first.';
  }

  toggle(event: Event): void {
    // The mark sits in rows that react to clicks themselves.
    event.stopPropagation();

    if (this.saving || this.runId === null || this.runId === undefined) {
      return;
    }

    const wanted: RunPriority = this.high ? 'normal' : 'high';
    const runId = String(this.runId);

    this.saving = true;
    this.error = '';

    const request = this.kind === 'benchmarks'
      ? this.benchmarksApi.setBenchmarksRunPriority(runId, wanted)
      : this.testsApi.setTestsRunPriority(runId, wanted);

    this.subscription = request.subscribe({
      next: response => {
        this.saving = false;
        this.priority = response.Priority;
        this.priorityChange.emit(response.Priority);
      },
      error: error => {
        this.saving = false;
        this.error = error?.error?.error || 'The priority could not be changed.';
        this.refused.emit(this.error);
      }
    });
  }
}

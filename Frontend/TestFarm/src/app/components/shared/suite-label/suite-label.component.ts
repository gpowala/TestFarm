import { ChangeDetectionStrategy, Component, Input } from '@angular/core';
import { TEMP_RUN_HINT, TEMP_RUN_LABEL, isTempRun } from '../../../models/tests-run-kind';

/**
 * The suite of a tests run - or the TEMP tag when the run is an ad-hoc list of tests and has none.
 *
 * Every place that shows a run's suite uses this, so a TEMP run looks the same in the runs list, on the
 * run's page and in a test's history.
 */
@Component({
  selector: 'app-suite-label',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <span *ngIf="temp; else named" class="tag-chip" [title]="tempHint">{{ label }}</span>
    <ng-template #named>{{ suiteName }}</ng-template>
  `,
  styles: [':host { display: inline; }']
})
export class SuiteLabelComponent {
  @Input() suiteName: string | null | undefined;
  @Input() kind: string | null | undefined;
  /** For a rerun: the run its tests were picked from. */
  @Input() sourceRunId: number | null | undefined;

  readonly label = TEMP_RUN_LABEL;

  get tempHint(): string {
    return this.sourceRunId ? `Rerun of tests from run #${this.sourceRunId}` : TEMP_RUN_HINT;
  }

  get temp(): boolean {
    return isTempRun(this.kind);
  }
}

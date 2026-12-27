import { ChangeDetectionStrategy, Component, Input } from '@angular/core';
import { GroupMemberKind } from '../../../models/group';

/**
 * Says whether something is about tests or about benchmarks, with the picture each has in the menu (Tests
 * Runs, Benchmarks Runs). Used wherever the two stand side by side: the lines of a group, the runs of a
 * group run.
 *
 *   <app-run-kind [kind]="member.Kind"></app-run-kind>            the picture, the word on hover
 *   <app-run-kind [kind]="member.Kind" [labelled]="true"></app-run-kind>   the picture and the word
 */
@Component({
  selector: 'app-run-kind',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <app-icon [name]="kind === 'benchmarks' ? 'user-tag' : 'stopwatch'"></app-icon>
    <span *ngIf="labelled">{{ word }}</span>
  `,
  styles: [`
    :host {
      display: inline-flex;
      align-items: center;
      gap: 0.35rem;
      color: var(--tf-text-3);
      font-size: var(--tf-fs-xs);
      white-space: nowrap;
      vertical-align: middle;
    }

    app-icon {
      flex-shrink: 0;
      width: 15px;
      height: 15px;
    }
  `],
  host: { '[attr.title]': 'labelled ? null : word', '[attr.aria-label]': 'labelled ? null : word', '[attr.role]': 'labelled ? null : "img"' }
})
export class RunKindComponent {
  @Input() kind: GroupMemberKind | string | null | undefined = 'tests';
  /** Writes the word beside the picture instead of leaving it to the hover text. */
  @Input() labelled = false;

  get word(): string {
    return this.kind === 'benchmarks' ? 'Benchmarks' : 'Tests';
  }
}

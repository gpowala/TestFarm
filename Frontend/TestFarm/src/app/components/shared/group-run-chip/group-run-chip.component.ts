import { ChangeDetectionStrategy, Component, Input } from '@angular/core';
import { GroupRunReference } from '../../../models/group';

/**
 * The mark of a run that is part of a group run, in the lists of tests runs and of benchmarks runs: the name
 * of the group, leading to the group run - the page that holds the run together with the runs of the group's
 * other suites.
 *
 *   <app-group-run-chip [groupRun]="run.GroupRun"></app-group-run-chip>
 */
@Component({
  selector: 'app-group-run-chip',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <a *ngIf="groupRun as run" class="group-run-chip" [routerLink]="['/group-runs', run.Id]" [title]="hint">
      <app-icon name="group-run"></app-icon>
      <span class="group-run-chip-name">{{ run.GroupName }}</span>
    </a>
  `,
  styles: [`
    :host {
      display: inline-flex;
      min-width: 0;
    }

    /* The accent, not the grey of a tag: it is a way to somewhere, and the one mark a list of runs has */
    .group-run-chip {
      display: inline-flex;
      align-items: center;
      gap: 0.3rem;
      height: 22px;
      max-width: 180px;
      padding: 0 0.5rem 0 0.4rem;
      border-radius: var(--tf-radius-sm);
      background: var(--tf-accent-soft);
      color: var(--tf-accent);
      font-size: var(--tf-fs-xs);
      font-weight: 600;
      text-decoration: none;
      white-space: nowrap;
      transition: background 0.15s ease;
    }

    .group-run-chip:hover {
      background: var(--tf-accent-soft-strong);
    }

    .group-run-chip-name {
      overflow: hidden;
      text-overflow: ellipsis;
    }

    app-icon {
      flex-shrink: 0;
      width: 13px;
      height: 13px;
    }
  `]
})
export class GroupRunChipComponent {
  @Input() groupRun: GroupRunReference | null | undefined;

  get hint(): string {
    const run = this.groupRun;
    return run ? `Part of group run "${run.Name}" of group ${run.GroupName} - ${run.OverallStatus}. Open the group run.` : '';
  }
}

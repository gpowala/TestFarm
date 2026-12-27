import { ChangeDetectionStrategy, Component, Input } from '@angular/core';
import { Artifact } from '../../../models/artifact';

/**
 * The builds a run installs, in the details of the run: each by its build name, leading to that artifact
 * on the page of its definition. Pointing at one shows what the build is - where it was built from and the
 * message of its commit - so the run says what change it tested without leaving the page. A build that
 * carries a note shows the note's mark beside it, and the note in its card.
 *
 *   <app-artifact-links [artifacts]="details.Artifacts"></app-artifact-links>
 */
@Component({
  selector: 'app-artifact-links',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <span class="artifact-entry" *ngFor="let artifact of artifacts || []; trackBy: trackById">
    <span class="artifact">
      <a class="row-link" [routerLink]="['/artifacts', artifact.ArtifactDefinitionId]" [queryParams]="{ artifact: artifact.Id }"
         [attr.aria-describedby]="'artifact-card-' + artifact.Id">{{ artifact.BuildName }}</a>
      <span class="artifact-card" role="tooltip" [id]="'artifact-card-' + artifact.Id">
        <span class="artifact-card-body">
          <span class="artifact-card-title">{{ artifact.BuildName }}</span>
          <span class="artifact-card-where">
            {{ artifact.Repository }}
            <span class="mono">{{ artifact.Branch }}<ng-container *ngIf="artifact.Revision"> &#64; {{ artifact.Revision | slice:0:8 }}</ng-container></span>
          </span>
          <span class="artifact-card-message" *ngIf="artifact.CommitMessage as message; else noMessage">{{ message }}</span>
          <ng-template #noMessage><span class="artifact-card-none">No commit message was registered with this build.</span></ng-template>
          <span class="artifact-card-note" *ngIf="artifact.Note as note">
            <span class="artifact-card-note-label">Note by {{ note.CreatedBy || 'somebody' }}</span>
            {{ note.Text }}
          </span>
          <span class="artifact-card-foot">Open the artifact</span>
        </span>
      </span>
    </span>
    <!-- Beside the build, not inside it: pointing at the mark shows the note, not the card of the build -->
    <app-note-mark subjectType="artifact" [subjectId]="artifact.Id" [subjectTitle]="artifact.BuildName"
                   [subjectDetail]="artifact.Repository + ' ' + artifact.Branch" [(note)]="artifact.Note"></app-note-mark>
    </span>
    <span class="none" *ngIf="!artifacts?.length">None</span>
  `,
  styles: [`
    :host {
      display: inline-flex;
      flex-wrap: wrap;
      justify-content: flex-end;
      gap: 0.15rem 0.6rem;
      min-width: 0;
    }

    .artifact-entry {
      display: inline-flex;
      align-items: center;
      gap: 0.15rem;
      min-width: 0;
    }

    .artifact {
      display: inline-flex;
      min-width: 0;
    }

    .none {
      color: var(--tf-text-3);
      font-weight: 400;
    }

    /* The card hangs under the row the builds are listed in (.test-item is its positioned ancestor), from
       the row's left edge: the details are the first island of a page, so there is room to the right and
       none to the left. It is wide enough for a commit message wrapped at 72 characters.
       It stays for a moment after the pointer leaves the link, so the pointer can travel into it - a
       commit message is something people select and copy. */
    .artifact-card {
      position: absolute;
      top: 100%;
      left: 0;
      z-index: 30;
      width: max-content;
      max-width: min(540px, 86vw);
      padding-top: 4px;
      opacity: 0;
      visibility: hidden;
      transition: opacity 0.12s ease 0.25s, visibility 0s linear 0.37s;
    }

    .artifact:hover .artifact-card,
    .artifact:focus-within .artifact-card {
      opacity: 1;
      visibility: visible;
      transition: opacity 0.12s ease 0.1s, visibility 0s linear 0.1s;
    }

    .artifact-card-body {
      display: flex;
      flex-direction: column;
      gap: 0.4rem;
      padding: 0.75rem 0.9rem;
      border: 1px solid var(--tf-border-strong);
      border-radius: var(--tf-radius-lg);
      background: var(--tf-surface-raised);
      box-shadow: var(--tf-shadow-2);
      color: var(--tf-text);
      font-size: var(--tf-fs-xs);
      font-weight: 400;
      text-align: left;
    }

    .artifact-card-title {
      font-size: var(--tf-fs-sm);
      font-weight: 600;
    }

    .artifact-card-where {
      display: flex;
      flex-wrap: wrap;
      gap: 0.1rem 0.6rem;
      color: var(--tf-text-2);
    }

    /* The message as it was written: its lines kept, long ones wrapped, a very long one scrolls */
    .artifact-card-message {
      max-height: 14rem;
      overflow-y: auto;
      padding-top: 0.45rem;
      border-top: 1px solid var(--tf-border);
      line-height: 1.5;
      white-space: pre-wrap;
      overflow-wrap: anywhere;
    }

    .artifact-card-none,
    .artifact-card-foot {
      color: var(--tf-text-3);
    }

    /* What people wrote on the build, under what the build is */
    .artifact-card-note {
      display: flex;
      flex-direction: column;
      gap: 0.15rem;
      padding-top: 0.45rem;
      border-top: 1px solid var(--tf-border);
      line-height: 1.5;
      white-space: pre-wrap;
      overflow-wrap: anywhere;
    }

    .artifact-card-note-label {
      color: var(--tf-text-3);
    }

    .artifact-card-none {
      padding-top: 0.45rem;
      border-top: 1px solid var(--tf-border);
    }
  `]
})
export class ArtifactLinksComponent {
  @Input() artifacts: Artifact[] | null | undefined;

  trackById(_index: number, artifact: Artifact): number {
    return artifact.Id;
  }
}

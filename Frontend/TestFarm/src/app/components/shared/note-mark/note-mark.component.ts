import { Component, ElementRef, EventEmitter, Input, OnDestroy, Output, TemplateRef, ViewChild } from '@angular/core';
import { Subscription } from 'rxjs';
import { Note, NOTE_WORDING, NoteSubjectType } from '../../../models/note';
import { NoteDialogService } from '../../../services/note-dialog.service';
import { PopoverService } from '../../../services/popover.service';

/**
 * The mark of a note, beside the name of what the note is on - an artifact, a test, a test result. On a
 * test the text is called its description and the mark has an icon of its own (see NOTE_WORDING); nothing
 * else differs.
 *
 *   <app-note-mark subjectType="test" [subjectId]="result.TestId" [subjectTitle]="result.TestName"
 *                  [subjectDetail]="result.TestPath" [(note)]="result.TestNote"></app-note-mark>
 *
 * With a note the mark is lit and shows the note when it is pointed at or focused; without one it is as
 * quiet as the other small actions of a row (.inline-action) and offers to add one. A click opens the
 * note dialog, where the note is edited and its history is read. What the dialog saves comes back through
 * `noteChange`, so the page that listed the note shows the new one without asking the backend again.
 */
@Component({
  selector: 'app-note-mark',
  template: `
    <button #mark type="button" class="inline-action" [class.on]="!!note"
            [attr.aria-label]="label" [attr.title]="note ? null : label"
            (click)="open($event)"
            (mouseenter)="showCard()" (mouseleave)="popover.hide()"
            (focus)="showCard()" (blur)="popover.hide()">
      <app-icon [name]="icon"></app-icon>
    </button>

    <ng-template #card>
      <div class="note-card" *ngIf="note as current">
        <div class="note-card-text">{{ current.Text }}</div>
        <div class="note-card-meta">
          {{ current.CreatedBy || 'Somebody' }}, {{ current.CreationTimestamp | date:'dd/MM/yyyy HH:mm' }}
        </div>
      </div>
    </ng-template>
  `,
  styles: [`
    :host {
      display: inline-flex;
      flex-shrink: 0;
      vertical-align: middle;
    }

    /* The card is drawn by the popover host, with these styles: they belong to this template */
    .note-card {
      display: flex;
      flex-direction: column;
      gap: 0.4rem;
      max-width: 380px;
    }

    .note-card-text {
      font-size: var(--tf-fs-sm);
      white-space: pre-wrap;
      overflow-wrap: anywhere;
    }

    .note-card-meta {
      color: var(--tf-text-3);
    }
  `]
})
export class NoteMarkComponent implements OnDestroy {
  @Input() subjectType: NoteSubjectType = 'test';
  @Input() subjectId: number | null | undefined;
  /** What the note is on, for the title of the dialog. */
  @Input() subjectTitle = '';
  /** Where that belongs (a path, a run), shown under the title. */
  @Input() subjectDetail: string | null | undefined;
  @Input() note: Note | null | undefined;

  /** The note after the dialog saved it; null when it was cleared. */
  @Output() noteChange = new EventEmitter<Note | null>();

  @ViewChild('mark') mark!: ElementRef<HTMLElement>;
  @ViewChild('card') card!: TemplateRef<unknown>;

  private subscription: Subscription | null = null;

  constructor(public popover: PopoverService, private dialog: NoteDialogService) {}

  ngOnDestroy(): void {
    this.subscription?.unsubscribe();
  }

  get icon(): string {
    return NOTE_WORDING[this.subjectType].icon;
  }

  get label(): string {
    const wording = NOTE_WORDING[this.subjectType];
    return this.note ? wording.markWith : wording.markWithout;
  }

  showCard(): void {
    if (this.note) {
      this.popover.show(this.mark.nativeElement, this.card);
    }
  }

  open(event: Event): void {
    // The mark sits in rows that react to clicks themselves.
    event.stopPropagation();
    this.popover.close();

    if (this.subjectId === null || this.subjectId === undefined) {
      return;
    }

    this.subscription?.unsubscribe();
    this.subscription = this.dialog
      .open({ type: this.subjectType, id: this.subjectId, title: this.subjectTitle, detail: this.subjectDetail }, this.note ?? null)
      .subscribe(note => {
        this.note = note;
        this.noteChange.emit(note);
      });
  }
}

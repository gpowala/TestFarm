import { Component, ElementRef, HostListener, OnDestroy, OnInit, ViewChild } from '@angular/core';
import { Subscription } from 'rxjs';
import { Note, NOTE_WORDING, NoteWording } from '../../../models/note';
import { NoteDialogRequest, NoteDialogService } from '../../../services/note-dialog.service';
import { NotesApiHttpClientService } from '../../../services/notes-api-http-cient-service';

/**
 * The note dialog: writes the note of an artifact or a test result, or the description of a test, and
 * shows every version the text had - who wrote it, when, and what it said. What it is called comes from
 * NOTE_WORDING; the dialog is the same for all three.
 *
 * It stands once at the root and opens when NoteDialogService is asked (a <app-note-mark> does that).
 * Saving adds a version; nothing is ever overwritten, so an older text can always be brought back: "Use
 * this text" puts it in the field, to be saved like any other edit. Clearing the note is a version too.
 */
@Component({
  selector: 'app-note-dialog',
  templateUrl: './note-dialog.component.html',
  styleUrls: ['./note-dialog.component.css']
})
export class NoteDialogComponent implements OnInit, OnDestroy {
  @ViewChild('textField') textField: ElementRef<HTMLTextAreaElement> | undefined;

  request: NoteDialogRequest | null = null;

  /** The text in the field. */
  text = '';
  /** The note as it is stored; what the field is compared with. */
  current: Note | null = null;
  history: Note[] = [];
  maxLength = 4000;

  loadingHistory = false;
  historyError = '';
  saving = false;
  error = '';

  private subscriptions = new Subscription();
  private historySubscription: Subscription | null = null;
  private saveSubscription: Subscription | null = null;

  constructor(private dialog: NoteDialogService, private notesApi: NotesApiHttpClientService) {}

  ngOnInit(): void {
    this.subscriptions.add(this.dialog.request$.subscribe(request => this.onRequest(request)));
  }

  ngOnDestroy(): void {
    this.subscriptions.unsubscribe();
    this.historySubscription?.unsubscribe();
    this.saveSubscription?.unsubscribe();
  }

  private onRequest(request: NoteDialogRequest | null): void {
    this.historySubscription?.unsubscribe();
    this.saveSubscription?.unsubscribe();

    this.request = request;
    this.saving = false;
    this.error = '';
    this.historyError = '';
    this.history = [];

    if (!request) {
      return;
    }

    // What the page listed is shown at once; the stored state follows with the history.
    this.current = request.note;
    this.text = request.note ? request.note.Text : '';
    this.loadingHistory = true;

    this.historySubscription = this.notesApi.getNoteHistory(request.subject.type, request.subject.id).subscribe({
      next: response => {
        this.loadingHistory = false;
        this.history = response.history;
        this.maxLength = response.maxLength || this.maxLength;

        // Somebody else may have written since the page was loaded: start from what is stored, unless
        // the user has already typed.
        const untouched = this.text === (this.current ? this.current.Text : '');
        this.current = response.note;
        if (untouched) {
          this.text = response.note ? response.note.Text : '';
        }
      },
      error: error => {
        console.error('Error fetching the history of a note:', error);
        this.loadingHistory = false;
        this.historyError = NOTE_WORDING[request.subject.type].historyError;
      }
    });

    setTimeout(() => this.textField?.nativeElement.focus(), 0);
  }

  /** The words for what is being written: a note, or the description of a test. */
  get wording(): NoteWording {
    return NOTE_WORDING[this.request ? this.request.subject.type : 'artifact'];
  }

  get storedText(): string {
    return this.current ? this.current.Text : '';
  }

  get changed(): boolean {
    return this.text.trim() !== this.storedText;
  }

  get tooLong(): boolean {
    return this.text.trim().length > this.maxLength;
  }

  /** Versions other than the one that is the note now. */
  get earlier(): Note[] {
    return this.current ? this.history.filter(version => version.Id !== this.current!.Id) : this.history;
  }

  useText(version: Note): void {
    if (this.saving) {
      return;
    }
    this.text = version.Text;
    this.textField?.nativeElement.focus();
  }

  save(): void {
    this.write(this.text.trim());
  }

  clear(): void {
    this.write('');
  }

  private write(text: string): void {
    if (!this.request || this.saving || text.length > this.maxLength) {
      return;
    }

    const request = this.request;
    this.saving = true;
    this.error = '';

    this.saveSubscription = this.notesApi.writeNote(request.subject.type, request.subject.id, text).subscribe({
      next: response => {
        this.saving = false;
        request.outcome.next(response.note);
        this.dialog.close();
      },
      error: error => {
        console.error('Error writing a note:', error);
        this.saving = false;
        const body = error?.error;
        this.error = (body && typeof body === 'object' && body.error) || NOTE_WORDING[request.subject.type].saveError;
      }
    });
  }

  close(): void {
    if (this.saving) {
      return; // the request is on its way; the dialog closes when it answers
    }
    this.dialog.close();
  }

  @HostListener('document:keydown.escape')
  onEscape(): void {
    if (this.request) {
      this.close();
    }
  }

  /** Ctrl+Enter saves, as in every place people write more than a line. */
  onKeyDown(event: KeyboardEvent): void {
    if (event.key === 'Enter' && (event.ctrlKey || event.metaKey) && this.changed && !this.tooLong) {
      event.preventDefault();
      this.save();
    }
  }
}

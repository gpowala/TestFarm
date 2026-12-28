import { Injectable } from '@angular/core';
import { BehaviorSubject, Observable, Subject } from 'rxjs';
import { Note, NoteSubject } from '../models/note';

/** A request to edit one note: what it is on, the note as the opener knows it, and where the outcome goes. */
export interface NoteDialogRequest {
  subject: NoteSubject;
  note: Note | null;
  /** Emits the note after each save (null when it was cleared); completes when the dialog closes. */
  outcome: Subject<Note | null>;
}

/**
 * Opens the note dialog. The dialog itself stands once at the root (<app-note-dialog>), so a mark in a
 * table row does not carry a dialog of its own, and a page that shows notes has nothing to wire up.
 */
@Injectable({
  providedIn: 'root'
})
export class NoteDialogService {
  private readonly requestSubject = new BehaviorSubject<NoteDialogRequest | null>(null);
  readonly request$ = this.requestSubject.asObservable();

  /** Opens the dialog for a subject. The observable emits the note whenever it is saved, then completes. */
  open(subject: NoteSubject, note: Note | null): Observable<Note | null> {
    this.close();

    const outcome = new Subject<Note | null>();
    this.requestSubject.next({ subject, note, outcome });
    return outcome.asObservable();
  }

  close(): void {
    const current = this.requestSubject.value;
    if (current) {
      this.requestSubject.next(null);
      current.outcome.complete();
    }
  }
}

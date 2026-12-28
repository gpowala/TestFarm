import { Injectable } from '@angular/core';
import { BehaviorSubject, Observable, Subject } from 'rxjs';
import { WorkItemLink } from '../models/work-item';

/** The test whose work items the dialog edits. */
export interface WorkItemsDialogTest {
  testId: number;
  name: string;
  /** Path of the test, shown under its name. */
  detail?: string | null;
}

export interface WorkItemsDialogRequest {
  test: WorkItemsDialogTest;
  links: WorkItemLink[];
  /** Emits the links of the test after each change; completes when the dialog closes. */
  outcome: Subject<WorkItemLink[]>;
}

/**
 * Opens the dialog in which the work items of a test are linked and unlinked. Like the note dialog it
 * stands once at the root (<app-work-items-dialog>), so the chips in a table row carry no dialog.
 */
@Injectable({
  providedIn: 'root'
})
export class WorkItemsDialogService {
  private readonly requestSubject = new BehaviorSubject<WorkItemsDialogRequest | null>(null);
  readonly request$ = this.requestSubject.asObservable();

  open(test: WorkItemsDialogTest, links: WorkItemLink[]): Observable<WorkItemLink[]> {
    this.close();

    const outcome = new Subject<WorkItemLink[]>();
    this.requestSubject.next({ test, links: [...links], outcome });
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

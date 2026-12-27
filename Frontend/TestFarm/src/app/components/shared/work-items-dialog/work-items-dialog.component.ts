import { Component, ElementRef, HostListener, OnDestroy, OnInit, ViewChild } from '@angular/core';
import { Subscription } from 'rxjs';
import { WorkItem, WorkItemLink, WorkItemTracker } from '../../../models/work-item';
import { WorkItemsApiHttpClientService } from '../../../services/work-items-api-http-cient-service';
import { WorkItemsDialogRequest, WorkItemsDialogService } from '../../../services/work-items-dialog.service';

/** A link in the dialog, with what its tracker says about it once that has been asked. */
interface LinkRow {
  link: WorkItemLink;
  item: WorkItem | null;
  loading: boolean;
  error: string;
  removing: boolean;
}

/**
 * The work items of one test: what it is linked to, with the way to each item's page, and the place to
 * link another one or take a link away.
 *
 * It stands once at the root and opens when WorkItemsDialogService is asked (<app-work-item-chips> does
 * that). Every change is made at once and told to whoever opened the dialog; there is nothing to save at
 * the end. An item is named the way people name it - an id, or the address of its page - and the backend
 * looks it up before linking, so a typo is caught here.
 */
@Component({
  selector: 'app-work-items-dialog',
  templateUrl: './work-items-dialog.component.html',
  styleUrls: ['./work-items-dialog.component.css']
})
export class WorkItemsDialogComponent implements OnInit, OnDestroy {
  @ViewChild('referenceField') referenceField: ElementRef<HTMLInputElement> | undefined;

  request: WorkItemsDialogRequest | null = null;
  rows: LinkRow[] = [];

  trackers: WorkItemTracker[] = [];
  trackerId = '';
  reference = '';

  adding = false;
  error = '';

  private subscriptions = new Subscription();
  private requests = new Subscription();

  constructor(private dialog: WorkItemsDialogService, private workItemsApi: WorkItemsApiHttpClientService) {}

  ngOnInit(): void {
    this.subscriptions.add(this.workItemsApi.trackers$.subscribe(trackers => {
      this.trackers = trackers;
      if (!trackers.some(tracker => tracker.id === this.trackerId)) {
        this.trackerId = trackers.length > 0 ? trackers[0].id : '';
      }
    }));
    this.subscriptions.add(this.dialog.request$.subscribe(request => this.onRequest(request)));
  }

  ngOnDestroy(): void {
    this.subscriptions.unsubscribe();
    this.requests.unsubscribe();
  }

  private onRequest(request: WorkItemsDialogRequest | null): void {
    this.requests.unsubscribe();
    this.requests = new Subscription();

    this.request = request;
    this.rows = [];
    this.reference = '';
    this.adding = false;
    this.error = '';

    if (!request) {
      return;
    }

    this.rows = request.links.map(link => this.rowOf(link));
    this.rows.forEach(row => this.loadDetails(row));

    setTimeout(() => this.referenceField?.nativeElement.focus(), 0);
  }

  private rowOf(link: WorkItemLink, item: WorkItem | null = null): LinkRow {
    return { link, item, loading: false, error: '', removing: false };
  }

  private loadDetails(row: LinkRow): void {
    row.loading = true;
    this.requests.add(this.workItemsApi.getDetails(row.link.Id).subscribe({
      next: details => {
        row.loading = false;
        row.item = details.item;
      },
      error: error => {
        row.loading = false;
        row.error = this.messageOf(error, 'The work item could not be read.');
      }
    }));
  }

  get tracker(): WorkItemTracker | null {
    return this.trackers.find(tracker => tracker.id === this.trackerId) || null;
  }

  private messageOf(error: any, fallback: string): string {
    const body = error?.error;
    return (body && typeof body === 'object' && body.error) || fallback;
  }

  private tell(): void {
    this.request?.outcome.next(this.rows.map(row => row.link));
  }

  add(): void {
    const reference = this.reference.trim();
    if (!this.request || !this.tracker || !reference || this.adding) {
      return;
    }

    this.adding = true;
    this.error = '';

    this.requests.add(this.workItemsApi.link(this.request.test.testId, this.tracker.id, reference).subscribe({
      next: linked => {
        this.adding = false;
        this.reference = '';

        const known = this.rows.find(row => row.link.Id === linked.link.Id);
        if (known) {
          // Linked already: show it as the tracker has it now.
          known.link = linked.link;
          known.item = linked.item;
          known.error = '';
        } else {
          this.rows.push(this.rowOf(linked.link, linked.item));
        }

        this.tell();
        this.referenceField?.nativeElement.focus();
      },
      error: error => {
        console.error('Error linking a work item:', error);
        this.adding = false;
        this.error = this.messageOf(error, 'The work item could not be linked.');
      }
    }));
  }

  remove(row: LinkRow): void {
    if (row.removing) {
      return;
    }

    row.removing = true;
    this.error = '';

    this.requests.add(this.workItemsApi.unlink(row.link.Id).subscribe({
      next: () => {
        this.rows = this.rows.filter(other => other !== row);
        this.tell();
      },
      error: error => {
        row.removing = false;
        if (error?.status === 404) {
          // Somebody else removed it first: that is the outcome wanted.
          this.rows = this.rows.filter(other => other !== row);
          this.tell();
          return;
        }
        console.error('Error removing a work item link:', error);
        this.error = this.messageOf(error, 'The link could not be removed.');
      }
    }));
  }

  onReferenceKeyDown(event: KeyboardEvent): void {
    if (event.key === 'Enter') {
      event.preventDefault();
      this.add();
    }
  }

  close(): void {
    this.dialog.close();
  }

  @HostListener('document:keydown.escape')
  onEscape(): void {
    if (this.request) {
      this.close();
    }
  }
}

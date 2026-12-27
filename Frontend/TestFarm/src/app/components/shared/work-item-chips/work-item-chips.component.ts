import { Component, EventEmitter, Input, OnDestroy, OnInit, Output, TemplateRef, ViewChild } from '@angular/core';
import { Subscription } from 'rxjs';
import { WorkItem, WorkItemLink, WorkItemTracker } from '../../../models/work-item';
import { PopoverService } from '../../../services/popover.service';
import { WorkItemsApiHttpClientService } from '../../../services/work-items-api-http-cient-service';
import { WorkItemsDialogService } from '../../../services/work-items-dialog.service';

/**
 * The work items a test is linked to, beside the test's name: one chip per item ("#48213"). A click on a
 * chip opens the links of the test, to add one or take one away; a test without links has a small button
 * for the first one instead.
 *
 *   <app-work-item-chips [testId]="result.TestId" [testName]="result.TestName" [testDetail]="result.TestPath"
 *                        [(items)]="result.TestWorkItems"></app-work-item-chips>
 *
 * Pointing at a chip (or focusing it) shows what its tracker says about the item - title, kind, state,
 * who has it - and the way to its page there. That is asked of the backend when the card opens, not for
 * every row of a table; the chip itself only needs what the list already carries.
 *
 * Nothing here knows which tracker an item lives in: the chip shows the label its plugin gave it, the card
 * shows the fields the plugin sent. Without any tracker switched on and without links the component shows
 * nothing at all, so an installation that does not use work items never sees them.
 */
@Component({
  selector: 'app-work-item-chips',
  template: `
    <!-- Without links: the way to make the first one, as quiet as the other small actions of the row -->
    <button *ngIf="canEdit && !items?.length" type="button" class="inline-action"
            title="Link a work item to this test" aria-label="Link a work item to this test" (click)="edit($event)">
      <app-icon name="link"></app-icon>
    </button>
    <!-- With links: a chip each. Pointing at one shows the item; a click opens the links of the test. -->
    <button type="button" *ngFor="let item of items || []; trackBy: trackById" #chip class="work-item-chip"
            [attr.aria-label]="'Work item ' + item.Label + (item.Title ? ': ' + item.Title : '') + '. Opens the work items of this test.'"
            (mouseenter)="showCard(item, chip)" (mouseleave)="popover.hide()"
            (focus)="showCard(item, chip)" (blur)="popover.hide()"
            (click)="edit($event)">
      <app-icon name="link"></app-icon>{{ item.Label }}
    </button>

    <ng-template #card>
      <div class="work-item-card" *ngIf="hovered as link">
        <div class="work-item-card-head">
          <span class="tag-chip" *ngIf="item?.type">{{ item?.type }}</span>
          <span class="work-item-card-label mono">{{ link.Label }}</span>
          <span class="work-item-card-state" *ngIf="item?.state">{{ item?.state }}</span>
        </div>
        <div class="work-item-card-title">{{ item?.title || link.Title || 'Work item ' + link.Label }}</div>

        <div class="work-item-card-loading" *ngIf="loading"><span class="spinner"></span> Asking {{ link.PluginName || 'the tracker' }}…</div>
        <div class="work-item-card-error" *ngIf="error">{{ error }}</div>

        <ng-container *ngIf="item as details">
          <dl class="work-item-card-facts" *ngIf="details.assignedTo || details.fields.length">
            <ng-container *ngIf="details.assignedTo"><dt>Assigned to</dt><dd>{{ details.assignedTo }}</dd></ng-container>
            <ng-container *ngFor="let field of details.fields"><dt>{{ field.label }}</dt><dd>{{ field.value }}</dd></ng-container>
          </dl>
          <div class="work-item-card-description" *ngIf="details.description">{{ details.description }}</div>
          <a class="row-link work-item-card-open" *ngIf="details.url" [href]="details.url" target="_blank" rel="noopener noreferrer">
            Open in {{ link.PluginName || 'the tracker' }}
            <app-icon name="open-window"></app-icon>
          </a>
        </ng-container>
      </div>
    </ng-template>
  `,
  styles: [`
    /* The chips and the button are items of whatever row the component stands in - beside a name, among
       its tags - and wrap there one by one, instead of moving to a new line as one block. */
    :host {
      display: contents;
    }

    :host(.is-empty) {
      display: none;
    }

    /* A chip of its own shape - outlined, with the link glyph - so it is not read as a tag */
    .work-item-chip {
      display: inline-flex;
      align-items: center;
      gap: 0.25rem;
      height: 22px;
      padding: 0 0.45rem;
      border: 1px solid var(--tf-border-strong);
      border-radius: var(--tf-radius-sm);
      background: none;
      color: var(--tf-text-2);
      font-family: var(--tf-font-mono);
      font-size: var(--tf-fs-2xs);
      font-weight: 500;
      white-space: nowrap;
      cursor: pointer;
      transition: border-color 0.15s ease, color 0.15s ease, background 0.15s ease;
    }

    .work-item-chip app-icon {
      width: 12px;
      height: 12px;
      color: var(--tf-text-3);
    }

    .work-item-chip:hover,
    .work-item-chip:focus-visible {
      border-color: var(--tf-accent);
      background: var(--tf-accent-soft);
      color: var(--tf-text);
      outline: none;
    }

    /* The card is drawn by the popover host, with these styles: they belong to this template */
    .work-item-card {
      display: flex;
      flex-direction: column;
      gap: 0.45rem;
      width: min(380px, calc(100vw - 48px));
    }

    .work-item-card-head {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 0.3rem 0.5rem;
    }

    .work-item-card-label {
      color: var(--tf-text-3);
    }

    /* The state of the item in its tracker's own words; not a TestFarm status, so no status colour */
    .work-item-card-state {
      margin-left: auto;
      padding: 0.05rem 0.45rem;
      border: 1px solid var(--tf-border-strong);
      border-radius: 999px;
      color: var(--tf-text-2);
      font-weight: 600;
    }

    .work-item-card-title {
      font-size: var(--tf-fs-sm);
      font-weight: 600;
      line-height: 1.4;
      overflow-wrap: anywhere;
    }

    .work-item-card-loading {
      display: flex;
      align-items: center;
      gap: 0.5rem;
      color: var(--tf-text-3);
    }

    .work-item-card-error {
      color: var(--tf-fail);
    }

    .work-item-card-facts {
      display: grid;
      grid-template-columns: auto 1fr;
      gap: 0.15rem 0.75rem;
      margin: 0;
    }

    .work-item-card-facts dt {
      color: var(--tf-text-3);
    }

    .work-item-card-facts dd {
      margin: 0;
      overflow-wrap: anywhere;
    }

    .work-item-card-description {
      max-height: 7.5rem;
      overflow-y: auto;
      padding-top: 0.45rem;
      border-top: 1px solid var(--tf-border);
      color: var(--tf-text-2);
      white-space: pre-wrap;
      overflow-wrap: anywhere;
      scrollbar-width: thin;
    }

    .work-item-card-open {
      display: inline-flex;
      align-items: center;
      gap: 0.3rem;
      align-self: flex-start;
      font-weight: 600;
    }

    .work-item-card-open app-icon {
      width: 13px;
      height: 13px;
    }
  `],
  host: {
    '[class.is-empty]': '!canEdit && !(items && items.length)'
  }
})
export class WorkItemChipsComponent implements OnInit, OnDestroy {
  @Input() testId: number | null | undefined;
  @Input() testName = '';
  /** Path of the test, shown under its name in the dialog. */
  @Input() testDetail: string | null | undefined;
  @Input() items: WorkItemLink[] | null | undefined;

  /** The links after the dialog changed them. */
  @Output() itemsChange = new EventEmitter<WorkItemLink[]>();

  @ViewChild('card') card!: TemplateRef<unknown>;

  trackers: WorkItemTracker[] = [];

  /** The link whose card is open, and what its tracker says about it. */
  hovered: WorkItemLink | null = null;
  item: WorkItem | null = null;
  loading = false;
  error = '';

  private subscriptions = new Subscription();
  private detailsSubscription: Subscription | null = null;
  private dialogSubscription: Subscription | null = null;

  constructor(
    public popover: PopoverService,
    private workItemsApi: WorkItemsApiHttpClientService,
    private dialog: WorkItemsDialogService
  ) {}

  ngOnInit(): void {
    this.subscriptions.add(this.workItemsApi.trackers$.subscribe(trackers => this.trackers = trackers));
  }

  ngOnDestroy(): void {
    this.subscriptions.unsubscribe();
    this.detailsSubscription?.unsubscribe();
    this.dialogSubscription?.unsubscribe();
  }

  /** Links can be made while a tracker is switched on - and removed for as long as there are any. */
  get canEdit(): boolean {
    return this.testId !== null && this.testId !== undefined && (this.trackers.length > 0 || !!this.items?.length);
  }

  trackById(_index: number, item: WorkItemLink): number {
    return item.Id;
  }

  showCard(link: WorkItemLink, anchor: HTMLElement): void {
    if (this.hovered?.Id !== link.Id) {
      this.hovered = link;
      this.item = null;
      this.error = '';
      this.loading = true;

      this.detailsSubscription?.unsubscribe();
      this.detailsSubscription = this.workItemsApi.getDetails(link.Id).subscribe({
        next: details => {
          this.loading = false;
          this.item = details.item;
          // The title the list carries follows the item.
          if (details.link.Title && details.link.Title !== link.Title) {
            link.Title = details.link.Title;
          }
        },
        error: error => {
          this.loading = false;
          const body = error?.error;
          this.error = (body && typeof body === 'object' && body.error) || 'The work item could not be read.';
        }
      });
    }

    this.popover.show(anchor, this.card);
  }

  edit(event: Event): void {
    // The chips sit in rows that react to clicks themselves.
    event.stopPropagation();
    this.popover.close();

    if (this.testId === null || this.testId === undefined) {
      return;
    }

    this.dialogSubscription?.unsubscribe();
    this.dialogSubscription = this.dialog
      .open({ testId: this.testId, name: this.testName, detail: this.testDetail }, this.items || [])
      .subscribe(links => {
        this.items = links;
        this.hovered = null;
        this.itemsChange.emit(links);
      });
  }
}

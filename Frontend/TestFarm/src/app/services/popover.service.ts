import { Injectable, TemplateRef } from '@angular/core';
import { BehaviorSubject } from 'rxjs';

/** What the one hover card of the app shows, and where. */
export interface PopoverState {
  /** The element the card belongs to; the card is placed under it (or above, when there is no room). */
  anchor: HTMLElement;
  template: TemplateRef<unknown>;
  context?: unknown;
}

/**
 * The hover card: what something small (the mark of a note, the chip of a work item) shows when it is
 * pointed at or focused.
 *
 * There is one card for the whole app, drawn by <app-popover-host> at the root with a fixed position. A
 * card that lived beside its mark would be cut off by whatever scrolls around it - and these marks sit in
 * table cells, inside wrappers that scroll.
 *
 * A component declares its card as an <ng-template> and asks for it:
 *
 *   (mouseenter)="popover.show(anchor, card)" (mouseleave)="popover.hide()"
 *   (focus)="popover.show(anchor, card)"      (blur)="popover.hide()"
 *
 * Opening and closing are delayed a little: passing over a mark does not flash a card, and the pointer
 * can travel from the mark into the card (which calls `keep()`), where text can be selected and links
 * followed.
 */
@Injectable({
  providedIn: 'root'
})
export class PopoverService {
  private static readonly OPEN_DELAY_MS = 180;
  private static readonly CLOSE_DELAY_MS = 220;

  private readonly stateSubject = new BehaviorSubject<PopoverState | null>(null);
  readonly state$ = this.stateSubject.asObservable();

  private timer: ReturnType<typeof setTimeout> | null = null;

  show(anchor: HTMLElement, template: TemplateRef<unknown>, context?: unknown): void {
    this.clearTimer();

    const current = this.stateSubject.value;
    if (current && current.anchor === anchor) {
      return; // already open for this mark: only the pending close was cancelled
    }

    // Moving from one mark to the next swaps the card at once; the first one waits a moment.
    const delay = current ? 0 : PopoverService.OPEN_DELAY_MS;
    this.timer = setTimeout(() => {
      this.timer = null;
      this.stateSubject.next({ anchor, template, context });
    }, delay);
  }

  /** The pointer left the mark (or the card): close soon, unless it arrives at the other one first. */
  hide(): void {
    this.clearTimer();
    this.timer = setTimeout(() => {
      this.timer = null;
      this.stateSubject.next(null);
    }, PopoverService.CLOSE_DELAY_MS);
  }

  /** The pointer is over the card: it stays. */
  keep(): void {
    this.clearTimer();
  }

  /** Closes the card now: its mark was clicked, the page scrolled or changed. */
  close(): void {
    this.clearTimer();
    if (this.stateSubject.value) {
      this.stateSubject.next(null);
    }
  }

  private clearTimer(): void {
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }
}

import { AfterViewChecked, Component, ElementRef, HostListener, NgZone, OnDestroy, OnInit, ViewChild } from '@angular/core';
import { NavigationStart, Router } from '@angular/router';
import { Subscription } from 'rxjs';
import { PopoverService, PopoverState } from '../../../services/popover.service';

/**
 * Draws the hover card of the app (see PopoverService). It stands once, at the root.
 *
 * The card is placed under the left edge of what it belongs to; when it would leave the window it moves
 * above it, and is pushed back inside sideways. It is placed after it is drawn, because only then is its
 * size known - and again whenever its content changes size (a card that loads what it shows).
 */
@Component({
  selector: 'app-popover-host',
  template: `
    <div #card class="popover-card" *ngIf="state as current" role="tooltip"
         [style.left.px]="left" [style.top.px]="top" [class.placed]="placed"
         (mouseenter)="popover.keep()" (mouseleave)="popover.hide()">
      <ng-container *ngTemplateOutlet="current.template; context: $any(current.context)"></ng-container>
    </div>
  `,
  styles: [`
    .popover-card {
      position: fixed;
      z-index: 900;
      max-width: min(460px, calc(100vw - 16px));
      max-height: min(420px, calc(100vh - 16px));
      overflow: auto;
      padding: 0.75rem 0.9rem;
      border: 1px solid var(--tf-border-strong);
      border-radius: var(--tf-radius-lg);
      background: var(--tf-surface-raised);
      box-shadow: var(--tf-shadow-2);
      color: var(--tf-text);
      font-size: var(--tf-fs-xs);
      line-height: 1.5;
      scrollbar-width: thin;
      /* Not shown until it has been placed: it is drawn once to be measured */
      visibility: hidden;
    }

    .popover-card.placed {
      visibility: visible;
    }
  `]
})
export class PopoverHostComponent implements OnInit, OnDestroy, AfterViewChecked {
  private static readonly GAP = 6;
  private static readonly MARGIN = 8;

  @ViewChild('card') card: ElementRef<HTMLElement> | undefined;

  state: PopoverState | null = null;
  left = 0;
  top = 0;
  placed = false;

  private lastSize = '';
  private subscriptions = new Subscription();

  constructor(public popover: PopoverService, private router: Router, private zone: NgZone) {}

  ngOnInit(): void {
    this.subscriptions.add(this.popover.state$.subscribe(state => {
      this.state = state;
      this.placed = false;
      this.lastSize = '';
    }));

    // The mark moves away under a card that stays where it was drawn, so a scroll closes it - of the
    // window or of anything inside it (scroll events do not bubble, hence the capturing listener), but
    // not a scroll inside the card itself. Outside the zone: scrolling must not run change detection.
    this.zone.runOutsideAngular(() => window.addEventListener('scroll', this.onScroll, true));

    // A card belongs to the page it was opened on.
    this.subscriptions.add(this.router.events.subscribe(event => {
      if (event instanceof NavigationStart) {
        this.popover.close();
      }
    }));
  }

  ngOnDestroy(): void {
    this.subscriptions.unsubscribe();
    window.removeEventListener('scroll', this.onScroll, true);
  }

  private readonly onScroll = (event: Event): void => {
    const element = this.card?.nativeElement;
    if (this.state && !(element && event.target instanceof Node && element.contains(event.target))) {
      this.zone.run(() => this.popover.close());
    }
  };

  /** After every check: place the card when it is new or its content changed size. */
  ngAfterViewChecked(): void {
    const element = this.card?.nativeElement;
    if (!this.state || !element) {
      return;
    }

    const size = `${element.offsetWidth}x${element.offsetHeight}`;
    if (size === this.lastSize) {
      return;
    }
    this.lastSize = size;

    const position = this.positionFor(element);
    // Not during this check: the bindings were just read.
    this.zone.run(() => Promise.resolve().then(() => {
      this.left = position.left;
      this.top = position.top;
      this.placed = true;
    }));
  }

  private positionFor(element: HTMLElement): { left: number; top: number } {
    const anchor = this.state!.anchor.getBoundingClientRect();
    const width = element.offsetWidth;
    const height = element.offsetHeight;
    const { GAP, MARGIN } = PopoverHostComponent;

    let top = anchor.bottom + GAP;
    if (top + height > window.innerHeight - MARGIN && anchor.top - GAP - height >= MARGIN) {
      top = anchor.top - GAP - height;
    }

    const left = Math.max(MARGIN, Math.min(anchor.left, window.innerWidth - MARGIN - width));

    return { left: Math.round(left), top: Math.round(Math.max(MARGIN, top)) };
  }

  @HostListener('window:resize')
  onResize(): void {
    this.popover.close();
  }

  @HostListener('document:keydown.escape')
  onEscape(): void {
    this.popover.close();
  }
}

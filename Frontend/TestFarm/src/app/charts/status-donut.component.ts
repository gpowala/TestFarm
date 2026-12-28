import { ChangeDetectionStrategy, Component, Input } from '@angular/core';
import { StatusKind, StatusSegment, percent } from './charts';

/** Geometry of the ring, in SVG user units (the viewBox is SIZE × SIZE). */
const SIZE = 168;
const STROKE = 14;
/** Visible space between the rounded ends of two neighbouring arcs. */
const GAP = 4;
/** One unit of slack so the thicker hovered arc stays inside the viewBox. */
const RADIUS = (SIZE - STROKE) / 2 - 1;
const CIRCUMFERENCE = 2 * Math.PI * RADIUS;

interface DonutArc {
  status: StatusKind;
  /** CSS stroke-dasharray: the arc, then the rest of the circle. */
  dash: string;
  /** CSS stroke-dashoffset in px (negative = further along the ring). */
  offset: number;
}

interface DonutRow extends StatusSegment {
  share: string;
}

/**
 * Ring of states with its breakdown list — the "Results" island of a run page.
 *
 * Drawn as SVG, not on a canvas: each state is one stroked <circle> cut to
 * length with stroke-dasharray. That gives resolution-independent curves and
 * round ends at any zoom or display scaling, lets CSS paint it from the design
 * tokens (so it follows the theme without being rebuilt), and lets CSS animate
 * it when the numbers change while a run is in progress.
 *
 * The first segment is the headline: its share is the number in the middle,
 * captioned with `caption`. Pointing at an arc or a list row puts that state
 * in the middle instead.
 */
@Component({
  selector: 'app-status-donut',
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `
    <div class="donut" (mouseleave)="active = null">
      <div class="donut-ring">
        <svg class="donut-svg" [attr.viewBox]="viewBox" role="img" [attr.aria-label]="label">
          <g [attr.transform]="rotation" fill="none" [attr.stroke-width]="stroke">
            <circle class="donut-track" [attr.cx]="center" [attr.cy]="center" [attr.r]="radius"/>
            <circle *ngFor="let arc of arcs; trackBy: trackArc"
                    class="donut-arc" [ngClass]="'arc-' + arc.status"
                    [class.is-active]="active === arc.status"
                    [class.is-dimmed]="active !== null && active !== arc.status"
                    [attr.cx]="center" [attr.cy]="center" [attr.r]="radius"
                    [style.stroke-dasharray]="arc.dash"
                    [style.stroke-dashoffset.px]="arc.offset"
                    (mouseenter)="active = arc.status"/>
          </g>
        </svg>
        <div class="donut-center">
          <div class="donut-value">{{ headline.value }}</div>
          <div class="donut-caption">{{ headline.caption }}</div>
        </div>
      </div>
      <ul class="donut-list">
        <li *ngFor="let row of rows"
            [class.is-active]="active === row.status"
            (mouseenter)="active = row.value > 0 ? row.status : null">
          <span class="chart-key dot" [ngClass]="'key-' + row.status"></span>
          <span class="name">{{ row.label }}</span>
          <span class="count">{{ row.value }}</span>
          <span class="share">{{ row.share }}</span>
        </li>
        <li class="total" (mouseenter)="active = null">
          <span class="name">Total</span>
          <span class="count">{{ total }}</span>
          <span class="share"></span>
        </li>
      </ul>
    </div>
  `,
  styles: [':host { display: block; }']
})
export class StatusDonutComponent {
  /** What the headline share means, e.g. "passed". */
  @Input() caption = '';
  /** Accessible name of the ring. */
  @Input() label = 'Share by status';

  @Input() set segments(value: StatusSegment[] | null) {
    this.update(value ?? []);
  }

  readonly viewBox = `0 0 ${SIZE} ${SIZE}`;
  readonly center = SIZE / 2;
  readonly radius = RADIUS;
  readonly stroke = STROKE;
  /** Start at 12 o'clock (SVG strokes start at 3 o'clock). */
  readonly rotation = `rotate(-90 ${SIZE / 2} ${SIZE / 2})`;

  arcs: DonutArc[] = [];
  rows: DonutRow[] = [];
  total = 0;
  /** State under the pointer, if any. */
  active: StatusKind | null = null;

  get headline(): { value: string; caption: string } {
    const row = this.rows.find(r => r.status === this.active) ?? this.rows[0];
    if (!row || this.total === 0) {
      return { value: '–', caption: this.caption };
    }
    return { value: row.share, caption: row === this.rows[0] ? this.caption : row.label.toLowerCase() };
  }

  trackArc(_index: number, arc: DonutArc): StatusKind {
    return arc.status;
  }

  private update(segments: StatusSegment[]): void {
    this.total = segments.reduce((sum, segment) => sum + segment.value, 0);
    this.rows = segments.map(segment => ({ ...segment, share: percent(segment.value, this.total) }));
    this.arcs = layoutArcs(segments.filter(segment => segment.value > 0), this.total);
    if (this.active && !this.arcs.some(arc => arc.status === this.active)) {
      this.active = null;
    }
  }
}

/**
 * Cuts the ring into one dash per state.
 *
 * A round line cap adds half the stroke width to each end of a dash, so every
 * arc is given STROKE + GAP of the circumference up front and only the rest is
 * shared out by value. The smallest state therefore still shows as a full dot
 * instead of vanishing — the exact figures are in the list beside the ring.
 */
function layoutArcs(present: StatusSegment[], total: number): DonutArc[] {
  if (present.length === 1) {
    // A single state closes the ring: no gap, no visible caps.
    return [{ status: present[0].status, dash: `${CIRCUMFERENCE} 0`, offset: 0 }];
  }

  const reserved = STROKE + GAP;
  const shared = CIRCUMFERENCE - present.length * reserved;
  let cursor = reserved / 2;

  return present.map(segment => {
    const length = shared * (segment.value / total);
    const arc: DonutArc = {
      status: segment.status,
      dash: `${length.toFixed(2)} ${(CIRCUMFERENCE - length).toFixed(2)}`,
      offset: -Number(cursor.toFixed(2))
    };
    cursor += length + reserved;
    return arc;
  });
}

import {
  Chart,
  ChartConfiguration,
  ChartDataset,
  Interaction,
  InteractionItem,
  InteractionModeFunction,
  Plugin,
  ScriptableContext,
  TooltipItem,
  registerables
} from 'chart.js';
import { getRelativePosition } from 'chart.js/helpers';
import { ChartTheme, readChartTheme, withAlpha } from './chart-theme';
import { TooltipContent, htmlTooltip, tooltipCleanupPlugin } from './chart-tooltip';

/**
 * TestFarm chart kit — a thin, opinionated layer over Chart.js.
 *
 * Components describe *what* to plot (series, labels, units); everything about
 * *how it looks* is decided here, once: colours from the design tokens, hairline
 * grid, mono tick labels, HTML tooltip, crosshair, bar and line geometry.
 * Legends and titles are HTML next to the canvas (see src/styles/_charts.css),
 * so they use the app's type and stay readable by assistive tech.
 *
 * Two canvas chart kinds cover the app:
 *   createTrendChart       — a value per run over time, as bars or lines (statistics dialogs)
 *   createTimeSeriesChart  — sampled metric over elapsed time, one line per iteration (benchmarks)
 * The status ring on the run pages is not a canvas chart: see StatusDonutComponent.
 */

declare module 'chart.js' {
  interface InteractionModeMap {
    tfNearestX: InteractionModeFunction;
  }
}

let registered = false;

function ensureRegistered(): void {
  if (registered) {
    return;
  }
  registered = true;
  Chart.register(...registerables, tooltipCleanupPlugin);

  // Hover picks, for every visible line, the sample closest in *time* to the
  // cursor. Chart.js' own 'index' mode matches by array position, which is
  // wrong as soon as two iterations are sampled at different moments.
  Interaction.modes.tfNearestX = (chart, event, _options, useFinalPosition): InteractionItem[] => {
    const position = getRelativePosition(event, chart as any);
    const area = chart.chartArea;
    if (!area || position.x < area.left || position.x > area.right) {
      return [];
    }

    const items: InteractionItem[] = [];
    chart.getSortedVisibleDatasetMetas().forEach(meta => {
      const points = meta.data;
      if (!points.length) {
        return;
      }
      const isMarkerSet = (chart.data.datasets[meta.index] as any).tfMarkers === true;

      // Samples are in ascending x → binary search the neighbour pair.
      let lo = 0;
      let hi = points.length - 1;
      while (hi - lo > 1) {
        const mid = (lo + hi) >> 1;
        if (points[mid].getProps(['x'], useFinalPosition)['x'] < position.x) {
          lo = mid;
        } else {
          hi = mid;
        }
      }
      const xLo = points[lo].getProps(['x'], useFinalPosition)['x'];
      const xHi = points[hi].getProps(['x'], useFinalPosition)['x'];
      const index = Math.abs(xLo - position.x) <= Math.abs(xHi - position.x) ? lo : hi;
      const distance = Math.min(Math.abs(xLo - position.x), Math.abs(xHi - position.x));

      // Event markers only join the tooltip when the cursor is actually on them.
      if (isMarkerSet && distance > 7) {
        return;
      }
      items.push({ element: points[index], datasetIndex: meta.index, index });
    });
    return items;
  };
}

/* ------------------------------------------------------------------------ */
/* Shared look                                                               */
/* ------------------------------------------------------------------------ */

function tickFont(theme: ChartTheme) {
  return { family: theme.fontMono, size: 10.5 };
}

/** Value axis: hairline grid, no axis line, at most ~5 clean ticks. */
function valueAxis(theme: ChartTheme, format: (v: number) => string, extra: Record<string, unknown> = {}): any {
  return {
    beginAtZero: true,
    border: { display: false },
    grid: { color: theme.grid, lineWidth: 1, drawTicks: false },
    ticks: {
      color: theme.textFaint,
      font: tickFont(theme),
      padding: 8,
      maxTicksLimit: 5,
      callback: (value: number | string) => format(Number(value))
    },
    ...extra
  };
}

/** Category / time axis: baseline only, labels never rotate. */
function baseAxis(theme: ChartTheme, extra: Record<string, unknown> = {}): any {
  return {
    border: { color: theme.axis },
    grid: { display: false },
    ticks: {
      color: theme.textFaint,
      font: tickFont(theme),
      padding: 6,
      maxRotation: 0,
      autoSkip: true,
      autoSkipPadding: 14,
      maxTicksLimit: 8
    },
    ...extra
  };
}

/** Soft wash under a single line: series colour fading to nothing at the baseline. */
function areaWash(color: string) {
  return (context: ScriptableContext<'line'>) => {
    const { chart } = context;
    if (!chart.chartArea) {
      return withAlpha(color, 0.12);
    }
    const gradient = chart.ctx.createLinearGradient(0, chart.chartArea.top, 0, chart.chartArea.bottom);
    gradient.addColorStop(0, withAlpha(color, 0.26));
    gradient.addColorStop(1, withAlpha(color, 0));
    return gradient;
  };
}

/**
 * Crosshair: a vertical hairline at the hovered x. Charts created with the same
 * `group` object share it — hovering one of the benchmark small multiples marks
 * the same moment in all of them, which is the whole point of laying them out
 * side by side.
 */
export interface CrosshairGroup {
  value: number | null;
  charts: Set<Chart>;
}

export function createCrosshairGroup(): CrosshairGroup {
  return { value: null, charts: new Set() };
}

function crosshairPlugin(theme: ChartTheme, group?: CrosshairGroup): Plugin {
  return {
    id: 'tfCrosshair',
    afterInit: chart => {
      group?.charts.add(chart);
    },
    afterDestroy: chart => {
      group?.charts.delete(chart);
    },
    afterEvent: (chart, args) => {
      if (!group) {
        return;
      }
      const { event } = args;
      const area = chart.chartArea;
      const inside = event.type !== 'mouseout' && event.x !== null && event.y !== null
        && event.x >= area.left && event.x <= area.right && event.y >= area.top && event.y <= area.bottom;
      const value = inside ? chart.scales['x'].getValueForPixel(event.x as number) ?? null : null;
      if (value === group.value) {
        return;
      }
      group.value = value;
      group.charts.forEach(other => {
        if (other !== chart) {
          other.draw();
        }
      });
    },
    beforeDatasetsDraw: chart => {
      const area = chart.chartArea;
      let x: number | null = null;

      const active = chart.getActiveElements();
      if (active.length) {
        x = active[0].element.x;
      } else if (group && group.value !== null) {
        x = chart.scales['x'].getPixelForValue(group.value);
      }
      if (x === null || x < area.left || x > area.right) {
        return;
      }

      const ctx = chart.ctx;
      ctx.save();
      ctx.beginPath();
      ctx.moveTo(Math.round(x) + 0.5, area.top);
      ctx.lineTo(Math.round(x) + 0.5, area.bottom);
      ctx.lineWidth = 1;
      ctx.strokeStyle = theme.axis;
      ctx.stroke();
      ctx.restore();
    }
  };
}

/* ------------------------------------------------------------------------ */
/* Status segments (drawn by StatusDonutComponent)                            */
/* ------------------------------------------------------------------------ */

/** 'error' is a test that could not be executed at all — not the same as one that ran and failed. */
export type StatusKind = 'pass' | 'fail' | 'error' | 'run' | 'queue';

export interface StatusSegment {
  label: string;
  value: number;
  status: StatusKind;
}

/**
 * Share of `part` in `total` as text. Rounding never crosses the two ends:
 * 997 of 1000 is "99.7%", not "100%", and 1 of 5000 is "<0.1%", not "0%" —
 * "100% passed" must mean that nothing failed.
 */
export function percent(part: number, total: number): string {
  if (total <= 0 || part <= 0) {
    return '0%';
  }
  if (part >= total) {
    return '100%';
  }
  const value = (part / total) * 100;
  if (value < 0.1) {
    return '<0.1%';
  }
  if (value > 99) {
    return `${(Math.floor(value * 10) / 10).toFixed(1)}%`;
  }
  return `${value >= 10 || Number.isInteger(value) ? Math.round(value) : value.toFixed(1)}%`;
}

/* ------------------------------------------------------------------------ */
/* Trend chart (one value per run)                                           */
/* ------------------------------------------------------------------------ */

export interface TrendSeries {
  label: string;
  data: (number | null)[];
  color: string;
  /** Bars with the same stack id are stacked on each other (bar mode only). */
  stack?: string;
}

export interface TrendChartOptions {
  type: 'bar' | 'line';
  labels: string[];
  series: TrendSeries[];
  /** Formats a value for the axis and the tooltip, e.g. v => `${v}%`. */
  format: (value: number) => string;
  /** Fixed top of the value axis (100 for percentages). */
  max?: number;
  /** Tooltip text for one value when it should differ from the axis format (e.g. "1h 12m" vs "72m"). */
  tooltipValue?: (seriesIndex: number, index: number, value: number) => string;
  /** Tooltip heading for the run at `index`. */
  title?: (index: number) => string;
  /** Extra facts for the run at `index`, shown under the values. */
  foot?: (index: number) => string[];
}

export function createTrendChart(canvas: HTMLCanvasElement, options: TrendChartOptions): Chart {
  ensureRegistered();
  const theme = readChartTheme();
  const isBar = options.type === 'bar';
  const single = options.series.length === 1;
  const sparse = options.labels.length <= 40;

  const datasets = options.series.map((series): ChartDataset<'bar' | 'line', (number | null)[]> => {
    if (isBar) {
      return {
        type: 'bar',
        label: series.label,
        data: series.data,
        stack: series.stack,
        backgroundColor: series.color,
        hoverBackgroundColor: series.color,
        // A hairline of surface separates stacked segments and neighbours
        borderColor: theme.surface,
        borderWidth: 1,
        borderRadius: 4,
        maxBarThickness: 24,
        categoryPercentage: 0.72,
        barPercentage: 0.9
      };
    }
    return {
      type: 'line',
      label: series.label,
      data: series.data,
      borderColor: series.color,
      borderWidth: 2,
      backgroundColor: single ? areaWash(series.color) : 'transparent',
      fill: single,
      cubicInterpolationMode: 'monotone',
      spanGaps: true,
      pointRadius: sparse ? 3 : 0,
      pointBackgroundColor: series.color,
      pointBorderColor: theme.surface,
      pointBorderWidth: sparse ? 1.5 : 0,
      pointHoverRadius: 5,
      pointHoverBackgroundColor: series.color,
      pointHoverBorderColor: theme.surface,
      pointHoverBorderWidth: 2
    };
  });

  const describe = (items: TooltipItem<any>[]): TooltipContent | null => {
    if (!items.length) {
      return null;
    }
    const index = items[0].dataIndex;
    return {
      title: options.title ? options.title(index) : options.labels[index],
      rows: items
        .filter(item => item.parsed.y !== null && item.parsed.y !== undefined)
        .map(item => ({
          color: options.series[item.datasetIndex].color,
          name: options.series[item.datasetIndex].label,
          value: options.tooltipValue
            ? options.tooltipValue(item.datasetIndex, index, item.parsed.y)
            : options.format(item.parsed.y),
          key: isBar ? 'block' as const : 'line' as const
        })),
      foot: options.foot ? options.foot(index) : undefined
    };
  };

  const stacked = isBar && options.series.some(s => s.stack !== undefined);

  const config: ChartConfiguration<'bar' | 'line', (number | null)[]> = {
    type: options.type,
    data: { labels: options.labels, datasets },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      animation: { duration: 350 },
      interaction: { mode: 'index', intersect: false },
      layout: { padding: { top: 6, right: 4 } },
      plugins: {
        legend: { display: false },
        tooltip: { enabled: false, external: htmlTooltip(describe) }
      },
      scales: {
        x: baseAxis(theme, { stacked }),
        y: valueAxis(theme, options.format, { stacked, max: options.max })
      }
    },
    plugins: isBar ? [] : [crosshairPlugin(theme)]
  };

  return new Chart(canvas, config);
}

/* ------------------------------------------------------------------------ */
/* Time series (sampled metric over elapsed time)                            */
/* ------------------------------------------------------------------------ */

export interface TimeSeriesMarker {
  x: number;
  y: number;
  /** What happened, e.g. the event name. */
  title: string;
  detail?: string;
}

export interface TimeSeries {
  label: string;
  color: string;
  points: { x: number; y: number }[];
  /** Discrete events on this series (drawn as ringed dots on the line). */
  markers?: TimeSeriesMarker[];
  hidden?: boolean;
}

export interface TimeSeriesChartOptions {
  series: TimeSeries[];
  /** Formats a y value with its unit for the tooltip, e.g. v => `${v.toFixed(1)} MB`. */
  format: (value: number) => string;
  /** Formats a y value for the axis (no unit — the card header carries it). */
  formatTick?: (value: number) => string;
  /** Charts sharing a group show the crosshair at the same moment. */
  group?: CrosshairGroup;
}

const formatSeconds = (value: number) => `${Number.isInteger(value) ? value : value.toFixed(1)}s`;

/**
 * One line per series over elapsed seconds. Dataset order is fixed:
 * [line 0 … line n-1, markers 0 … markers n-1], so setTimeSeriesVisibility()
 * can show / hide a series together with its markers.
 */
export function createTimeSeriesChart(canvas: HTMLCanvasElement, options: TimeSeriesChartOptions): Chart {
  ensureRegistered();
  const theme = readChartTheme();
  const count = options.series.length;
  const single = count === 1;

  const lines = options.series.map((series): ChartDataset<'line', { x: number; y: number }[]> => ({
    label: series.label,
    data: series.points,
    hidden: series.hidden === true,
    borderColor: series.color,
    borderWidth: 2,
    borderJoinStyle: 'round',
    backgroundColor: single ? areaWash(series.color) : 'transparent',
    fill: single,
    tension: 0,
    pointRadius: 0,
    pointHitRadius: 0,
    pointHoverRadius: 4,
    pointHoverBackgroundColor: series.color,
    pointHoverBorderColor: theme.surface,
    pointHoverBorderWidth: 2
  }));

  const markers = options.series.map((series): ChartDataset<'line', { x: number; y: number }[]> => ({
    label: series.label,
    data: [...(series.markers ?? [])].sort((a, b) => a.x - b.x),
    hidden: series.hidden === true,
    showLine: false,
    // surface-coloured dot with a series-coloured ring: reads as "a point on this line"
    pointStyle: 'circle',
    pointRadius: 4,
    pointBackgroundColor: theme.surface,
    pointBorderColor: series.color,
    pointBorderWidth: 2,
    pointHoverRadius: 6,
    pointHoverBackgroundColor: series.color,
    pointHoverBorderColor: theme.surface,
    pointHoverBorderWidth: 2,
    ...({ tfMarkers: true } as object)
  }));

  const describe = (items: TooltipItem<any>[]): TooltipContent | null => {
    const samples = items.filter(item => item.datasetIndex < count);
    const events = items.filter(item => item.datasetIndex >= count);
    if (!samples.length && !events.length) {
      return null;
    }
    const at = (samples[0] ?? events[0]).parsed.x;
    return {
      title: `at ${at.toFixed(2)} s`,
      rows: samples.map(item => ({
        color: options.series[item.datasetIndex].color,
        name: options.series[item.datasetIndex].label,
        value: options.format(item.parsed.y)
      })),
      // Iterations usually hit the same event at nearly the same moment: name it once
      foot: [...new Set(events.map(item => {
        const marker = item.raw as TimeSeriesMarker;
        return marker.detail ? `${marker.title} (${marker.detail})` : marker.title;
      }))]
    };
  };

  const config: ChartConfiguration<'line', { x: number; y: number }[]> = {
    type: 'line',
    data: { datasets: [...lines, ...markers] },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      animation: false,
      parsing: false,
      normalized: true,
      interaction: { mode: 'tfNearestX', intersect: false },
      layout: { padding: { top: 8, right: 6 } },
      plugins: {
        legend: { display: false },
        tooltip: { enabled: false, external: htmlTooltip(describe) }
      },
      scales: {
        x: baseAxis(theme, {
          type: 'linear',
          min: 0,
          ticks: {
            color: theme.textFaint,
            font: tickFont(theme),
            padding: 6,
            maxRotation: 0,
            maxTicksLimit: 6,
            callback: (value: number | string) => formatSeconds(Number(value))
          }
        }),
        y: valueAxis(theme, options.formatTick ?? (v => compact(v)))
      }
    },
    plugins: [crosshairPlugin(theme, options.group)]
  };

  return new Chart(canvas, config);
}

/** Show / hide series `index` (its line and its markers) on a time-series chart. */
export function setTimeSeriesVisibility(chart: Chart, index: number, visible: boolean): void {
  const count = chart.data.datasets.length / 2;
  chart.setDatasetVisibility(index, visible);
  chart.setDatasetVisibility(index + count, visible);
  chart.update();
}

/** 1234 → "1.2k", 0.123 → "0.12": short axis labels without a unit. */
export function compact(value: number): string {
  const abs = Math.abs(value);
  if (abs >= 1_000_000) {
    return `${trim(value / 1_000_000)}M`;
  }
  if (abs >= 10_000) {
    return `${trim(value / 1_000)}k`;
  }
  if (abs >= 100 || Number.isInteger(value)) {
    return `${Math.round(value)}`;
  }
  return trim(value);
}

function trim(value: number): string {
  return value.toFixed(Math.abs(value) < 1 ? 2 : 1).replace(/\.?0+$/, '');
}

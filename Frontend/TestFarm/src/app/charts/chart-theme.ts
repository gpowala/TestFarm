/**
 * Chart theme — the single bridge between the CSS design tokens and Chart.js.
 *
 * A <canvas> cannot consume CSS custom properties, so every chart factory calls
 * readChartTheme() when it builds a chart and paints with the resolved values.
 * Components rebuild their charts when ThemeService.theme$ emits, which is how
 * charts follow the light/dark switch. No colour literal lives in chart code.
 */
export interface ChartTheme {
  text: string;
  textMuted: string;
  textFaint: string;
  /** Surface the chart sits on — used for gaps between fills and point rings. */
  surface: string;
  grid: string;
  axis: string;
  track: string;
  accent: string;
  /** Categorical palette, fixed order: series 1 is always series[0]. */
  series: string[];
  status: { pass: string; fail: string; error: string; run: string; queue: string };
  fontSans: string;
  fontMono: string;
}

export function readChartTheme(): ChartTheme {
  const css = getComputedStyle(document.documentElement);
  const token = (name: string) => css.getPropertyValue(name).trim();

  return {
    text: token('--tf-text'),
    textMuted: token('--tf-text-2'),
    textFaint: token('--tf-text-3'),
    surface: token('--tf-surface-1'),
    grid: token('--tf-chart-grid'),
    axis: token('--tf-chart-axis'),
    track: token('--tf-chart-track'),
    accent: token('--tf-accent'),
    series: [1, 2, 3, 4, 5, 6, 7, 8].map(i => token(`--tf-chart-${i}`)),
    status: {
      pass: token('--tf-pass-mark'),
      fail: token('--tf-fail-mark'),
      error: token('--tf-error-mark'),
      run: token('--tf-run-mark'),
      queue: token('--tf-queue-mark')
    },
    fontSans: token('--tf-font-sans'),
    fontMono: token('--tf-font-mono')
  };
}

/** Colour for the n-th series. Past the eighth the palette repeats (never a generated hue). */
export function seriesColor(theme: ChartTheme, index: number): string {
  return theme.series[index % theme.series.length];
}

/** '#rrggbb' → 'rgba(r, g, b, a)'. Tokens used for chart marks are always 6-digit hex. */
export function withAlpha(hex: string, alpha: number): string {
  const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex);
  if (!m) {
    return hex;
  }
  return `rgba(${parseInt(m[1], 16)}, ${parseInt(m[2], 16)}, ${parseInt(m[3], 16)}, ${alpha})`;
}

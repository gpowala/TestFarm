import { Chart, Plugin, TooltipItem, TooltipModel } from 'chart.js';

/**
 * HTML tooltip shared by every chart (styled by .tf-chart-tooltip in
 * src/styles/_charts.css). Chart.js' built-in canvas tooltip cannot use the
 * app's fonts/tokens or lay values out in columns, so charts hand over a
 * plain description of what to show and this renders it as DOM.
 *
 * Content is always written with textContent — run names, event subjects etc.
 * come from the API and must never be interpreted as markup.
 */
export interface TooltipRow {
  color: string;
  name: string;
  value: string;
  /** 'line' (default) draws a short stroke, 'block' a square, 'dot' a circle. */
  key?: 'line' | 'block' | 'dot';
}

export interface TooltipContent {
  title?: string;
  rows: TooltipRow[];
  /** Secondary facts under the rows, e.g. "Run  Nightly #882". */
  foot?: string[];
}

export type TooltipDescriber = (items: TooltipItem<any>[]) => TooltipContent | null;

const el = (tag: string, className: string, text?: string): HTMLElement => {
  const node = document.createElement(tag);
  node.className = className;
  if (text !== undefined) {
    node.textContent = text;
  }
  return node;
};

function tooltipElement(chart: Chart): HTMLElement | null {
  const host = chart.canvas.parentElement;
  if (!host) {
    return null;
  }
  let node = host.querySelector<HTMLElement>(':scope > .tf-chart-tooltip');
  if (!node) {
    node = el('div', 'tf-chart-tooltip');
    node.setAttribute('role', 'status');
    host.appendChild(node);
  }
  return node;
}

/**
 * The tooltip is a DOM node next to the canvas, so Chart.js does not clean it
 * up. Charts are re-created on every filter or theme change: without this a
 * tooltip that was open at that moment would stay on screen with stale values.
 */
export const tooltipCleanupPlugin: Plugin = {
  id: 'tfTooltipCleanup',
  beforeDestroy(chart) {
    chart.canvas?.parentElement?.querySelector(':scope > .tf-chart-tooltip')?.remove();
  }
};

/** Returns the `external` handler for options.plugins.tooltip. */
export function htmlTooltip(describe: TooltipDescriber) {
  return (context: { chart: Chart; tooltip: TooltipModel<any> }): void => {
    const { chart, tooltip } = context;
    const node = tooltipElement(chart);
    if (!node) {
      return;
    }

    const content = tooltip.opacity === 0 ? null : describe(tooltip.dataPoints ?? []);
    if (!content || (content.rows.length === 0 && !content.foot?.length)) {
      node.style.opacity = '0';
      return;
    }

    node.replaceChildren();
    if (content.title) {
      node.appendChild(el('div', 'tf-chart-tooltip-title', content.title));
    }
    for (const row of content.rows) {
      const line = el('div', 'tf-chart-tooltip-row');
      const key = el('span', `chart-key ${row.key === 'line' || !row.key ? '' : row.key}`.trim());
      key.style.setProperty('--key', row.color);
      line.append(key, el('span', 'name', row.name), el('span', 'value', row.value));
      node.appendChild(line);
    }
    if (content.foot?.length) {
      const foot = el('div', 'tf-chart-tooltip-foot');
      content.foot.forEach(text => foot.appendChild(el('div', '', text)));
      node.appendChild(foot);
    }

    // Sit beside the cursor, flipping to the other side past the midpoint so
    // the tooltip never covers the marks it describes or leaves the chart box.
    const flip = tooltip.caretX > chart.width / 2;
    const top = Math.min(Math.max(tooltip.caretY, 8), Math.max(chart.height - node.offsetHeight - 8, 8));
    node.style.left = `${chart.canvas.offsetLeft + tooltip.caretX}px`;
    node.style.top = `${chart.canvas.offsetTop + top}px`;
    node.style.transform = flip ? 'translate(calc(-100% - 14px), 0)' : 'translate(14px, 0)';
    node.style.opacity = '1';
  };
}

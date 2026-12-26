/**
 * A chart element as SVG text for an export (docs/canvas/SPEC.md 8.19). It follows the drawing rules
 * of 8.17 number for number: the layout below is the layout of
 * `src/components/canvas/elements/chart-box.tsx`, which draws the same chart on the page with React.
 * A change to one belongs in the other.
 */
import { axisLabels, chartTicks, distinctLabels, formatChartValue, formatCompact, legendFit } from "../chart";
import { chartColor, isCanvasColor } from "../colors";
import type { Box } from "../geometry";
import { CHART_TYPES, withDefaults, type ChartElement, type ChartProps } from "../types";
import type { ExportPalette } from "./palette";
import { fitText, n, xml } from "./text";

const CHAR = 6.6;
const AXIS_CHAR = 7.4;
const TICK_GAP = 14;
const DASHES = [undefined, "6 3", "2 3", "8 3 2 3", "1 4", "10 4"];
const LIGHT_SWATCHES: readonly string[] = ["green", "amber", "teal"];
const PIE_LABEL_H = 30;
const PIE_CHAR = 7.2;
const LEGEND_ROW = 18;
const LEGEND_GAP = 12;
const MORE_W = 64;
const PAD = 12;
const TITLE_H = 24;
const DATA_H = 26;

const clip = (text: string, chars: number) => (text.length > chars ? `${text.slice(0, Math.max(1, chars - 1))}…` : text);
const r1 = (v: number) => Math.round(v * 10) / 10;

type Drawn = { chart: ChartProps; unit: string; w: number; h: number; p: ExportPalette };

const swatch = (p: ExportPalette, index: number, own?: unknown) => p.swatch[chartColor(index, isCanvasColor(own) ? own : null)];
const onSwatch = (p: ExportPalette, index: number) => (LIGHT_SWATCHES.includes(chartColor(index)) ? p.onLight : p.onDeep);
const fitValue = (v: number, chars: number) => {
  const full = formatChartValue(v);
  return full.length <= chars ? full : clip(formatCompact(v), chars);
};

function axisChart({ chart, unit, w, h, p }: Drawn): string {
  const bar = chart.chart === "bar";
  const stacked = bar && chart.stacked === true && chart.series.length > 1;
  const count = chart.labels.length;
  if (!count || !chart.series.length) return "";
  const text = `font-size="12" fill="${p.fgMuted}"`;

  let min = Infinity;
  let max = -Infinity;
  for (let i = 0; i < count; i++) {
    if (stacked) {
      let up = 0;
      let down = 0;
      for (const s of chart.series) {
        const v = s.values[i] ?? 0;
        if (v >= 0) up += v;
        else down += v;
      }
      min = Math.min(min, down);
      max = Math.max(max, up);
    } else
      for (const s of chart.series) {
        min = Math.min(min, s.values[i] ?? 0);
        max = Math.max(max, s.values[i] ?? 0);
      }
  }
  const ticks = chartTicks(min, max, { includeZero: bar });
  const lo = ticks[0];
  const hi = ticks[ticks.length - 1];

  const bars = bar ? count * (stacked ? 1 : chart.series.length) : 0;
  const printValues = bar && bars <= 12;
  const axis = axisLabels(ticks, unit, Math.max(2, Math.floor((w * 0.3 - 10) / AXIS_CHAR)));
  let left = Math.min(w * 0.4, Math.max(...axis.labels.map((l) => l.length)) * AXIS_CHAR + 10);
  let plotW = Math.max(20, w - left - 8);
  let band = plotW / count;
  const longest = Math.max(...chart.labels.map((l) => l.length));
  const turned = longest * CHAR > band - 6;
  const turnedChars = Math.min(longest, 14);
  if (turned) {
    const need = Math.min(w * 0.4, turnedChars * CHAR * 0.71 + 4 - band / 2);
    if (need > left) {
      left = need;
      plotW = Math.max(20, w - left - 8);
      band = plotW / count;
    }
  }
  const every = turned ? Math.max(1, Math.ceil(16 / band)) : 1;
  const shownLabels = turned ? distinctLabels(chart.labels, turnedChars) : chart.labels;
  const bottom = turned ? Math.min(h * 0.35, turnedChars * CHAR * 0.71 + 14) : 20;
  const top = (printValues ? 18 : 8) + (axis.unit ? 16 : 0);
  const plotH = Math.max(20, h - top - bottom);
  const tickEvery = Math.max(1, Math.ceil(TICK_GAP / (plotH / (ticks.length - 1))));
  const y = (v: number) => top + plotH * (1 - (v - lo) / (hi - lo));
  const cx = (i: number) => left + band * (i + 0.5);
  const groupW = Math.min(band * 0.8, (stacked ? 1 : chart.series.length) * 48);
  const barW = groupW / (stacked ? 1 : chart.series.length);

  const out: string[] = [];
  if (axis.unit) out.push(`<text x="0" y="11" ${text}>${xml(axis.unit)}</text>`);
  ticks.forEach((t, i) => {
    out.push(`<line x1="${n(left)}" x2="${n(left + plotW)}" y1="${r1(y(t))}" y2="${r1(y(t))}" stroke="${t === 0 && lo < 0 ? p.borderStrong : p.border}" stroke-width="1"/>`);
    if (i % tickEvery === 0) out.push(`<text x="${n(left - 6)}" y="${r1(y(t))}" dy="0.32em" text-anchor="end" ${text}>${xml(axis.labels[i])}</text>`);
  });
  chart.labels.forEach((label, i) => {
    if (i % every !== 0) return;
    const shown = turned ? shownLabels[i] : clip(label, Math.max(2, Math.floor((band - 6) / CHAR)));
    const turn = turned ? ` transform="rotate(-45 ${r1(cx(i))} ${n(top + plotH + 10)})"` : "";
    out.push(`<text x="${r1(cx(i))}" y="${n(top + plotH + 14)}" text-anchor="${turned ? "end" : "middle"}"${turn} ${text}>${xml(shown)}</text>`);
  });
  if (bar) {
    chart.labels.forEach((_, i) => {
      let up = 0;
      let down = 0;
      chart.series.forEach((s, si) => {
        const v = s.values[i] ?? 0;
        const from = stacked ? (v >= 0 ? up : down) : 0;
        const to = from + v;
        if (stacked) {
          if (v >= 0) up = to;
          else down = to;
        }
        const x = cx(i) - groupW / 2 + (stacked ? 0 : si * barW);
        const y1 = y(Math.max(from, to));
        const height = Math.abs(y(from) - y(to));
        out.push(`<rect x="${r1(x + 1)}" y="${r1(y1)}" width="${r1(Math.max(1, barW - 2))}" height="${r1(Math.max(height, v === 0 ? 0 : 1))}" rx="2" fill="${swatch(p, si, s.color)}"/>`);
        if (printValues && !stacked)
          out.push(`<text x="${r1(x + barW / 2)}" y="${r1(v >= 0 ? y1 - 5 : y1 + height + 13)}" text-anchor="middle" font-size="12" fill="${p.fg}">${xml(fitValue(v, Math.max(3, Math.floor((barW + 4) / CHAR))))}</text>`);
      });
    });
    if (printValues && stacked)
      chart.labels.forEach((_, i) => {
        const values = chart.series.map((s) => s.values[i] ?? 0);
        const total = values.reduce((sum, v) => sum + v, 0);
        const up = values.reduce((sum, v) => sum + Math.max(0, v), 0);
        const down = values.reduce((sum, v) => sum + Math.min(0, v), 0);
        out.push(`<text x="${r1(cx(i))}" y="${r1(up > 0 || down === 0 ? y(up) - 5 : y(down) + 13)}" text-anchor="middle" font-size="12" fill="${p.fg}">${xml(fitValue(total, Math.max(3, Math.floor((groupW + 4) / CHAR))))}</text>`);
      });
  } else {
    chart.series.forEach((s, si) => {
      const color = swatch(p, si, s.color);
      const dash = DASHES[si % DASHES.length];
      const d = s.values.map((v, i) => `${i ? "L" : "M"} ${r1(cx(i))},${r1(y(v))}`).join(" ");
      out.push(`<path d="${d}" fill="none" stroke="${color}" stroke-width="2"${dash ? ` stroke-dasharray="${dash}"` : ""} stroke-linejoin="round" stroke-linecap="round"/>`);
      s.values.forEach((v, i) => out.push(`<circle cx="${r1(cx(i))}" cy="${r1(y(v))}" r="3" fill="${color}" stroke="${p.surface}" stroke-width="1"/>`));
    });
  }
  return out.join("");
}

function pieChart({ chart, w, h, p }: Drawn): string {
  const values = chart.series[0]?.values ?? [];
  const total = values.reduce((sum, v) => sum + Math.max(0, v), 0);
  const cx = w / 2;
  const cy = h / 2;
  const r = Math.max(4, Math.min(w, h) / 2 - 2);
  const point = (angle: number, radius: number) => `${r1(cx + radius * Math.sin(angle))},${r1(cy - radius * Math.cos(angle))}`;

  let angle = 0;
  const slices = chart.labels.map((label, i) => {
    const v = Math.max(0, values[i] ?? 0);
    const share = total > 0 ? v / total : 0;
    const start = angle;
    const end = (angle += share * 2 * Math.PI);
    const mid = (start + end) / 2;
    const text = clip(label, 10);
    return { i, share, start, end, text, x: cx + r * 0.62 * Math.sin(mid), y: cy - r * 0.62 * Math.cos(mid), half: (Math.max(text.length, 3) * PIE_CHAR) / 2 };
  });
  const labelled = new Set<number>();
  if (r >= 48) {
    const placed: typeof slices = [];
    for (const s of [...slices].filter((s) => s.share >= 0.05).sort((a, b) => b.share - a.share || a.i - b.i)) {
      if (placed.some((q) => Math.abs(q.x - s.x) < q.half + s.half && Math.abs(q.y - s.y) < PIE_LABEL_H)) continue;
      placed.push(s);
      labelled.add(s.i);
    }
  }

  const out: string[] = [];
  for (const { i, share, start, end, text, x, y } of slices) {
    if (share <= 0) continue;
    const fill = swatch(p, i);
    if (share >= 0.9999) out.push(`<circle cx="${n(cx)}" cy="${n(cy)}" r="${n(r)}" fill="${fill}"/>`);
    else
      out.push(
        `<path d="M ${r1(cx)},${r1(cy)} L ${point(start, r)} A ${r1(r)} ${r1(r)} 0 ${share > 0.5 ? 1 : 0} 1 ${point(end, r)} Z" fill="${fill}" stroke="${p.surface}" stroke-width="2" stroke-linejoin="round"/>`,
      );
    if (labelled.has(i))
      out.push(
        `<text text-anchor="middle" font-size="12" font-weight="600" fill="${onSwatch(p, i)}"><tspan x="${r1(x)}" y="${r1(y - 2)}">${xml(text)}</tspan><tspan x="${r1(x)}" dy="1.15em">${Math.round(share * 100)}%</tspan></text>`,
      );
  }
  return out.join("");
}

type LegendItem = { name: string; color: string; dash: string | undefined };

function legendItems(chart: ChartProps, unit: string, pie: boolean, p: ExportPalette): LegendItem[] {
  return pie
    ? chart.labels.map((label, i) => ({ name: `${label}: ${formatChartValue(chart.series[0]?.values[i] ?? 0, unit)}`, color: swatch(p, i), dash: undefined }))
    : chart.series.map((s, i) => ({ name: s.name, color: swatch(p, i, s.color), dash: chart.chart === "line" ? DASHES[i % DASHES.length] : undefined }));
}

/** One legend entry with its mark, starting at `x`, on the row whose top is `y`. */
function legendEntry(item: LegendItem, x: number, y: number, line: boolean, room: number, p: ExportPalette): string {
  const mark = line ? 18 : 10;
  const sign = line
    ? `<line x1="${n(x)}" x2="${n(x + 18)}" y1="${n(y + 9)}" y2="${n(y + 9)}" stroke="${item.color}" stroke-width="2"${item.dash ? ` stroke-dasharray="${item.dash}"` : ""}/>`
    : `<rect x="${n(x)}" y="${n(y + 4)}" width="10" height="10" rx="2" fill="${item.color}"/>`;
  return `${sign}<text x="${n(x + mark + 6)}" y="${n(y + 13)}" font-size="12" fill="${p.fgMuted}">${xml(fitText(item.name, Math.max(12, room - mark - 6), 12, CHAR / 12))}</text>`;
}

/** The chart in its box: the card, the title, the legend and the picture. The "Show data" row of the page stays empty. */
export function chartSvg(element: ChartElement, box: Box, p: ExportPalette): string {
  const el = withDefaults(element);
  const type = (CHART_TYPES as readonly string[]).includes(el.chart) ? el.chart : "bar";
  const chart: ChartProps = { ...el, chart: type, labels: Array.isArray(el.labels) ? el.labels : [], series: Array.isArray(el.series) ? el.series : [] };
  const pie = type === "pie";
  const legend = pie || chart.series.length > 1;
  const innerW = Math.max(40, box.w - 2 * PAD);
  const room = Math.max(40, box.h - 2 * PAD - (el.title ? TITLE_H : 0) - DATA_H);
  const items = legend ? legendItems(chart, el.unit, pie, p) : [];
  const widths = items.map((item) => (type === "line" ? 18 : 10) + 6 + Math.ceil(item.name.length * CHAR));
  const fit = pie
    ? { shown: items.length <= Math.floor(room / LEGEND_ROW) ? items.length : Math.max(1, Math.floor(room / LEGEND_ROW) - 1), rows: 0 }
    : legendFit(widths, innerW, Math.max(1, Math.floor((room * 0.4) / LEGEND_ROW)), LEGEND_GAP, MORE_W);
  const innerH = Math.max(40, room - (legend && !pie ? fit.rows * LEGEND_ROW + 4 : 0));

  const out: string[] = [];
  const x0 = box.x + PAD;
  let y = box.y + PAD;
  if (el.title) {
    out.push(`<text x="${n(x0)}" y="${n(y + 17)}" font-size="14" font-weight="600" fill="${p.fg}">${xml(fitText(el.title, innerW, 14, 0.54))}</text>`);
    y += TITLE_H;
  }
  const more = items.length - fit.shown;
  if (legend && !pie) {
    let x = 0;
    let row = 0;
    const place = (width: number) => {
      const item = Math.min(width, innerW);
      if (x > 0 && x + item > innerW) {
        row++;
        x = 0;
      }
      const at = { x: x0 + x, y: y + row * LEGEND_ROW };
      x += item + LEGEND_GAP;
      return at;
    };
    items.slice(0, fit.shown).forEach((item, i) => {
      const at = place(widths[i]);
      out.push(legendEntry(item, at.x, at.y, type === "line", Math.min(widths[i], innerW), p));
    });
    if (more > 0) {
      const at = place(MORE_W);
      out.push(`<text x="${n(at.x)}" y="${n(at.y + 13)}" font-size="12" fill="${p.fgMuted}">+${more} more</text>`);
    }
    y += fit.rows * LEGEND_ROW + 4;
  }

  const drawn: Drawn = { chart, unit: el.unit, w: pie ? Math.round(innerW * 0.6) : innerW, h: innerH, p };
  const areaW = pie ? Math.max(20, innerW * 0.6 - 12) : innerW;
  out.push(
    `<svg x="${n(x0)}" y="${n(y)}" width="${n(areaW)}" height="${n(innerH)}" viewBox="0 0 ${n(drawn.w)} ${n(drawn.h)}" preserveAspectRatio="xMidYMid meet">${pie ? pieChart(drawn) : axisChart(drawn)}</svg>`,
  );
  if (pie) {
    const tight = items.length * (LEGEND_ROW + 4) > room;
    const step = LEGEND_ROW + (tight ? 0 : 4);
    const rows = fit.shown + (more > 0 ? 1 : 0);
    const lx = x0 + innerW * 0.6;
    let ly = y + Math.max(0, (innerH - (rows * step - (tight ? 0 : 4))) / 2);
    for (const item of items.slice(0, fit.shown)) {
      out.push(legendEntry(item, lx, ly, false, innerW * 0.4, p));
      ly += step;
    }
    if (more > 0) out.push(`<text x="${n(lx)}" y="${n(ly + 13)}" font-size="12" fill="${p.fgMuted}">+${more} more</text>`);
  }
  return out.join("");
}

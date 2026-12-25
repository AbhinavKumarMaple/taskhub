/**
 * Chart maths and the chart data text (docs/canvas/SPEC.md 8.7 and 8.17). Drawing is Taskhub's own
 * SVG code; there is no chart library.
 */
import type { ChartProps, ChartSeries } from "./types";

const MIN_TICKS = 4;
const MAX_TICKS = 6;

/** 4 to 6 tick values at round numbers (1, 2 or 5 times a power of ten). Bars always include zero. */
export function chartTicks(min: number, max: number, opts: { includeZero?: boolean } = {}): number[] {
  let lo = Math.min(min, max);
  let hi = Math.max(min, max);
  if (!Number.isFinite(lo) || !Number.isFinite(hi)) return [0, 1, 2, 3];
  if (opts.includeZero) {
    lo = Math.min(lo, 0);
    hi = Math.max(hi, 0);
  }
  if (lo === hi) {
    const pad = Math.abs(lo) || 1;
    if (lo >= 0) hi = lo + pad;
    else lo = hi - pad;
  }

  // Walk the round steps upward until the ticks that cover the range are few enough.
  const exponent = Math.floor(Math.log10((hi - lo) / MAX_TICKS));
  for (let e = exponent; e <= exponent + 2; e++) {
    for (const m of [1, 2, 5]) {
      const step = m * 10 ** e;
      let first = Math.floor(lo / step);
      let last = Math.ceil(hi / step);
      if (last - first + 1 > MAX_TICKS) continue;
      // Too few happens when the range sits badly on the grid: add ticks away from zero.
      while (last - first + 1 < MIN_TICKS) {
        if (hi <= 0 && lo < 0) first--;
        else last++;
      }
      const digits = Math.min(20, Math.max(0, -e));
      const ticks: number[] = [];
      for (let i = first; i <= last; i++) ticks.push(Number((i * step).toFixed(digits)) + 0);
      return ticks;
    }
  }
  return [lo, hi];
}

/** A value with its unit in the given locale: `2,100 ms`. */
export function formatChartValue(value: number, unit?: string, locale?: string): string {
  const text = new Intl.NumberFormat(locale, { maximumFractionDigits: 2 }).format(value);
  if (!unit) return text;
  return unit === "%" ? `${text}%` : `${text} ${unit}`;
}

/** A value in the short form of the locale: `1T`, `500B`, `2.5M`. */
export function formatCompact(value: number, locale?: string): string {
  return new Intl.NumberFormat(locale, { notation: "compact", maximumFractionDigits: 2 }).format(value);
}

/**
 * The labels of the y axis, each at most `maxChars` long where that can be had. In full with the
 * unit while the longest one fits. Then without the unit, which the chart prints once above the
 * axis and which is returned as `unit`. Then in the short form.
 */
export function axisLabels(ticks: readonly number[], unit: string | undefined, maxChars: number, locale?: string): { labels: string[]; unit: string | null } {
  const fits = (labels: string[]) => Math.max(...labels.map((l) => l.length)) <= maxChars;
  const full = ticks.map((t) => formatChartValue(t, unit, locale));
  if (fits(full)) return { labels: full, unit: null };
  const bare = ticks.map((t) => formatChartValue(t, undefined, locale));
  if (unit && fits(bare)) return { labels: bare, unit };
  return { labels: ticks.map((t) => formatCompact(t, locale)), unit: unit || null };
}

/** A text cut in the middle, so both of its ends stay: `Store nu…er 12`. */
export function clipMiddle(text: string, chars: number): string {
  if (text.length <= chars) return text;
  const keep = Math.max(2, chars - 1);
  const head = Math.ceil(keep * 0.6);
  return `${text.slice(0, head).trimEnd()}…${text.slice(text.length - (keep - head)).trimStart()}`;
}

/**
 * Axis labels cut to `chars` characters so that they still differ. Labels such as "Store number 12
 * in the north" share their start and their end: the shared parts give way first, and the part that
 * tells the labels apart stays whole, `Store numb…12…`.
 */
export function distinctLabels(labels: readonly string[], chars: number): string[] {
  if (labels.every((l) => l.length <= chars)) return [...labels];
  const shortest = Math.min(...labels.map((l) => l.length));
  let p = 0;
  while (labels.length > 1 && p < shortest && labels.every((l) => l[p] === labels[0][p])) p++;
  let s = 0;
  while (labels.length > 1 && s < shortest - p && labels.every((l) => l[l.length - 1 - s] === labels[0][labels[0].length - 1 - s])) s++;
  if (p + s === 0) return labels.map((l) => clipMiddle(l, chars));
  const prefix = labels[0].slice(0, p);
  const suffix = s ? labels[0].slice(-s) : "";
  const middles = labels.map((l) => l.slice(p, l.length - s));
  const widest = Math.max(...middles.map((m) => m.length));
  const room = chars - widest;
  // The part that differs is itself too long: it gets all the room, between marks for what went.
  if (room < (prefix ? 1 : 0) + (suffix ? 1 : 0) + 2) return middles.map((m) => `${prefix ? "…" : ""}${clipMiddle(m, Math.max(2, chars - 2))}${suffix ? "…" : ""}`);
  const headRoom = room - (suffix ? 1 : 0);
  const head = prefix.length <= headRoom ? prefix : `${prefix.slice(0, headRoom - 1).trimEnd()}…`;
  const tailRoom = chars - head.length - widest;
  const tail = suffix.length <= tailRoom ? suffix : tailRoom >= 4 ? `${suffix.slice(0, tailRoom - 1).trimEnd()}…` : suffix ? "…" : "";
  return middles.map((m) => `${head}${m}${tail}`);
}

/**
 * How many of the legend's entries fit in `maxRows` rows of `width` px, wrapping like words, when an
 * entry that does not fit makes room for a "+N more" mark of `moreWidth` px.
 */
export function legendFit(widths: readonly number[], width: number, maxRows: number, gap: number, moreWidth: number): { shown: number; rows: number } {
  const rows = (count: number, tail: number) => {
    let n = 1;
    let x = 0;
    for (const w of [...widths.slice(0, count), ...(tail ? [tail] : [])]) {
      const item = Math.min(w, width);
      if (x > 0 && x + item > width) {
        n++;
        x = 0;
      }
      x += item + gap;
    }
    return n;
  };
  const all = rows(widths.length, 0);
  if (all <= maxRows) return { shown: widths.length, rows: all };
  let shown = widths.length - 1;
  while (shown > 1 && rows(shown, moreWidth) > maxRows) shown--;
  return { shown, rows: Math.min(maxRows, rows(shown, moreWidth)) };
}

const CHART_NAMES = { bar: "Bar chart", line: "Line chart", pie: "Pie chart" } as const;
const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** The accessible name of a chart: `Bar chart: Largest paint by page, 2 series, 2 labels`. */
export function chartLabel(chart: ChartProps): string {
  const name = CHART_NAMES[chart.chart] ?? "Chart";
  const head = chart.title ? `${name}: ${chart.title}` : name;
  return `${head}, ${count(chart.series.length, "series", "series")}, ${count(chart.labels.length, "label", "labels")}`;
}

export type ChartData = { labels: string[]; series: Pick<ChartSeries, "name" | "values">[] };
/** `error` names the line: `Line 3 has 2 values, expected 3`. */
export type ChartDataResult = ({ ok: true } & ChartData) | { ok: false; error: string };

/** One comma-separated line. A cell in double quotes may hold commas, and `""` is a quote. */
function splitCommas(line: string): string[] {
  const cells: string[] = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quoted) {
      if (ch !== '"') cell += ch;
      else if (line[i + 1] === '"') {
        cell += '"';
        i++;
      } else quoted = false;
    } else if (ch === '"' && cell.trim() === "") {
      cell = "";
      quoted = true;
    } else if (ch === ",") {
      cells.push(cell);
      cell = "";
    } else cell += ch;
  }
  cells.push(cell);
  return cells.map((c) => c.trim());
}

const unquote = (cell: string) => (/^".*"$/.test(cell) ? cell.slice(1, -1).replaceAll('""', '"') : cell);
const GROUPED = /^[-+]?\d{1,3}(,\d{3})+(\.\d+)?$/;

/**
 * Reads the inspector's data text. The first line is an empty cell and the series names, and each
 * further line is a label and its values. Cells split on tabs when a line has one, otherwise on commas.
 */
export function parseChartData(text: string): ChartDataResult {
  const lines = text.split(/\r\n|\r|\n/);
  let names: string[] | null = null;
  const labels: string[] = [];
  const values: number[][] = [];
  for (let n = 1; n <= lines.length; n++) {
    const line = lines[n - 1];
    if (!line.trim()) continue;
    const tabbed = line.includes("\t");
    const cells = tabbed ? line.split("\t").map((c) => unquote(c.trim())) : splitCommas(line);
    if (!names) {
      names = cells.slice(1);
      if (!names.length || names.some((name) => !name))
        return { ok: false, error: `Line ${n} needs a name for each series, after an empty first cell` };
      continue;
    }
    const [label, ...rest] = cells;
    if (!label) return { ok: false, error: `Line ${n} has no label` };
    if (rest.length !== names.length)
      return { ok: false, error: `Line ${n} has ${count(rest.length, "value", "values")}, expected ${names.length}` };
    const row: number[] = [];
    for (const cell of rest) {
      // In a paste from a spreadsheet a comma inside a number is a group mark.
      const value = cell === "" ? NaN : Number(tabbed && GROUPED.test(cell) ? cell.replaceAll(",", "") : cell);
      if (!Number.isFinite(value)) return { ok: false, error: `Line ${n}: "${cell}" is not a number` };
      row.push(value);
    }
    labels.push(label);
    values.push(row);
  }
  if (!names) return { ok: false, error: "The first line holds the series names, after an empty first cell" };
  if (!labels.length) return { ok: false, error: "Add a line for each label: the label, then one value for each series" };
  return { ok: true, labels, series: names.map((name, i) => ({ name, values: values.map((row) => row[i]) })) };
}

const oneCell = (text: string) => text.replace(/[\t\r\n]+/g, " ");

/** The data text for a chart, tab-separated, as `parseChartData` reads it. */
export function chartDataText(chart: ChartData): string {
  const header = ["", ...chart.series.map((s) => oneCell(s.name))].join("\t");
  const rows = chart.labels.map((label, i) => [oneCell(label), ...chart.series.map((s) => String(s.values[i] ?? 0))].join("\t"));
  return [header, ...rows].join("\n");
}

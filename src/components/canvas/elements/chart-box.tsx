import { axisLabels, chartLabel, chartTicks, distinctLabels, formatChartValue, formatCompact, legendFit } from "@/lib/canvas/chart";
import { chartColor, isCanvasColor } from "@/lib/canvas/colors";
import { CHART_TYPES, withDefaults, type ChartProps } from "@/lib/canvas/types";
import { OpenInDialog } from "./open-in-dialog";
import { oneOf, type ElementBoxProps } from "./shared";

/** Chart text is 12 px. Widths are estimated, because the server cannot measure text. */
const CHAR = 6.6;
const DASHES = [undefined, "6 3", "2 3", "8 3 2 3", "1 4", "10 4"];
const TEXT = { fontSize: 12, fill: "var(--fg-muted)" } as const;

const swatch = (index: number, own?: unknown) => `var(--sw-${chartColor(index, isCanvasColor(own) ? own : null)})`;
/** Text on a swatch: the three light swatches of the light theme take dark text, to keep 4.5 to 1. */
const LIGHT_SWATCHES: readonly string[] = ["green", "amber", "teal"];
const onSwatch = (index: number) => (LIGHT_SWATCHES.includes(chartColor(index)) ? "var(--cv-on-light)" : "var(--cv-on-deep)");
/** A number as it is printed in `chars` characters: in full, or in the short form when that is too long. */
const fitValue = (v: number, chars: number) => {
  const full = formatChartValue(v);
  return full.length <= chars ? full : clip(formatCompact(v), chars);
};
/** Digits are wider than the average letter, and a tick label is mostly digits. */
const AXIS_CHAR = 7.4;
/** Tick labels on the y axis are at least this far apart. */
const TICK_GAP = 14;
const clip = (text: string, chars: number) => (text.length > chars ? `${text.slice(0, Math.max(1, chars - 1))}…` : text);
const r1 = (n: number) => Math.round(n * 10) / 10;

type Drawn = { chart: ChartProps; unit: string; w: number; h: number };

/** Bars and lines share the axes: 4 to 6 round ticks, grid lines, and x labels that turn or thin out when they do not fit. */
function AxisChart({ chart, unit, w, h }: Drawn) {
  const bar = chart.chart === "bar";
  const stacked = bar && chart.stacked === true && chart.series.length > 1;
  const n = chart.labels.length;
  const fmt = (v: number) => formatChartValue(v, unit);

  let min = Infinity;
  let max = -Infinity;
  for (let i = 0; i < n; i++) {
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

  const bars = bar ? n * (stacked ? 1 : chart.series.length) : 0;
  const printValues = bar && bars <= 12;
  // The axis gets at most 30 percent of the width. Labels that would need more lose their unit, which
  // is then printed once above the axis, and after that take the short form (1T, 500B).
  const axis = axisLabels(ticks, unit, Math.max(2, Math.floor((w * 0.3 - 10) / AXIS_CHAR)));
  let left = Math.min(w * 0.4, Math.max(...axis.labels.map((l) => l.length)) * AXIS_CHAR + 10);
  let plotW = Math.max(20, w - left - 8);
  let band = plotW / n;
  const longest = Math.max(...chart.labels.map((l) => l.length));
  const turned = longest * CHAR > band - 6;
  const turnedChars = Math.min(longest, 14);
  if (turned) {
    // A turned label hangs to the left of its tick. The first one needs that room inside the chart.
    const need = Math.min(w * 0.4, turnedChars * CHAR * 0.71 + 4 - band / 2);
    if (need > left) {
      left = need;
      plotW = Math.max(20, w - left - 8);
      band = plotW / n;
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

  return (
    <svg role="img" aria-label={chartLabel(chart)} viewBox={`0 0 ${w} ${h}`} width="100%" height="100%" preserveAspectRatio="xMidYMid meet" className="block">
      {axis.unit && (
        <text x={0} y={11} {...TEXT}>
          {axis.unit}
        </text>
      )}
      {ticks.map((t, i) => (
        <g key={t}>
          <line x1={left} x2={left + plotW} y1={r1(y(t))} y2={r1(y(t))} stroke={t === 0 && lo < 0 ? "var(--border-strong)" : "var(--border)"} strokeWidth={1} />
          {i % tickEvery === 0 && (
            <text x={left - 6} y={r1(y(t))} dy="0.32em" textAnchor="end" {...TEXT}>
              <title>{fmt(t)}</title>
              {axis.labels[i]}
            </text>
          )}
        </g>
      ))}
      {chart.labels.map((label, i) =>
        i % every === 0 ? (
          <text
            key={i}
            x={r1(cx(i))}
            y={top + plotH + 14}
            textAnchor={turned ? "end" : "middle"}
            transform={turned ? `rotate(-45 ${r1(cx(i))} ${top + plotH + 10})` : undefined}
            {...TEXT}
          >
            <title>{label}</title>
            {turned ? shownLabels[i] : clip(label, Math.max(2, Math.floor((band - 6) / CHAR)))}
          </text>
        ) : null,
      )}
      {bar &&
        chart.labels.map((label, i) => {
          let up = 0;
          let down = 0;
          return chart.series.map((s, si) => {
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
            return (
              <g key={`${i}-${si}`}>
                <rect x={r1(x + 1)} y={r1(y1)} width={r1(Math.max(1, barW - 2))} height={r1(Math.max(height, v === 0 ? 0 : 1))} rx={2} fill={swatch(si, s.color)}>
                  <title>{`${label}, ${s.name}: ${fmt(v)}`}</title>
                </rect>
                {printValues && !stacked && (
                  <text x={r1(x + barW / 2)} y={r1(v >= 0 ? y1 - 5 : y1 + height + 13)} textAnchor="middle" fontSize={12} fill="var(--fg)">
                    {fitValue(v, Math.max(3, Math.floor((barW + 4) / CHAR)))}
                  </text>
                )}
              </g>
            );
          });
        })}
      {printValues &&
        stacked &&
        chart.labels.map((_, i) => {
          // One number for each stack: its total, above the bars that rise and below a stack that only falls.
          const values = chart.series.map((s) => s.values[i] ?? 0);
          const total = values.reduce((sum, v) => sum + v, 0);
          const up = values.reduce((sum, v) => sum + Math.max(0, v), 0);
          const down = values.reduce((sum, v) => sum + Math.min(0, v), 0);
          return (
            <text key={i} x={r1(cx(i))} y={r1(up > 0 || down === 0 ? y(up) - 5 : y(down) + 13)} textAnchor="middle" fontSize={12} fill="var(--fg)">
              {fitValue(total, Math.max(3, Math.floor((groupW + 4) / CHAR)))}
            </text>
          );
        })}
      {!bar &&
        chart.series.map((s, si) => (
          <g key={si} stroke={swatch(si, s.color)} fill={swatch(si, s.color)}>
            <path
              d={s.values.map((v, i) => `${i ? "L" : "M"} ${r1(cx(i))},${r1(y(v))}`).join(" ")}
              fill="none"
              strokeWidth={2}
              strokeDasharray={DASHES[si % DASHES.length]}
              strokeLinejoin="round"
              strokeLinecap="round"
            />
            {s.values.map((v, i) => (
              <circle key={i} cx={r1(cx(i))} cy={r1(y(v))} r={3} stroke="var(--surface)" strokeWidth={1}>
                <title>{`${chart.labels[i]}, ${s.name}: ${fmt(v)}`}</title>
              </circle>
            ))}
          </g>
        ))}
    </svg>
  );
}

/** The room a slice label takes: two lines of 12 px text, centred on its point. */
const PIE_LABEL_H = 30;
const PIE_CHAR = 7.2;

/** Where each slice runs, where its label would sit, and which labels are drawn. */
function pieSlices(labels: readonly string[], values: readonly number[], total: number, cx: number, cy: number, r: number) {
  let angle = 0;
  const slices = labels.map((label, i) => {
    const v = Math.max(0, values[i] ?? 0);
    const share = total > 0 ? v / total : 0;
    const start = angle;
    const end = (angle += share * 2 * Math.PI);
    const mid = (start + end) / 2;
    const text = clip(label, 10);
    return { label, i, v, share, start, end, text, x: cx + r * 0.62 * Math.sin(mid), y: cy - r * 0.62 * Math.cos(mid), half: (Math.max(text.length, 3) * PIE_CHAR) / 2 };
  });
  // Slices of 5 percent or more carry their label. The largest are placed first, and a label that
  // would lie on one already placed is left out: the legend and the slice's title still name it.
  const labelled = new Set<number>();
  if (r >= 48) {
    const placed: typeof slices = [];
    for (const s of [...slices].filter((s) => s.share >= 0.05).sort((a, b) => b.share - a.share || a.i - b.i)) {
      if (placed.some((p) => Math.abs(p.x - s.x) < p.half + s.half && Math.abs(p.y - s.y) < PIE_LABEL_H)) continue;
      placed.push(s);
      labelled.add(s.i);
    }
  }
  return { slices, labelled };
}

/** Slices start at 12 o'clock and run clockwise in data order, 2 px apart. */
function PieChart({ chart, unit, w, h }: Drawn) {
  const values = chart.series[0]?.values ?? [];
  const total = values.reduce((sum, v) => sum + Math.max(0, v), 0);
  const size = Math.min(w, h);
  const cx = w / 2;
  const cy = h / 2;
  const r = Math.max(4, size / 2 - 2);
  const point = (angle: number, radius: number) => `${r1(cx + radius * Math.sin(angle))},${r1(cy - radius * Math.cos(angle))}`;

  const { slices, labelled } = pieSlices(chart.labels, values, total, cx, cy, r);

  return (
    <svg role="img" aria-label={chartLabel(chart)} viewBox={`0 0 ${w} ${h}`} width="100%" height="100%" preserveAspectRatio="xMidYMid meet" className="block">
      {slices.map(({ label, i, v, share, start, end, text, x, y }) => {
        if (share <= 0) return null;
        const title = <title>{`${label}: ${formatChartValue(v, unit)}, ${formatChartValue(r1(share * 100))}%`}</title>;
        const fill = swatch(i);
        return (
          <g key={i}>
            {share >= 0.9999 ? (
              <circle cx={cx} cy={cy} r={r} fill={fill}>
                {title}
              </circle>
            ) : (
              <path
                d={`M ${r1(cx)},${r1(cy)} L ${point(start, r)} A ${r1(r)} ${r1(r)} 0 ${share > 0.5 ? 1 : 0} 1 ${point(end, r)} Z`}
                fill={fill}
                stroke="var(--surface)"
                strokeWidth={2}
                strokeLinejoin="round"
              >
                {title}
              </path>
            )}
            {labelled.has(i) && (
              <text textAnchor="middle" fontSize={12} fontWeight={600} fill={onSwatch(i)} pointerEvents="none">
                <tspan x={r1(x)} y={r1(y - 2)}>
                  {text}
                </tspan>
                <tspan x={r1(x)} dy="1.15em">
                  {Math.round(share * 100)}%
                </tspan>
              </text>
            )}
          </g>
        );
      })}
    </svg>
  );
}

const LEGEND_ROW = 18;
const LEGEND_GAP = 12;
const MORE_W = 64;

type LegendItem = { name: string; color: string; dash: string | undefined };

function legendItems(chart: ChartProps, unit: string, pie: boolean): LegendItem[] {
  return pie
    ? chart.labels.map((label, i) => ({ name: `${label}: ${formatChartValue(chart.series[0]?.values[i] ?? 0, unit)}`, color: swatch(i), dash: undefined }))
    : chart.series.map((s, i) => ({ name: s.name, color: swatch(i, s.color), dash: chart.chart === "line" ? DASHES[i % DASHES.length] : undefined }));
}

/**
 * The legend names every series. Under a bar or line chart it wraps to as many rows as it needs, up
 * to `maxRows`, and beside a pie it is one column. What does not fit is counted in a last "+N more"
 * entry, so nothing is left out without a word: the data table lists them all.
 */
function Legend({ items, shown, line, pie, tight }: { items: LegendItem[]; shown: number; line: boolean; pie: boolean; tight?: boolean }) {
  const more = items.slice(shown);
  return (
    <ul
      className={
        pie
          ? `flex min-h-0 w-2/5 shrink-0 flex-col justify-center overflow-hidden${tight ? "" : " gap-1"}`
          : "flex shrink-0 flex-wrap gap-x-3 pb-1"
      }
    >
      {items.slice(0, shown).map((item, i) => (
        <li key={i} className="flex max-w-full min-w-0 items-center gap-1.5 text-xs leading-[18px] text-fg-muted" title={item.name}>
          {line ? (
            <svg aria-hidden width="18" height="8" className="shrink-0">
              <line x1="0" x2="18" y1="4" y2="4" stroke={item.color} strokeWidth="2" strokeDasharray={item.dash} />
            </svg>
          ) : (
            <span aria-hidden className="size-2.5 shrink-0 rounded-[2px]" style={{ backgroundColor: item.color }} />
          )}
          <span className="truncate">{item.name}</span>
        </li>
      ))}
      {more.length > 0 && (
        <li className="shrink-0 text-xs leading-[18px] text-fg-muted" title={more.map((m) => m.name).join(", ")}>
          +{more.length} more
        </li>
      )}
    </ul>
  );
}

function DataTable({ chart, unit }: { chart: ChartProps; unit: string }) {
  return (
    <table className="w-full border-collapse text-left text-xs">
      <caption className="sr-only">{chart.title || "Chart data"}</caption>
      <thead>
        <tr>
          <td className="border-b border-border px-2 py-1" />
          {chart.series.map((s, i) => (
            <th key={i} scope="col" className="border-b border-border px-2 py-1 text-right font-medium">
              {s.name}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {chart.labels.map((label, i) => (
          <tr key={i}>
            <th scope="row" className="border-b border-border px-2 py-1 font-medium">
              {label}
            </th>
            {chart.series.map((s, si) => (
              <td key={si} className="border-b border-border px-2 py-1 text-right tabular-nums">
                {formatChartValue(s.values[i] ?? 0, unit)}
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

const PAD = 12;
const TITLE_H = 24;
const DATA_H = 26;

/** The height a chart of this element has for its picture and its legend. */
const roomOf = (chart: { h: number; title?: string }) => Math.max(40, chart.h - 2 * PAD - (chart.title ? TITLE_H : 0) - DATA_H);

/**
 * A bar, line or pie chart drawn as Taskhub's own SVG by the rules of docs/canvas/SPEC.md 8.17, with
 * the numbers in a real table under "Show data".
 */
export function ChartBox({ element, semantics, interactive }: ElementBoxProps<"chart">) {
  const el = withDefaults(element);
  const type = oneOf(CHART_TYPES, el.chart, "bar");
  const chart: ChartProps = { ...el, chart: type };
  const pie = type === "pie";
  const legend = pie || el.series.length > 1;
  const innerW = Math.max(40, el.w - 2 * PAD);
  const room = roomOf(el);
  const items = legend ? legendItems(chart, el.unit, pie) : [];
  // Widths are estimates, so the rows are only reserved, never cut: a legend that turns out taller
  // takes the height from the picture, which scales to what is left.
  const fit = pie
    ? { shown: items.length <= Math.floor(room / LEGEND_ROW) ? items.length : Math.max(1, Math.floor(room / LEGEND_ROW) - 1), rows: 0 }
    : legendFit(
        items.map((item) => (type === "line" ? 18 : 10) + 6 + Math.ceil(item.name.length * CHAR)),
        innerW,
        Math.max(1, Math.floor((room * 0.4) / LEGEND_ROW)),
        LEGEND_GAP,
        MORE_W,
      );
  const innerH = Math.max(40, room - (legend && !pie ? fit.rows * LEGEND_ROW + 4 : 0));
  const drawn = { chart, unit: el.unit, w: pie ? Math.round(innerW * 0.6) : innerW, h: innerH };

  const picture = (
    <>
      {el.title && (
        <div className="shrink-0 truncate text-[14px] leading-6 font-semibold" title={el.title}>
          {el.title}
        </div>
      )}
      {legend && !pie && <Legend items={items} shown={fit.shown} line={type === "line"} pie={false} />}
      <div className={pie ? "flex min-h-0 flex-1 gap-3" : "min-h-0 flex-1"}>
        <div className="min-h-0 min-w-0 flex-1">{pie ? <PieChart {...drawn} /> : <AxisChart {...drawn} />}</div>
        {pie && <Legend items={items} shown={fit.shown} line={false} pie tight={items.length * (LEGEND_ROW + 4) > room} />}
      </div>
    </>
  );
  const table = <DataTable chart={chart} unit={el.unit} />;
  const body = (
    <>
      {picture}
      <details className="group/data cv-near shrink-0">
        <summary className="inline-flex h-[26px] cursor-pointer list-none items-center rounded text-xs font-medium text-fg-muted hover:text-fg [&::-webkit-details-marker]:hidden">
          <span className="group-open/data:hidden">Show data</span>
          <span className="hidden group-open/data:inline">Hide data</span>
        </summary>
        <div className="absolute inset-x-3 top-3 bottom-[38px] overflow-auto rounded border border-border bg-surface">{table}</div>
      </details>
      {interactive && (
        <OpenInDialog label={`Open chart: ${el.title || chartLabel(chart)}`} title={el.title || "Chart"} className="cv-far absolute inset-0">
          <div className="flex flex-col gap-3 pb-3">
            <div className="flex flex-col" style={{ aspectRatio: `${el.w} / ${el.h}` }}>
              {picture}
            </div>
            {table}
          </div>
        </OpenInDialog>
      )}
    </>
  );
  const box = "cv-hairline relative flex h-full w-full flex-col overflow-hidden rounded-lg bg-surface p-3";
  return semantics === "document" ? <figure className={box}>{body}</figure> : <div className={box}>{body}</div>;
}

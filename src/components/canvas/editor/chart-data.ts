/**
 * The Data field of a chart (docs/canvas/SPEC.md 8.7): the text is read by `parseChartData`, and the
 * limits the server would refuse are said here first, in the editor's own words.
 */
import { parseChartData, type ChartDataResult } from "@/lib/canvas/chart";
import { MAX_CHART_LABEL, MAX_CHART_LABELS, MAX_CHART_POINTS, MAX_CHART_SERIES, MAX_CHART_VALUE, MAX_PIE_LABELS } from "@/lib/canvas/limits";
import type { ChartType } from "@/lib/canvas/types";

/** The labels and series of a chart of this type from its data text, or the sentence that says what is wrong. */
export function chartDataFor(type: ChartType, text: string): ChartDataResult {
  const data = parseChartData(text);
  if (!data.ok) return data;
  const fail = (error: string): ChartDataResult => ({ ok: false, error });
  const { labels, series } = data;
  if (labels.length > MAX_CHART_LABELS) return fail(`A chart takes at most ${MAX_CHART_LABELS} labels; this has ${labels.length}.`);
  if (series.length > MAX_CHART_SERIES) return fail(`A chart takes at most ${MAX_CHART_SERIES} series; this has ${series.length}.`);
  if (labels.length * series.length > MAX_CHART_POINTS) return fail(`A chart holds at most ${MAX_CHART_POINTS} values; this has ${labels.length * series.length}.`);
  const long = [...labels, ...series.map((s) => s.name)].find((name) => name.length > MAX_CHART_LABEL);
  if (long !== undefined) return fail(`"${long.slice(0, 24)}…" is too long. A label takes at most ${MAX_CHART_LABEL} characters.`);
  if (series.some((s) => s.values.some((v) => Math.abs(v) > MAX_CHART_VALUE))) return fail("A value must be between -1e12 and 1e12.");
  if (type === "pie") {
    if (series.length !== 1) return fail("A pie chart takes one series.");
    if (labels.length > MAX_PIE_LABELS) return fail(`A pie chart takes at most ${MAX_PIE_LABELS} labels; this has ${labels.length}.`);
    if (series[0].values.some((v) => v < 0)) return fail("A pie chart cannot hold a negative value.");
    if (!(series[0].values.reduce((a, b) => a + b, 0) > 0)) return fail("The values of a pie chart must add up to more than zero.");
  }
  return data;
}

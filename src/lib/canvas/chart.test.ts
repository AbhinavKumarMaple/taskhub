import { describe, expect, it } from "vitest";
import { axisLabels, chartDataText, chartLabel, chartTicks, clipMiddle, distinctLabels, formatChartValue, formatCompact, legendFit, parseChartData } from "./chart";

const isRound = (step: number) => {
  const mantissa = step / 10 ** Math.floor(Math.log10(step));
  return [1, 2, 5].some((m) => Math.abs(mantissa - m) < 1e-9);
};
const stepOf = (ticks: number[]) => ticks[1] - ticks[0];

describe("chartTicks", () => {
  it("gives 4 to 6 ticks at round numbers that cover the range", () => {
    const ranges: [number, number][] = [
      [0, 4200],
      [1300, 4200],
      [0, 1],
      [0.2, 0.9],
      [-40, 120],
      [5, 14.5],
      [97, 103],
      [0, 1e12],
      [-1e12, 1e12],
      [0.001, 0.004],
      [3, 3],
      [0, 0],
      [-7, -7],
    ];
    for (const [min, max] of ranges) {
      const ticks = chartTicks(min, max);
      expect(ticks.length, `${min}..${max}`).toBeGreaterThanOrEqual(4);
      expect(ticks.length, `${min}..${max}`).toBeLessThanOrEqual(6);
      expect(ticks[0], `${min}..${max}`).toBeLessThanOrEqual(min);
      expect(ticks[ticks.length - 1], `${min}..${max}`).toBeGreaterThanOrEqual(max);
      expect(isRound(stepOf(ticks)), `${min}..${max} step ${stepOf(ticks)}`).toBe(true);
      for (let i = 2; i < ticks.length; i++) expect(ticks[i] - ticks[i - 1]).toBeCloseTo(stepOf(ticks), 9);
    }
  });

  it("returns the expected values for plain ranges", () => {
    expect(chartTicks(0, 4200)).toEqual([0, 1000, 2000, 3000, 4000, 5000]);
    expect(chartTicks(0, 1)).toEqual([0, 0.2, 0.4, 0.6, 0.8, 1]);
    expect(chartTicks(-40, 120)).toEqual([-50, 0, 50, 100, 150]);
  });

  it("includes zero for bars", () => {
    expect(chartTicks(1300, 4200, { includeZero: true })[0]).toBe(0);
    const negative = chartTicks(-900, -300, { includeZero: true });
    expect(negative[negative.length - 1]).toBe(0);
    expect(chartTicks(1300, 4200)[0]).toBeGreaterThan(0);
  });

  it("prints no float noise", () => {
    for (const t of chartTicks(0.1, 0.7)) expect(String(t).length).toBeLessThanOrEqual(4);
  });
});

describe("formatChartValue and chartLabel", () => {
  it("prints the value with group marks and the unit", () => {
    expect(formatChartValue(2100, "ms", "en-US")).toBe("2,100 ms");
    expect(formatChartValue(2100, undefined, "en-US")).toBe("2,100");
    expect(formatChartValue(45.5, "%", "en-US")).toBe("45.5%");
  });

  it("names the chart", () => {
    const series = [
      { name: "Before", values: [2400, 4200] },
      { name: "After", values: [1300, 2100] },
    ];
    expect(chartLabel({ chart: "bar", title: "Largest paint by page", labels: ["Home", "Checkout"], series })).toBe(
      "Bar chart: Largest paint by page, 2 series, 2 labels",
    );
    expect(chartLabel({ chart: "pie", labels: ["Home"], series: [series[0]] })).toBe("Pie chart, 1 series, 1 label");
  });
});

describe("parseChartData", () => {
  const expected = {
    ok: true,
    labels: ["Home", "Checkout"],
    series: [
      { name: "Before", values: [2400, 4200] },
      { name: "After", values: [1300, 2100] },
    ],
  };

  it("reads tab-separated cells, as a spreadsheet pastes them", () => {
    expect(parseChartData("\tBefore\tAfter\nHome\t2400\t1300\nCheckout\t4200\t2100")).toEqual(expected);
  });

  it("reads comma-separated cells", () => {
    expect(parseChartData(",Before,After\nHome,2400,1300\nCheckout, 4200 , 2100\n")).toEqual(expected);
  });

  it("keeps a comma inside a quoted cell", () => {
    const r = parseChartData(',"Before, cold","After ""warm"""\n"Home, signed in",1,2');
    expect(r).toEqual({
      ok: true,
      labels: ["Home, signed in"],
      series: [
        { name: "Before, cold", values: [1] },
        { name: 'After "warm"', values: [2] },
      ],
    });
  });

  it("treats a comma in a tab-separated number as a group mark", () => {
    expect(parseChartData("\tBefore\tAfter\r\nHome\t2,400\t1,300\r\nCheckout\t4,200.5\t-2,100")).toEqual({
      ...expected,
      series: [
        { name: "Before", values: [2400, 4200.5] },
        { name: "After", values: [1300, -2100] },
      ],
    });
  });

  it("names the line that is wrong", () => {
    expect(parseChartData(",A,B,C\nHome,1,2,3\nCheckout,1,2")).toEqual({ ok: false, error: "Line 3 has 2 values, expected 3" });
    expect(parseChartData(",A\n\nHome,1\nCheckout,1,2")).toEqual({ ok: false, error: "Line 4 has 2 values, expected 1" });
    expect(parseChartData(",A\nHome,fast")).toEqual({ ok: false, error: 'Line 2: "fast" is not a number' });
    expect(parseChartData(",A\nHome,")).toEqual({ ok: false, error: 'Line 2: "" is not a number' });
    expect(parseChartData(",A\n,3")).toEqual({ ok: false, error: "Line 2 has no label" });
    expect(parseChartData("Page")).toMatchObject({ ok: false, error: expect.stringContaining("Line 1") });
    expect(parseChartData("")).toMatchObject({ ok: false });
    expect(parseChartData(",A")).toMatchObject({ ok: false });
  });

  it("reads back the text it writes", () => {
    const data = { labels: ["Home", "Check, out"], series: [{ name: "Before", values: [2400, -0.5] }, { name: "After", values: [1300, 1e12] }] };
    const text = chartDataText(data);
    expect(text).toBe("\tBefore\tAfter\nHome\t2400\t1300\nCheck, out\t-0.5\t1000000000000");
    expect(parseChartData(text)).toEqual({ ok: true, ...data });
  });
});

describe("axisLabels", () => {
  it("prints ticks in full with the unit while they fit", () => {
    expect(axisLabels([0, 1000, 2000], "ms", 12, "en-US")).toEqual({ labels: ["0 ms", "1,000 ms", "2,000 ms"], unit: null });
    expect(axisLabels([0, 50, 100], "%", 6, "en-US")).toEqual({ labels: ["0%", "50%", "100%"], unit: null });
  });

  it("drops the unit first, and hands it back to be printed once", () => {
    expect(axisLabels([0, 500_000, 1_000_000], "requests/min", 12, "en-US")).toEqual({ labels: ["0", "500,000", "1,000,000"], unit: "requests/min" });
  });

  it("takes the short form when the number alone is too long, so no tick loses its leading digits", () => {
    const big = axisLabels([0, 2e11, 4e11, 6e11, 8e11, 1e12], "requests", 12, "en-US");
    expect(big.unit).toBe("requests");
    expect(big.labels).toEqual(["0", "200B", "400B", "600B", "800B", "1T"]);
    expect(new Set(big.labels).size).toBe(6);
    expect(axisLabels([0, 2e11, 4e11], undefined, 6, "en-US")).toEqual({ labels: ["0", "200B", "400B"], unit: null });
    expect(formatCompact(2_500_000, "en-US")).toBe("2.5M");
  });
});

describe("labels cut for the axis", () => {
  it("clipMiddle keeps both ends", () => {
    expect(clipMiddle("Checkout", 14)).toBe("Checkout");
    expect(clipMiddle("Store number 12", 14)).toBe("Store nu…er 12");
    expect(clipMiddle("Store number 12", 14).length).toBeLessThanOrEqual(14);
  });

  it("distinctLabels keeps the part that tells thirty labels apart, wherever it sits", () => {
    for (const make of [
      (i: number) => `Store number ${i + 1} in the north`,
      (i: number) => `Store number ${i + 1}`,
      (i: number) => `${i + 1} is the number of the store`,
    ]) {
      const labels = distinctLabels(Array.from({ length: 30 }, (_, i) => make(i)), 14);
      expect(new Set(labels).size).toBe(30);
      for (const l of labels) expect(l.length).toBeLessThanOrEqual(14);
    }
    expect(distinctLabels(["Store number 7 in the north", "Store number 12 in the north"], 14)).toEqual(["Store numb…7…", "Store numb…12…"]);
    expect(distinctLabels(["Home", "Checkout"], 14)).toEqual(["Home", "Checkout"]);
    // Nothing in common: each label keeps its own two ends.
    expect(distinctLabels(["Checkout page before the redesign", "A very long label of another kind"], 14)).toEqual(["Checkout…esign", "A very l…kind"]);
    // The part that differs is itself too long.
    const long = distinctLabels(["Page: the checkout flow after the redesign (web)", "Page: the returns flow before the redesign (web)"], 14);
    expect(new Set(long).size).toBe(2);
    for (const l of long) expect(l.length).toBeLessThanOrEqual(14);
  });
});

describe("legendFit", () => {
  it("wraps to as many rows as the entries need", () => {
    expect(legendFit([100, 100, 100], 400, 3, 12, 64)).toEqual({ shown: 3, rows: 1 });
    expect(legendFit([200, 200, 200, 200, 200, 200], 456, 3, 12, 64)).toEqual({ shown: 6, rows: 3 });
    // An entry wider than the row takes one row and is cut there.
    expect(legendFit([900, 900], 400, 3, 12, 64)).toEqual({ shown: 2, rows: 2 });
  });

  it("counts what does not fit in the rows it may use, leaving room for the mark that says so", () => {
    expect(legendFit([200, 200, 200, 200, 200, 200], 456, 1, 12, 64)).toEqual({ shown: 1, rows: 1 });
    expect(legendFit([200, 200, 200, 200, 200, 200], 456, 2, 12, 64)).toEqual({ shown: 3, rows: 2 });
    expect(legendFit([100, 100, 100, 100, 100], 400, 1, 12, 64)).toEqual({ shown: 3, rows: 1 });
  });
});

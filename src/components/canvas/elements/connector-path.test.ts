import { describe, expect, it } from "vitest";
import type { ConnectorEnd } from "@/lib/canvas/geometry";
import type { ConnectorElement } from "@/lib/canvas/types";
import { layoutConnectors } from "./connector-path";

const points = (path: string) => [...path.matchAll(/(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)/g)].map((m) => ({ x: Number(m[1]), y: Number(m[2]) }));
const segments = (path: string) => {
  const p = points(path);
  return p.slice(1).map((b, i) => `${p[i].x},${p[i].y}>${b.x},${b.y}`);
};

function connector(id: string, from: string, to: string, fields: Record<string, unknown> = {}): ConnectorElement {
  return {
    id,
    kind: "connector",
    frame: null,
    x: 0,
    y: 0,
    w: 0,
    h: 0,
    z: 0,
    locked: false,
    seq: 1,
    createdBy: "claude:shop",
    createdAt: "2026-12-20T00:00:00.000Z",
    updatedBy: "claude:shop",
    updatedAt: "2026-12-20T00:00:00.000Z",
    from,
    to,
    ...fields,
  } as ConnectorElement;
}

const ENDS: Record<string, ConnectorEnd> = {
  valid: { id: "valid", x: 0, y: 100, w: 160, h: 96, outline: "diamond" },
  card: { id: "card", x: 300, y: 40, w: 120, h: 56, outline: "box" },
  error: { id: "error", x: 300, y: 200, w: 120, h: 56, outline: "box" },
  cart: { id: "cart", x: -300, y: 120, w: 120, h: 56, outline: "box" },
};
const endOf = (id: string) => ENDS[id] ?? null;

describe("layoutConnectors", () => {
  it("gives the two exits of a decision their own place on its side, the upper target above", () => {
    const g = layoutConnectors([connector("yes", "valid", "card"), connector("no", "valid", "error", { dash: true }), connector("in", "cart", "valid")], endOf);
    const yes = points(g.get("yes")!.path);
    const no = points(g.get("no")!.path);
    expect(yes[0].y).toBeLessThan(148);
    expect(no[0].y).toBeGreaterThan(148);
    // Both still start on the diamond's outline, and they share no run.
    for (const p of [yes[0], no[0]]) expect(Math.abs(p.x - 80) / 80 + Math.abs(p.y - 148) / 48).toBeCloseTo(1, 1);
    expect(segments(g.get("yes")!.path).filter((s) => segments(g.get("no")!.path).includes(s))).toEqual([]);
    // A side with one line keeps it in the middle.
    expect(points(g.get("in")!.path).at(-1)).toEqual({ x: 0, y: 148 });
  });

  it("leaves curves and straight lines where the centre line puts them", () => {
    const g = layoutConnectors([connector("a", "valid", "card", { line: "straight" }), connector("b", "valid", "error", { line: "straight" })], endOf);
    const alone = layoutConnectors([connector("a", "valid", "card", { line: "straight" })], endOf);
    expect(g.get("a")!.path).toBe(alone.get("a")!.path);
  });

  it("skips a connector whose end is not there", () => {
    expect(layoutConnectors([connector("gone", "valid", "nowhere")], endOf).size).toBe(0);
  });

  it("moves a label off an element its line only passes behind", () => {
    const far: Record<string, ConnectorEnd> = {
      a: { id: "a", x: 0, y: 0, w: 100, h: 60, outline: "box" },
      b: { id: "b", x: 900, y: 0, w: 100, h: 60, outline: "box" },
    };
    const line = [connector("c", "a", "b", { label: "later" })];
    const open = layoutConnectors(line, (id) => far[id] ?? null).get("c")!;
    expect(open.label).toEqual({ x: 500, y: 30 });
    // A picture sits over the middle of the line.
    const picture = { id: "shot", x: 400, y: -100, w: 300, h: 300 };
    const moved = layoutConnectors(line, (id) => far[id] ?? null, [picture, { ...far.a }, { ...far.b }]).get("c")!;
    expect(moved.path).toBe(open.path);
    expect(moved.label.x < picture.x || moved.label.x > picture.x + picture.w).toBe(true);
    // Covered from end to end: the label stays in the middle.
    const wall = { id: "wall", x: 100, y: -100, w: 800, h: 300 };
    expect(layoutConnectors(line, (id) => far[id] ?? null, [wall]).get("c")!.label).toEqual(open.label);
  });
});

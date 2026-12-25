import { describe, expect, it } from "vitest";
import {
  absoluteBox,
  connectorPath,
  elbowSides,
  contentBounds,
  initialViewport,
  outlineOf,
  paintOrder,
  readingOrder,
  type Box,
  type ConnectorEnd,
} from "./geometry";
import type { CanvasElement } from "./types";

const end = (id: string, x: number, y: number, w = 100, h = 60, outline: ConnectorEnd["outline"] = "box"): ConnectorEnd => ({ id, x, y, w, h, outline });

/** The points of a path, in order. */
const points = (path: string) => [...path.matchAll(/(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)/g)].map((m) => ({ x: Number(m[1]), y: Number(m[2]) }));
const segments = (path: string) => {
  const p = points(path);
  return p.slice(1).map((b, i) => `${p[i].x},${p[i].y}>${b.x},${b.y}`);
};

let n = 0;
function el(kind: CanvasElement["kind"], id: string, o: Partial<CanvasElement> & Record<string, unknown> = {}): CanvasElement {
  return {
    id,
    kind,
    frame: null,
    x: 0,
    y: 0,
    w: 100,
    h: 60,
    z: 0,
    locked: false,
    seq: 1,
    createdBy: "claude:shop",
    createdAt: new Date(Date.UTC(2026, 11, 20, 0, 0, n++)).toISOString(),
    updatedBy: "claude:shop",
    updatedAt: "2026-12-20T00:00:00.000Z",
    ...(kind === "frame" ? { title: id } : {}),
    ...(kind === "connector" ? { from: "a", to: "b" } : {}),
    ...o,
  } as CanvasElement;
}

describe("connectorPath", () => {
  it("returns a path and a label point for each line style", () => {
    const a = end("a", 0, 0);
    const b = end("b", 300, 200);
    for (const line of ["straight", "elbow", "curve"] as const) {
      const g = connectorPath(a, b, line, 0, 1);
      expect(g.path).toMatch(/^M /);
      expect(Number.isFinite(g.label.x) && Number.isFinite(g.label.y)).toBe(true);
    }
    expect(connectorPath(a, b, "straight", 0, 1).path).toMatch(/^M \S+ L \S+$/);
    expect(connectorPath(a, b, "elbow", 0, 1).path).toBe("M 100,30 L 200,30 L 200,230 L 300,230");
    expect(connectorPath(a, b, "curve", 0, 1).path).toMatch(/^M \S+ C \S+ \S+ \S+$/);
    // A vertical pair leaves through the bottom and arrives at the top.
    expect(connectorPath(a, end("c", 0, 300), "elbow", 0, 1).path).toBe("M 50,60 L 50,180 L 50,180 L 50,300");
  });

  it("clips at a rectangle, an ellipse and a diamond", () => {
    const right = end("z", 400, 0);
    // The line runs along y = 30, from the right edge of one box to the left edge of the other.
    expect(points(connectorPath(end("a", 0, 0), right, "straight", 0, 1).path)).toEqual([{ x: 100, y: 30 }, { x: 400, y: 30 }]);
    // A box 100 by 60 hit on the diagonal leaves through the corner.
    expect(points(connectorPath(end("a", 0, 0), end("z", 500, 300), "straight", 0, 1).path)[0]).toEqual({ x: 100, y: 60 });

    // On the diagonal an ellipse and a diamond end short of the box corner, on their own outline.
    const far = end("z", 1000, 600, 100, 60);
    const ellipse = points(connectorPath(end("a", 0, 0, 100, 60, "ellipse"), far, "straight", 0, 1).path)[0];
    expect(((ellipse.x - 50) / 50) ** 2 + ((ellipse.y - 30) / 30) ** 2).toBeCloseTo(1, 1);
    expect(ellipse.x).toBeLessThan(100);
    const diamond = points(connectorPath(end("a", 0, 0, 100, 60, "diamond"), far, "straight", 0, 1).path)[0];
    expect(Math.abs(diamond.x - 50) / 50 + Math.abs(diamond.y - 30) / 30).toBeCloseTo(1, 1);
    expect(diamond.x).toBeLessThan(ellipse.x);
  });

  it("draws nothing for stacked boxes, and keeps the label at the shared centre [59]", () => {
    for (const line of ["straight", "elbow", "curve"] as const) {
      expect(connectorPath(end("a", 0, 0), end("b", 0, 0), line, 0, 1)).toEqual({ path: "", label: { x: 50, y: 30 } });
      // One box inside the other.
      expect(connectorPath(end("a", 0, 0, 400, 400), end("b", 150, 150), line, 0, 1).path).toBe("");
    }
  });

  it("keeps two opposite connectors apart, each with its own label point [169]", () => {
    const a = end("a", 0, 0);
    const b = end("b", 300, 0);
    for (const line of ["straight", "elbow", "curve"] as const) {
      const there = connectorPath(a, b, line, 0, 2);
      const back = connectorPath(b, a, line, 1, 2);
      expect(there.path).not.toBe("");
      expect(segments(there.path).filter((s) => segments(back.path).includes(s) || segments(back.path).includes(s.split(">").reverse().join(">")))).toEqual([]);
      expect(Math.hypot(there.label.x - back.label.x, there.label.y - back.label.y)).toBeGreaterThanOrEqual(12);
    }
    // Straight lines sit 24 px apart, 12 to each side of the centre line.
    expect(points(connectorPath(a, b, "straight", 0, 2).path).map((p) => p.y)).toEqual([18, 18]);
    expect(points(connectorPath(b, a, "straight", 1, 2).path).map((p) => p.y)).toEqual([42, 42]);
    // Three between one pair: the middle one runs on the centre line.
    expect(points(connectorPath(a, b, "straight", 1, 3).path).map((p) => p.y)).toEqual([30, 30]);
  });
});

describe("an elbow on an ellipse or a diamond", () => {
  const onOutline = (p: { x: number; y: number }, e: { x: number; y: number; w: number; h: number; outline: string }) => {
    const u = Math.abs(p.x - (e.x + e.w / 2)) / (e.w / 2);
    const v = Math.abs(p.y - (e.y + e.h / 2)) / (e.h / 2);
    return e.outline === "ellipse" ? u * u + v * v : e.outline === "diamond" ? u + v : Math.max(u, v);
  };

  it("starts and ends on the real outline when two connectors share a pair", () => {
    for (const [a, b] of [
      [end("a", 0, 0, 160, 100, "diamond"), end("b", 400, 20, 160, 100, "ellipse")],
      [end("a", 0, 0, 160, 100, "ellipse"), end("b", 30, 400, 160, 100, "diamond")],
      [end("b", 400, 0, 160, 100, "diamond"), end("a", 0, 0, 160, 100, "box")],
    ] as const) {
      for (const [from, to, i] of [
        [a, b, 0],
        [b, a, 1],
        [a, b, 2],
      ] as const) {
        const p = points(connectorPath(from, to, "elbow", i, 3).path);
        expect(onOutline(p[0], from)).toBeCloseTo(1, 1);
        expect(onOutline(p[p.length - 1], to)).toBeCloseTo(1, 1);
        // Still an elbow: every segment runs along one axis.
        for (let k = 1; k < p.length; k++) expect(p[k].x === p[k - 1].x || p[k].y === p[k - 1].y).toBe(true);
      }
    }
    // The three lines of one pair stay apart at both ends.
    const a = end("a", 0, 0, 160, 100, "diamond");
    const b = end("b", 400, 0, 160, 100, "ellipse");
    const starts = [0, 1, 2].map((i) => points(connectorPath(a, b, "elbow", i, 3).path)[0].y);
    expect(new Set(starts).size).toBe(3);
  });

  it("keeps a shifted line on the side of a small shape", () => {
    // Five between one pair on a shape 40 px high: the outer ones would leave the diamond altogether.
    const a = end("a", 0, 0, 80, 40, "diamond");
    const b = end("b", 300, 0, 80, 40, "box");
    for (let i = 0; i < 5; i++) {
      const p = points(connectorPath(a, b, "elbow", i, 5).path);
      expect(Math.abs(p[0].y - 20)).toBeLessThanOrEqual(15);
      expect(p[0].x).toBeGreaterThan(40);
      expect(Math.abs(p[p.length - 1].y - 20)).toBeLessThanOrEqual(14);
      expect(p[p.length - 1].x).toBe(300);
    }
  });

  it("moves each end by its port and turns where the lines of one side do not cross", () => {
    const a = end("a", 0, 100, 100, 60);
    const up = end("b", 300, 0, 100, 60);
    const down = end("c", 300, 220, 100, 60);
    const yes = connectorPath(a, up, "elbow", 0, 1, { from: -12 });
    const no = connectorPath(a, down, "elbow", 0, 1, { from: 12 });
    expect(points(yes.path)[0]).toEqual({ x: 100, y: 118 });
    expect(points(no.path)[0]).toEqual({ x: 100, y: 142 });
    expect(segments(yes.path).filter((s) => segments(no.path).includes(s))).toEqual([]);
    // The label has the gap between the two elements, and no more.
    expect(yes.room).toBe(200);
    expect(connectorPath(a, up, "straight", 0, 1).room).toBeUndefined();

    // Two targets below the source: the upper line turns later, so neither crosses the other.
    const near = end("d", 300, 200, 100, 60);
    const far = end("e", 300, 320, 100, 60);
    const first = points(connectorPath(a, near, "elbow", 0, 1, { from: -12 }).path);
    const second = points(connectorPath(a, far, "elbow", 0, 1, { from: 12 }).path);
    expect(first[1].x).toBeGreaterThan(second[1].x);
    expect(elbowSides(a, near)).toEqual({ from: "right", to: "left" });
    expect(elbowSides(end("x", 0, 0), end("y", 10, 300))).toEqual({ from: "bottom", to: "top" });
  });
});

describe("boxes", () => {
  it("gives a child its place in canvas coordinates and bounds all content", () => {
    const frame = el("frame", "f", { x: 1000, y: 500, w: 960, h: 540 });
    const child = el("note", "n", { frame: "f", x: 24, y: 56, w: 280, h: 44 });
    const loose = el("note", "l", { x: -200, y: 2000, w: 100, h: 50 });
    const arrow = el("connector", "c");
    const all = [frame, child, loose, arrow];
    const byId = new Map(all.map((e) => [e.id, e]));
    expect(absoluteBox(child, byId)).toEqual({ x: 1024, y: 556, w: 280, h: 44 });
    expect(absoluteBox(frame, byId)).toEqual({ x: 1000, y: 500, w: 960, h: 540 });
    expect(contentBounds(all)).toEqual({ x: -200, y: 500, w: 2160, h: 1550 });
    expect(contentBounds([])).toBeNull();
    expect(contentBounds([arrow])).toBeNull();
    expect(outlineOf(el("shape", "s", { shape: "diamond" }))).toBe("diamond");
    expect(outlineOf(el("shape", "s", { shape: "ellipse" }))).toBe("ellipse");
    expect(outlineOf(el("shape", "s"))).toBe("box");
    expect(outlineOf(frame)).toBe("box");
  });
});

describe("reading order and paint order", () => {
  it("reads frames by x then y, children in rows, connectors after them, loose elements last", () => {
    const list = [
      el("note", "loose-b", { x: 500, y: 0 }),
      el("frame", "right", { x: 1200, y: 0 }),
      el("frame", "left", { x: 0, y: 0 }),
      el("frame", "left-below", { x: 0, y: 700 }),
      el("connector", "a-b", { frame: "left" }),
      el("shape", "c", { frame: "left", x: 504, y: 72 }),
      el("shape", "b", { frame: "left", x: 208, y: 56 }),
      el("shape", "a", { frame: "left", x: 24, y: 72 }),
      el("note", "below", { frame: "left", x: 24, y: 168 }),
      el("note", "in-right", { frame: "right", x: 24, y: 56 }),
      el("note", "loose-a", { x: 0, y: 0 }),
    ];
    expect(readingOrder(list).map((e) => e.id)).toEqual(["left", "a", "b", "c", "below", "a-b", "left-below", "right", "in-right", "loose-a", "loose-b"]);
  });

  it("breaks ties by createdAt, then id", () => {
    const at = "2026-12-20T00:00:00.000Z";
    const later = "2026-12-21T00:00:00.000Z";
    const list = [
      el("note", "b", { x: 0, y: 0, createdAt: at }),
      el("note", "c", { x: 0, y: 0, createdAt: at }),
      el("note", "a", { x: 0, y: 0, createdAt: later }),
      el("frame", "f2", { x: 0, y: 0, createdAt: at }),
      el("frame", "f1", { x: 0, y: 0, createdAt: at }),
    ];
    expect(readingOrder(list).map((e) => e.id)).toEqual(["f1", "f2", "b", "c", "a"]);
  });

  it("paints frame backgrounds, then connectors, then children and loose elements by z", () => {
    const list = [
      el("note", "loose-top", { z: 5 }),
      el("frame", "back", { z: 1 }),
      el("frame", "front", { z: 3 }),
      el("note", "loose-mid", { z: 2 }),
      el("note", "in-back-2", { frame: "back", z: 2 }),
      el("note", "in-back-1", { frame: "back", z: 1 }),
      el("note", "in-front", { frame: "front", z: 1 }),
      el("connector", "arrow", { frame: "back" }),
    ];
    expect(paintOrder(list).map((e) => e.id)).toEqual(["back", "front", "arrow", "in-back-1", "in-back-2", "loose-mid", "in-front", "loose-top"]);
  });
});

describe("initialViewport", () => {
  const area = { w: 1200, h: 800 };
  const bounds: Box = { x: 0, y: 0, w: 12_000, h: 1200 };
  const frame: Box = { x: 9000, y: 0, w: 1216, h: 656 };
  const centreOf = (v: { x: number; y: number; zoom: number }) => ({ x: (area.w / 2 - v.x) / v.zoom, y: (area.h / 2 - v.y) / v.zoom });

  it("opens on the hash target first", () => {
    const target: Box = { x: 4000, y: 300, w: 200, h: 100 };
    const v = initialViewport(bounds, area, { target, saved: { x: 0, y: 0, zoom: 1 }, newestFrame: frame });
    expect(v.zoom).toBe(1);
    expect(centreOf(v)).toEqual({ x: 4100, y: 350 });
  });

  it("then on the saved view, when its centre is still inside the content", () => {
    const saved = { x: -3000, y: -100, zoom: 0.8 };
    expect(initialViewport(bounds, area, { saved, newestFrame: frame })).toEqual(saved);
    // The content moved away from where this device last looked.
    const lost = { x: 50_000, y: 0, zoom: 1 };
    const v = initialViewport(bounds, area, { saved: lost, newestFrame: frame });
    expect(v).not.toEqual(lost);
    expect(centreOf(v).x).toBeGreaterThan(9000);
  });

  it("then on the most recently changed frame, between 50 and 100 percent [219]", () => {
    const fitted = initialViewport(bounds, area, { newestFrame: frame });
    expect(fitted.zoom).toBeGreaterThanOrEqual(0.5);
    expect(fitted.zoom).toBeLessThanOrEqual(1);
    expect(fitted.zoom).toBeCloseTo((1200 - 48) / 1216, 5);
    // A small frame is not blown up, and a huge one is not shrunk below half size.
    expect(initialViewport(bounds, area, { newestFrame: { x: 0, y: 0, w: 300, h: 200 } }).zoom).toBe(1);
    const huge = initialViewport(bounds, area, { newestFrame: { x: 100, y: 200, w: 8000, h: 6000 } });
    expect(huge.zoom).toBe(0.5);
    // What does not fit shows its top left corner.
    expect(huge).toMatchObject({ x: 24 - 100 * 0.5, y: 24 - 200 * 0.5 });
  });

  it("then on all content between 25 and 100 percent, and never outside 10 to 400 percent", () => {
    expect(initialViewport(bounds, area).zoom).toBe(0.25);
    expect(initialViewport({ x: 0, y: 0, w: 100, h: 100 }, area).zoom).toBe(1);
    expect(initialViewport(null, area)).toEqual({ x: 0, y: 0, zoom: 1 });
    expect(initialViewport(bounds, area, { saved: { x: -100, y: -100, zoom: 40 } }).zoom).toBe(4);
    expect(initialViewport(bounds, area, { saved: { x: -100, y: -100, zoom: 0.001 } }).zoom).toBeGreaterThanOrEqual(0.1);
    expect(initialViewport(bounds, area, { target: { x: 0, y: 0, w: 1_000_000, h: 10 } }).zoom).toBe(0.1);
  });
});

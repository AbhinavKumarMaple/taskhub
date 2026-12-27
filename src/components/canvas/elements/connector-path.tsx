import { DEFAULT_CONNECTOR_COLOR } from "@/lib/canvas/colors";
import { connectorPath, CONNECTOR_SPREAD, elbowSides, type ConnectorEnd, type ConnectorGeometry, type ConnectorPorts } from "@/lib/canvas/geometry";
import type { Box, Point } from "@/lib/canvas/geometry";
import { ARROWS, LINE_STYLES, withDefaults, type ConnectorElement } from "@/lib/canvas/types";
import { colorOf, oneOf } from "./shared";

const ARROW_LENGTH = 9;
const ARROW_HALF = 4.5;
export const CONNECTOR_LABEL_MAX_W = 240;

/** A label never gets narrower than this, so its first word stays readable. */
export const CONNECTOR_LABEL_MIN_W = 56;
/** Space kept between a label and the two elements its line joins. */
export const LABEL_GAP = 12;

type Port = { pair: string; which: "from" | "to"; connector: string; across: number };

/**
 * The geometry of every connector. Connectors that join the same two elements, in either direction,
 * are spread side by side in id order. Elbow connectors of different pairs that meet one side of one
 * element are spread along that side, in the order of their other ends, so a decision's two exits
 * leave as two lines. A connector with an end that is not there gets no entry.
 */
export function layoutConnectors(
  connectors: readonly ConnectorElement[],
  endOf: (id: string) => ConnectorEnd | null,
  /** Every drawn element that is not a frame: a label is kept off those its line only passes behind. */
  obstacles: readonly (Box & { id: string })[] = [],
): Map<string, ConnectorGeometry> {
  const pairs = new Map<string, ConnectorElement[]>();
  for (const c of connectors) {
    const key = c.from < c.to ? `${c.from}\n${c.to}` : `${c.to}\n${c.from}`;
    pairs.set(key, [...(pairs.get(key) ?? []), c]);
  }
  const lineOf = (c: ConnectorElement) => oneOf(LINE_STYLES, c.line, "elbow");

  const sides = new Map<string, Port[]>();
  for (const [pair, list] of pairs) {
    for (const c of list) {
      const from = endOf(c.from);
      const to = endOf(c.to);
      if (!from || !to || lineOf(c) !== "elbow") continue;
      const side = elbowSides(from, to);
      const upright = side.from === "left" || side.from === "right";
      const mid = (b: ConnectorEnd) => (upright ? b.y + b.h / 2 : b.x + b.w / 2);
      for (const [which, id, other] of [
        ["from", c.from, to],
        ["to", c.to, from],
      ] as const) {
        const key = `${id}\n${side[which]}`;
        sides.set(key, [...(sides.get(key) ?? []), { pair, which, connector: c.id, across: mid(other) }]);
      }
    }
  }
  const ports = new Map<string, ConnectorPorts>();
  for (const list of sides.values()) {
    const slots = [...new Set(list.map((p) => p.pair))];
    if (slots.length < 2) continue;
    const across = (pair: string) => list.find((p) => p.pair === pair)!.across;
    slots.sort((a, b) => across(a) - across(b) || (a < b ? -1 : 1));
    // Room for the widest pair in each slot, which is itself spread by CONNECTOR_SPREAD.
    const widest = Math.max(...slots.map((pair) => pairs.get(pair)!.length));
    for (const p of list) {
      const offset = (slots.indexOf(p.pair) - (slots.length - 1) / 2) * CONNECTOR_SPREAD * widest;
      ports.set(p.connector, { ...ports.get(p.connector), [p.which]: offset });
    }
  }

  const out = new Map<string, ConnectorGeometry>();
  for (const list of pairs.values()) {
    list.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    list.forEach((c, i) => {
      const from = endOf(c.from);
      const to = endOf(c.to);
      if (!from || !to) return;
      const g = connectorPath(from, to, lineOf(c), i, list.length, ports.get(c.id));
      out.set(c.id, c.label && g.path ? clearOf(g, c.label, obstacles.filter((o) => o.id !== c.from && o.id !== c.to)) : g);
    });
  }
  return out;
}

export const pointsOf = (path: string): Point[] =>
  [...path.matchAll(/(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)/g)].map((m) => ({ x: Number(m[1]), y: Number(m[2]) }));

const LABEL_CHAR = 6.5;
const LABEL_HALF_H = 10;

/**
 * The geometry with its label moved along the line, when the middle of the line runs behind an
 * element that is not one of its ends. Elements are drawn above connectors, so the line is hidden
 * there, and the label would be a word on top of something it does not belong to. The spots tried
 * are the middles of the line's other runs. When every one is covered the middle stays.
 */
function clearOf(g: ConnectorGeometry, label: string, others: readonly Box[]): ConnectorGeometry {
  const halfW = Math.min(CONNECTOR_LABEL_MAX_W, label.length * LABEL_CHAR + 14) / 2;
  const covered = (p: Point) => others.some((o) => p.x > o.x - halfW && p.x < o.x + o.w + halfW && p.y > o.y - LABEL_HALF_H && p.y < o.y + o.h + LABEL_HALF_H);
  if (!covered(g.label)) return g;
  const p = pointsOf(g.path);
  const at = (a: Point, b: Point, t: number): Point => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
  // An elbow has three runs, and the first and the last are tried. A straight line or a curve is tried a quarter in from each end.
  const first = p[0];
  const last = p[p.length - 1];
  const spots = p.length === 4 && !g.path.includes("C") ? [at(p[0], p[1], 0.5), at(p[2], p[3], 0.5)] : [at(first, last, 0.25), at(first, last, 0.75)];
  const free = spots.find((spot) => !covered(spot));
  return free ? { path: g.path, label: free } : g;
}

/** A triangle with its tip on `tip`, pointing away from the nearest earlier point that differs. */
export function arrowHead(tip: Point, before: Point[]): string | null {
  const from = before.find((p) => Math.hypot(tip.x - p.x, tip.y - p.y) > 0.5);
  if (!from) return null;
  const length = Math.hypot(tip.x - from.x, tip.y - from.y);
  const ux = (tip.x - from.x) / length;
  const uy = (tip.y - from.y) / length;
  const bx = tip.x - ux * ARROW_LENGTH;
  const by = tip.y - uy * ARROW_LENGTH;
  const r = (n: number) => Math.round(n * 10) / 10;
  return `${r(tip.x)},${r(tip.y)} ${r(bx - uy * ARROW_HALF)},${r(by + ux * ARROW_HALF)} ${r(bx + uy * ARROW_HALF)},${r(by - ux * ARROW_HALF)}`;
}

/** One connector as SVG: the line and its arrowheads. The label is HTML, see `ConnectorLabel`. */
export function ConnectorPath({
  element,
  geometry,
  mark,
}: {
  element: ConnectorElement;
  geometry: ConnectorGeometry;
  /** The editor only: the line is unseen, or was seen a moment ago (8.18). The static view's script sets the same attributes itself. */
  mark?: "unseen" | "seen";
}) {
  if (!geometry.path) return null;
  const el = withDefaults(element);
  const stroke = (colorOf(el.color) ?? colorOf(DEFAULT_CONNECTOR_COLOR)!).border;
  const arrow = oneOf(ARROWS, el.arrow, "end");
  const points = pointsOf(geometry.path);
  const end = arrow === "end" || arrow === "both" ? arrowHead(points[points.length - 1], points.slice(0, -1).reverse()) : null;
  const start = arrow === "start" || arrow === "both" ? arrowHead(points[0], points.slice(1)) : null;
  return (
    // The page's script finds the line by this attribute, to ring a connector that is unseen (8.18).
    <g stroke={stroke} fill="none" data-cv-line={element.id} data-cv-unseen={mark ? "" : undefined} data-cv-seen={mark === "seen" ? "" : undefined}>
      {/* Shown by the page's style sheet while the connector is unseen. Without that sheet it draws nothing. */}
      <path d={geometry.path} stroke="none" className="cv-line-halo" />
      <path d={geometry.path} strokeWidth={1.5} strokeDasharray={el.dash === true ? "6 4" : undefined} strokeLinejoin="round" />
      {end && <polygon points={end} fill={stroke} strokeWidth={1} strokeLinejoin="round" />}
      {start && <polygon points={start} fill={stroke} strokeWidth={1} strokeLinejoin="round" />}
    </g>
  );
}

/**
 * A connector's label: one line, at most 240 px and no wider than the gap between the two elements
 * its line crosses, centred on the point the geometry gives. The full text is its `title`.
 */
export function ConnectorLabel({ element, geometry }: { element: ConnectorElement; geometry: ConnectorGeometry }) {
  if (!element.label) return null;
  const room = geometry.room === undefined ? CONNECTOR_LABEL_MAX_W : geometry.room - LABEL_GAP;
  return (
    <span
      title={element.label}
      className="absolute -translate-x-1/2 -translate-y-1/2 truncate rounded border border-border bg-surface px-1.5 text-xs leading-[18px] text-fg-muted"
      style={{ left: geometry.label.x, top: geometry.label.y, maxWidth: Math.max(CONNECTOR_LABEL_MIN_W, Math.min(CONNECTOR_LABEL_MAX_W, room)) }}
    >
      {element.label}
    </span>
  );
}

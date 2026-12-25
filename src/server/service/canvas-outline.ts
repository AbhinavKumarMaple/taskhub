/**
 * The outline: the text form of a canvas that a chat reads (docs/canvas/SPEC.md 7.3), and the
 * warnings that can be worked out from stored elements (5.5).
 */
import { and, eq, inArray, isNull, or, sql } from "drizzle-orm";
import { getDb, type DbOrTx } from "../db";
import { canvasAssets, canvasElements } from "../db/schema";
import { outlineInput, parseCanvas } from "../validation";
import { sliderFits, textHeightOf, type PixelSize } from "@/lib/canvas/estimate";
import { rowOrder, type Box } from "@/lib/canvas/geometry";
import { RESERVED_ID } from "@/lib/canvas/ids";
import { MAX_ELEMENTS_PER_CANVAS, NEAR_LIMIT_ELEMENTS, OUTLINE_FULL_MAX_ELEMENTS, OUTLINE_TEXT_MAX } from "@/lib/canvas/limits";
import { isPersonActor, withDefaults } from "@/lib/canvas/types";
import type { Access, CanvasElement, CanvasWarning, ConnectorElement, FrameElement } from "@/lib/types";
import { toElement } from "./canvas-elements";
import { overlapOf } from "./canvas-layout";
import { canvasRead, loadCanvas } from "./canvases";

/** What a warning needs to know about an asset. */
export type AssetInfo = { width: number | null; height: number | null; filename: string; contentType: string };

export type OutlineOptions = {
  /** Print only these frames. `none` means the loose elements. A key that is not on the canvas gets its own line. */
  frames?: readonly string[];
  /** One line per frame, without children. */
  framesOnly?: boolean;
  /** Cut after this many lines, as inside a write response. */
  maxLines?: number;
  /** The warnings to print. A read passes `storedWarnings`, a write its own. */
  warnings?: readonly CanvasWarning[];
  /** Asset ids that are SVG, so an image line can say so. */
  svgAssets?: ReadonlySet<number>;
  /** The live frames and elements of the whole canvas, when `elements` is only a part of it. */
  counts?: { frames: number; elements: number };
  /** Every live frame key, when `elements` is only a part of the canvas. */
  frameKeys?: readonly string[];
  /** Per frame: how many elements it holds and the highest `seq` among them, when `elements` holds no children. */
  frameStats?: ReadonlyMap<string, { elements: number; seq: number }>;
};

const count = (n: number) => n.toLocaleString("en-US");
const plural = (n: number, word: string) => `${count(n)} ${word}${n === 1 ? "" : "s"}`;

/** Text on one line, cut at 80 characters, with its full length after a cut. */
function cut(text: string): { text: string; tail: string } {
  const flat = text.replace(/\s*[\r\n]+\s*/g, " ").replace(/"/g, "'");
  if (flat.length <= OUTLINE_TEXT_MAX) return { text: flat, tail: "" };
  return { text: `${flat.slice(0, OUTLINE_TEXT_MAX)}…`, tail: ` (${count(text.length)} chars)` };
}

function quoted(text: string): string {
  const c = cut(text);
  return `"${c.text}"${c.tail}`;
}

function plain(text: string): string {
  const c = cut(text);
  return c.text + c.tail;
}

const creationOrder = (a: CanvasElement, b: CanvasElement) =>
  a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0;

function brackets(parts: (string | false | null | undefined)[]): string {
  const kept = parts.filter(Boolean);
  return kept.length ? ` (${kept.join(", ")})` : "";
}

/** `by`, `edited by` and `locked`. A loose element always shows who made it. */
function marks(el: CanvasElement, frameCreator: string | null): string {
  return brackets([
    el.createdBy !== frameCreator && `by ${el.createdBy}`,
    isPersonActor(el.updatedBy) && el.updatedBy !== el.createdBy && `edited by ${el.updatedBy}`,
    el.locked && "locked",
  ]);
}

function elementLine(el: Exclude<CanvasElement, FrameElement | ConnectorElement>, frameCreator: string | null, svg: ReadonlySet<number>): string {
  const parts: string[] = [el.id, el.kind];
  const full = withDefaults(el);
  switch (full.kind) {
    case "note":
      if (full.style !== "plain") parts.push(full.style);
      parts.push(quoted(full.text));
      break;
    case "shape":
      parts.push(full.shape);
      if (full.color !== "gray") parts.push(full.color);
      parts.push(quoted(full.label));
      break;
    case "image":
      parts.push(`#${full.asset}`);
      if (svg.has(full.asset)) parts.push("svg");
      parts.push(quoted(full.alt));
      if (full.caption) parts.push(`caption: ${plain(full.caption)}`);
      break;
    case "compare":
      parts.push(full.mode, `#${full.before.asset} -> #${full.after.asset}`);
      if (full.title) parts.push(quoted(full.title));
      if (full.note) parts.push(`note: ${plain(full.note)}`);
      break;
    case "chart":
      parts.push(full.chart);
      if (full.title) parts.push(quoted(full.title));
      parts.push(`${plural(full.labels.length, "label")} x ${full.series.length} series`);
      if (full.unit) parts.push(`(${plain(full.unit)})`);
      break;
  }
  parts.push(`${el.w}x${el.h}`, `@${el.x},${el.y}`);
  return `  ${parts.join(" ")}${marks(el, frameCreator)}`;
}

function connectorLine(el: ConnectorElement, frameCreator: string | null): string {
  const full = withDefaults(el);
  const parts: string[] = [];
  if (el.id !== `${el.from}-${el.to}`) parts.push(`${el.id}:`);
  parts.push(`${el.from} -> ${el.to}`);
  if (full.label) parts.push(quoted(full.label));
  if (full.dash) parts.push("dashed");
  if (full.line !== "elbow") parts.push(full.line);
  if (full.arrow !== "end") parts.push(`arrow ${full.arrow}`);
  return `  ${parts.join(" ")}${marks(el, frameCreator)}`;
}

function frameLine(frame: FrameElement, seq: number): string {
  const full = withDefaults(frame);
  const layout = full.layout === "flow" ? `flow ${full.direction}` : full.layout;
  const inside = brackets([full.task && `task ${full.task}`, `by ${frame.createdBy}`, frame.createdAt.slice(0, 10), `seq ${seq}`, frame.locked && "locked"]);
  return `frame ${frame.id} ${quoted(full.title)} ${layout} ${frame.w}x${frame.h} @${frame.x},${frame.y}${inside}`;
}

/** Pure: the outline of the given live elements. */
export function buildOutline(
  canvas: { ref: string; title: string; seq: number },
  elements: readonly CanvasElement[],
  opts: OutlineOptions = {},
): string {
  const svg = opts.svgAssets ?? new Set<number>();
  const frames = elements.filter((e): e is FrameElement => e.kind === "frame").sort((a, b) => a.x - b.x || a.y - b.y || creationOrder(a, b));
  const frameById = new Map(frames.map((f) => [f.id, f]));
  const children = new Map<string | null, CanvasElement[]>();
  for (const e of elements) {
    if (e.kind === "frame") continue;
    const list = children.get(e.frame);
    if (list) list.push(e);
    else children.set(e.frame, [e]);
  }
  const counts = opts.counts ?? { frames: frames.length, elements: elements.length };
  const lines = [`${canvas.ref} ${quoted(canvas.title)} seq ${canvas.seq} · ${plural(counts.frames, "frame")} · ${plural(counts.elements, "element")}`];

  const group = (key: string | null, frameCreator: string | null) => {
    const list = children.get(key) ?? [];
    for (const e of rowOrder(list.filter((c) => c.kind !== "connector"))) {
      if (e.kind !== "frame") lines.push(elementLine(e, frameCreator, svg));
    }
    for (const e of list.filter((c): c is ConnectorElement => c.kind === "connector").sort(creationOrder)) lines.push(connectorLine(e, frameCreator));
  };
  const printFrame = (frame: FrameElement) => {
    const own = children.get(frame.id) ?? [];
    const stats = opts.frameStats?.get(frame.id) ?? { elements: own.length, seq: Math.max(frame.seq, ...own.map((e) => e.seq)) };
    const line = frameLine(frame, Math.max(frame.seq, stats.seq));
    if (opts.framesOnly) lines.push(`${line} (${plural(stats.elements, "element")})`);
    else {
      lines.push(line);
      group(frame.id, frame.createdBy);
    }
  };
  const printLoose = () => {
    if (opts.framesOnly || !children.get(null)?.length) return;
    lines.push("loose");
    group(null, null);
  };

  if (opts.frames) {
    const keys = opts.frameKeys ?? frames.map((f) => f.id);
    for (const key of new Set(opts.frames)) {
      const frame = frameById.get(key);
      if (key === RESERVED_ID) printLoose();
      else if (frame) printFrame(frame);
      else lines.push(`frame ${key}: not on this canvas. Frames: ${keys.length ? keys.join(", ") : "none"}`);
    }
  } else {
    for (const frame of frames) printFrame(frame);
    printLoose();
    if (opts.framesOnly) lines.push(`Read one frame: GET /canvases/${canvas.ref}/outline?frame=<key>`);
  }

  const warnings = opts.warnings ?? [];
  if (!warnings.length) lines.push("warnings: none");
  else {
    lines.push("warnings:");
    for (const w of warnings) lines.push(`  ${w.code}${w.id === undefined ? "" : ` ${w.id}`}: ${w.message}`);
  }

  if (opts.maxLines !== undefined && lines.length > opts.maxLines) {
    const rest = lines.length - opts.maxLines;
    lines.length = opts.maxLines;
    lines.push(`... ${count(rest)} more line${rest === 1 ? "" : "s"}. Read the outline with frame=<key>.`);
  }
  return lines.join("\n");
}

// ── Warnings (5.5) ───────────────────────────────────────────────────────────

/** Two siblings must overlap by more than this on both axes before a warning says so. */
export const OVERLAP_TOLERANCE = 8;
const WEAK_ALT_LENGTH = 8;

export function overlapWarning(a: { id: string } & Box, b: { id: string } & Box): CanvasWarning | null {
  const o = overlapOf(a, b);
  if (!o || o.w <= OVERLAP_TOLERANCE || o.h <= OVERLAP_TOLERANCE) return null;
  return { code: "overlap", id: a.id, message: `${a.id} overlaps ${b.id} by ${o.w} x ${o.h} px` };
}

export function frameOverlapWarning(a: { id: string } & Box, b: { id: string } & Box): CanvasWarning | null {
  const o = overlapOf(a, b);
  if (!o || o.w <= OVERLAP_TOLERANCE || o.h <= OVERLAP_TOLERANCE) return null;
  return { code: "frame_overlap", id: a.id, message: `frame "${a.id}" overlaps frame "${b.id}" by ${o.w} x ${o.h} px` };
}

export function clipWarning(el: { id: string; kind: string; w: number; h: number }, props: Record<string, unknown>): CanvasWarning | null {
  const needed = textHeightOf(el.kind, props, el.w);
  if (needed === null || needed <= el.h) return null;
  return { code: "text_may_clip", id: el.id, message: `${el.id} is ${el.h} px tall and its text needs about ${needed} px. Send a larger h, or leave h out.` };
}

const pixels = (a: AssetInfo | undefined): PixelSize => (a && a.width && a.height ? { width: a.width, height: a.height } : null);

/** `size_mismatch` for a compare in slider mode whose two images fit neither rule of 3.7. Unknown sizes say nothing. */
export function sliderWarning(el: { id: string }, props: Record<string, unknown>, assets: ReadonlyMap<number, AssetInfo>): CanvasWarning | null {
  if (props.mode !== "slider") return null;
  const before = pixels(assets.get((props.before as { asset: number } | undefined)?.asset ?? -1));
  const after = pixels(assets.get((props.after as { asset: number } | undefined)?.asset ?? -1));
  if (!before || !after || sliderFits(before, after)) return null;
  return {
    code: "size_mismatch",
    id: el.id,
    message: `The slider needs two captures of the same width. Before is ${before.width} px wide, after is ${after.width} px.`,
  };
}

/** `weak_alt` for each alt text that is shorter than 8 characters or equals the asset's file name. */
export function altWarnings(el: { id: string; kind: string }, props: Record<string, unknown>, assets: ReadonlyMap<number, AssetInfo>): CanvasWarning[] {
  const sides: { asset?: number; alt?: string; where: string }[] =
    el.kind === "image"
      ? [{ ...(props as { asset?: number; alt?: string }), where: "alt" }]
      : el.kind === "compare"
        ? (["before", "after"] as const).map((k) => ({ ...(props[k] as { asset?: number; alt?: string } | undefined), where: `${k}.alt` }))
        : [];
  const out: CanvasWarning[] = [];
  for (const s of sides) {
    if (typeof s.alt !== "string") continue;
    const filename = s.asset === undefined ? undefined : assets.get(s.asset)?.filename;
    if (s.alt.length >= WEAK_ALT_LENGTH && s.alt !== filename) continue;
    out.push({ code: "weak_alt", id: el.id, message: `${el.id}: ${s.where} ${quoted(s.alt)} says little. Say what the picture shows.` });
  }
  return out;
}

export function duplicateConnectorWarning(c: { id: string; from: string; to: string }, first: string): CanvasWarning {
  return { code: "duplicate_connector", id: c.id, message: `${c.id} joins ${c.from} to ${c.to}, and so does ${first}` };
}

export function nearLimitWarning(total: number): CanvasWarning | null {
  if (total <= NEAR_LIMIT_ELEMENTS) return null;
  return { code: "near_limit", message: `The canvas holds ${count(total)} elements; the limit is ${count(MAX_ELEMENTS_PER_CANVAS)}.` };
}

/** The warnings that can be computed from the stored state (7.3), for the elements given. */
export function storedWarnings(
  elements: readonly CanvasElement[],
  opts: { assets?: ReadonlyMap<number, AssetInfo>; total?: number } = {},
): CanvasWarning[] {
  const assets = opts.assets ?? new Map<number, AssetInfo>();
  const out: CanvasWarning[] = [];
  const groups = new Map<string | null, CanvasElement[]>();
  const connectors = new Map<string, string>();
  for (const e of [...elements].sort(creationOrder)) {
    if (e.kind === "connector") {
      const key = `${e.from}\n${e.to}`;
      const first = connectors.get(key);
      if (first === undefined) connectors.set(key, e.id);
      else out.push(duplicateConnectorWarning(e, first));
      continue;
    }
    const key = e.kind === "frame" ? null : e.frame;
    const siblings = groups.get(key) ?? [];
    for (const other of siblings) {
      const both = e.kind === "frame" && other.kind === "frame";
      const w = both ? frameOverlapWarning(e, other) : overlapWarning(e, other);
      if (w) out.push(w);
    }
    siblings.push(e);
    groups.set(key, siblings);
    const props = e as unknown as Record<string, unknown>;
    const clip = clipWarning(e, props);
    if (clip) out.push(clip);
    if (e.kind === "compare") {
      const slider = sliderWarning(e, props, assets);
      if (slider) out.push(slider);
    }
    out.push(...altWarnings(e, props, assets));
  }
  const near = nearLimitWarning(opts.total ?? elements.length);
  if (near) out.push(near);
  return out;
}

// ── Reading (6.2) ────────────────────────────────────────────────────────────

const live = (canvasId: number) => and(eq(canvasElements.canvasId, canvasId), isNull(canvasElements.deletedAt));

/** Width, height, file name and type of the assets the elements name, for the warnings and the `svg` mark. */
export async function assetInfoFor(q: DbOrTx, spaceId: string, elements: readonly CanvasElement[]): Promise<Map<number, AssetInfo>> {
  const ids = new Set<number>();
  for (const e of elements) {
    if (e.kind === "image") ids.add(e.asset);
    if (e.kind === "compare") ids.add(e.before.asset).add(e.after.asset);
  }
  const out = new Map<number, AssetInfo>();
  if (!ids.size) return out;
  const rows = await q
    .select({
      id: canvasAssets.id,
      width: canvasAssets.width,
      height: canvasAssets.height,
      filename: canvasAssets.filename,
      contentType: canvasAssets.contentType,
    })
    .from(canvasAssets)
    .where(and(eq(canvasAssets.spaceId, spaceId), inArray(canvasAssets.id, [...ids])));
  for (const r of rows) out.set(r.id, r);
  return out;
}

export const svgIds = (assets: ReadonlyMap<number, AssetInfo>) =>
  new Set([...assets].filter(([, a]) => a.contentType === "image/svg+xml").map(([id]) => id));

/**
 * The outline of a canvas whose row the caller has read. `name` stands where the ref would: a share
 * caller passes `this canvas`. `frames` limits it to those keys, and `warnings` replaces the stored ones.
 */
export async function readOutline(
  q: DbOrTx,
  canvas: { id: number; spaceId: string; title: string; seq: number },
  name: string,
  opts: { frames?: readonly string[]; framesOnly?: boolean; warnings?: readonly CanvasWarning[]; maxLines?: number } = {},
): Promise<string> {
  const head = { ref: name, title: canvas.title, seq: canvas.seq };
  const [totals] = await q
    .select({
      elements: sql<number>`count(*)::int`,
      frames: sql<number>`(count(*) filter (where ${canvasElements.kind} = 'frame'))::int`,
    })
    .from(canvasElements)
    .where(live(canvas.id));
  const counts = { frames: Number(totals.frames), elements: Number(totals.elements) };

  if (!opts.frames && (opts.framesOnly || counts.elements > OUTLINE_FULL_MAX_ELEMENTS)) {
    const frameRows = await q.select().from(canvasElements).where(and(live(canvas.id), eq(canvasElements.kind, "frame")));
    const statRows = await q
      .select({ frame: canvasElements.frame, elements: sql<number>`count(*)::int`, seq: sql<number>`max(${canvasElements.seq})::float8` })
      .from(canvasElements)
      .where(and(live(canvas.id), sql`${canvasElements.frame} is not null`))
      .groupBy(canvasElements.frame);
    const frames = frameRows.map(toElement);
    return buildOutline(head, frames, {
      framesOnly: true,
      counts,
      frameStats: new Map(statRows.map((r) => [r.frame as string, { elements: Number(r.elements), seq: Number(r.seq) }])),
      warnings: opts.warnings ?? storedWarnings(frames, { total: counts.elements }),
      maxLines: opts.maxLines,
    });
  }

  let frameKeys: string[] | undefined;
  let rows;
  if (opts.frames) {
    const keys = opts.frames.filter((k) => k !== RESERVED_ID);
    const loose = opts.frames.includes(RESERVED_ID) ? and(isNull(canvasElements.frame), sql`${canvasElements.kind} <> 'frame'`) : undefined;
    const named = keys.length ? or(and(inArray(canvasElements.id, keys), eq(canvasElements.kind, "frame")), inArray(canvasElements.frame, keys)) : undefined;
    rows = named || loose ? await q.select().from(canvasElements).where(and(live(canvas.id), or(named, loose))) : [];
    const all = await q.select({ id: canvasElements.id, x: canvasElements.x, y: canvasElements.y }).from(canvasElements).where(and(live(canvas.id), eq(canvasElements.kind, "frame")));
    frameKeys = all.sort((a, b) => a.x - b.x || a.y - b.y || (a.id < b.id ? -1 : 1)).map((f) => f.id);
  } else rows = await q.select().from(canvasElements).where(live(canvas.id));

  const elements = rows.map(toElement);
  const assets = await assetInfoFor(q, canvas.spaceId, elements);
  return buildOutline(head, elements, {
    frames: opts.frames,
    counts,
    frameKeys,
    svgAssets: svgIds(assets),
    warnings: opts.warnings ?? storedWarnings(elements, { assets, total: counts.elements }),
    maxLines: opts.maxLines,
  });
}

/** The outline of a canvas, read with the canvas row first. Above 150 live elements and without `frame` it lists frames only. */
export async function getOutline(access: Access, ref: string, input: { frame?: string | string[]; framesOnly?: boolean } = {}): Promise<string> {
  const p = parseCanvas(outlineInput, { frame: input.frame });
  return canvasRead(ref, async () => {
    const q = await getDb();
    const canvas = await loadCanvas(q, access, ref);
    return readOutline(q, canvas, canvas.ref, { frames: p.frame?.length ? p.frame : undefined, framesOnly: input.framesOnly });
  });
}

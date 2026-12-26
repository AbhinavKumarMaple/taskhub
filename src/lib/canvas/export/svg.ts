/**
 * A part of a canvas as one SVG document that stands alone (docs/canvas/SPEC.md 8.19): the PNG and
 * the PDF are made from it, and it is the SVG file itself.
 *
 * It follows the security rules of section 11. Every string of an element becomes escaped text. No
 * element field becomes markup, an attribute name or a URL. The only `href` is a `data:image/...`
 * URL on an `<image>`, which is also how an uploaded SVG stays sandboxed: its markup is never part
 * of this document. Nothing is loaded from anywhere, and there is no script, style sheet, link or
 * `foreignObject`, so the file shows the same in a browser, a viewer and a drawing program.
 */
import { arrowHead, CONNECTOR_LABEL_MAX_W, CONNECTOR_LABEL_MIN_W, LABEL_GAP, layoutConnectors, pointsOf } from "@/components/canvas/elements/connector-path";
import { stackingOf } from "@/components/canvas/elements/layout";
import { formatDay, TEXT_PX } from "@/components/canvas/elements/shared";
import { DEFAULT_CONNECTOR_COLOR, DEFAULT_SHAPE_COLOR, isCanvasColor, noteColor } from "../colors";
import { noteCharsPerLine } from "../estimate";
import { absoluteBox, outlineOf, type Box, type ConnectorEnd, type ConnectorGeometry } from "../geometry";
import { FRAME_HEADER } from "../limits";
import {
  ARROWS,
  IMAGE_BACKINGS,
  IMAGE_FITS,
  NOTE_STYLES,
  SHAPES,
  TEXT_SIZES,
  withDefaults,
  type CanvasColor,
  type CanvasElement,
  type CompareElement,
  type ConnectorElement,
  type FrameElement,
  type ImageBacking,
  type ImageElement,
  type NoteElement,
  type ShapeElement,
  type ShapeName,
} from "../types";
import { chartSvg } from "./chart-svg";
import { BACKING_FILL, type ExportPalette } from "./palette";
import { BOLD_EM, CHAR_EM, clampLines, fitText, markdownLines, MONO_EM, n, wrapText, xml, type MarkdownLine, type Run } from "./text";

/** The bytes of one asset as a `data:` URL, with the picture's own pixel size. */
export type ExportAsset = { dataUrl: string; width: number; height: number };

export type ExportSvgOptions = {
  palette: ExportPalette;
  /** The fill behind everything, or null for none. */
  background: string | null;
  /** The ids to draw. Without it everything is drawn. The other elements still place children and connectors. */
  only?: ReadonlySet<string>;
  /** The document's `width` and `height` are the box times this. The drawing itself is vector. */
  scale?: number;
  /** The document's `<title>`. */
  title?: string;
  /** Frame dates on the reader's own day, as the page shows them. Off, they are UTC days. */
  localDays?: boolean;
};

export const EXPORT_FONT = "Inter, ui-sans-serif, system-ui, -apple-system, 'Segoe UI', sans-serif";
const MONO_FONT = "ui-monospace, SFMono-Regular, 'SF Mono', Menlo, Consolas, monospace";

/** Only these go into an `href`: the image types the app stores, in base64. */
const DATA_URL = /^data:image\/(?:png|jpeg|gif|webp|avif|svg\+xml);base64,[A-Za-z0-9+/]+={0,2}$/;

const LINE_PX = { s: 17, m: 20, l: 26 } as const;
const HEADING_FACTOR = 1.5;
const SHAPE_STROKE = 1.5;
const SHAPE_LINE = 1.35;
/** The width of a character of a shape's label as a share of its font size: a little over a medium-weight average, so a line that is wrapped here also fits on the page. */
const SHAPE_EM = 0.56;
const LABEL_CHAR = 6.5;

type Ctx = { p: ExportPalette; assets: ReadonlyMap<number, ExportAsset | null>; nextId: () => string; localDays: boolean };

const oneOf = <T extends string>(list: readonly T[], value: unknown, fallback: T): T => ((list as readonly unknown[]).includes(value) ? (value as T) : fallback);
const colorOf = (value: unknown, fallback: CanvasColor): CanvasColor => (isCanvasColor(value) ? value : fallback);
/** Where the baseline of one line of text sits in a line box that starts at `top`. */
const baseline = (top: number, line: number, font: number) => top + line / 2 + font * 0.35;

const rect = (b: Box, attrs: string, r = 0) =>
  `<rect x="${n(b.x)}" y="${n(b.y)}" width="${n(Math.max(0, b.w))}" height="${n(Math.max(0, b.h))}"${r ? ` rx="${n(r)}"` : ""}${attrs ? ` ${attrs}` : ""}/>`;
/** The 1 px line the page draws around a card, outside its box. */
const hairline = (b: Box, r: number, p: ExportPalette) => rect({ x: b.x - 0.5, y: b.y - 0.5, w: b.w + 1, h: b.h + 1 }, `fill="none" stroke="${p.border}" stroke-width="1"`, r + 0.5);

/** `content` cut at `b`, as `overflow: hidden` cuts an element at its box. */
function clipped(ctx: Ctx, b: Box, r: number, content: string): string {
  const id = ctx.nextId();
  return `<clipPath id="${id}">${rect(b, "", r)}</clipPath><g clip-path="url(#${id})">${content}</g>`;
}

function taskChip(task: string, x: number, mid: number, p: ExportPalette): { svg: string; w: number } {
  const w = Math.ceil(task.length * 11 * MONO_EM) + 18;
  return {
    w,
    svg:
      rect({ x, y: mid - 10, w, h: 20 }, `fill="${p.surface}" stroke="${p.border}" stroke-width="1"`, 10) +
      `<text x="${n(x + w / 2)}" y="${n(mid + 4)}" text-anchor="middle" font-family="${MONO_FONT}" font-size="11" fill="${p.fgMuted}">${xml(task)}</text>`,
  };
}

function frameSvg(element: FrameElement, b: Box, ctx: Ctx): string {
  const { p } = ctx;
  const el = withDefaults(element);
  const color = isCanvasColor(el.color) ? el.color : null;
  const headerH = Math.min(FRAME_HEADER, b.h);
  const mid = b.y + headerH / 2;
  const day = formatDay(el.createdAt, ctx.localDays);
  const dayW = day ? Math.ceil(day.length * 12 * 0.55) + 8 : 0;
  const chipW = el.task ? Math.ceil(el.task.length * 11 * MONO_EM) + 18 + 8 : 0;
  const titleRoom = Math.max(24, b.w - 24 - chipW - (dayW ? dayW + 8 : 0));
  const title = fitText(el.title, titleRoom, 14, BOLD_EM);
  const titleW = Math.min(titleRoom, title.length * 14 * BOLD_EM);
  let inner =
    rect(b, `fill="${p.surface}"`) +
    rect({ x: b.x, y: b.y, w: b.w, h: headerH }, `fill="${color ? p.tint[color] : p.surface2}"`) +
    `<line x1="${n(b.x)}" x2="${n(b.x + b.w)}" y1="${n(b.y + headerH - 0.5)}" y2="${n(b.y + headerH - 0.5)}" stroke="${color ? p.swatch[color] : p.border}" stroke-width="1"/>` +
    `<text x="${n(b.x + 12)}" y="${n(mid + 5)}" font-size="14" font-weight="600" fill="${p.fg}">${xml(title)}</text>`;
  if (el.task) inner += taskChip(el.task, b.x + 12 + titleW + 8, mid, p).svg;
  if (day) inner += `<text x="${n(b.x + b.w - 12)}" y="${n(mid + 4)}" text-anchor="end" font-size="12" fill="${p.fgSubtle}">${xml(day)}</text>`;
  return clipped(ctx, b, 8, inner) + hairline(b, 8, p);
}

function runSpans(runs: readonly Run[], p: ExportPalette): string {
  return runs
    .map((r) => {
      const attrs = [
        r.bold ? 'font-weight="600"' : "",
        r.italic ? 'font-style="italic"' : "",
        r.code ? `font-family="${MONO_FONT}" font-size="0.88em"` : "",
        r.link ? `fill="${p.accent}" text-decoration="underline"` : "",
        r.muted ? `fill="${p.fgMuted}"` : "",
      ].filter(Boolean);
      return attrs.length ? `<tspan ${attrs.join(" ")}>${xml(r.text)}</tspan>` : xml(r.text);
    })
    .join("");
}

function markdownSvg(lines: readonly MarkdownLine[], box: Box, px: number, lineH: number, p: ExportPalette): string {
  const out: string[] = [];
  let y = box.y;
  for (const line of lines) {
    y += line.gap * px;
    if (y > box.y + box.h) break;
    if (line.rule) {
      out.push(`<line x1="${n(box.x)}" x2="${n(box.x + box.w)}" y1="${n(y + 0.5)}" y2="${n(y + 0.5)}" stroke="${p.border}" stroke-width="1"/>`);
      y += 1;
      continue;
    }
    const font = px * line.scale;
    const h = line.scale > 1 ? font * 1.3 : lineH;
    const x = box.x + line.indent * px;
    if (line.mono) out.push(rect({ x: box.x, y, w: box.w, h }, `fill="${p.surface2}"`));
    if (line.quote) out.push(rect({ x: box.x, y, w: 3, h }, `fill="${p.borderStrong}"`));
    if (line.runs.length)
      out.push(
        `<text xml:space="preserve" x="${n(x)}" y="${n(baseline(y, h, font))}" font-size="${n(font)}"${line.bold ? ' font-weight="600"' : ""} fill="${line.muted ? p.fgMuted : p.fg}">${runSpans(line.runs, p)}</text>`,
      );
    y += h;
  }
  return out.join("");
}

function noteSvg(element: NoteElement, b: Box, ctx: Ctx): string {
  const { p } = ctx;
  const el = withDefaults(element);
  const style = oneOf(NOTE_STYLES, el.style, "plain");
  const size = oneOf(TEXT_SIZES, el.size, "m");
  const px = TEXT_PX[size];
  const color = noteColor(style, isCanvasColor(el.color) ? el.color : null);
  const text = typeof el.text === "string" ? el.text : "";
  const perLine = noteCharsPerLine(b.w, { size, style });
  const inner: Box = { x: b.x + 12, y: b.y + 12, w: Math.max(0, b.w - 24), h: Math.max(0, b.h - 24) };

  let body = "";
  if (style === "heading") {
    const font = px * HEADING_FACTOR;
    wrapText(text, perLine).forEach((line, i) => {
      if (line && i * 30 < inner.h + 30)
        body += `<text x="${n(inner.x)}" y="${n(baseline(inner.y + i * 30, 30, font))}" font-size="${n(font)}" font-weight="600" letter-spacing="-0.02em" fill="${p.fg}">${xml(line)}</text>`;
    });
  } else body = markdownSvg(markdownLines(text, perLine), inner, px, LINE_PX[size], p);

  const fill = color ? rect(b, `fill="${p.tint[color]}"`, 6) + rect({ x: b.x + 0.5, y: b.y + 0.5, w: b.w - 1, h: b.h - 1 }, `fill="none" stroke="${p.swatch[color]}" stroke-width="1"`, 5.5) : "";
  return fill + clipped(ctx, b, 6, body);
}

function shapeOutline(shape: ShapeName, b: Box): string {
  const i = SHAPE_STROKE / 2;
  const { x, y, w, h } = b;
  if (shape === "ellipse") return `<ellipse cx="${n(x + w / 2)}" cy="${n(y + h / 2)}" rx="${n(Math.max(0, w / 2 - i))}" ry="${n(Math.max(0, h / 2 - i))}"/>`;
  if (shape === "diamond") return `<polygon points="${n(x + w / 2)},${n(y + i)} ${n(x + w - i)},${n(y + h / 2)} ${n(x + w / 2)},${n(y + h - i)} ${n(x + i)},${n(y + h / 2)}"/>`;
  if (shape === "cylinder") {
    const cap = Math.min(14, h / 5);
    const rx = Math.max(0, w / 2 - i);
    const ry = Math.max(0, cap - i);
    return (
      `<path d="M ${n(x + i)},${n(y + cap)} V ${n(y + h - cap)} A ${n(rx)} ${n(ry)} 0 0 0 ${n(x + w - i)},${n(y + h - cap)} V ${n(y + cap)}"/>` +
      `<ellipse cx="${n(x + w / 2)}" cy="${n(y + cap)}" rx="${n(rx)}" ry="${n(ry)}"/>`
    );
  }
  return `<rect x="${n(x + i)}" y="${n(y + i)}" width="${n(Math.max(0, w - SHAPE_STROKE))}" height="${n(Math.max(0, h - SHAPE_STROKE))}" rx="${n(shape === "pill" ? Math.max(0, (h - SHAPE_STROKE) / 2) : 8)}"/>`;
}

function shapeSvg(element: ShapeElement, b: Box, ctx: Ctx): string {
  const { p } = ctx;
  const el = withDefaults(element);
  const shape = oneOf(SHAPES, el.shape, "rect");
  const size = oneOf(TEXT_SIZES, el.size, "m");
  const px = TEXT_PX[size];
  const color = colorOf(el.color, DEFAULT_SHAPE_COLOR);
  const w = Math.max(b.w, 1);
  const h = Math.max(b.h, 1);
  const box = { x: b.x, y: b.y, w, h };
  let out = `<g fill="${p.tint[color]}" stroke="${p.swatch[color]}" stroke-width="${SHAPE_STROKE}">${shapeOutline(shape, box)}</g>`;
  const label = typeof el.label === "string" ? el.label.trim() : "";
  if (!label) return out;

  const inner = shape === "diamond" || shape === "ellipse";
  const top = shape === "cylinder" ? Math.min(14, h / 5) * 2 : inner ? h * 0.2 : 6;
  const bottom = inner ? h * 0.2 : 6;
  const lineH = px * SHAPE_LINE;
  // The room the page gives the label (shape-box.tsx), in characters of a medium-weight face. The size
  // estimate of estimate.ts is for sizing a new shape and leaves a diamond far less room than the page does.
  const padX = inner ? w * 0.18 : shape === "pill" ? Math.min(h / 3, 20) : 12;
  const perLine = Math.max(1, Math.floor((w - 2 * padX) / (px * SHAPE_EM)));
  const lines = clampLines(wrapText(label, perLine), Math.max(1, Math.floor((h - top - bottom) / lineH)));
  const first = b.y + top + (h - top - bottom - lines.length * lineH) / 2;
  const text = lines.map((line, i) => `<tspan x="${n(b.x + w / 2)}" y="${n(baseline(first + i * lineH, lineH, px))}">${xml(line)}</tspan>`).join("");
  out += clipped(ctx, box, 0, `<text text-anchor="middle" font-size="${px}" font-weight="500" fill="${p.fg}">${text}</text>`);
  return out;
}

/** The asset's `data:` URL when it is one the document may hold, else null. */
function assetOf(ctx: Ctx, id: unknown): ExportAsset | null {
  const asset = typeof id === "number" ? ctx.assets.get(id) : null;
  return asset && typeof asset.dataUrl === "string" && DATA_URL.test(asset.dataUrl) ? asset : null;
}

/** One picture in `area`: fitted whole or covering it from the top, on its backing, or the "Image not available" box of the page. */
function pictureSvg(ctx: Ctx, area: Box, assetId: unknown, alt: string, o: { fit: "contain" | "cover"; backing: ImageBacking; align: "center" | "top" }): string {
  const { p } = ctx;
  if (area.w <= 0 || area.h <= 0) return "";
  const asset = assetOf(ctx, assetId);
  if (!asset) {
    const lines = clampLines(wrapText(alt, Math.max(4, Math.floor((area.w - 24) / (12 * CHAR_EM)))), 3).filter(Boolean);
    const blockH = 16 + lines.length * 16;
    const top = area.y + Math.max(4, (area.h - blockH) / 2);
    const cx = n(area.x + area.w / 2);
    let text = `<text x="${cx}" y="${n(baseline(top, 16, 12))}" text-anchor="middle" font-size="12" font-weight="500" fill="${p.fg}">Image not available</text>`;
    lines.forEach((line, i) => (text += `<text x="${cx}" y="${n(baseline(top + 16 + i * 16, 16, 12))}" text-anchor="middle" font-size="12" fill="${p.fgMuted}">${xml(line)}</text>`));
    return clipped(ctx, area, 3, rect(area, `fill="${p.surface2}"`) + text);
  }
  const backing = BACKING_FILL[o.backing];
  const known = asset.width > 0 && asset.height > 0;
  const href = `href="${asset.dataUrl}"`;
  if (!known) {
    const ratio = o.fit === "cover" ? "xMidYMin slice" : o.align === "top" ? "xMidYMin meet" : "xMidYMid meet";
    return clipped(ctx, area, 3, `<image x="${n(area.x)}" y="${n(area.y)}" width="${n(area.w)}" height="${n(area.h)}" preserveAspectRatio="${ratio}" ${href}/>`);
  }
  const scale = o.fit === "cover" ? Math.max(area.w / asset.width, area.h / asset.height) : Math.min(area.w / asset.width, area.h / asset.height);
  const w = asset.width * scale;
  const h = asset.height * scale;
  const drawn: Box = { x: area.x + (area.w - w) / 2, y: o.fit === "cover" || o.align === "top" ? area.y : area.y + (area.h - h) / 2, w, h };
  const image = `<image x="${n(drawn.x)}" y="${n(drawn.y)}" width="${n(w)}" height="${n(h)}" preserveAspectRatio="none" ${href}/>`;
  // The backing lies under the drawn picture only, never in the empty part of its box.
  return clipped(ctx, area, 3, (backing ? rect(o.fit === "cover" ? area : drawn, `fill="${backing}"`) : "") + image);
}

function imageSvg(element: ImageElement, b: Box, ctx: Ctx): string {
  const { p } = ctx;
  const el = withDefaults(element);
  const caption = typeof el.caption === "string" && el.caption.trim() ? clampLines(wrapText(el.caption, Math.max(4, Math.floor(b.w / (12 * CHAR_EM)))), 2) : [];
  const captionH = caption.length ? 4 + caption.length * 16 : 0;
  const area: Box = { x: b.x, y: b.y, w: b.w, h: Math.max(0, b.h - captionH) };
  let out = pictureSvg(ctx, area, el.asset, el.alt, { fit: oneOf(IMAGE_FITS, el.fit, "contain"), backing: oneOf(IMAGE_BACKINGS, el.backing, "white"), align: "center" }) + hairline(area, 3, p);
  caption.forEach((line, i) => (out += `<text x="${n(b.x)}" y="${n(baseline(area.y + area.h + 4 + i * 16, 16, 12))}" font-size="12" fill="${p.fgMuted}">${xml(line)}</text>`));
  return out;
}

/** A comparison is drawn side by side, which is also what the page shows before its script runs. */
function compareSvg(element: CompareElement, b: Box, ctx: Ctx): string {
  const { p } = ctx;
  const el = withDefaults(element);
  const pad = 16;
  const ix = b.x + pad;
  const iy = b.y + pad;
  const iw = Math.max(0, b.w - 2 * pad);
  const ih = Math.max(0, b.h - 2 * pad);
  let inner = rect(b, `fill="${p.surface}"`);

  const chipW = el.task ? Math.ceil(el.task.length * 11 * MONO_EM) + 18 + 8 : 0;
  const title = el.title ? fitText(el.title, Math.max(24, iw - chipW), 14, BOLD_EM) : "";
  if (title) inner += `<text x="${n(ix)}" y="${n(iy + 19)}" font-size="14" font-weight="600" fill="${p.fg}">${xml(title)}</text>`;
  if (el.task) inner += taskChip(el.task, ix + (title ? Math.min(iw - chipW, title.length * 14 * BOLD_EM) + 8 : 0), iy + 14, p).svg;

  const note = el.note ? clampLines(wrapText(el.note, Math.max(4, Math.floor(iw / (13 * CHAR_EM)))), Math.max(1, Math.floor((b.h * 0.3) / 20))) : [];
  const noteH = note.length ? 8 + note.length * 20 : 0;
  const stageY = iy + 28 + 8;
  const stageH = Math.max(0, ih - 36 - noteH);
  const paneW = Math.max(0, (iw - 16) / 2);
  (["before", "after"] as const).forEach((side, i) => {
    const s = el[side];
    const x = ix + i * (paneW + 16);
    inner += `<text x="${n(x)}" y="${n(baseline(stageY, 16, 12))}" font-size="12" font-weight="500" fill="${p.fgMuted}">${xml(fitText(s.label ?? "", paneW, 12))}</text>`;
    const area: Box = { x, y: stageY + 20, w: paneW, h: Math.max(0, stageH - 20) };
    inner += pictureSvg(ctx, area, s.asset, typeof s.alt === "string" ? s.alt : "", { fit: "contain", backing: "white", align: "top" }) + hairline(area, 3, p);
  });
  note.forEach((line, i) => (inner += `<text x="${n(ix)}" y="${n(baseline(iy + ih - noteH + 8 + i * 20, 20, 13))}" font-size="13" fill="${p.fgMuted}">${xml(line)}</text>`));
  return clipped(ctx, b, 8, inner) + hairline(b, 8, p);
}

function connectorSvg(element: ConnectorElement, g: ConnectorGeometry, p: ExportPalette): string {
  if (!g.path) return "";
  const el = withDefaults(element);
  const stroke = p.swatch[colorOf(el.color, DEFAULT_CONNECTOR_COLOR)];
  const arrow = oneOf(ARROWS, el.arrow, "end");
  const points = pointsOf(g.path);
  const end = arrow === "end" || arrow === "both" ? arrowHead(points[points.length - 1], points.slice(0, -1).reverse()) : null;
  const start = arrow === "start" || arrow === "both" ? arrowHead(points[0], points.slice(1)) : null;
  const head = (pts: string | null) => (pts ? `<polygon points="${pts}" fill="${stroke}" stroke-width="1" stroke-linejoin="round"/>` : "");
  return `<g stroke="${stroke}" fill="none"><path d="${g.path}" stroke-width="1.5"${el.dash === true ? ' stroke-dasharray="6 4"' : ""} stroke-linejoin="round"/>${head(end)}${head(start)}</g>`;
}

function connectorLabelSvg(element: ConnectorElement, g: ConnectorGeometry, p: ExportPalette): string {
  const label = typeof element.label === "string" ? element.label.trim() : "";
  if (!label || !g.path) return "";
  const room = g.room === undefined ? CONNECTOR_LABEL_MAX_W : g.room - LABEL_GAP;
  const max = Math.max(CONNECTOR_LABEL_MIN_W, Math.min(CONNECTOR_LABEL_MAX_W, room));
  const text = fitText(label, max - 14, 12, LABEL_CHAR / 12);
  const w = Math.min(max, Math.ceil(text.length * LABEL_CHAR) + 14);
  return (
    rect({ x: g.label.x - w / 2, y: g.label.y - 10, w, h: 20 }, `fill="${p.surface}" stroke="${p.border}" stroke-width="1"`, 4) +
    `<text x="${n(g.label.x)}" y="${n(g.label.y + 4)}" text-anchor="middle" font-size="12" fill="${p.fgMuted}">${xml(text)}</text>`
  );
}

/**
 * The SVG document of `bounds`, a box in canvas coordinates. `elements` is the whole canvas, so that
 * children sit in their frames and connectors run as they do on the page, and `options.only` names
 * what is drawn. `assets` holds the bytes of the pictures by asset id: one that is missing, or whose
 * URL is not a base64 image, is drawn as "Image not available".
 *
 * Paint order is the page's: frame backgrounds, connectors, each frame's children and the loose
 * elements, then connector labels. What lies outside `bounds` is cut off by the document's own edge.
 */
export function exportSvg(elements: readonly CanvasElement[], assets: ReadonlyMap<number, ExportAsset | null>, bounds: Box, options: ExportSvgOptions): string {
  const { palette: p, only } = options;
  const scale = options.scale && options.scale > 0 && Number.isFinite(options.scale) ? options.scale : 1;
  const w = Math.max(1, bounds.w);
  const h = Math.max(1, bounds.h);
  let counter = 0;
  const ctx: Ctx = { p, assets, nextId: () => `cvx-${++counter}`, localDays: options.localDays === true };

  const byId = new Map(elements.map((e) => [e.id, e]));
  const boxOf = (e: CanvasElement) => absoluteBox(e, byId);
  const shown = (e: CanvasElement) => !only || only.has(e.id);
  const stacking = stackingOf(elements);
  const rank = (e: CanvasElement) => stacking.get(e.id) ?? 0;
  const placed = elements.filter((e): e is Exclude<CanvasElement, ConnectorElement> => e.kind !== "connector");
  const connectors = elements.filter((e): e is ConnectorElement => e.kind === "connector");

  const endOf = (id: string): ConnectorEnd | null => {
    const el = byId.get(id);
    return el && el.kind !== "connector" ? { ...boxOf(el), id, outline: outlineOf(el) } : null;
  };
  const geometry = layoutConnectors(
    connectors,
    endOf,
    placed.filter((e) => e.kind !== "frame").map((e) => ({ id: e.id, ...boxOf(e) })),
  );

  const draw = (el: Exclude<CanvasElement, ConnectorElement>): string => {
    const b = boxOf(el);
    switch (el.kind) {
      case "frame":
        return frameSvg(el, b, ctx);
      case "note":
        return noteSvg(el, b, ctx);
      case "shape":
        return shapeSvg(el, b, ctx);
      case "image":
        return imageSvg(el, b, ctx);
      case "compare":
        return compareSvg(el, b, ctx);
      case "chart":
        return clipped(ctx, b, 8, rect(b, `fill="${p.surface}"`) + chartSvg(el, b, p)) + hairline(b, 8, p);
      default:
        return "";
    }
  };

  const drawn = placed.filter(shown).sort((a, b) => rank(a) - rank(b));
  const lines = connectors.filter(shown).filter((c) => geometry.has(c.id));
  const parts = [
    ...drawn.filter((e) => e.kind === "frame").map(draw),
    ...lines.map((c) => connectorSvg(c, geometry.get(c.id)!, p)),
    ...drawn.filter((e) => e.kind !== "frame").map(draw),
    ...lines.map((c) => connectorLabelSvg(c, geometry.get(c.id)!, p)),
  ];

  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${n(w * scale)}" height="${n(h * scale)}" viewBox="${n(bounds.x)} ${n(bounds.y)} ${n(w)} ${n(h)}" font-family="${EXPORT_FONT}" font-size="14">` +
    (options.title ? `<title>${xml(options.title)}</title>` : "") +
    (options.background ? rect({ x: bounds.x, y: bounds.y, w, h }, `fill="${xml(options.background)}"`) : "") +
    parts.join("") +
    `</svg>`
  );
}

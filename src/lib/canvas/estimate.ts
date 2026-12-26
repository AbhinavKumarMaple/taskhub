/**
 * Text and size estimates (docs/canvas/SPEC.md 3.7 and 5.5). The server cannot see the page, so it
 * estimates heights from character counts.
 */
import type { Size } from "./geometry";
import {
  COMPARE_PANE_MAX_W,
  DEFAULT_SIZE,
  IMAGE_DEFAULT_MAX_H,
  IMAGE_DEFAULT_MAX_W,
  MAX_ELEMENT_SIDE,
  MIN_SIZE,
} from "./limits";
import type { NoteStyle, ShapeName, TextSize } from "./types";

/** Pixel size of an asset, when its header gave one. */
export type PixelSize = { width: number; height: number } | null;

const SIZE_FACTOR: Record<TextSize, number> = { s: 0.85, m: 1, l: 1.3 };
const HEADING_FACTOR = 1.5;
const LINE = 20;

function lineCount(text: string, perLine: number): number {
  let lines = 0;
  for (const paragraph of text.split("\n")) lines += Math.max(1, Math.ceil(paragraph.length / perLine));
  return lines;
}

/** How many characters one line of a note holds at width `w`. The export wraps a note's text by the same count. */
export function noteCharsPerLine(w: number, opts: { size?: TextSize; style?: NoteStyle } = {}): number {
  const f = opts.style === "heading" ? HEADING_FACTOR : SIZE_FACTOR[opts.size ?? "m"];
  return Math.max(1, Math.floor((w - 24) / (7 * f)));
}

/** The height a note needs for its text at width `w`. */
export function estimateNoteHeight(text: string, w: number, opts: { size?: TextSize; style?: NoteStyle } = {}): number {
  const f = opts.style === "heading" ? HEADING_FACTOR : SIZE_FACTOR[opts.size ?? "m"];
  return Math.ceil(lineCount(text, noteCharsPerLine(w, opts)) * LINE * f + 24);
}

/** The height a shape needs for its label at width `w`. A diamond and an ellipse use 60 percent of it. */
export function estimateShapeHeight(label: string, w: number, opts: { shape?: ShapeName; size?: TextSize } = {}): number {
  const f = SIZE_FACTOR[opts.size ?? "m"];
  return Math.ceil(lineCount(label, shapeCharsPerLine(w, opts)) * LINE * f + 32);
}

/** How many characters one line of a shape's label holds at width `w`, for sizing a new shape. */
export function shapeCharsPerLine(w: number, opts: { shape?: ShapeName; size?: TextSize } = {}): number {
  const f = SIZE_FACTOR[opts.size ?? "m"];
  const usable = opts.shape === "diamond" || opts.shape === "ellipse" ? w * 0.6 : w;
  return Math.max(1, Math.floor((usable - 32) / (8 * f)));
}

/** The size of a graph node that came without one: wide enough for its label, between 120 and 280. */
export function graphNodeSize(label: string, opts: { shape?: ShapeName; size?: TextSize } = {}): Size {
  const diamond = opts.shape === "diamond";
  const w = Math.min(280, Math.max(120, label.length * 8 + 32)) + (diamond ? 16 : 0);
  return { w, h: Math.max(diamond ? 96 : 56, estimateShapeHeight(label, w, opts)) };
}

/** The default box of a new image, and `cover` when the image is too tall to show whole. */
export function imageDefaultSize(pixels: PixelSize): Size & { fit?: "cover" } {
  if (!pixels || !(pixels.width > 0) || !(pixels.height > 0)) return { ...DEFAULT_SIZE.image };
  const w = Math.max(MIN_SIZE.image.w, Math.min(IMAGE_DEFAULT_MAX_W, Math.round(pixels.width)));
  const h = Math.max(MIN_SIZE.image.h, Math.round((w * pixels.height) / pixels.width));
  return h > IMAGE_DEFAULT_MAX_H ? { w, h: IMAGE_DEFAULT_MAX_H, fit: "cover" } : { w, h };
}

/** Height of everything in a compare that is not a pane: its title, the labels and the padding. */
const COMPARE_CHROME = 100;
const COMPARE_GAP = 48;

/** The default box of a new compare, from its two images and its note. */
export function compareDefaultSize(before: PixelSize, after: PixelSize, note?: string): Size {
  let pane = { w: 480, h: 300 };
  if (before && after && before.width > 0 && after.width > 0) {
    const w = Math.min(COMPARE_PANE_MAX_W, Math.max(before.width, after.width));
    pane = { w, h: Math.round(w * Math.max(before.height / before.width, after.height / after.width)) };
  }
  const w = Math.max(MIN_SIZE.compare.w, 2 * pane.w + COMPARE_GAP);
  const noteHeight = note ? estimateNoteHeight(note, w) : 0;
  const h = Math.max(MIN_SIZE.compare.h, pane.h + COMPARE_CHROME + noteHeight);
  // A frame must still be able to hold it under its header and inside its padding.
  return { w, h: Math.min(h, MAX_ELEMENT_SIDE - 100) };
}

/** True when a compare can show as a slider: equal pixel widths, or the same ratio within 1 percent. */
export function sliderFits(before: PixelSize, after: PixelSize): boolean {
  if (!before || !after || !(before.width > 0) || !(after.width > 0)) return false;
  if (before.width === after.width) return true;
  const a = before.height / before.width;
  const b = after.height / after.width;
  return Math.abs(a - b) <= 0.01 * Math.max(a, b);
}

/** The height the text of a note or a shape needs at width `w`, or null for a kind without text. */
export function textHeightOf(kind: string, props: Record<string, unknown>, w: number): number | null {
  if (kind === "note")
    return estimateNoteHeight(typeof props.text === "string" ? props.text : "", w, {
      size: props.size as TextSize | undefined,
      style: props.style as NoteStyle | undefined,
    });
  if (kind === "shape")
    return estimateShapeHeight(typeof props.label === "string" ? props.label : "", w, {
      shape: props.shape as ShapeName | undefined,
      size: props.size as TextSize | undefined,
    });
  return null;
}

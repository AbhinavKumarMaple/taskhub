/**
 * Canvas colours (docs/canvas/SPEC.md 3.7, 8.1, 8.15). Elements name one of the eight Space colours and
 * never a hex value. The values are the `--cv-<color>-*` variables in globals.css.
 */
import { SPACE_COLORS } from "../types";
import type { CanvasColor, NoteStyle } from "./types";

export const CANVAS_COLORS = SPACE_COLORS;

export function isCanvasColor(value: unknown): value is CanvasColor {
  return typeof value === "string" && (CANVAS_COLORS as readonly string[]).includes(value);
}

export type ColorVars = { bg: string; border: string; fg: string };

/** CSS values for one colour. The name comes from the enum, never from a caller's string. */
export function colorVars(color: CanvasColor): ColorVars {
  return { bg: `var(--cv-${color}-bg)`, border: `var(--cv-${color}-border)`, fg: `var(--cv-${color}-fg)` };
}

export const DEFAULT_SHAPE_COLOR: CanvasColor = "gray";
export const DEFAULT_CONNECTOR_COLOR: CanvasColor = "gray";
export const DEFAULT_STICKY_COLOR: CanvasColor = "amber";

/** The colour a note is drawn in: its own, else amber for a sticky, else none. */
export function noteColor(style: NoteStyle, color: CanvasColor | null | undefined): CanvasColor | null {
  return color ?? (style === "sticky" ? DEFAULT_STICKY_COLOR : null);
}

/** Series and slices without their own colour take these in order, and start again after the eighth. */
export const CHART_COLOR_ORDER = ["blue", "amber", "green", "purple", "red", "teal", "pink", "gray"] as const satisfies readonly CanvasColor[];

export function chartColor(index: number, own?: CanvasColor | null): CanvasColor {
  return own ?? CHART_COLOR_ORDER[index % CHART_COLOR_ORDER.length];
}

export const COLOR_LABELS: Record<CanvasColor, string> = {
  gray: "Gray",
  blue: "Blue",
  green: "Green",
  amber: "Amber",
  red: "Red",
  purple: "Purple",
  pink: "Pink",
  teal: "Teal",
};

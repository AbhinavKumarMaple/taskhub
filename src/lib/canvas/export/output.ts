/**
 * The size and the name of an exported file (docs/canvas/SPEC.md 8.19).
 */
import type { Size } from "../geometry";

export type ExportFormat = "png" | "svg" | "pdf";
export const EXPORT_FORMATS = ["png", "svg", "pdf"] as const satisfies readonly ExportFormat[];
export const PNG_SCALES = [1, 2] as const;

/** A PNG is at most this long on its longer side, and holds at most this many pixels. */
export const MAX_PNG_SIDE = 8192;
export const MAX_PNG_PIXELS = 32_000_000;
/** What a canvas holds in Safari on a phone or a tablet: 4,096 × 4,096. Past it the picture comes out empty. */
export const MAX_PNG_PIXELS_TOUCH_WEBKIT = 16_777_216;
/** A PDF page is at most 200 inches a side, which is 19,200 CSS pixels. */
export const MAX_PDF_SIDE = 19_200;

export type OutputSize = {
  width: number;
  height: number;
  /** Output pixels for each canvas pixel. */
  scale: number;
  /** True when the area was too large for the scale that was asked for. */
  reduced: boolean;
};

/**
 * The most pixels a PNG may hold in this browser: 32 million, or 16.7 million on iOS and iPadOS,
 * where every browser draws with WebKit and its smaller canvas. `nav` is the browser's `navigator`.
 */
export function pngPixelLimit(nav: { userAgent?: string; platform?: string; maxTouchPoints?: number } | undefined = typeof navigator === "undefined" ? undefined : navigator): number {
  if (!nav) return MAX_PNG_PIXELS;
  // An iPad names itself a Mac, and is the only one with a touch screen.
  const ios = /\b(iPhone|iPad|iPod)\b/.test(nav.userAgent ?? "") || (/^Mac/.test(nav.platform ?? "") && (nav.maxTouchPoints ?? 0) > 1);
  return ios ? MAX_PNG_PIXELS_TOUCH_WEBKIT : MAX_PNG_PIXELS;
}

/** The pixel size of a PNG of `area` at `scale`, scaled down to stay inside both limits. */
export function pngSize(area: Size, scale: number, maxPixels: number = MAX_PNG_PIXELS): OutputSize {
  const w = Math.max(1, area.w);
  const h = Math.max(1, area.h);
  const wanted = scale > 0 && Number.isFinite(scale) ? scale : 1;
  const fit = Math.min(wanted, MAX_PNG_SIDE / Math.max(w, h), Math.sqrt(Math.min(MAX_PNG_PIXELS, Math.max(1, maxPixels)) / (w * h)));
  return { width: Math.max(1, Math.floor(w * fit)), height: Math.max(1, Math.floor(h * fit)), scale: fit, reduced: fit < wanted };
}

/** The page of a PDF of `area`: its own size in CSS pixels, scaled down past 200 inches. Nothing is lost, the page is vector. */
export function pdfPage(area: Size): OutputSize {
  const w = Math.max(1, area.w);
  const h = Math.max(1, area.h);
  const fit = Math.min(1, MAX_PDF_SIDE / Math.max(w, h));
  return { width: Math.max(1, Math.floor(w * fit)), height: Math.max(1, Math.floor(h * fit)), scale: fit, reduced: fit < 1 };
}

/** The size the dialog states for a format. An SVG has the size of its area. */
export function outputSize(format: ExportFormat, area: Size, scale: number, maxPixels?: number): OutputSize {
  if (format === "png") return pngSize(area, scale, maxPixels);
  if (format === "pdf") return pdfPage(area);
  return { width: Math.max(1, Math.round(area.w)), height: Math.max(1, Math.round(area.h)), scale: 1, reduced: false };
}

const PART_MAX = 60;

/**
 * One part of a file name: letters and digits of any script, with everything else, such as spaces,
 * slashes, dots, quotes and control characters, turned into single hyphens. At most 60 characters.
 */
export function fileNamePart(text: string, fallback: string): string {
  const clean = [...text.normalize("NFKC").replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-+|-+$/g, "")].slice(0, PART_MAX).join("").replace(/-+$/, "");
  return clean || fallback;
}

/** `2026-12-26`, the day on the visitor's own clock. */
export function fileDay(date: Date): string {
  const two = (n: number) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`;
}

/** `<canvas title>-<scope or frame title>-<yyyy-mm-dd>.<ext>`, safe on every file system. */
export function exportFileName(title: string, scope: string, date: Date, format: ExportFormat): string {
  return `${fileNamePart(title, "canvas")}-${fileNamePart(scope, "export")}-${fileDay(date)}.${format}`;
}

/**
 * The colours of an exported canvas (docs/canvas/SPEC.md 8.19). A file that stands alone cannot read
 * the page's CSS variables, so the values of `src/app/globals.css` are repeated here for both themes.
 * `palette.test.ts` reads that stylesheet and fails when the two drift apart.
 */
import { CANVAS_COLORS } from "../colors";
import type { CanvasColor } from "../types";

export type ExportTheme = "light" | "dark";

export type ExportPalette = {
  bg: string;
  surface: string;
  surface2: string;
  fg: string;
  fgMuted: string;
  fgSubtle: string;
  border: string;
  borderStrong: string;
  accent: string;
  /** Text on a deep swatch and on a light one, as the pie chart prints it. */
  onDeep: string;
  onLight: string;
  /** The eight Space colours: an element's border, a chart's series. */
  swatch: Record<CanvasColor, string>;
  /** The fill of a coloured element: the swatch mixed into the surface at 14 percent. */
  tint: Record<CanvasColor, string>;
};

type Base = Omit<ExportPalette, "tint">;

const LIGHT: Base = {
  bg: "#f7f7f8",
  surface: "#ffffff",
  surface2: "#f2f2f4",
  fg: "#18181b",
  fgMuted: "#52525b",
  fgSubtle: "#6b6b75",
  border: "#e4e4e7",
  borderStrong: "#d1d1d6",
  accent: "#2563eb",
  onDeep: "#ffffff",
  onLight: "#18181b",
  swatch: { gray: "#71717a", blue: "#2563eb", green: "#16a34a", amber: "#d97706", red: "#dc2626", purple: "#7c3aed", pink: "#db2777", teal: "#0d9488" },
};

const DARK: Base = {
  bg: "#0f0f11",
  surface: "#17171a",
  surface2: "#1f1f23",
  fg: "#ececef",
  fgMuted: "#a1a1aa",
  fgSubtle: "#8b8b94",
  border: "#2a2a2f",
  borderStrong: "#3a3a41",
  accent: "#3b82f6",
  onDeep: "#17171a",
  onLight: "#17171a",
  swatch: { gray: "#a1a1aa", blue: "#60a5fa", green: "#4ade80", amber: "#fbbf24", red: "#f87171", purple: "#a78bfa", pink: "#f472b6", teal: "#2dd4bf" },
};

const TINT = 0.14;

/** `color-mix(in srgb, a 14%, b)` for two `#rrggbb` values. */
export function mixHex(a: string, b: string, share = TINT): string {
  const channel = (hex: string, i: number) => parseInt(hex.slice(1 + i * 2, 3 + i * 2), 16);
  return `#${[0, 1, 2].map((i) => Math.round(channel(a, i) * share + channel(b, i) * (1 - share)).toString(16).padStart(2, "0")).join("")}`;
}

function build(base: Base): ExportPalette {
  const tint = {} as Record<CanvasColor, string>;
  for (const color of CANVAS_COLORS) tint[color] = mixHex(base.swatch[color], base.surface);
  return { ...base, tint };
}

const PALETTES: Record<ExportTheme, ExportPalette> = { light: build(LIGHT), dark: build(DARK) };

export function exportPalette(theme: ExportTheme): ExportPalette {
  return PALETTES[theme];
}

/** What is drawn behind a picture, as `BACKING_CLASS` of the page has it. */
export const BACKING_FILL = { white: "#ffffff", dark: "#111113", none: null } as const;

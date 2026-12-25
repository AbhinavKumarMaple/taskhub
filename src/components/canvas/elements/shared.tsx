import { colorVars, isCanvasColor, type ColorVars } from "@/lib/canvas/colors";
import type { ElementKind, ElementOf, TextSize } from "@/lib/canvas/types";

/** `document` is the markup of the static view (10.1). `node` is the markup inside an editor node (10.7). */
export type Semantics = "document" | "node";

export type ElementBoxProps<K extends ElementKind> = {
  element: ElementOf<K>;
  semantics: Semantics;
  /** URL prefix for images: a picture is `<assetBase>/<asset id>`. */
  assetBase: string;
  /** True on the owner page: a task chip is a link. */
  taskLinks?: boolean;
  /** Adds the parts that need the browser: the lightbox, the compare switch, the "More" button. */
  interactive?: boolean;
};

export const TEXT_PX: Record<TextSize, number> = { s: 12, m: 14, l: 18 };

/**
 * The CSS values of a colour, or null. The name is checked against the enum first, so no caller's
 * string ever reaches a style value.
 */
export function colorOf(color: unknown): ColorVars | null {
  return isCanvasColor(color) ? colorVars(color) : null;
}

/** A value from a fixed list, or the fallback: stored data never picks a class or a branch by itself. */
export function oneOf<T extends string>(list: readonly T[], value: unknown, fallback: T): T {
  return (list as readonly unknown[]).includes(value) ? (value as T) : fallback;
}

/** The only URL an element field becomes: a fixed pattern around the asset's number. */
export function assetUrl(assetBase: string, asset: number, download = false): string {
  return `${assetBase}/${encodeURIComponent(String(asset))}${download ? "?download=1" : ""}`;
}

const TASK_REF = /^T-\d+(\.\d+)*$/;

/** A link named "Task T-12" on the owner page, and plain text everywhere else. */
export function TaskChip({ task, link }: { task: string; link?: boolean }) {
  const chip = "inline-flex h-5 shrink-0 items-center rounded-full border border-border bg-surface px-2 font-mono text-[11px] leading-none text-fg-muted";
  if (link && TASK_REF.test(task))
    return (
      <a href={`/tasks/${task}`} aria-label={`Task ${task}`} data-cv-nav="" className={`${chip} hover:border-border-strong hover:text-accent`}>
        {task}
      </a>
    );
  return <span className={chip}>{task}</span>;
}

/**
 * `20 Dec 2026`. In UTC by default, which is what the server prints so that its HTML is the same for
 * every reader. With `local` it is the reader's own day: the page's script rewrites each
 * `<time data-cv-day>` that way once it runs (`canvas-view.tsx`).
 */
export function formatDay(iso: string, local = false): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric", ...(local ? {} : { timeZone: "UTC" }) });
}

/**
 * The storage figures of the Canvases page (docs/canvas/SPEC.md 8.2): which numbers a page may show
 * under Space focus and the lock, and the bar drawn from them. Pure, shared by the page and its tests.
 */
import type { ImageStorage, ImageUsage } from "../types";
import { formatBytes } from "./limits";

/** The image store is nearly full above this share of its limit. */
export const STORAGE_WARN = 0.8;

/** The figures one Canvases page may show. Nothing here names a Space. */
export type StorageView = {
  limitBytes: number;
  /** What the focused Space stores. Null under All Spaces. */
  space: ImageUsage | null;
  /** What every Space stores together. Null while "Hide other Spaces" is on: the total is theirs too. */
  total: ImageUsage | null;
};

const EMPTY: ImageUsage = { attachmentBytes: 0, attachmentCount: 0, canvasAssetBytes: 0, imageCount: 0, linkAssetBytes: 0, unusedBytes: 0, unusedCount: 0, removableBytes: 0, removableCount: 0 };

const usageOf = (u: ImageUsage): ImageUsage => ({
  attachmentBytes: u.attachmentBytes,
  attachmentCount: u.attachmentCount,
  canvasAssetBytes: u.canvasAssetBytes,
  imageCount: u.imageCount,
  linkAssetBytes: u.linkAssetBytes,
  unusedBytes: u.unusedBytes,
  unusedCount: u.unusedCount,
  removableBytes: u.removableBytes,
  removableCount: u.removableCount,
});

/**
 * The line about images no canvas uses, and whether the button that removes them has anything to
 * do. The two figures differ: an image a saved version or a removed element can bring back stays,
 * and so does one stored in the last 24 hours. Null when nothing is unused.
 */
export function unusedLine(u: Pick<ImageUsage, "unusedBytes" | "unusedCount" | "removableBytes" | "removableCount">, keepHours: number): { text: string; removable: boolean } | null {
  if (u.unusedCount <= 0) return null;
  const unused = `${formatSize(u.unusedBytes)} unused, on no canvas`;
  if (u.removableCount <= 0)
    return { text: `${unused}. Kept for now: a saved version or a removed element can bring it back, or it was added in the last ${keepHours} hours`, removable: false };
  if (u.removableCount >= u.unusedCount) return { text: unused, removable: true };
  return { text: `${unused}. ${formatSize(u.removableBytes)} of it can be removed, the rest is kept by saved versions or is under ${keepHours} hours old`, removable: true };
}

/**
 * What the page hands to the browser. With a Space focused: that Space's own figures, and the total
 * of every Space only when the lock is off. While locked, no figure that includes a hidden Space
 * leaves the server. Null when there is nothing the page may show.
 */
export function storageView(storage: ImageStorage, focus: { spaceId?: string | null; locked: boolean }): StorageView | null {
  const { limitBytes, spaces, ...total } = storage;
  if (!focus.spaceId) return focus.locked ? null : { limitBytes, space: null, total: usageOf(total) };
  const own = spaces.find((s) => s.space.id === focus.spaceId);
  // Figures only: the Space's name and colour stay out of what the bar is given.
  const space: ImageUsage = own ? usageOf(own) : EMPTY;
  return { limitBytes, space, total: focus.locked ? null : usageOf(total) };
}

export const usedBytes = (u: ImageUsage) => u.attachmentBytes + u.canvasAssetBytes;

export type StorageSegment = { key: "canvas" | "tasks" | "others"; label: string; bytes: number; percent: number };

export type StorageBar = {
  /** The figures the legend and the unused line speak about: the focused Space's, else the total's. */
  scope: ImageUsage;
  segments: StorageSegment[];
  /** Above 80 percent of the limit. Only known with the total, so never while locked. */
  warn: boolean;
};

/** The bar: canvas images and task screenshots of the scope, then what the other Spaces hold, against the limit. */
export function storageBar(view: StorageView): StorageBar | null {
  const scope = view.space ?? view.total;
  if (!scope) return null;
  const percent = (bytes: number) => (view.limitBytes > 0 ? Math.min(100, (bytes / view.limitBytes) * 100) : 0);
  const segment = (key: StorageSegment["key"], label: string, bytes: number): StorageSegment => ({ key, label, bytes, percent: percent(bytes) });
  const segments = [segment("canvas", "Canvas images", scope.canvasAssetBytes), segment("tasks", "Task screenshots", scope.attachmentBytes)];
  if (view.space && view.total) segments.push(segment("others", "Other Spaces", Math.max(0, usedBytes(view.total) - usedBytes(view.space))));
  return { scope, segments, warn: view.total !== null && usedBytes(view.total) > view.limitBytes * STORAGE_WARN };
}

/** A size on a row or a heading: `310 KB`, `1.4 MB`. Anything stored is at least `1 KB`. */
export function formatSize(bytes: number): string {
  return bytes > 0 && bytes < 1024 ? "1 KB" : formatBytes(bytes);
}

/** By image size, largest first. Canvases of one size keep the order they came in. */
export function bySize<T extends { imageBytes: number }>(canvases: readonly T[]): T[] {
  return canvases
    .map((c, i) => ({ c, i }))
    .sort((a, b) => b.c.imageBytes - a.c.imageBytes || a.i - b.i)
    .map(({ c }) => c);
}

type SizedGroup<C> = { folders: readonly { canvases: readonly C[] }[] };

/**
 * Groups of canvases, as `groupCanvases` made them, with what takes the most room on top: the
 * Spaces by the sum of their rows, the folders of each by theirs, largest first. Groups of one size
 * keep the order they came in. The canvases inside a folder are sorted by `bySize` before grouping.
 */
export function groupsBySize<C extends { imageBytes: number }, G extends SizedGroup<C>>(groups: readonly G[]): G[] {
  const sum = (canvases: readonly C[]) => canvases.reduce((n, c) => n + c.imageBytes, 0);
  const ordered = <T>(items: readonly T[], size: (item: T) => number): T[] =>
    items
      .map((item, i) => ({ item, i, n: size(item) }))
      .sort((a, b) => b.n - a.n || a.i - b.i)
      .map(({ item }) => item);
  return ordered(
    groups.map((g) => ({ ...g, folders: ordered(g.folders, (f) => sum(f.canvases)) })),
    (g) => g.folders.reduce((n, f) => n + sum(f.canvases), 0),
  );
}

import { describe, expect, it } from "vitest";
import type { ImageStorage, ImageUsage, SpaceRef } from "../types";
import { bySize, formatSize, groupsBySize, storageBar, storageView, unusedLine } from "./storage";

const MB = 1_048_576;
const LIMIT = 300 * MB;
const shop: SpaceRef = { id: "sp_aaaaaaaaaa", name: "Shop", color: "blue" };
const blog: SpaceRef = { id: "sp_bbbbbbbbbb", name: "Blog", color: "green" };

const usage = (canvas: number, tasks: number, extra: Partial<ImageUsage> = {}): ImageUsage => ({
  attachmentBytes: tasks * MB,
  attachmentCount: tasks,
  canvasAssetBytes: canvas * MB,
  imageCount: canvas,
  linkAssetBytes: 0,
  unusedBytes: 0,
  unusedCount: 0,
  removableBytes: 0,
  removableCount: 0,
  ...extra,
});

const storage = (spaces: ImageStorage["spaces"], total: ImageUsage): ImageStorage => ({ ...total, limitBytes: LIMIT, spaces });
const store = storage(
  [
    { space: shop, ...usage(10, 2, { unusedBytes: MB, unusedCount: 3 }) },
    { space: blog, ...usage(25, 5) },
  ],
  usage(35, 7, { unusedBytes: MB, unusedCount: 3 }),
);

describe("the figures a Canvases page may show", () => {
  it("shows the total of every Space under All Spaces", () => {
    const view = storageView(store, { spaceId: undefined, locked: false });
    expect(view).toEqual({ limitBytes: LIMIT, space: null, total: usage(35, 7, { unusedBytes: MB, unusedCount: 3 }) });
    const bar = storageBar(view!);
    expect(bar?.segments.map((s) => [s.key, s.bytes])).toEqual([
      ["canvas", 35 * MB],
      ["tasks", 7 * MB],
    ]);
    expect(bar?.segments[0].percent).toBeCloseTo((35 / 300) * 100);
    expect(bar?.warn).toBe(false);
  });

  it("shows the focused Space's own figures and the other Spaces as one part", () => {
    const view = storageView(store, { spaceId: shop.id, locked: false });
    expect(view?.space).toEqual(usage(10, 2, { unusedBytes: MB, unusedCount: 3 }));
    expect(view?.total?.canvasAssetBytes).toBe(35 * MB);
    const bar = storageBar(view!);
    expect(bar?.scope).toEqual(view?.space);
    expect(bar?.segments.map((s) => [s.key, s.bytes])).toEqual([
      ["canvas", 10 * MB],
      ["tasks", 2 * MB],
      ["others", 30 * MB],
    ]);
  });

  it("hands over nothing that includes a hidden Space while locked", () => {
    const view = storageView(store, { spaceId: shop.id, locked: true });
    expect(view).toEqual({ limitBytes: LIMIT, space: usage(10, 2, { unusedBytes: MB, unusedCount: 3 }), total: null });
    // No figure of Blog and no total is anywhere in what the browser gets.
    const sent = JSON.stringify(view);
    for (const hidden of [25 * MB, 5 * MB, 35 * MB, 7 * MB, 42 * MB]) expect(sent).not.toContain(String(hidden));
    expect(sent).not.toContain("Blog");
    const bar = storageBar(view!);
    expect(bar?.segments.map((s) => s.key)).toEqual(["canvas", "tasks"]);
    // Nearly full is a fact about every Space, so a locked page never says it.
    const full = storage([{ space: shop, ...usage(10, 2) }], usage(280, 10));
    expect(storageBar(storageView(full, { spaceId: shop.id, locked: true })!)?.warn).toBe(false);
    expect(storageBar(storageView(full, { spaceId: shop.id, locked: false })!)?.warn).toBe(true);
  });

  it("shows nothing while locked with no Space, and zeros for a Space that stores nothing", () => {
    expect(storageView(store, { spaceId: null, locked: true })).toBeNull();
    const view = storageView(store, { spaceId: "sp_cccccccccc", locked: true });
    expect(view?.space).toEqual(usage(0, 0));
    expect(view?.total).toBeNull();
  });

  it("turns amber above 80 percent of the limit, not at it", () => {
    const at = storage([], usage(240, 0));
    const above = storage([], { ...usage(240, 0), attachmentBytes: 1 });
    expect(storageBar(storageView(at, { locked: false })!)?.warn).toBe(false);
    expect(storageBar(storageView(above, { locked: false })!)?.warn).toBe(true);
  });
});

describe("sizes on rows", () => {
  it("never prints a stored image as 0 KB", () => {
    expect(formatSize(0)).toBe("0 KB");
    expect(formatSize(1)).toBe("1 KB");
    expect(formatSize(310 * 1024)).toBe("310 KB");
    expect(formatSize(4.2 * MB)).toBe("4.2 MB");
  });

  it("sorts the largest first and keeps the order of equals", () => {
    const list = [
      { ref: "CV-1", imageBytes: 5 },
      { ref: "CV-2", imageBytes: 0 },
      { ref: "CV-3", imageBytes: 9 },
      { ref: "CV-4", imageBytes: 5 },
      { ref: "CV-5", imageBytes: 0 },
    ];
    expect(bySize(list).map((c) => c.ref)).toEqual(["CV-3", "CV-1", "CV-4", "CV-2", "CV-5"]);
    expect(list[0].ref).toBe("CV-1");
  });
});

describe("the line about unused images", () => {
  const KB = 1024;
  it("says nothing when every image is on a canvas", () => {
    expect(unusedLine({ unusedBytes: 0, unusedCount: 0, removableBytes: 0, removableCount: 0 }, 24)).toBeNull();
  });

  it("offers the button only when it has something to remove, and says why the rest stays", () => {
    expect(unusedLine({ unusedBytes: 88 * KB, unusedCount: 2, removableBytes: 88 * KB, removableCount: 2 }, 24)).toEqual({ text: "88 KB unused, on no canvas", removable: true });
    // Held by a saved version, or too new: the figure is shown with the reason, and no button that would do nothing.
    expect(unusedLine({ unusedBytes: 88 * KB, unusedCount: 2, removableBytes: 0, removableCount: 0 }, 24)).toEqual({
      text: "88 KB unused, on no canvas. Kept for now: a saved version or a removed element can bring it back, or it was added in the last 24 hours",
      removable: false,
    });
    expect(unusedLine({ unusedBytes: 88 * KB, unusedCount: 3, removableBytes: 40 * KB, removableCount: 1 }, 24)).toEqual({
      text: "88 KB unused, on no canvas. 40 KB of it can be removed, the rest is kept by saved versions or is under 24 hours old",
      removable: true,
    });
  });
});

describe("groups sorted by size", () => {
  const c = (ref: string, imageBytes: number) => ({ ref, imageBytes });
  it("puts the Space and the folder that take the most room first, and keeps ties in their order", () => {
    const groups = [
      { name: "Blog", folders: [{ name: "Drafts", canvases: [c("CV-1", 10)] }, { name: "", canvases: [c("CV-2", 0)] }] },
      { name: "Shop", folders: [{ name: "Flows", canvases: [c("CV-3", 5)] }, { name: "Screens", canvases: [c("CV-4", 300), c("CV-5", 20)] }, { name: "", canvases: [c("CV-6", 5)] }] },
      { name: "Wiki", folders: [{ name: "", canvases: [c("CV-7", 10)] }] },
    ];
    const sorted = groupsBySize(groups);
    expect(sorted.map((g) => g.name)).toEqual(["Shop", "Blog", "Wiki"]);
    expect(sorted[0].folders.map((f) => f.name)).toEqual(["Screens", "Flows", ""]);
    expect(sorted[1].folders.map((f) => f.name)).toEqual(["Drafts", ""]);
    // The input is not changed.
    expect(groups.map((g) => g.name)).toEqual(["Blog", "Shop", "Wiki"]);
  });
});

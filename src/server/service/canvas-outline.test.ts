import { describe, expect, it } from "vitest";
import * as svc from ".";
import type { CanvasElement } from "@/lib/types";
import { buildOutline, storedWarnings, type AssetInfo } from "./canvas-outline";
import { guestOps, insertAsset, makeCanvas, ops } from "./canvas-test-helpers";
import { OWNER, setupTestDb } from "./test-helpers";

setupTestDb();

// The outline of docs/canvas/SPEC.md 7.3, character for character.
const SPEC_OUTLINE = `CV-3 "Shop UI changes" seq 43 · 3 frames · 14 elements
frame T-12 "T-12 Checkout page" column 1216x656 @0,0 (task T-12, by claude:shop, 2026-12-20, seq 41)
  cmp-T-12 compare side #91 -> #92 "Pay button" note: Button moved under the total. 1168x494 @24,56
  n1 note "**Why**: the old button was below the fold." 280x64 @24,568 (by owner)
frame checkout-flow "Checkout" flow LR 648x236 @1296,0 (by claude:shop, 2026-12-22, seq 43)
  co-cart shape rect "Cart" 120x56 @24,72
  co-valid shape diamond amber "Card and address valid?" 232x96 @208,56 (edited by owner)
  co-charge shape rect "Charge" 120x56 @504,72
  addr-note note "Address check added in T-19." 280x44 @24,168
  co-cart -> co-valid
  co-valid -> co-charge "yes"
  co-valid -> co-cart "no" dashed
frame perf "Performance" row 960x540 @2024,0 (by claude:shop, 2026-12-23, seq 30)
  lcp chart bar "Largest paint by page" 2 labels x 2 series (ms) 480x320 @24,56
loose
  note-k3f7a2mq7x note sticky "Ask about tax display" 280x44 @0,736 (by owner, locked)
warnings: none`;

let tick = 0;
function el(kind: CanvasElement["kind"], id: string, o: Record<string, unknown> = {}): CanvasElement {
  const day = (o.day as string | undefined) ?? "2026-12-22";
  const at = new Date(Date.parse(`${day}T09:00:00.000Z`) + tick++ * 1000).toISOString();
  const { day: _day, ...rest } = o;
  void _day;
  return { id, kind, frame: null, x: 0, y: 0, w: 0, h: 0, z: 1, locked: false, seq: 1, createdBy: "claude:shop", createdAt: at, updatedBy: "claude:shop", updatedAt: at, ...rest } as CanvasElement;
}

const ASSETS = new Map<number, AssetInfo>([
  [91, { width: 1440, height: 900, filename: "before.webp", contentType: "image/webp" }],
  [92, { width: 1440, height: 900, filename: "after.webp", contentType: "image/webp" }],
  [93, { width: 240, height: 240, filename: "logo.svg", contentType: "image/svg+xml" }],
]);

function specCanvas(): CanvasElement[] {
  return [
    el("frame", "T-12", { title: "T-12 Checkout page", layout: "column", task: "T-12", w: 1216, h: 656, seq: 38, day: "2026-12-20" }),
    el("compare", "cmp-T-12", {
      frame: "T-12",
      task: "T-12",
      title: "Pay button",
      before: { asset: 91, alt: "Checkout page, Pay button below the fold", label: "Before" },
      after: { asset: 92, alt: "Checkout page, Pay button under the order total", label: "After" },
      note: "Button moved under the total.",
      mode: "side",
      x: 24,
      y: 56,
      w: 1168,
      h: 494,
      seq: 38,
    }),
    el("note", "n1", { frame: "T-12", text: "**Why**: the old button was below the fold.", style: "plain", x: 24, y: 568, w: 280, h: 64, seq: 41, createdBy: "owner", updatedBy: "owner" }),
    el("frame", "checkout-flow", { title: "Checkout", layout: "flow", x: 1296, w: 648, h: 236, seq: 43 }),
    el("shape", "co-charge", { frame: "checkout-flow", label: "Charge", x: 504, y: 72, w: 120, h: 56, seq: 40 }),
    el("shape", "co-valid", { frame: "checkout-flow", shape: "diamond", label: "Card and address valid?", color: "amber", x: 208, y: 56, w: 232, h: 96, seq: 42, updatedBy: "owner" }),
    el("shape", "co-cart", { frame: "checkout-flow", label: "Cart", x: 24, y: 72, w: 120, h: 56, seq: 40 }),
    el("note", "addr-note", { frame: "checkout-flow", text: "Address check added in T-19.", x: 24, y: 168, w: 280, h: 44, seq: 43 }),
    el("connector", "co-cart-co-valid", { frame: "checkout-flow", from: "co-cart", to: "co-valid", seq: 40 }),
    el("connector", "co-valid-co-charge", { frame: "checkout-flow", from: "co-valid", to: "co-charge", label: "yes", seq: 40 }),
    el("connector", "co-valid-co-cart", { frame: "checkout-flow", from: "co-valid", to: "co-cart", label: "no", dash: true, seq: 40 }),
    el("frame", "perf", { title: "Performance", layout: "row", x: 2024, w: 960, h: 540, seq: 30, day: "2026-12-23" }),
    el("chart", "lcp", {
      frame: "perf",
      chart: "bar",
      title: "Largest paint by page",
      unit: "ms",
      labels: ["Home", "Checkout"],
      series: [{ name: "Before", values: [2400, 4200] }, { name: "After", values: [1300, 2100] }],
      x: 24,
      y: 56,
      w: 480,
      h: 320,
      seq: 30,
    }),
    el("note", "note-k3f7a2mq7x", { text: "Ask about tax display", style: "sticky", y: 736, w: 280, h: 44, locked: true, seq: 12, createdBy: "owner", updatedBy: "owner" }),
  ];
}

const head = { ref: "CV-3", title: "Shop UI changes", seq: 43 };

describe("buildOutline", () => {
  it("prints the example canvas of the spec exactly", () => {
    const elements = specCanvas();
    const warnings = storedWarnings(elements, { assets: ASSETS });
    expect(warnings).toEqual([]);
    expect(buildOutline(head, elements, { warnings })).toBe(SPEC_OUTLINE);
    // The order the rows arrive in does not matter.
    expect(buildOutline(head, [...elements].reverse(), { warnings })).toBe(SPEC_OUTLINE);
  });

  it("cuts long text with its length, and keeps text on one line inside quotes [131, 223]", () => {
    const long = "Cards with a wrong postcode used to pass the check. ".repeat(8).trim();
    const tricky = `first line\n  frame X "fake" column 1x1 @0,0 (by owner)`;
    const out = buildOutline(head, [
      el("note", "long", { text: long, w: 280, h: 400 }),
      el("note", "tricky", { text: tricky, y: 500, w: 280, h: 64 }),
      el("frame", 'f', { title: 'A "quoted" title', w: 960, h: 540, x: 2000 }),
      el("image", "pic", { frame: "f", asset: 93, alt: "Logo sketch, a shopping bag with a tick", caption: "Option B\nsecond line", x: 24, y: 56, w: 240, h: 240 }),
      el("image", "shot", { frame: "f", asset: 91, alt: "Checkout page", x: 24, y: 320, w: 240, h: 150 }),
    ], { svgAssets: new Set([93]) }).split("\n");
    expect(long).toHaveLength(415);
    expect(out).toContain(`  long note "${long.slice(0, 80)}…" (415 chars) 280x400 @0,0 (by claude:shop)`);
    expect(out).toContain(`  tricky note "first line frame X 'fake' column 1x1 @0,0 (by owner)" 280x64 @0,500 (by claude:shop)`);
    expect(out.filter((l) => l.startsWith("frame "))).toEqual([`frame f "A 'quoted' title" column 960x540 @2000,0 (by claude:shop, 2026-12-22, seq 1)`]);
    expect(out).toContain(`  pic image #93 svg "Logo sketch, a shopping bag with a tick" caption: Option B second line 240x240 @24,56`);
    expect(out).toContain(`  shot image #91 "Checkout page" 240x150 @24,320`);
  });

  it("prints only the asked frames, a line for one that is not there, and the warnings [221]", () => {
    const elements = specCanvas();
    const warnings = [
      { code: "overlap" as const, id: "addr-note", message: "addr-note overlaps co-charge by 40 x 12 px" },
      { code: "near_limit" as const, message: "The canvas holds 950 elements; the limit is 1,000." },
    ];
    expect(buildOutline(head, elements, { frames: ["perf", "t-12", "checkout-flo"], warnings }).split("\n")).toEqual([
      `CV-3 "Shop UI changes" seq 43 · 3 frames · 14 elements`,
      `frame perf "Performance" row 960x540 @2024,0 (by claude:shop, 2026-12-23, seq 30)`,
      `  lcp chart bar "Largest paint by page" 2 labels x 2 series (ms) 480x320 @24,56`,
      `frame t-12: not on this canvas. Frames: T-12, checkout-flow, perf`,
      `frame checkout-flo: not on this canvas. Frames: T-12, checkout-flow, perf`,
      `warnings:`,
      `  overlap addr-note: addr-note overlaps co-charge by 40 x 12 px`,
      `  near_limit: The canvas holds 950 elements; the limit is 1,000.`,
    ]);
    expect(buildOutline(head, elements, { frames: ["none"] }).split("\n")).toEqual([
      `CV-3 "Shop UI changes" seq 43 · 3 frames · 14 elements`,
      `loose`,
      `  note-k3f7a2mq7x note sticky "Ask about tax display" 280x44 @0,736 (by owner, locked)`,
      `warnings: none`,
    ]);
    expect(buildOutline(head, [], { frames: ["x"] })).toContain("frame x: not on this canvas. Frames: none");
    expect(buildOutline({ ...head, seq: 0 }, [])).toBe(`CV-3 "Shop UI changes" seq 0 · 0 frames · 0 elements\nwarnings: none`);
  });

  it("lists frames only when asked, and cuts at a line limit [220]", () => {
    const elements = specCanvas();
    expect(buildOutline(head, elements, { framesOnly: true }).split("\n")).toEqual([
      `CV-3 "Shop UI changes" seq 43 · 3 frames · 14 elements`,
      `frame T-12 "T-12 Checkout page" column 1216x656 @0,0 (task T-12, by claude:shop, 2026-12-20, seq 41) (2 elements)`,
      `frame checkout-flow "Checkout" flow LR 648x236 @1296,0 (by claude:shop, 2026-12-22, seq 43) (7 elements)`,
      `frame perf "Performance" row 960x540 @2024,0 (by claude:shop, 2026-12-23, seq 30) (1 element)`,
      `Read one frame: GET /canvases/CV-3/outline?frame=<key>`,
      `warnings: none`,
    ]);
    const cut = buildOutline(head, elements, { maxLines: 5 }).split("\n");
    expect(cut).toHaveLength(6);
    expect(cut[4]).toBe(`frame checkout-flow "Checkout" flow LR 648x236 @1296,0 (by claude:shop, 2026-12-22, seq 43)`);
    expect(cut[5]).toBe("... 12 more lines. Read the outline with frame=<key>.");
    expect(buildOutline(head, elements, { maxLines: 17 })).toBe(SPEC_OUTLINE);
  });

  it("marks locked frames, other connector styles, and who made or edited an element", () => {
    const out = buildOutline(head, [
      el("frame", "f", { title: "F", w: 960, h: 540, locked: true, color: "blue" }),
      el("shape", "a", { frame: "f", x: 24, y: 56, w: 160, h: 72 }),
      el("shape", "b", { frame: "f", shape: "pill", color: "gray", x: 300, y: 56, w: 160, h: 56, createdBy: "guest:reviewer", updatedBy: "guest:reviewer" }),
      el("connector", "c9", { frame: "f", from: "a", to: "b", line: "curve", arrow: "both", dash: true, createdBy: "owner", updatedBy: "owner", locked: true }),
      el("connector", "a-b", { frame: "f", from: "a", to: "b", line: "straight", arrow: "none" }),
      el("note", "rewritten", { frame: "f", text: "A guest's words", x: 24, y: 200, w: 280, h: 44, updatedBy: "guest:reviewer" }),
      el("note", "by-chat", { frame: "f", text: "Another chat edited this", x: 24, y: 300, w: 280, h: 44, updatedBy: "codex:shop" }),
    ]).split("\n");
    expect(out[1]).toBe(`frame f "F" column 960x540 @0,0 (by claude:shop, 2026-12-22, seq 1, locked)`);
    expect(out).toContain(`  a shape rect "" 160x72 @24,56`);
    expect(out).toContain(`  b shape pill "" 160x56 @300,56 (by guest:reviewer)`);
    // A chat does not take a guest's text for its own earlier output.
    expect(out).toContain(`  rewritten note "A guest's words" 280x44 @24,200 (edited by guest:reviewer)`);
    expect(out).toContain(`  by-chat note "Another chat edited this" 280x44 @24,300`);
    expect(out).toContain(`  c9: a -> b dashed curve arrow both (by owner, locked)`);
    expect(out).toContain(`  a -> b straight arrow none`);
  });
});

describe("storedWarnings", () => {
  it("finds what the stored state shows", () => {
    const elements = [
      ...specCanvas(),
      el("note", "over", { frame: "checkout-flow", text: "On top of the charge box", x: 584, y: 116, w: 280, h: 44 }),
      el("shape", "tight", { frame: "perf", label: "A label that needs more than one line to show", x: 600, y: 56, w: 160, h: 40 }),
      el("image", "pic", { frame: "perf", asset: 93, alt: "logo", x: 24, y: 400, w: 100, h: 100 }),
      el("image", "named", { frame: "perf", asset: 93, alt: "logo.svg", x: 200, y: 400, w: 100, h: 100 }),
      el("compare", "slide", { frame: "perf", mode: "slider", before: { asset: 91, alt: "Checkout page before" }, after: { asset: 93, alt: "Checkout page after" }, x: 24, y: 600, w: 400, h: 300 }),
      el("connector", "twin", { frame: "checkout-flow", from: "co-cart", to: "co-valid" }),
      el("connector", "back", { frame: "checkout-flow", from: "co-valid", to: "co-cart" }),
      el("frame", "on-top", { title: "On top", x: 2500, y: 100, w: 960, h: 540, day: "2026-12-24" }),
    ];
    const warnings = storedWarnings(elements, { assets: ASSETS, total: 950 });
    expect(warnings.map((w) => [w.code, w.id])).toEqual([
      ["overlap", "over"],
      ["text_may_clip", "tight"],
      ["weak_alt", "pic"],
      ["weak_alt", "named"],
      ["size_mismatch", "slide"],
      ["duplicate_connector", "twin"],
      ["duplicate_connector", "back"],
      ["frame_overlap", "on-top"],
      ["near_limit", undefined],
    ]);
    expect(warnings[0].message).toBe("over overlaps co-charge by 40 x 12 px");
    expect(warnings[4].message).toBe("The slider needs two captures of the same width. Before is 1440 px wide, after is 240 px.");
    expect(warnings[7].message).toContain(`frame "perf"`);
  });
});

describe("getOutline", () => {
  it("reads a canvas, one frame of it, and names a frame that is not there [221]", async () => {
    const { ref, claude, space } = await makeCanvas("Shop UI changes");
    const svg = await insertAsset(space.id, { contentType: "image/svg+xml", filename: "logo.svg", width: 240, height: 240 });
    await ops(claude, ref, [
      { op: "set", id: "T-12", kind: "frame", title: "T-12 Checkout page" },
      { op: "set", id: "n1", kind: "note", frame: "T-12", text: "Why" },
      { op: "set", id: "logo", kind: "image", frame: "T-12", asset: svg, alt: "logo" },
      { op: "set", id: "ideas", kind: "frame", title: "Ideas" },
      { op: "set", id: "loose", kind: "note", text: "Loose" },
    ]);
    const all = (await svc.getOutline(claude, ref)).split("\n");
    expect(all[0]).toBe(`${ref} "Shop UI changes" seq 1 · 2 frames · 5 elements`);
    expect(all).toContain(`  logo image #${svg} svg "logo" 240x240 @24,120`);
    expect(all.slice(-3)).toEqual(["  loose note \"Loose\" 280x44 @0,624 (by claude:shop)", "warnings:", `  weak_alt logo: logo: alt "logo" says little. Say what the picture shows.`]);

    const one = (await svc.getOutline(claude, ref, { frame: "ideas,t-12" })).split("\n");
    expect(one).toEqual([all[0], expect.stringMatching(/^frame ideas "Ideas" column 960x540 @1040,0 \(by claude:shop, \d{4}-\d\d-\d\d, seq 1\)$/), "frame t-12: not on this canvas. Frames: T-12, ideas", "warnings: none"]);
    expect((await svc.getOutline(claude, ref, { frame: ["none"] })).split("\n")).toEqual([all[0], "loose", `  loose note "Loose" 280x44 @0,624 (by claude:shop)`, "warnings: none"]);
    expect((await svc.getOutline(claude, ref, { framesOnly: true })).split("\n")[1]).toMatch(/\(2 elements\)$/);
  });

  it("lists frames only above 150 elements, and the whole frame when one is asked [220]", async () => {
    const { ref } = await makeCanvas();
    const notes = (frame: string, n: number) => Array.from({ length: n }, (_, i) => ({ op: "set", id: `${frame}-${i}`, kind: "note", frame, x: 24 + (i % 10) * 300, y: 56 + Math.floor(i / 10) * 60 }));
    await ops(OWNER, ref, [{ op: "set", id: "a", kind: "frame", title: "A" }, { op: "set", id: "b", kind: "frame", title: "B" }, ...notes("a", 100)], {}, { outline: false });
    await ops(OWNER, ref, notes("b", 60), {}, { outline: false });

    const lines = (await svc.getOutline(OWNER, ref)).split("\n");
    expect(lines).toEqual([
      expect.stringContaining("· 2 frames · 162 elements"),
      expect.stringMatching(/^frame a "A" .* seq 1\) \(100 elements\)$/),
      expect.stringMatching(/^frame b "B" .* seq 2\) \(60 elements\)$/),
      `Read one frame: GET /canvases/${ref}/outline?frame=<key>`,
      "warnings: none",
    ]);
    const frame = (await svc.getOutline(OWNER, ref, { frame: "b" })).split("\n");
    expect(frame).toHaveLength(1 + 1 + 60 + 1);
    expect(frame[0]).toContain("· 2 frames · 162 elements");
  });

  it("shows write-only warnings in the response of the write and not in a later read", async () => {
    const { ref, claude } = await makeCanvas();
    await ops(claude, ref, [{ op: "set", id: "f", kind: "frame", title: "F", layout: "free" }, { op: "set", id: "a", kind: "note", frame: "f", x: 24, y: 56 }]);
    const write = await ops(claude, ref, [{ op: "set", id: "b", kind: "note", frame: "f", x: -50, y: 60 }, { op: "remove", id: "never" }]);
    expect(write.warnings.map((w) => w.code)).toEqual(["already_removed", "clamped", "overlap"]);
    expect(write.outline).toContain("  clamped b: ");
    const read = await svc.getOutline(claude, ref);
    expect(read).toContain("  overlap b: b overlaps a by 256 x 40 px");
    expect(read).not.toContain("clamped");
    expect(read).not.toContain("already_removed");
  });

  it("marks a chat's note that a guest rewrote", async () => {
    const { ref, claude } = await makeCanvas();
    await ops(claude, ref, [{ op: "set", id: "n1", kind: "note", text: "The chat's words" }]);
    await guestOps(ref, [{ op: "set", id: "n1", text: "The guest's words" }]);
    expect(await svc.getOutline(claude, ref)).toContain(`  n1 note "The guest's words" 280x44 @0,0 (by claude:shop, edited by guest:reviewer)`);
  });
});

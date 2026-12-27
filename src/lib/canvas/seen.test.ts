import { describe, expect, it } from "vitest";
import { withFolderMarks } from "./folders";
import type { Box } from "./geometry";
import {
  badgeLabel,
  badgeOf,
  badgeText,
  compactSeen,
  decodeIndex,
  decodeLegacySeen,
  decodeSeen,
  dwell,
  encodeIndex,
  encodeSeen,
  firstSeen,
  fitSeen,
  idsInView,
  isUnseen,
  keepShown,
  markAllSeen,
  markOwnSeq,
  markSeen,
  mergeSeen,
  ownAmong,
  ownIds,
  readableAt,
  SEEN_DWELL_MS,
  SEEN_MAX_ENTRIES,
  SEEN_MAX_INDEX,
  SEEN_MAX_OWN,
  seenKeysToDrop,
  shareInView,
  stepUnseen,
  sumBadges,
  unseenOf,
  withIndexEntry,
  type SeenRow,
  type SeenState,
} from "./seen";

const el = (id: string, seq: number) => ({ id, seq });
const state = (base: number, seen: Record<string, number> = {}, own: number[] = []): SeenState => ({ base, seen, own });
const box = (x: number, y: number, w: number, h: number): Box => ({ x, y, w, h });
const row = (id: string, kind: SeenRow["kind"], b: Box, frame: string | null = null, seq = 1): SeenRow => ({ id, kind, frame, seq, box: b });
const rowsOf = (...rows: SeenRow[]) => new Map(rows.map((r) => [r.id, r]));

describe("what is unseen", () => {
  it("a first open sets the baseline at the canvas's seq: nothing already there lights up, and later changes do", () => {
    const s = firstSeen(40);
    expect(unseenOf(s, [el("a", 12), el("b", 40)])).toEqual([]);
    expect(unseenOf(s, [el("a", 41), el("b", 40), el("c", 57)])).toEqual(["a", "c"]);
  });

  it("an element is unseen when its seq is above the seq it was seen at", () => {
    const s = markSeen(state(10), [el("a", 14)]);
    expect(isUnseen(s, el("a", 14))).toBe(false);
    expect(isUnseen(s, el("a", 15))).toBe(true);
    expect(isUnseen(s, el("b", 11))).toBe(true);
    expect(isUnseen(s, el("b", 10))).toBe(false);
  });

  it("marking is per element and never lowers what is recorded", () => {
    const s = markSeen(state(10), [el("a", 14)]);
    expect(markSeen(s, [el("a", 12)])).toBe(s);
    expect(markSeen(s, [el("b", 9)])).toBe(s);
    expect(markSeen(s, [el("b", 20)]).seen).toEqual({ a: 14, b: 20 });
  });

  it("a write this browser made outside the editor is seen by its seq", () => {
    const s = markOwnSeq(state(10), 15);
    expect(unseenOf(s, [el("a", 15), el("b", 15), el("c", 16)])).toEqual(["c"]);
    expect(markOwnSeq(s, 15)).toBe(s);
    expect(markOwnSeq(s, 4)).toBe(s);
    let many = s;
    for (let n = 16; n < 16 + SEEN_MAX_OWN + 5; n++) many = markOwnSeq(many, n);
    expect(many.own).toHaveLength(SEEN_MAX_OWN);
  });

  it("mark all as seen raises the baseline over everything", () => {
    const s = markAllSeen(state(10, { a: 14, z: 30 }, [12, 40]), 25);
    expect(s).toEqual({ base: 25, seen: { z: 30 }, own: [40] });
    expect(unseenOf(s, [el("a", 24), el("b", 25), el("c", 26)])).toEqual(["c"]);
  });
});

describe("whose change it was", () => {
  const previous = new Map([
    ["a", 5],
    ["b", 5],
    ["c", 5],
  ]);
  const rows = [el("a", 9), el("b", 9), el("c", 5), el("new", 9)];

  it("only what is named as this browser's own is its own, among what rose", () => {
    expect(ownAmong(rows, previous, new Set(["b", "c"])).map((r) => r.id)).toEqual(["b"]);
    expect(ownAmong(rows, previous, new Set(["new"])).map((r) => r.id)).toEqual(["new"]);
  });

  it("a change nobody vouches for is someone else's: a feed that started over, a retry that brought another writer's row", () => {
    // The tab was away for a long time and its list was replaced: `a` and `b` rose, and no write of this tab is among them.
    const after = [el("a", 30), el("b", 31)];
    const mine = ownIds(after, new Set<number>());
    expect(ownAmong(after, new Map([["a", 5]]), mine)).toEqual([]);
    expect(unseenOf(markSeen(state(5), ownAmong(after, new Map([["a", 5]]), mine)), after)).toEqual(["a", "b"]);
    // A retry answered with `a` at this tab's write 30 and `b` at someone's later write 31.
    expect([...ownIds(after, new Set([30]))]).toEqual(["a"]);
    expect(unseenOf(markSeen(state(5), ownAmong(after, new Map(), ownIds(after, new Set([30])))), after)).toEqual(["b"]);
  });

  it("own edits are never unseen, and a change by someone else to the same element is", () => {
    let s = state(5);
    s = markSeen(s, ownAmong([el("a", 9)], new Map([["a", 5]]), ownIds([el("a", 9)], new Set([9]))));
    expect(unseenOf(s, [el("a", 9)])).toEqual([]);
    expect(unseenOf(s, [el("a", 10)])).toEqual(["a"]);
  });
});

describe("the stored text", () => {
  it("round-trips", () => {
    const s = state(120, { "co-a": 130, n1: 141 }, [135]);
    expect(decodeSeen(encodeSeen(s))).toEqual(s);
    expect(encodeSeen(state(7))).toBe('{"v":1,"b":7,"s":{}}');
  });

  it("refuses what is not a state, and drops entries that say nothing", () => {
    for (const raw of [null, "", "12", "[]", "{", '{"v":2,"b":1}', '{"v":1,"b":-1}', '{"v":1,"b":"4"}']) expect(decodeSeen(raw)).toBeNull();
    expect(decodeSeen('{"v":1,"b":10,"s":{"a":12,"b":10,"c":"x","d":1.5},"o":[3,11,"q"]}')).toEqual(state(10, { a: 12 }, [11]));
    expect(decodeSeen('{"v":1,"b":10,"s":[1,2]}')).toEqual(state(10));
  });

  it("takes the number the page kept before as the baseline", () => {
    expect(decodeLegacySeen("42")).toEqual(firstSeen(42));
    expect(decodeLegacySeen(null)).toBeNull();
    expect(decodeLegacySeen("")).toBeNull();
    expect(decodeLegacySeen("soon")).toBeNull();
  });
});

describe("compacting", () => {
  it("raises the baseline to the canvas seq when nothing is unseen, and the map empties", () => {
    const s = state(10, { a: 14, b: 16 });
    expect(compactSeen(s, [el("a", 14), el("b", 16), el("c", 3)], 16)).toEqual(state(16));
  });

  it("stops just under the oldest unseen element and keeps the entries above it", () => {
    const s = state(10, { a: 14, b: 20 });
    const rows = [el("a", 14), el("b", 20), el("u", 17)];
    const out = compactSeen(s, rows, 20);
    expect(out).toEqual(state(16, { b: 20 }));
    // It says the same about every live element.
    expect(unseenOf(out, rows)).toEqual(unseenOf(s, rows));
  });

  it("drops entries of removed elements and entries an element has moved past", () => {
    const s = state(10, { gone: 15, stale: 12, kept: 30 });
    expect(compactSeen(s, [el("stale", 25), el("kept", 30)], 30).seen).toEqual({ kept: 30 });
  });

  it("a list that is behind does not forget what was seen past it", () => {
    // The kept page after an edit, or a tab that has not polled yet: `n` is not in its rows, and was seen at 20.
    const s = state(11, { n: 20 });
    const behind = compactSeen(s, [el("x", 12)], 15);
    expect(behind).toEqual(state(11, { n: 20 }));
    // When the list catches up, `n` is still seen and only `x` is not.
    expect(unseenOf(behind, [el("x", 12), el("n", 20)])).toEqual(["x"]);
    // Once the list is complete past it and still does not hold it, it is gone.
    expect(compactSeen(s, [el("x", 12)], 20).seen).toEqual({});
  });

  it("an element held for a gesture keeps the baseline under someone's change to it", () => {
    // `e` is drawn at 8 while 12 is someone's write to it: the editor says its list is complete up to 11.
    const during = compactSeen(firstSeen(8), [el("e", 8)], 11);
    expect(unseenOf(during, [el("e", 12)])).toEqual(["e"]);
  });

  it("returns the same state when there is nothing to drop", () => {
    const s = state(16, { b: 20 });
    expect(compactSeen(s, [el("b", 20), el("u", 17)], 20)).toBe(s);
  });

  it("over the cap the oldest unseen elements count as seen, and nothing that was seen lights up", () => {
    const rows = [el("old", 11), ...Array.from({ length: SEEN_MAX_ENTRIES + 10 }, (_, i) => el(`e${i}`, 100 + i))];
    const s = markSeen(state(10), rows.slice(1));
    const out = compactSeen(s, rows, 100 + SEEN_MAX_ENTRIES + 10);
    expect(Object.keys(out.seen)).toHaveLength(SEEN_MAX_ENTRIES);
    expect(unseenOf(out, rows)).toEqual([]);
  });

  it("fits the text into its limit", () => {
    const rows = [el("old", 11), ...Array.from({ length: 400 }, (_, i) => el(`element-with-a-long-id-${i}`, 100 + i))];
    const s = markSeen(state(10), rows.slice(1));
    const out = fitSeen(s, rows, 500, 2000);
    expect(encodeSeen(out).length).toBeLessThanOrEqual(2000);
    expect(unseenOf(out, rows)).toEqual([]);
    // With room, nothing is given up.
    expect(unseenOf(fitSeen(s, rows, 500), rows)).toEqual(["old"]);
  });
});

describe("two tabs", () => {
  it("agree on the union of what each has seen", () => {
    const a = state(10, { x: 14, y: 18 }, [12]);
    const b = state(13, { x: 16, z: 20 }, [15]);
    const m = mergeSeen(a, b);
    expect(m).toEqual(state(13, { x: 16, y: 18, z: 20 }, [15]));
    expect(mergeSeen(b, a)).toEqual(m);
    expect(mergeSeen(m, a)).toEqual(m);
  });
});

describe("in view", () => {
  const view = box(0, 0, 1000, 800);

  it("measures the share of the element on screen", () => {
    expect(shareInView(box(100, 100, 200, 100), view)).toBe(1);
    expect(shareInView(box(900, 0, 200, 100), view)).toBeCloseTo(0.5);
    expect(shareInView(box(2000, 0, 200, 100), view)).toBe(0);
  });

  it("for an element larger than the screen, measures the share of the screen it fills", () => {
    expect(shareInView(box(-500, -500, 4000, 4000), view)).toBe(1);
    expect(shareInView(box(700, -500, 4000, 4000), view)).toBeCloseTo(0.3);
  });

  it("an element with no area still counts where it is", () => {
    expect(shareInView(box(10, 10, 0, 0), view)).toBe(1);
    expect(shareInView(box(-10, -10, 0, 0), view)).toBe(0);
  });

  it("text needs 50 percent, pictures and frames 25, and nothing counts below that", () => {
    const b = box(0, 0, 400, 300);
    expect(readableAt("note", b, 0.5)).toBe(true);
    expect(readableAt("note", b, 0.49)).toBe(false);
    expect(readableAt("chart", b, 0.3)).toBe(false);
    expect(readableAt("connector", b, 0.4)).toBe(false);
    expect(readableAt("image", b, 0.25)).toBe(true);
    expect(readableAt("compare", b, 0.24)).toBe(false);
    expect(readableAt("frame", b, 0.25)).toBe(true);
  });

  it("an element has to be 20 px tall on screen, except at 100 percent and above", () => {
    expect(readableAt("image", box(0, 0, 300, 76), 0.25)).toBe(false);
    expect(readableAt("image", box(0, 0, 300, 80), 0.25)).toBe(true);
    expect(readableAt("shape", box(0, 0, 300, 20), 0.9)).toBe(false);
    expect(readableAt("shape", box(0, 0, 300, 20), 1)).toBe(true);
  });

  it("a one-line note counts at the 50 percent step", () => {
    expect(readableAt("note", box(0, 0, 240, 44), 0.5)).toBe(true);
  });

  it("takes what is mostly on screen and readable", () => {
    const rows = rowsOf(row("in", "note", box(100, 100, 200, 100)), row("half", "note", box(900, 100, 200, 100)), row("out", "note", box(3000, 100, 200, 100)));
    expect([...idsInView(rows, rows.keys(), { box: view, zoom: 1 })]).toEqual(["in"]);
    // The same place zoomed out too far to read.
    expect([...idsInView(rows, rows.keys(), { box: view, zoom: 0.3 })]).toEqual([]);
  });

  it("a frame is seen by itself, and each child on its own", () => {
    const rows = rowsOf(
      row("f", "frame", box(0, 0, 3000, 2000)),
      row("near", "note", box(100, 100, 200, 100), "f"),
      row("far", "note", box(2500, 1500, 200, 100), "f"),
    );
    // Zoomed into the top left of a large frame: the screen is filled by it.
    expect([...idsInView(rows, rows.keys(), { box: view, zoom: 1 })]).toEqual(["f", "near"]);
  });

  it("a whole frame on screen at a readable zoom shows all of its children at once", () => {
    const rows = rowsOf(
      row("f", "frame", box(0, 0, 1600, 1200)),
      row("small", "shape", box(100, 100, 200, 30), "f"),
      row("other", "note", box(1300, 1000, 200, 100), "f"),
      row("loose", "shape", box(100, 1300, 200, 30)),
    );
    const whole = { box: box(-100, -100, 2000, 1600), zoom: 0.5 };
    // `small` is 15 px tall on screen: on its own it would not count. In the whole frame it does.
    expect([...idsInView(rows, rows.keys(), whole)]).toEqual(["f", "small", "other"]);
    // Zoomed out further the frame itself still counts, and its text does not.
    expect([...idsInView(rows, rows.keys(), { box: box(-100, -100, 4000, 3200), zoom: 0.25 })]).toEqual(["f"]);
  });

  it("the element the page went to by request is not judged by zoom", () => {
    const rows = rowsOf(row("f", "frame", box(0, 0, 9000, 6000)));
    const far = { box: box(-500, -500, 10000, 8000), zoom: 0.1 };
    expect([...idsInView(rows, ["f"], far)]).toEqual([]);
    expect([...idsInView(rows, ["f"], far, "f")]).toEqual(["f"]);
    // It still has to be on screen.
    expect([...idsInView(rows, ["f"], { box: box(20000, 0, 1000, 800), zoom: 0.1 }, "f")]).toEqual([]);
  });

  it("that waiver lasts for the view the fit gave, and no longer", () => {
    const note = row("n", "note", box(0, 0, 200, 100));
    const at = (zoom: number, x = -100) => ({ box: box(x, -100, 1000 / zoom, 800 / zoom), zoom });
    const start = { id: "n", zoom: null, was: false };
    // On its way there the element is not on screen yet: the waiver waits.
    expect(keepShown(start, note, at(1, 5000), false)).toBe(start);
    // The move ended at 30 percent with the element on screen: that is the zoom it holds for.
    const there = keepShown(start, note, at(0.3), true);
    expect(there).toEqual({ id: "n", zoom: 0.3, was: true });
    expect(keepShown(there!, note, at(0.3), true)).toBe(there);
    // Zooming in keeps it, zooming out from there ends it, and so does moving away.
    expect(keepShown(there!, note, at(0.6), true)).not.toBeNull();
    expect(keepShown(there!, note, at(0.1), true)).toBeNull();
    expect(keepShown(there!, note, at(0.3, 5000), true)).toBeNull();
    // A step the person left before the dwell: later, far out, the element is judged like any other.
    expect(keepShown(start, note, at(0.1, 5000), true)).toBeNull();
    expect(keepShown(start, undefined, at(1), true)).toBeNull();
  });
});

describe("the dwell", () => {
  it("an element counts after a full second in view", () => {
    let step = dwell(new Map(), new Set(["a"]), 1000);
    expect(step).toEqual({ since: new Map([["a", 1000]]), done: [], next: 1000 + SEEN_DWELL_MS });
    step = dwell(step.since, new Set(["a"]), 1600);
    expect(step.done).toEqual([]);
    step = dwell(step.since, new Set(["a"]), 2000);
    expect(step.done).toEqual(["a"]);
    expect(step.since.size).toBe(0);
    expect(step.next).toBeNull();
  });

  it("panning past does not count: leaving the view starts the time again", () => {
    let step = dwell(new Map(), new Set(["a"]), 0);
    step = dwell(step.since, new Set(), 400);
    expect(step.since.size).toBe(0);
    step = dwell(step.since, new Set(["a"]), 800);
    step = dwell(step.since, new Set(["a"]), 1200);
    expect(step.done).toEqual([]);
    expect(step.next).toBe(1800);
  });

  it("says when the next one is due", () => {
    const step = dwell(new Map([["a", 100]]), new Set(["a", "b"]), 500);
    expect(step.next).toBe(1100);
    expect(step.since).toEqual(new Map([["a", 100], ["b", 500]]));
  });
});

describe("stepping through what is unseen", () => {
  const order = ["a", "b", "c", "d", "e"];
  const unseen = new Set(["b", "d"]);

  it("goes forward and back in reading order and wraps around", () => {
    expect(stepUnseen(order, unseen, null, 1)).toBe("b");
    expect(stepUnseen(order, unseen, "b", 1)).toBe("d");
    expect(stepUnseen(order, unseen, "d", 1)).toBe("b");
    expect(stepUnseen(order, unseen, null, -1)).toBe("d");
    expect(stepUnseen(order, unseen, "d", -1)).toBe("b");
    expect(stepUnseen(order, unseen, "b", -1)).toBe("d");
  });

  it("starts after the last one even when it was seen or removed meanwhile", () => {
    expect(stepUnseen(order, new Set(["d"]), "b", 1)).toBe("d");
    expect(stepUnseen(order, unseen, "gone", 1)).toBe("b");
    expect(stepUnseen(order, new Set(["b"]), "b", 1)).toBe("b");
  });

  it("has nowhere to go when nothing is unseen", () => {
    expect(stepUnseen(order, new Set(), "b", 1)).toBeNull();
    expect(stepUnseen([], unseen, null, 1)).toBeNull();
  });
});

describe("the index for the lists", () => {
  it("round-trips, reads the form without a time and ignores what is not an index", () => {
    const index = withIndexEntry(withIndexEntry({}, "3", 40, 2, 100), "9", 12, 0, 200);
    expect(decodeIndex(encodeIndex(index))).toEqual({ "3": [40, 2, 100], "9": [12, 0, 200] });
    expect(decodeIndex(null)).toEqual({});
    expect(decodeIndex("nope")).toEqual({});
    expect(decodeIndex('{"3":[1],"4":"x","5":[2,-1],"6":[7,0]}')).toEqual({ "6": [7, 0, 0] });
  });

  it("is the same object when an entry does not change", () => {
    const index = withIndexEntry({}, "3", 40, 2, 100);
    expect(withIndexEntry(index, "3", 40, 2, 100)).toBe(index);
    expect(withIndexEntry(index, "3", 41, 2, 100)).not.toBe(index);
  });

  it("stays under its cap and keeps the canvas just written", () => {
    let index = {};
    for (let i = 1; i <= SEEN_MAX_INDEX + 20; i++) index = withIndexEntry(index, String(i), i, 0, i);
    expect(Object.keys(index)).toHaveLength(SEEN_MAX_INDEX);
    expect(withIndexEntry(index, "1", 5, 1, 9999)["1"]).toEqual([5, 1, 9999]);
  });

  it("over the cap the canvas opened longest ago goes, whatever its id", () => {
    // Canvas 1 was opened last and canvas 7 first. Object keys that are numbers come lowest first, which is not what decides.
    let index = withIndexEntry({}, "7", 1, 0, 100, 2);
    index = withIndexEntry(index, "1", 1, 0, 300, 2);
    index = withIndexEntry(index, "5", 1, 0, 200, 2);
    expect(Object.keys(index).sort()).toEqual(["1", "5"]);
  });

  it("a full store first loses the states nothing lists, then the canvases opened longest ago", () => {
    const index = { "1": [5, 0, 300], "2": [5, 0, 100], "3": [5, 0, 200], "4": [5, 0, 400] } as const;
    const keys = ["canvas.unseen.1", "canvas.unseen.2", "canvas.unseen.3", "canvas.unseen.4", "canvas.unseen.index", "canvas.view.1", "theme"];
    // Nothing unlisted: the older half of the others goes, and never the one being written, the index or another feature's key.
    expect(seenKeysToDrop(keys, index, "canvas.unseen.4")).toEqual(["canvas.unseen.2", "canvas.unseen.3"]);
    // A deleted canvas, a share link and the number kept before go first, and then nothing listed is touched.
    expect(seenKeysToDrop([...keys, "canvas.unseen.99", "canvas.unseen.sh_abc", "canvas.seen.7"], index, "canvas.unseen.4")).toEqual([
      "canvas.seen.7",
      "canvas.unseen.99",
      "canvas.unseen.sh_abc",
    ]);
    // Private mode: nothing is stored, so there is nothing to make room with.
    expect(seenKeysToDrop([], {}, "canvas.unseen.4")).toEqual([]);
  });

  it("a canvas never opened in this browser has no mark", () => {
    expect(badgeOf({}, "3", 99)).toBeNull();
  });

  it("marks a canvas with unseen elements, and one whose elements changed since it was last read", () => {
    const index = { "3": [40, 2, 0], "4": [40, 0, 0] } as const;
    expect(badgeOf(index, "3", 40)).toEqual({ count: 2, more: false });
    expect(badgeOf(index, "3", 44)).toEqual({ count: 2, more: true });
    expect(badgeOf(index, "4", 40)).toBeNull();
    expect(badgeOf(index, "4", 41)).toEqual({ count: 0, more: true });
  });

  it("a new title, an archive or a removal moves the canvas seq and leaves no mark: no element is newer than what was read", () => {
    // The canvas was read at 40. It was renamed since (canvas seq 41), and its newest element is still at 38.
    expect(badgeOf({ "4": [40, 0, 0] }, "4", 38)).toBeNull();
  });

  it("adds the marks of a folder's canvases", () => {
    expect(sumBadges([null, null])).toBeNull();
    expect(sumBadges([{ count: 2, more: false }, null, { count: 0, more: true }])).toEqual({ count: 2, more: true });
  });

  it("words the mark", () => {
    expect(badgeText({ count: 3, more: false })).toBe("3");
    expect(badgeText({ count: 3, more: true })).toBe("3+");
    expect(badgeText({ count: 0, more: true })).toBe("");
    expect(badgeLabel({ count: 1, more: false })).toBe("1 unseen change");
    expect(badgeLabel({ count: 3, more: true })).toBe("3 unseen changes and more");
    expect(badgeLabel({ count: 0, more: true })).toBe("new changes");
  });

  it("gives each sidebar folder the id and seq of its canvases, archived ones left out", () => {
    const canvases = [
      { id: 1, elementSeq: 10, folder: "Flows" },
      { id: 2, elementSeq: 20, folder: "flows " },
      { id: 3, elementSeq: 30, folder: "" },
      { id: 4, elementSeq: 40, folder: "Flows", archivedAt: new Date(0) },
    ];
    expect(withFolderMarks([{ name: "Flows", canvases: 2 }, { name: "Empty", canvases: 0 }], canvases)).toEqual([
      { name: "Flows", canvases: 2, marks: [[1, 10], [2, 20]] },
      { name: "Empty", canvases: 0, marks: [] },
    ]);
  });
});

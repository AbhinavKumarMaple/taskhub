import { describe, expect, it } from "vitest";
import { ID_MESSAGE } from "@/lib/canvas/ids";
import { MAX_OPS_PER_BATCH, MAX_SEQ } from "@/lib/canvas/limits";
import { ELEMENT_KINDS, KIND_FIELDS, withDefaults, type CanvasElement, type ElementKind } from "@/lib/canvas/types";
import { AppError, Conflict, Invalid } from "./errors";
import {
  assertNoProtoKeys,
  assertOpsBodyBytes,
  assertPropsBytes,
  assertStorable,
  attachmentRef,
  canvasRef,
  compareInput,
  createCanvasInput,
  createShareInput,
  fieldsOf,
  guestUploadInput,
  inOp,
  KIND_SCHEMAS,
  listCanvasesInput,
  mergeProps,
  opLabel,
  parse,
  parseCanvas,
  parseGuestOpsInput,
  parseOp,
  parseOpsInput,
  parseProps,
  replaceFrameInput,
  saveVersionInput,
  seqNumber,
  splitSetOp,
  updateShareInput,
  withOp,
} from "./validation";

/** The AppError a call throws. */
function thrown(fn: () => unknown): AppError {
  try {
    fn();
  } catch (e) {
    if (e instanceof AppError) return e;
    throw e;
  }
  throw new Error("expected an error");
}
const message = (fn: () => unknown) => thrown(fn).message;

/** A `set` of a new element, the way the ops code runs it: split, merge onto nothing, check. */
function create(element: Record<string, unknown>) {
  const kind = element.kind as ElementKind;
  const { columns, props } = splitSetOp(kind, element);
  return { columns, props: parseProps(kind, mergeProps(kind, null, props)) as Record<string, unknown> };
}

// The examples of spec 3.7, one per kind.
const EXAMPLES: Record<ElementKind, Record<string, unknown>> = {
  frame: { id: "T-12", kind: "frame", title: "T-12 Checkout page", layout: "column", task: "T-12", x: 0, y: 0, w: 1216, h: 656 },
  note: { id: "n1", kind: "note", frame: "T-12", text: "**Why**: the old button was below the fold.", style: "plain", x: 24, y: 568, w: 280, h: 64 },
  shape: { id: "co-valid", kind: "shape", frame: "checkout-flow", shape: "diamond", label: "Card valid?", color: "amber" },
  connector: { id: "co-valid-co-charge", kind: "connector", from: "co-valid", to: "co-charge", label: "yes" },
  image: { id: "logo", kind: "image", frame: "ideas", asset: 93, alt: "Logo sketch, a shopping bag with a tick", caption: "Option B" },
  compare: {
    id: "cmp-T-12",
    kind: "compare",
    frame: "T-12",
    task: "T-12",
    title: "Pay button",
    before: { asset: 91, alt: "Checkout page, Pay button below the fold", label: "Before" },
    after: { asset: 92, alt: "Checkout page, Pay button under the order total", label: "After" },
    note: "Button moved under the total.",
    mode: "side",
  },
  chart: {
    id: "lcp",
    kind: "chart",
    frame: "perf",
    chart: "bar",
    title: "Largest paint by page",
    unit: "ms",
    labels: ["Home", "Checkout"],
    series: [
      { name: "Before", values: [2400, 4200] },
      { name: "After", values: [1300, 2100] },
    ],
  },
};

describe("the schema of each kind", () => {
  it.each(ELEMENT_KINDS)("round-trips the %s example of the spec unchanged", (kind) => {
    const example = EXAMPLES[kind];
    const { columns, props } = create(example);
    const { id, kind: k, ...rest } = example;
    expect(k).toBe(kind);
    expect(typeof id).toBe("string");
    expect({ ...columns, ...props }).toEqual(rest);
  });

  it("has a strict schema for every kind and lists its fields", () => {
    for (const kind of ELEMENT_KINDS) {
      expect(KIND_SCHEMAS[kind]).toBeDefined();
      expect(fieldsOf(kind)).toEqual([...KIND_FIELDS[kind], "frame", "x", "y", "w", "h", "z"]);
    }
  });

  it("stores only what was sent and leaves the defaults to withDefaults", () => {
    expect(create({ kind: "note" }).props).toEqual({});
    expect(create({ kind: "shape", label: "Cart" }).props).toEqual({ label: "Cart" });

    const base = { frame: null, x: 0, y: 0, w: 10, h: 10, z: 0, locked: false, seq: 1, createdBy: "a", createdAt: "", updatedBy: "a", updatedAt: "" };
    const full = (el: Record<string, unknown>) => withDefaults({ ...base, ...el } as CanvasElement) as Record<string, unknown>;
    expect(full({ id: "f", kind: "frame", title: "T" })).toMatchObject({ layout: "column", direction: "LR", task: null, color: null });
    expect(full({ id: "n", kind: "note" })).toMatchObject({ text: "", style: "plain", color: null, size: "m" });
    expect(full({ id: "s", kind: "shape" })).toMatchObject({ shape: "rect", label: "", color: "gray", size: "m" });
    expect(full({ id: "c", kind: "connector", from: "a", to: "b" })).toMatchObject({ label: "", line: "elbow", arrow: "end", dash: false, color: "gray" });
    expect(full({ id: "i", kind: "image", asset: 1, alt: "A picture" })).toMatchObject({ caption: "", fit: "contain", backing: "white" });
    expect(full({ id: "c", kind: "compare", before: { asset: 1, alt: "old" }, after: { asset: 2, alt: "new" } })).toMatchObject({
      title: "",
      note: "",
      task: null,
      mode: "side",
      before: { asset: 1, alt: "old", label: "Before" },
      after: { asset: 2, alt: "new", label: "After" },
    });
    expect(full({ id: "ch", kind: "chart", chart: "bar", labels: ["a"], series: [{ name: "s", values: [1] }] })).toMatchObject({ title: "", unit: "", stacked: false });
    // a stored value wins over its default, and the loose `frame: null` stays
    expect(full({ id: "s", kind: "shape", shape: "pill", color: "red" })).toMatchObject({ shape: "pill", color: "red", frame: null });
  });

  it("trims strings and counts their length after trimming", () => {
    expect(create({ kind: "note", text: "  hello  " }).props).toEqual({ text: "hello" });
    expect(create({ kind: "note", text: ` ${"x".repeat(10_000)} ` }).props.text).toHaveLength(10_000);
    expect(create({ kind: "frame", title: "  Checkout " }).props).toEqual({ title: "Checkout" });
  });

  it("stores a task ref in upper case and refuses anything else", () => {
    expect(create({ kind: "frame", title: "x", task: "t-12.3" }).props.task).toBe("T-12.3");
    expect(message(() => create({ kind: "frame", title: "x", task: "CV-3" }))).toBe("task must look like T-12 or T-12.3");
  });

  it("applies the text limits", () => {
    const tooLong = (kind: ElementKind, field: string, max: number, rest: Record<string, unknown> = {}) =>
      thrown(() => create({ kind, ...rest, [field]: "x".repeat(max + 1) }));
    expect(tooLong("note", "text", 10_000).message).toBe("text must be at most 10,000 characters.");
    expect(tooLong("note", "text", 10_000).extra).toEqual({ rule: "text_too_long" });
    expect(tooLong("shape", "label", 500).message).toBe("label must be at most 500 characters.");
    expect(tooLong("frame", "title", 200).message).toBe("title must be at most 200 characters.");
    expect(tooLong("connector", "label", 200, { from: "a", to: "b" }).message).toBe("label must be at most 200 characters.");
    expect(tooLong("image", "alt", 500, { asset: 1 }).message).toBe("alt must be at most 500 characters.");
    expect(tooLong("image", "caption", 500, { asset: 1, alt: "A picture" }).message).toBe("caption must be at most 500 characters.");
    const side = { asset: 1, alt: "A picture" };
    expect(tooLong("compare", "note", 2000, { before: side, after: side }).message).toBe("note must be at most 2,000 characters.");
    expect(message(() => create({ kind: "compare", before: { ...side, label: "x".repeat(61) }, after: side }))).toBe(
      "before.label must be at most 60 characters.",
    );
    // at the limit is fine
    expect(create({ kind: "shape", label: "x".repeat(500) }).props.label).toHaveLength(500);
  });

  it("requires the required fields", () => {
    expect(message(() => create({ kind: "frame" }))).toBe("title is required");
    expect(message(() => create({ kind: "frame", title: "  " }))).toBe("title must not be empty.");
    expect(message(() => create({ kind: "connector", from: "a" }))).toBe("to is required");
    expect(message(() => create({ kind: "image", alt: "A picture" }))).toBe("asset is required");
    expect(message(() => create({ kind: "image", asset: 93 }))).toBe("alt is required");
    expect(message(() => create({ kind: "image", asset: 93, alt: "" }))).toBe("alt must not be empty.");
    expect(message(() => create({ kind: "compare", after: { asset: 2, alt: "new" } }))).toBe("before is required");
    expect(message(() => create({ kind: "chart", chart: "bar", labels: ["a"] }))).toBe("series is required");
  });

  it("checks references by shape only: asset ids and connector ends", () => {
    expect(message(() => create({ kind: "image", asset: "93", alt: "A picture" }))).toBe('asset must be a number (got "93").');
    expect(message(() => create({ kind: "image", asset: 1.5, alt: "A picture" }))).toBe("asset must be a whole number (got 1.5).");
    expect(message(() => create({ kind: "image", asset: 0, alt: "A picture" }))).toBe("asset must be an asset id.");
    expect(message(() => create({ kind: "connector", from: "a", to: "a" }))).toBe("a connector cannot join an element to itself");
    expect(message(() => create({ kind: "connector", from: "a b", to: "c" }))).toBe(`from ${ID_MESSAGE.slice(3)}`);
    expect(message(() => create({ kind: "connector", from: "a", to: "none" }))).toBe('to cannot be "none"');
  });
});

describe("unknown fields and enum values", () => {
  it("names an unknown field, the kind and the fields that exist", () => {
    const e = thrown(() => splitSetOp("shape", { op: "set", id: "co-valid", colour: "amber" }));
    expect(e).toBeInstanceOf(Invalid);
    expect(e.message).toBe('unknown field "colour" for kind shape. Fields: shape, label, color, size, frame, x, y, w, h, z.');
    expect(e.extra).toEqual({ rule: "unknown_field" });
    expect(message(() => splitSetOp("shape", { op: "set", id: "co-valid", text: "hi" }))).toBe(
      'unknown field "text" for kind shape. Fields: shape, label, color, size, frame, x, y, w, h, z.',
    );
    expect(message(() => splitSetOp("note", { label: "hi" }))).toBe(
      'unknown field "label" for kind note. Fields: text, style, color, size, frame, x, y, w, h, z.',
    );
  });

  it("hints at kind for the field type", () => {
    expect(message(() => splitSetOp("note", { op: "set", type: "note" }))).toBe('unknown field "type". Did you mean "kind"?');
    expect(message(() => parseOpsInput({ ops: [{ op: "set", type: "note", text: "hi" }] }))).toBe(
      'op 1 (set): unknown field "type". Did you mean "kind"?',
    );
  });

  it("prints the value that was sent for an enum", () => {
    const op = { op: "set", id: "co-valid", color: "#ff0000" };
    const e = thrown(() => inOp(2, op, () => parseProps("shape", mergeProps("shape", null, splitSetOp("shape", op).props))));
    expect(e.message).toBe('op 2 (set "co-valid"): color must be one of gray, blue, green, amber, red, purple, pink, teal (got "#ff0000").');
    expect(e.extra).toEqual({ rule: "bad_value", op: 2, id: "co-valid" });
    expect(message(() => create({ kind: "shape", shape: "hexagon" }))).toBe(
      'shape must be one of rect, pill, ellipse, diamond, cylinder (got "hexagon").',
    );
    expect(message(() => create({ kind: "note", size: "xl" }))).toBe('size must be one of s, m, l (got "xl").');
    expect(message(() => create({ kind: "frame", title: "x", layout: "stack" }))).toBe(
      'layout must be one of column, row, grid, flow, free (got "stack").',
    );
    expect(message(() => create({ kind: "connector", from: "a", to: "b", dash: "yes" }))).toBe('dash must be true or false (got "yes").');
  });

  it("names an unknown field inside a nested object", () => {
    const side = { asset: 1, alt: "A picture" };
    expect(message(() => create({ kind: "compare", before: { ...side, caption: "x" }, after: side }))).toBe(
      'unknown field "caption" in before. Fields: asset, alt, label.',
    );
    expect(
      message(() => create({ kind: "chart", chart: "bar", labels: ["a"], series: [{ name: "s", values: [1], colour: "red" }] })),
    ).toBe('unknown field "colour" in series[0]. Fields: name, values, color.');
  });

  it("drops the server-stamped fields in either spelling, so a read element can be sent back", () => {
    const { columns, props } = splitSetOp("shape", {
      op: "set",
      id: "co-valid",
      kind: "shape",
      label: "Card valid?",
      locked: false,
      seq: 38,
      createdBy: "claude:shop",
      created_by: "claude:shop",
      createdAt: "2026-12-24T09:40:00.000Z",
      created_at: "2026-12-24T09:40:00.000Z",
      updatedBy: "owner",
      updated_by: "owner",
      updatedAt: "2026-12-24T10:15:00.000Z",
      updated_at: "2026-12-24T10:15:00.000Z",
      deletedAt: null,
      deleted_at: null,
    });
    expect(columns).toEqual({ locked: false });
    expect({ ...props }).toEqual({ label: "Card valid?" });
  });
});

describe("column fields", () => {
  it("rounds positions and sizes to whole numbers", () => {
    expect(splitSetOp("note", { x: 10.4, y: -0.4, w: 280.6, h: 64 }).columns).toEqual({ x: 10, y: 0, w: 281, h: 64 });
  });

  it("wants x and y together", () => {
    expect(message(() => splitSetOp("note", { x: 10 }))).toBe("send both x and y, or neither");
    expect(message(() => splitSetOp("note", { y: 10 }))).toBe("send both x and y, or neither");
    expect(splitSetOp("note", { x: 1, y: 2 }).columns).toEqual({ x: 1, y: 2 });
  });

  it("keeps coordinates, sizes and z inside their ranges", () => {
    expect(message(() => splitSetOp("note", { x: 1_000_001, y: 0 }))).toBe("x must be between -1000000 and 1000000.");
    expect(message(() => splitSetOp("note", { x: 0, y: -1_000_001 }))).toBe("y must be between -1000000 and 1000000.");
    expect(splitSetOp("note", { x: -1_000_000, y: 1_000_000 }).columns).toEqual({ x: -1_000_000, y: 1_000_000 });
    expect(message(() => splitSetOp("note", { w: 20_001 }))).toBe("w must be at most 20000.");
    expect(message(() => splitSetOp("frame", { h: 20_001 }))).toBe("h must be at most 20000.");
    expect(splitSetOp("frame", { w: 20_000, h: 20_000 }).columns).toEqual({ w: 20_000, h: 20_000 });
    expect(message(() => splitSetOp("note", { z: 1_000_001 }))).toBe("z must be between -1000000 and 1000000.");
    expect(message(() => splitSetOp("note", { z: -1_000_001 }))).toBe("z must be between -1000000 and 1000000.");
    expect(splitSetOp("note", { z: -1_000_000 }).columns).toEqual({ z: -1_000_000 });
    expect(splitSetOp("note", { z: 2.5 }).columns).toEqual({ z: 2.5 });
  });

  it("refuses a z, x or w that is not a finite number", () => {
    expect(message(() => splitSetOp("note", { z: Number.NaN }))).toBe("z must be a number (got null).");
    expect(message(() => splitSetOp("note", { z: Number.POSITIVE_INFINITY }))).toBe("z must be a number (got null).");
    expect(message(() => splitSetOp("note", { z: "2" }))).toBe('z must be a number (got "2").');
    expect(message(() => splitSetOp("note", { x: "10", y: 0 }))).toBe('x must be a number (got "10").');
    expect(message(() => splitSetOp("note", { locked: 1 }))).toBe("locked must be true or false (got 1).");
  });

  it("holds each kind to its minimum size", () => {
    expect(message(() => splitSetOp("frame", { w: 199 }))).toBe("w must be at least 200.");
    expect(message(() => splitSetOp("frame", { h: 119 }))).toBe("h must be at least 120.");
    expect(message(() => splitSetOp("note", { h: 31 }))).toBe("h must be at least 32.");
    expect(message(() => splitSetOp("shape", { w: 47 }))).toBe("w must be at least 48.");
    expect(message(() => splitSetOp("image", { w: 31 }))).toBe("w must be at least 32.");
    expect(message(() => splitSetOp("compare", { w: 319 }))).toBe("w must be at least 320.");
    expect(message(() => splitSetOp("chart", { h: 159 }))).toBe("h must be at least 160.");
    expect(splitSetOp("note", { w: 80, h: 32 }).columns).toEqual({ w: 80, h: 32 });
  });

  it("takes a frame key or null, and never a frame inside a frame", () => {
    expect(splitSetOp("note", { frame: "T-12" }).columns).toEqual({ frame: "T-12" });
    expect(splitSetOp("note", { frame: null }).columns).toEqual({ frame: null });
    expect(splitSetOp("frame", { frame: null }).columns).toEqual({ frame: null });
    expect(message(() => splitSetOp("frame", { frame: "T-12" }))).toBe("a frame cannot be inside another frame");
    expect(message(() => splitSetOp("note", { frame: "none" }))).toBe('frame cannot be "none"');
    expect(message(() => splitSetOp("note", { frame: "a b" }))).toBe(`frame ${ID_MESSAGE.slice(3)}`);
  });

  it("ignores the geometry and frame sent on a connector", () => {
    const { columns, props } = splitSetOp("connector", { from: "a", to: "b", frame: "x", x: 5, y: 5, w: 9, h: 9, z: 3, locked: true });
    expect(columns).toEqual({ locked: true });
    expect({ ...props }).toEqual({ from: "a", to: "b" });
  });
});

describe("the merge", () => {
  it("is one level deep: a key sent replaces that key, and the others stay", () => {
    const stored = { shape: "diamond", label: "Card valid?", color: "amber" };
    expect({ ...mergeProps("shape", stored, { label: "Card and address valid?" }) }).toEqual({
      shape: "diamond",
      label: "Card and address valid?",
      color: "amber",
    });
  });

  it("replaces a nested value whole, so a partial before is refused", () => {
    const stored = { before: { asset: 91, alt: "old page", label: "Before" }, after: { asset: 92, alt: "new page" } };
    const merged = mergeProps("compare", stored, { before: { alt: "new text" } });
    expect(merged.before).toEqual({ alt: "new text" });
    expect(message(() => parseProps("compare", merged))).toBe("before.asset is required");
  });

  it("removes an optional field with null, so its default applies again", () => {
    const merged = mergeProps("shape", { shape: "diamond", color: "amber", label: "x" }, { color: null, label: null });
    expect({ ...merged }).toEqual({ shape: "diamond" });
    expect(parseProps("shape", merged)).toEqual({ shape: "diamond" });
    expect({ ...mergeProps("frame", { title: "x", task: "T-12", color: "red" }, { task: null, color: null }) }).toEqual({ title: "x" });
  });

  it("refuses null for a required field", () => {
    expect(message(() => mergeProps("frame", { title: "x" }, { title: null }))).toBe("title is required");
    expect(message(() => mergeProps("image", { asset: 1, alt: "A picture" }, { asset: null }))).toBe("asset is required");
    expect(message(() => mergeProps("compare", {}, { before: null }))).toBe("before is required");
    expect(message(() => mergeProps("chart", {}, { series: null }))).toBe("series is required");
  });

  it("builds on an object without a prototype and never reads inherited keys", () => {
    const merged = mergeProps("note", { text: "a" }, { text: "b" });
    expect(Object.getPrototypeOf(merged)).toBeNull();
    expect(Object.getPrototypeOf(splitSetOp("note", { text: "a" }).props)).toBeNull();
    // a stored object that inherits a key does not pass it on
    const inherited = Object.create({ text: "inherited" }) as Record<string, unknown>;
    expect({ ...mergeProps("note", inherited, {}) }).toEqual({});
  });

  it("refuses a key that is not a field of the kind", () => {
    expect(message(() => mergeProps("note", {}, { label: "x" }))).toMatch(/^unknown field "label" for kind note\./);
  });
});

describe("keys that could reach a prototype", () => {
  const proto = (extra: string) => JSON.parse(`{"op":"set","id":"n1","kind":"note",${extra}}`) as Record<string, unknown>;

  it("refuses __proto__, constructor and prototype as unknown fields", () => {
    for (const key of ["__proto__", "constructor", "prototype"]) {
      const op = proto(`"${key}":{"polluted":true}`);
      expect(Object.hasOwn(op, key)).toBe(true);
      const e = thrown(() => parseOpsInput({ ops: [op] }));
      expect(e.status).toBe(400);
      expect(e.message).toBe(`op 1 (set "n1"): unknown field "${key}".`);
      expect(e.extra).toEqual({ rule: "unknown_field", op: 1, id: "n1" });
      expect(message(() => splitSetOp("note", op))).toBe(`unknown field "${key}" for kind note. Fields: text, style, color, size, frame, x, y, w, h, z.`);
    }
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

  it("refuses them at any depth", () => {
    const op = JSON.parse('{"op":"set","id":"c","kind":"compare","before":{"asset":1,"alt":"A picture","__proto__":{"x":1}},"after":{"asset":2,"alt":"A picture"}}');
    expect(message(() => parseOpsInput({ ops: [op] }))).toBe('op 1 (set "c"): unknown field "__proto__".');
    expect(message(() => parseProps("compare", { before: op.before, after: op.after }))).toBe('unknown field "__proto__".');
    expect(() => assertNoProtoKeys([{ a: [{ constructor: 1 }] }])).toThrow(Invalid);
    expect(() => assertNoProtoKeys({ a: "constructor", b: ["__proto__"] })).not.toThrow();
  });

  it("still lets constructor and toString be ids", () => {
    const { ops } = parseOpsInput({ ops: [{ op: "set", id: "constructor", kind: "note" }, { op: "remove", id: "toString" }] });
    expect(ops.map((o) => (o as { id?: string }).id)).toEqual(["constructor", "toString"]);
  });
});

describe("strings that cannot be stored", () => {
  it("refuses U+0000 and an unpaired surrogate with a 400 that names the field", () => {
    for (const bad of ["a\u0000b", "a\ud800b", "\udc00", "end\ud83d"]) {
      const e = thrown(() => create({ kind: "note", text: bad }));
      expect(e.status).toBe(400);
      expect(e.message).toBe("text holds a character that cannot be stored.");
    }
    expect(message(() => parseOpsInput({ ops: [{ op: "set", id: "n1", text: "a\u0000b" }] }))).toBe("ops[0].text holds a character that cannot be stored.");
    expect(message(() => parseOpsInput({ ops: [{ op: "set", id: "n1" }], summary: "x\ud800" }))).toBe("summary holds a character that cannot be stored.");
  });

  it("names a nested field", () => {
    expect(() => assertStorable({ before: { alt: "ok" }, series: [{ name: "a" }, { name: "b\u0000" }] })).toThrow(
      "series[1].name holds a character that cannot be stored.",
    );
    expect(() => assertStorable("x\u0000", "title")).toThrow("title holds a character that cannot be stored.");
  });

  it("runs before the length limit", () => {
    expect(message(() => create({ kind: "note", text: `${"x".repeat(20_000)}\u0000` }))).toBe("text holds a character that cannot be stored.");
  });

  it("accepts paired surrogates and other scripts", () => {
    expect(create({ kind: "note", text: "ok 😀 日本語 مرحبا" }).props.text).toBe("ok 😀 日本語 مرحبا");
    expect(() => assertStorable({ a: ["😀"], b: 1, c: null, d: true })).not.toThrow();
  });
});

describe("seq numbers", () => {
  it("accepts whole numbers from 0 to 2^53 - 1, as numbers or digits", () => {
    expect(parseCanvas(seqNumber, 0)).toBe(0);
    expect(parseCanvas(seqNumber, 42)).toBe(42);
    expect(parseCanvas(seqNumber, "42")).toBe(42);
    expect(parseCanvas(seqNumber, MAX_SEQ)).toBe(MAX_SEQ);
    expect(parseCanvas(seqNumber, String(MAX_SEQ))).toBe(MAX_SEQ);
    expect(MAX_SEQ).toBe(2 ** 53 - 1);
  });

  it("refuses anything else, for since and for if_seq", () => {
    const expected = `since must be a whole number from 0 to ${MAX_SEQ}.`;
    for (const bad of [-1, 1.5, "1.5", "-1", "", "abc", "1e3", "0x10", null, undefined, true, 2 ** 53, "9007199254740992", Number.NaN]) {
      expect(message(() => parseCanvas(seqNumber, bad, "since")), String(bad)).toBe(expected);
    }
    expect(message(() => parseOpsInput({ ops: [{ op: "layout" }], ifSeq: -1 }))).toBe(`if_seq must be a whole number from 0 to ${MAX_SEQ}.`);
    expect(message(() => parseOpsInput({ ops: [{ op: "layout" }], ifSeq: 1.5 }))).toBe(`if_seq must be a whole number from 0 to ${MAX_SEQ}.`);
    expect(parseOpsInput({ ops: [{ op: "layout" }], ifSeq: 42 }).ifSeq).toBe(42);
    expect(parseOpsInput({ ops: [{ op: "layout" }], ifSeq: 0 }).ifSeq).toBe(0);
  });
});

describe("chart rules", () => {
  const chart = (over: Record<string, unknown>) =>
    create({ kind: "chart", chart: "bar", labels: ["Home", "Checkout", "Cart"], series: [{ name: "Before", values: [1, 2, 3] }], ...over });

  it("wants one value per label in every series", () => {
    expect(message(() => chart({ series: [{ name: "Before", values: [1, 2] }] }))).toBe("series[0].values must have 3 numbers, one per label");
    expect(
      message(() =>
        chart({
          series: [
            { name: "Before", values: [1, 2, 3] },
            { name: "After", values: [1, 2, 3, 4] },
          ],
        }),
      ),
    ).toBe("series[1].values must have 3 numbers, one per label");
    expect(message(() => chart({ labels: ["Home"], series: [{ name: "a", values: [] }] }))).toBe("series[0].values must have 1 number, one per label");
  });

  it("holds labels, series and points to their limits", () => {
    const labels = (n: number) => Array.from({ length: n }, (_, i) => `L${i}`);
    const series = (n: number, len: number) => Array.from({ length: n }, (_, i) => ({ name: `S${i}`, values: Array(len).fill(1) }));
    expect(chart({ labels: labels(50), series: series(6, 50) }).props.labels).toHaveLength(50);
    expect(message(() => chart({ labels: labels(51), series: series(1, 51) }))).toBe("labels can hold at most 50 items.");
    expect(message(() => chart({ labels: labels(2), series: series(7, 2) }))).toBe("series can hold at most 6 items.");
    expect(message(() => chart({ labels: [], series: series(1, 0) }))).toBe("labels needs at least 1.");
    expect(message(() => chart({ series: [] }))).toBe("series needs at least 1.");
    expect(message(() => chart({ labels: ["x".repeat(61)], series: series(1, 1) }))).toBe("labels[0] must be at most 60 characters.");
    expect(message(() => chart({ labels: [""], series: series(1, 1) }))).toBe("labels[0] must not be empty.");
    expect(message(() => chart({ series: [{ name: "", values: [1, 2, 3] }] }))).toBe("series[0].name must not be empty.");
    expect(message(() => chart({ unit: "x".repeat(21) }))).toBe("unit must be at most 20 characters.");
  });

  it("accepts 50 labels by 6 series, the 300 values the limits allow together", () => {
    const labels = Array.from({ length: 50 }, (_, i) => `L${i}`);
    const series = Array.from({ length: 6 }, (_, i) => ({ name: `S${i}`, values: Array(50).fill(1) }));
    expect(chart({ labels, series }).props.series).toHaveLength(6);
  });

  it("refuses a value that is not a finite number in range", () => {
    expect(message(() => chart({ series: [{ name: "a", values: [1, Number.NaN, 3] }] }))).toBe("series[0].values[1] must be a number (got null).");
    expect(message(() => chart({ series: [{ name: "a", values: [1, "2", 3] }] }))).toBe('series[0].values[1] must be a number (got "2").');
    expect(message(() => chart({ series: [{ name: "a", values: [1, Number.POSITIVE_INFINITY, 3] }] }))).toBe(
      "series[0].values[1] must be a number (got null).",
    );
    expect(message(() => chart({ series: [{ name: "a", values: [1, 1e12 + 1, 3] }] }))).toBe("series[0].values[1] must be between -1e12 and 1e12.");
    expect(message(() => chart({ series: [{ name: "a", values: [-1e12 - 1, 2, 3] }] }))).toBe("series[0].values[0] must be between -1e12 and 1e12.");
    expect(chart({ series: [{ name: "a", values: [-1e12, 0, 1e12] }] }).props.series).toEqual([{ name: "a", values: [-1e12, 0, 1e12] }]);
  });

  it("holds a pie to one series, 12 labels, no negative value and a sum above zero", () => {
    const pie = (over: Record<string, unknown>) => chart({ chart: "pie", ...over });
    expect(pie({}).props.chart).toBe("pie");
    expect(
      message(() =>
        pie({
          series: [
            { name: "a", values: [1, 2, 3] },
            { name: "b", values: [1, 2, 3] },
          ],
        }),
      ),
    ).toBe("A pie chart takes exactly one series.");
    expect(message(() => pie({ series: [{ name: "a", values: [1, -2, 3] }] }))).toBe("A pie chart cannot hold a negative value.");
    expect(message(() => pie({ series: [{ name: "a", values: [0, 0, 0] }] }))).toBe("The values of a pie chart must add up to more than zero.");
    const labels = (n: number) => Array.from({ length: n }, (_, i) => `L${i}`);
    expect(pie({ labels: labels(12), series: [{ name: "a", values: Array(12).fill(1) }] }).props.labels).toHaveLength(12);
    expect(message(() => pie({ labels: labels(13), series: [{ name: "a", values: Array(13).fill(1) }] }))).toBe("A pie chart takes at most 12 labels.");
  });

  it("takes a colour per series and nothing else", () => {
    expect(chart({ series: [{ name: "a", values: [1, 2, 3], color: "teal" }] }).props.series).toEqual([{ name: "a", values: [1, 2, 3], color: "teal" }]);
    expect(message(() => chart({ series: [{ name: "a", values: [1, 2, 3], color: "#0aa" }] }))).toBe(
      'series[0].color must be one of gray, blue, green, amber, red, purple, pink, teal (got "#0aa").',
    );
    expect(message(() => chart({ chart: "donut" }))).toBe('chart must be one of bar, line, pie (got "donut").');
  });
});

describe("ops", () => {
  it("labels an op by position, name and target", () => {
    expect(opLabel(3, { op: "set", id: "co-valid" })).toBe('op 3 (set "co-valid")');
    expect(opLabel(3, { op: "set", kind: "note" })).toBe("op 3 (set)");
    expect(opLabel(2, { op: "remove", id: "n1" })).toBe('op 2 (remove "n1")');
    expect(opLabel(2, { op: "remove", ids: ["a", "b"] })).toBe("op 2 (remove)");
    expect(opLabel(1, { op: "graph", frame: "checkout-flow" })).toBe('op 1 (graph "checkout-flow")');
    expect(opLabel(4, { op: "layout", frame: "perf" })).toBe('op 4 (layout "perf")');
    expect(opLabel(4, { op: "layout" })).toBe("op 4 (layout)");
    expect(opLabel(1, { op: "add", id: "x" })).toBe("op 1");
    expect(opLabel(1, null)).toBe("op 1");
  });

  it("refuses an unknown op with the list of ops", () => {
    const e = thrown(() => parseOpsInput({ ops: [{ op: "add", id: "x", kind: "note" }] }));
    expect(e.message).toBe('op 1: unknown op "add". Use set, remove, graph or layout.');
    expect(e.extra).toEqual({ rule: "unknown_op", op: 1 });
    expect(message(() => parseOpsInput({ ops: [{ op: "layout" }, { id: "x" }] }))).toBe('op 2: missing "op". Use set, remove, graph or layout.');
    expect(message(() => parseOpsInput({ ops: ["set"] }))).toBe('op 1: an op must be an object such as {"op":"set", ...}.');
  });

  it("keeps the error class, adds op and id, and names an op once", () => {
    const e = withOp(new Conflict("this element is locked by the owner.", { rule: "locked" }), 2, { op: "set", id: "n1" });
    expect(e).toBeInstanceOf(Conflict);
    expect(e.name).toBe("Conflict");
    expect(e.status).toBe(409);
    expect(e.code).toBe("conflict");
    expect(e.message).toBe('op 2 (set "n1"): this element is locked by the owner.');
    expect(e.extra).toEqual({ rule: "locked", op: 2, id: "n1" });
    const again = thrown(() =>
      inOp(5, { op: "layout" }, () => {
        throw e;
      }),
    );
    expect(again).toBe(e);
    expect(() =>
      inOp(1, { op: "set" }, () => {
        throw new TypeError("not ours");
      }),
    ).toThrow(TypeError);
  });

  it("parses set ops and leaves their fields for the kind's schema", () => {
    const { ops } = parseOpsInput({
      ops: [
        { op: "set", id: "co-valid", label: "Card and address valid?" },
        { op: "set", id: "addr-note", kind: "note", frame: "checkout-flow", text: "Address check added in T-19." },
        { op: "set", kind: "note", text: "no id" },
      ],
    });
    expect(ops).toEqual([
      { op: "set", id: "co-valid", label: "Card and address valid?" },
      { op: "set", id: "addr-note", kind: "note", frame: "checkout-flow", text: "Address check added in T-19." },
      { op: "set", kind: "note", text: "no id" },
    ]);
  });

  it("checks the id and kind of a set op", () => {
    expect(message(() => parseOp({ op: "set", id: "none", kind: "note" }, 1))).toBe('op 1 (set "none"): "none" cannot be used as an id');
    expect(thrown(() => parseOp({ op: "set", id: "none", kind: "note" }, 1)).extra).toEqual({ rule: "id_reserved", op: 1, id: "none" });
    expect(message(() => parseOp({ op: "set", id: "a b", kind: "note" }, 1))).toBe(`op 1 (set "a b"): ${ID_MESSAGE}`);
    expect(message(() => parseOp({ op: "set", id: "x".repeat(65), kind: "note" }, 1))).toMatch(/id must be 1 to 64 letters/);
    expect(message(() => parseOp({ op: "set", id: 12, kind: "note" }, 1))).toBe(`op 1 (set): ${ID_MESSAGE}`);
    expect(message(() => parseOp({ op: "set", id: "x", kind: "sticky" }, 2))).toBe(
      'op 2 (set "x"): kind must be one of frame, note, shape, connector, image, compare, chart (got "sticky").',
    );
  });

  it("parses remove ops", () => {
    expect(parseOp({ op: "remove", id: "n1" }, 1)).toEqual({ op: "remove", id: "n1" });
    expect(parseOp({ op: "remove", ids: ["a", "b", "a"] }, 1)).toEqual({ op: "remove", ids: ["a", "b"] });
    expect(parseOp({ op: "remove", id: "T-12", force: true }, 1)).toEqual({ op: "remove", id: "T-12", force: true });
    expect(message(() => parseOp({ op: "remove" }, 1))).toBe("op 1 (remove): send id or ids.");
    expect(message(() => parseOp({ op: "remove", ids: [] }, 1))).toBe("op 1 (remove): send id or ids.");
    expect(message(() => parseOp({ op: "remove", ids: "a" }, 1))).toBe("op 1 (remove): ids must be a list of ids.");
    expect(message(() => parseOp({ op: "remove", id: "a", cascade: true }, 3))).toBe('op 3 (remove "a"): unknown field "cascade". Fields: id, ids, force.');
    expect(message(() => parseOp({ op: "remove", id: "a", force: "yes" }, 1))).toBe('op 1 (remove "a"): force must be true or false (got "yes").');
  });

  it("parses a graph op and turns edge lists into objects", () => {
    const op = parseOp(
      {
        op: "graph",
        frame: "checkout-flow",
        title: "Checkout",
        direction: "LR",
        nodes: [
          { id: "co-cart", label: "Cart" },
          { id: "co-valid", label: "Card valid?", shape: "diamond", color: "amber" },
          { id: "co-charge", label: "Charge" },
        ],
        edges: [["co-cart", "co-valid"], ["co-valid", "co-charge", "yes"], { from: "co-valid", to: "co-cart", label: "no", dash: true }],
      },
      1,
    );
    expect(op).toEqual({
      op: "graph",
      frame: "checkout-flow",
      title: "Checkout",
      direction: "LR",
      nodes: [
        { id: "co-cart", label: "Cart" },
        { id: "co-valid", label: "Card valid?", shape: "diamond", color: "amber" },
        { id: "co-charge", label: "Charge" },
      ],
      edges: [
        { from: "co-cart", to: "co-valid" },
        { from: "co-valid", to: "co-charge", label: "yes" },
        { from: "co-valid", to: "co-cart", label: "no", dash: true },
      ],
    });
    expect(parseOp({ op: "graph", frame: "f", nodes: [{ id: "a", label: "A" }], task: "t-19", relayout: true }, 1)).toEqual({
      op: "graph",
      frame: "f",
      nodes: [{ id: "a", label: "A" }],
      edges: [],
      task: "T-19",
      relayout: true,
    });
  });

  it("refuses a bad graph op", () => {
    const g = (over: Record<string, unknown>) => () => parseOp({ op: "graph", frame: "f", nodes: [{ id: "a", label: "A" }], ...over }, 1);
    const many = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `n${i}`, label: "x" }));
    expect(message(g({ frame: undefined }))).toBe("op 1 (graph): frame is required");
    expect(message(g({ nodes: undefined }))).toBe('op 1 (graph "f"): nodes is required');
    expect(message(g({ nodes: many(101) }))).toBe('op 1 (graph "f"): at most 100 nodes.');
    expect(parseOp({ op: "graph", frame: "f", nodes: many(100) }, 1)).toMatchObject({ op: "graph" });
    expect(message(g({ nodes: many(2), edges: Array(201).fill(["n0", "n1"]) }))).toBe('op 1 (graph "f"): at most 200 edges.');
    expect(message(g({ nodes: [{ id: "a" }] }))).toBe('op 1 (graph "f"): nodes[0].label is required');
    expect(message(g({ nodes: [{ id: "a", label: "A", colour: "red" }] }))).toBe(
      'op 1 (graph "f"): unknown field "colour" in nodes[0]. Fields: id, label, shape, color, size.',
    );
    expect(message(g({ nodes: [{ id: "a", label: "A" }, { id: "a", label: "B" }] }))).toBe('op 1 (graph "f"): node "a" is listed twice.');
    expect(message(g({ edges: [["a", "zz"]] }))).toBe('op 1 (graph "f"): edge 1: "zz" is not a node of this graph.');
    expect(thrown(g({ edges: [["a", "zz"]] })).extra).toEqual({ rule: "connector_end", op: 1, id: "f" });
    expect(message(g({ edges: [["a", "a"]] }))).toBe('op 1 (graph "f"): edge 1: a connector cannot join an element to itself');
    expect(message(g({ edges: [["a"]] }))).toBe('op 1 (graph "f"): edges[0] must be [from, to] or [from, to, label].');
    expect(message(g({ direction: "RL" }))).toBe('op 1 (graph "f"): direction must be one of LR, TB (got "RL").');
    expect(message(g({ layout: "flow" }))).toBe('op 1 (graph "f"): unknown field "layout".');
  });

  it("parses layout ops", () => {
    expect(parseOp({ op: "layout" }, 1)).toEqual({ op: "layout" });
    expect(parseOp({ op: "layout", frame: "checkout-flow" }, 1)).toEqual({ op: "layout", frame: "checkout-flow" });
    expect(message(() => parseOp({ op: "layout", frame: "none" }, 2))).toBe('op 2 (layout "none"): "none" cannot be used as an id');
    expect(message(() => parseOp({ op: "layout", id: "x" }, 2))).toBe('op 2 (layout): unknown field "id". Fields: frame.');
  });

  it("holds a batch to its size", () => {
    const ops = (n: number) => Array.from({ length: n }, () => ({ op: "layout" }));
    expect(parseOpsInput({ ops: ops(MAX_OPS_PER_BATCH) }).ops).toHaveLength(200);
    expect(message(() => parseOpsInput({ ops: ops(240) }))).toBe("A batch can hold at most 200 ops; this one has 240.");
    expect(message(() => parseOpsInput({ ops: [] }))).toBe("ops needs at least one op.");
    expect(message(() => parseOpsInput({}))).toBe("ops must be a list of ops.");
    expect(message(() => parseOpsInput([]))).toBe("Body must be a JSON object");
    expect(message(() => parseOpsInput(null))).toBe("Body must be a JSON object");
  });

  it("cuts the summary to 200 characters", () => {
    expect(parseOpsInput({ ops: [{ op: "layout" }], summary: `  ${"x".repeat(300)}  ` }).summary).toHaveLength(200);
    expect(parseOpsInput({ ops: [{ op: "layout" }], summary: "Address check added" }).summary).toBe("Address check added");
    expect(parseOpsInput({ ops: [{ op: "layout" }], summary: "   " }).summary).toBeUndefined();
    expect(message(() => parseOpsInput({ ops: [{ op: "layout" }], summary: 12 }))).toBe("summary must be text.");
  });

  it("takes only ops through a share link, and at most 50 of them", () => {
    const one = { op: "set", id: "note-k3f7a2mq7x", kind: "note", text: "Looks right to me." };
    expect(parseGuestOpsInput({ ops: [one] })).toEqual({ ops: [one] });
    for (const key of ["ifSeq", "if_seq", "summary", "force"]) {
      const e = thrown(() => parseGuestOpsInput({ ops: [one], [key]: 1 }));
      expect(e.status).toBe(400);
      expect(e.message).toBe(`unknown field "${key}". Send only ops.`);
    }
    expect(message(() => parseGuestOpsInput({ ops: Array(51).fill(one) }))).toBe("A batch can hold at most 50 ops; this one has 51.");
    expect(parseGuestOpsInput({ ops: Array(50).fill(one) }).ops).toHaveLength(50);
  });

  it("refuses a body over its size", () => {
    expect(() => assertOpsBodyBytes(1_048_576)).not.toThrow();
    const e = thrown(() => assertOpsBodyBytes(1_468_006));
    expect(e.message).toBe("The request body is 1.4 MB; the limit is 1 MB. Send fewer ops per call.");
    expect(e.extra).toEqual({ rule: "body_too_large" });
    expect(() => assertOpsBodyBytes(262_144, { guest: true })).not.toThrow();
    expect(message(() => assertOpsBodyBytes(307_200, { guest: true }))).toBe("The request body is 300 KB; the limit is 256 KB.");
  });

  it("refuses an element over 32 KB of data", () => {
    expect(() => assertPropsBytes({ text: "x".repeat(32_000) })).not.toThrow();
    const e = thrown(() => assertPropsBytes({ labels: Array(690).fill("x".repeat(58)) }));
    expect(e.message).toBe("this element holds 41 KB of data; the limit is 32 KB.");
    expect(e.extra).toEqual({ rule: "props_limit" });
    // counted in UTF-8 bytes, not characters
    expect(() => assertPropsBytes({ text: "日".repeat(9_000) })).not.toThrow();
    expect(() => assertPropsBytes({ text: "日".repeat(11_000) })).toThrow(Invalid);
  });
});

describe("other canvas inputs", () => {
  it("reads canvas refs without case", () => {
    expect(parse(canvasRef, " cv-3 ")).toBe("CV-3");
    expect(() => parse(canvasRef, "DOC-3")).toThrow("must look like CV-3");
    expect(() => parse(canvasRef, "CV-3a")).toThrow(Invalid);
  });

  it("checks a new canvas", () => {
    expect(parse(createCanvasInput, { title: " Shop UI changes ", description: "Before and after" })).toEqual({
      title: "Shop UI changes",
      description: "Before and after",
    });
    expect(() => parse(createCanvasInput, { title: "" })).toThrow("title: required");
    expect(() => parse(createCanvasInput, { title: "x".repeat(201) })).toThrow(/^title: /);
    expect(() => parse(createCanvasInput, { title: "x", description: "x".repeat(5001) })).toThrow(/^description: /);
    expect(() => parse(createCanvasInput, { title: "x", spaceId: "shop" })).toThrow(/Space id/);
  });

  it("wants a task ref for the task filter of the list", () => {
    expect(parse(listCanvasesInput, { task: "t-12" }).task).toBe("T-12");
    expect(parse(listCanvasesInput, undefined)).toEqual({});
    expect(() => parse(listCanvasesInput, { task: "checkout" })).toThrow(/T-12/);
  });

  it("wants an id on every element of a frame replace", () => {
    const ok = { title: "T-19 Address check", task: "t-19", elements: [{ id: "t19-why", kind: "note", text: "x" }] };
    expect(parseCanvas(replaceFrameInput, ok)).toMatchObject({ task: "T-19", elements: [{ id: "t19-why" }] });
    expect(message(() => parseCanvas(replaceFrameInput, { elements: [{ id: "a", kind: "note" }, { kind: "note" }] }))).toBe(
      "element 2 needs an id, so the replace can be repeated",
    );
    expect(message(() => parseCanvas(replaceFrameInput, {}))).toBe("elements is required");
  });

  it("reads a compare call: task or frame, and asset or attachment on each side", () => {
    const side = { asset: 91, alt: "Checkout page, Pay button below the fold" };
    expect(parseCanvas(compareInput, { task: "t-12", before: side, after: { attachment: "t-12/46", alt: "After the change" } })).toEqual({
      task: "T-12",
      before: side,
      after: { attachment: { task: "T-12", id: 46 }, alt: "After the change" },
    });
    expect(message(() => parseCanvas(compareInput, { before: side, after: side }))).toBe("Send task or frame, so the comparison has a frame to live in");
    expect(message(() => parseCanvas(compareInput, { frame: "ideas", before: { alt: "old page" }, after: side }))).toBe("before needs asset or attachment");
    expect(message(() => parseCanvas(compareInput, { frame: "ideas", before: side, after: { ...side, attachment: "T-1/2" } }))).toBe(
      "after takes asset or attachment, not both",
    );
    expect(message(() => parseCanvas(compareInput, { frame: "ideas", before: { ...side, data: "AAAA" }, after: side }))).toBe(
      'unknown field "data" in before. Fields: asset, alt, label.',
    );
    expect(parseCanvas(attachmentRef, "T-12.3/45")).toEqual({ task: "T-12.3", id: 45 });
    expect(message(() => parseCanvas(attachmentRef, "45", "attachment"))).toBe("attachment must look like T-12/45");
  });

  it("wants a label of 1 to 120 characters for a named version", () => {
    expect(parseCanvas(saveVersionInput, { label: " Before the checkout redesign " })).toEqual({ label: "Before the checkout redesign" });
    expect(message(() => parseCanvas(saveVersionInput, {}))).toBe("label is required");
    expect(message(() => parseCanvas(saveVersionInput, { label: " " }))).toBe("label must not be empty.");
    expect(message(() => parseCanvas(saveVersionInput, { label: "x".repeat(121) }))).toBe("label must be at most 120 characters.");
  });

  it("reads the expiry of a new share link", () => {
    expect(parseCanvas(createShareInput, {})).toEqual({});
    expect(parseCanvas(createShareInput, { mode: "edit", label: "Design review", expiresIn: 3600 })).toEqual({
      mode: "edit",
      label: "Design review",
      expiresIn: 3600,
    });
    const at = parseCanvas(createShareInput, { expiresAt: "2026-12-31T10:00:00Z" });
    expect(at.expiresAt).toEqual(new Date("2026-12-31T10:00:00Z"));
    const expiresIn = "expires_in must be between 60 and 31536000 seconds. Leave it out for a permanent link.";
    for (const bad of [59, 31_536_001, 1.5, "3600", -1]) expect(message(() => parseCanvas(createShareInput, { expiresIn: bad }))).toBe(expiresIn);
    expect(parseCanvas(createShareInput, { expiresIn: 60 }).expiresIn).toBe(60);
    expect(parseCanvas(createShareInput, { expiresIn: 31_536_000 }).expiresIn).toBe(31_536_000);
    expect(message(() => parseCanvas(createShareInput, { expiresIn: 60, expiresAt: "2026-12-31T10:00:00Z" }))).toBe(
      "Send expires_in or expires_at, not both.",
    );
    expect(message(() => parseCanvas(createShareInput, { expiresAt: "tomorrow" }))).toMatch(/^expires_at must be an ISO time/);
    expect(message(() => parseCanvas(createShareInput, { expiresAt: "2026-12-31 10:00" }))).toMatch(/^expires_at must be an ISO time/);
    expect(message(() => parseCanvas(createShareInput, { label: "x".repeat(81) }))).toBe("label must be at most 80 characters.");
    expect(message(() => parseCanvas(createShareInput, { mode: "admin" }))).toBe('mode must be one of view, ask, edit (got "admin").');
  });

  it("lets only a view link be frozen", () => {
    expect(parseCanvas(createShareInput, { freeze: true })).toEqual({ freeze: true });
    expect(parseCanvas(createShareInput, { mode: "view", versionId: 12 })).toEqual({ mode: "view", versionId: 12 });
    expect(message(() => parseCanvas(createShareInput, { mode: "edit", freeze: true }))).toBe("a frozen link can only be view");
    expect(message(() => parseCanvas(createShareInput, { mode: "edit", versionId: 12 }))).toBe("a frozen link can only be view");
    expect(message(() => parseCanvas(createShareInput, { freeze: true, versionId: 12 }))).toBe("Send freeze or version_id, not both.");
  });

  it("makes a link permanent with a null expiry on update, and only there", () => {
    expect(parseCanvas(updateShareInput, { expiresAt: null })).toEqual({ expiresAt: null });
    expect(parseCanvas(updateShareInput, { label: "New label" })).toEqual({ label: "New label" });
    expect(parseCanvas(updateShareInput, { expiresIn: 86_400 })).toEqual({ expiresIn: 86_400 });
    expect(message(() => parseCanvas(updateShareInput, { expiresIn: 60, expiresAt: null }))).toBe("Send expires_in or expires_at, not both.");
    expect(parseCanvas(createShareInput, { expiresAt: null })).toEqual({});
  });

  it("reads the form of an upload through an edit link", () => {
    expect(parseCanvas(guestUploadInput, { alt: "Screenshot of the cart", id: "image-k3f7a2mq7x", frame: "ideas", x: "24.4", y: "56" })).toEqual({
      alt: "Screenshot of the cart",
      id: "image-k3f7a2mq7x",
      frame: "ideas",
      x: 24,
      y: 56,
    });
    expect(message(() => parseCanvas(guestUploadInput, { id: "image-k3f7a2mq7x" }))).toBe("alt is required");
    expect(message(() => parseCanvas(guestUploadInput, { alt: "A picture", x: 1 }))).toBe("send both x and y, or neither");
    expect(message(() => parseCanvas(guestUploadInput, { alt: "A picture", x: "2000000", y: "0" }))).toBe("x must be between -1000000 and 1000000.");
  });
});

import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { Box } from "../geometry";
import type { CanvasElement, ElementKind, ElementOf } from "../types";
import { exportFileName, fileNamePart, MAX_PDF_SIDE, MAX_PNG_PIXELS, MAX_PNG_PIXELS_TOUCH_WEBKIT, MAX_PNG_SIDE, outputSize, pdfPage, pngPixelLimit, pngSize } from "./output";
import { exportPalette, mixHex } from "./palette";
import { EXPORT_PADDING, exportFrames, planExport } from "./scope";
import { exportSvg, type ExportAsset } from "./svg";
import { clampLines, inlineRuns, markdownLines, wrapRuns, wrapText, xml } from "./text";

const AT = "2026-12-20T09:40:00.000Z";
const SIZES: Record<ElementKind, { w: number; h: number }> = {
  frame: { w: 960, h: 540 },
  note: { w: 280, h: 120 },
  shape: { w: 160, h: 72 },
  connector: { w: 0, h: 0 },
  image: { w: 320, h: 240 },
  compare: { w: 1008, h: 400 },
  chart: { w: 480, h: 320 },
};

function make<K extends ElementKind>(kind: K, id: string, fields: Partial<ElementOf<K>> = {}): ElementOf<K> {
  return { id, kind, frame: null, x: 0, y: 0, ...SIZES[kind], z: 0, locked: false, seq: 1, createdBy: "claude:shop", createdAt: AT, updatedBy: "claude:shop", updatedAt: AT, ...fields } as ElementOf<K>;
}

const PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";
/** An uploaded SVG with a script in it, as base64: it may only ever be the `href` of an `<image>`. */
const EVIL_SVG = `data:image/svg+xml;base64,${Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>').toString("base64")}`;
const BAD = `<img src=x onerror=alert(1)> "><script>alert(1)</script> & 'q' \u0007 ]]>`;

const light = exportPalette("light");
const assets = new Map<number, ExportAsset | null>([
  [1, { dataUrl: PNG, width: 800, height: 400 }],
  [2, { dataUrl: PNG, width: 400, height: 800 }],
  [3, { dataUrl: EVIL_SVG, width: 100, height: 100 }],
]);
const svgOf = (elements: CanvasElement[], bounds: Box = { x: -24, y: -24, w: 1200, h: 800 }, over: Partial<Parameters<typeof exportSvg>[3]> = {}, with_ = assets) =>
  exportSvg(elements, with_, bounds, { palette: light, background: light.bg, ...over });

/** Fails unless `svg` is well-formed XML made of the tags, attributes and entities the exporter writes. */
function parse(svg: string): { tags: { name: string; attrs: Record<string, string> }[]; text: string } {
  const tag = /<(\/)?([A-Za-z][\w.-]*)((?:\s+[A-Za-z_][\w:.-]*="[^"<]*")*)\s*(\/)?>/y;
  const stack: string[] = [];
  const tags: { name: string; attrs: Record<string, string> }[] = [];
  let text = "";
  const entities = (s: string, where: string) => {
    for (const m of s.matchAll(/&[^;]{0,12};?/g)) if (!/^&(amp|lt|gt|quot|#39);$/.test(m[0])) throw new Error(`Bad entity ${m[0]} in ${where}`);
    if (/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/.test(s)) throw new Error(`Control character in ${where}`);
  };
  for (let i = 0; i < svg.length; ) {
    if (svg[i] === "<") {
      tag.lastIndex = i;
      const m = tag.exec(svg);
      if (!m) throw new Error(`Not a tag at ${i}: ${svg.slice(i, i + 60)}`);
      const [, close, name, rawAttrs, selfClosing] = m;
      if (close) {
        if (rawAttrs.trim() || selfClosing || stack.pop() !== name) throw new Error(`Unbalanced </${name}> at ${i}`);
      } else {
        const attrs: Record<string, string> = {};
        for (const a of rawAttrs.matchAll(/\s+([A-Za-z_][\w:.-]*)="([^"<]*)"/g)) {
          if (a[1] in attrs) throw new Error(`Attribute ${a[1]} twice on <${name}>`);
          entities(a[2], `${name}@${a[1]}`);
          attrs[a[1]] = a[2];
        }
        tags.push({ name, attrs });
        if (!selfClosing) stack.push(name);
      }
      i = tag.lastIndex;
    } else {
      const next = svg.indexOf("<", i);
      const chunk = svg.slice(i, next === -1 ? svg.length : next);
      if (chunk.includes(">")) throw new Error(`Raw > in text: ${chunk.slice(0, 60)}`);
      if (!stack.length && chunk.trim()) throw new Error("Text outside the root element");
      entities(chunk, "text");
      text += `${chunk}\n`;
      i = next === -1 ? svg.length : next;
    }
  }
  if (stack.length) throw new Error(`Unclosed <${stack.join("><")}>`);
  if (tags[0]?.name !== "svg" || tags.filter((t) => t.name === "svg" && t.attrs.xmlns).length !== 1) throw new Error("One root <svg> with its namespace is expected");
  return { tags, text };
}

const decode = (s: string) => s.replace(/&(amp|lt|gt|quot|#39);/g, (_, e: string) => ({ amp: "&", lt: "<", gt: ">", quot: '"', "#39": "'" })[e]!);

const ALLOWED_TAGS = new Set(["svg", "title", "g", "rect", "line", "path", "circle", "ellipse", "polygon", "text", "tspan", "image", "clipPath"]);

/** The rules of section 11 on the exported document. */
function assertSafe(svg: string) {
  const { tags } = parse(svg);
  for (const { name, attrs } of tags) {
    expect(ALLOWED_TAGS.has(name), `<${name}>`).toBe(true);
    for (const [key, value] of Object.entries(attrs)) {
      expect(/^on/i.test(key), `${name}@${key}`).toBe(false);
      expect(key === "style" || key === "class" || key === "xlink:href" || key === "src", `${name}@${key}`).toBe(false);
      if (key === "href") {
        expect(name).toBe("image");
        expect(value).toMatch(/^data:image\/(png|jpeg|gif|webp|avif|svg\+xml);base64,[A-Za-z0-9+/]+={0,2}$/);
      } else {
        // Nothing but an `href` may point anywhere, and a `url()` only at a clip path of this document.
        expect(/(?:https?:|javascript:|data:|\/\/)/i.test(value) && key !== "xmlns", `${name}@${key}=${value}`).toBe(false);
        for (const m of value.matchAll(/url\(([^)]*)\)/g)) expect(m[1]).toMatch(/^#cvx-\d+$/);
      }
      if (key === "id") expect(value).toMatch(/^cvx-\d+$/);
    }
  }
  expect(svg).not.toMatch(/<script|<foreignObject|<style|<a[\s>]|<use|<iframe|<!DOCTYPE|<!ENTITY|<\?/i);
  return tags;
}

describe("planExport", () => {
  const frame = make("frame", "f1", { title: "Checkout", x: 100, y: 200, w: 600, h: 400 });
  const a = make("shape", "a", { frame: "f1", x: 40, y: 80, w: 160, h: 72 });
  const b = make("shape", "b", { frame: "f1", x: 360, y: 80, w: 160, h: 72 });
  const loose = make("note", "n", { x: 900, y: 0, w: 280, h: 120 });
  const ab = make("connector", "ab", { frame: "f1", from: "a", to: "b" });
  const bn = make("connector", "bn", { from: "b", to: "n" });
  const all = [frame, a, b, loose, ab, bn];

  it("takes the whole canvas with 24 px around the content", () => {
    const plan = planExport(all, { kind: "all" })!;
    expect(plan.bounds).toEqual({ x: 100 - EXPORT_PADDING, y: 0 - EXPORT_PADDING, w: 1080 + 2 * EXPORT_PADDING, h: 600 + 2 * EXPORT_PADDING });
    expect([...plan.only].sort()).toEqual(["a", "ab", "b", "bn", "f1", "n"]);
  });

  it("returns null for an empty canvas", () => {
    expect(planExport([], { kind: "all" })).toBeNull();
    expect(planExport([], { kind: "selection", ids: [] })).toBeNull();
  });

  it("takes a selection as the union of its boxes in canvas coordinates, with 24 px around", () => {
    // `a` is a child: its box is measured from its frame.
    const plan = planExport(all, { kind: "selection", ids: ["a", "n"] })!;
    expect(plan.bounds).toEqual({ x: 140 - 24, y: 0 - 24, w: 1180 - 140 + 48, h: 352 + 48 });
    expect([...plan.only].sort()).toEqual(["a", "n"]);
  });

  it("draws a connector only when both of its ends are selected", () => {
    // Both ends selected: the connector comes along though it was not selected itself.
    expect(planExport(all, { kind: "selection", ids: ["a", "b"] })!.only.has("ab")).toBe(true);
    // One end selected: the connector stays out, selected or not.
    const one = planExport(all, { kind: "selection", ids: ["b", "bn", "ab"] })!;
    expect([...one.only]).toEqual(["b"]);
    // A connector alone is nothing to draw.
    expect(planExport(all, { kind: "selection", ids: ["ab"] })).toBeNull();
    // Ids that are gone are ignored.
    expect([...planExport(all, { kind: "selection", ids: ["gone", "n"] })!.only]).toEqual(["n"]);
  });

  it("brings what is in a selected frame", () => {
    const plan = planExport(all, { kind: "selection", ids: ["f1"] })!;
    expect([...plan.only].sort()).toEqual(["a", "ab", "b", "f1"]);
    expect(plan.bounds).toEqual({ x: 76, y: 176, w: 648, h: 448 });
  });

  it("takes a frame with everything in it, and nothing for an id that is not a frame", () => {
    const plan = planExport(all, { kind: "frame", id: "f1" })!;
    expect([...plan.only].sort()).toEqual(["a", "ab", "b", "f1"]);
    expect(plan.bounds).toEqual({ x: 76, y: 176, w: 648, h: 448 });
    expect(planExport(all, { kind: "frame", id: "a" })).toBeNull();
    expect(planExport(all, { kind: "frame", id: "gone" })).toBeNull();
  });

  it("takes an area as the rectangle itself, with everything that touches it", () => {
    const box = { x: 450, y: 250, w: 300, h: 200 };
    const plan = planExport(all, { kind: "area", box })!;
    expect(plan.bounds).toEqual(box);
    // The frame and `b` touch it, `a` and the loose note do not. Both connectors run through it.
    expect([...plan.only].sort()).toEqual(["ab", "b", "bn", "f1"]);
    const far = planExport(all, { kind: "area", box: { x: 5000, y: 5000, w: 100, h: 100 } })!;
    expect(far.only.size).toBe(0);
  });

  it("rounds an area outward to whole pixels and refuses one that is too small or not a number", () => {
    expect(planExport(all, { kind: "area", box: { x: 10.4, y: 10.6, w: 99.2, h: 50 } })!.bounds).toEqual({ x: 10, y: 10, w: 100, h: 51 });
    expect(planExport(all, { kind: "area", box: { x: 0, y: 0, w: 4, h: 400 } })).toBeNull();
    expect(planExport(all, { kind: "area", box: { x: 0, y: 0, w: Number.NaN, h: 400 } })).toBeNull();
    expect(planExport(all, { kind: "area", box: { x: 0, y: 0, w: Infinity, h: 400 } })).toBeNull();
  });

  it("lists the frames left to right", () => {
    expect(exportFrames([make("frame", "z", { title: "Second", x: 900 }), ...all])).toEqual([
      { id: "f1", title: "Checkout" },
      { id: "z", title: "Second" },
    ]);
  });
});

describe("exportSvg", () => {
  it("writes an empty document with only its background", () => {
    const svg = svgOf([], { x: 0, y: 0, w: 100, h: 50 });
    const tags = assertSafe(svg);
    expect(tags.map((t) => t.name)).toEqual(["svg", "rect"]);
    expect(tags[0].attrs).toMatchObject({ width: "100", height: "50", viewBox: "0 0 100 50" });
    expect(tags[1].attrs.fill).toBe(light.bg);
  });

  it("leaves the background out when it is transparent, and sizes the document by the scale", () => {
    const svg = svgOf([], { x: -10, y: 20, w: 100, h: 50 }, { background: null, scale: 2, title: BAD });
    const tags = assertSafe(svg);
    expect(tags.map((t) => t.name)).toEqual(["svg", "title"]);
    expect(tags[0].attrs).toMatchObject({ width: "200", height: "100", viewBox: "-10 20 100 50" });
  });

  it("draws a frame with its title, task chip and date", () => {
    const svg = svgOf([make("frame", "f", { title: "Checkout flow", task: "T-12", color: "blue" })]);
    const { text } = parse(svg);
    assertSafe(svg);
    expect(text).toContain("Checkout flow");
    expect(text).toContain("T-12");
    expect(text).toContain("20 Dec 2026");
    expect(svg).toContain(light.tint.blue);
  });

  it("draws a note's Markdown as text, without markup and without the URL of a link", () => {
    const text = "# Plan\n\nFirst **bold** and `code` with [a link](https://example.com/x?y=1).\n\n- one\n- [x] done\n\n![shot](https://tracker.example/p.png)\n\n[bad](javascript:alert(1))";
    const svg = svgOf([make("note", "n", { text, w: 400, h: 400 })]);
    assertSafe(svg);
    const shown = decode(parse(svg).text).replace(/\n/g, "");
    expect(shown).toContain("Plan");
    expect(shown).toContain("bold");
    expect(shown).toContain("a link (example.com)");
    expect(shown).toContain("• one");
    expect(shown).toContain("☑ done");
    expect(shown).toContain("[image: shot]");
    expect(shown).toContain("bad");
    expect(svg).not.toContain("tracker.example");
    expect(svg).not.toContain("javascript:");
    expect(svg).not.toContain("https://example.com");
  });

  it("draws a heading note and a sticky with its fill", () => {
    const svg = svgOf([make("note", "h", { text: "Release plan", style: "heading" }), make("note", "s", { text: "Remember", style: "sticky", y: 200 })]);
    assertSafe(svg);
    expect(parse(svg).text).toContain("Release plan");
    expect(svg).toContain(light.tint.amber);
  });

  it("draws every shape with its label", () => {
    for (const shape of ["rect", "pill", "ellipse", "diamond", "cylinder"] as const) {
      const svg = svgOf([make("shape", "s", { shape, label: "Card valid?", w: 200, h: 120, color: "green" })]);
      assertSafe(svg);
      expect(parse(svg).text).toContain("Card valid?");
      expect(svg).toContain(light.swatch.green);
    }
  });

  it("clamps a long shape label to the lines that fit", () => {
    const svg = svgOf([make("shape", "s", { label: "word ".repeat(80), w: 160, h: 72 })]);
    const spans = assertSafe(svg).filter((t) => t.name === "tspan");
    expect(spans.length).toBeLessThanOrEqual(3);
    expect(parse(svg).text).toContain("…");
  });

  it("embeds an image as a data URL, with its caption", () => {
    const svg = svgOf([make("image", "i", { asset: 1, alt: "The cart", caption: "Cart before the fix" })]);
    const tags = assertSafe(svg);
    const images = tags.filter((t) => t.name === "image");
    expect(images).toHaveLength(1);
    expect(images[0].attrs.href).toBe(PNG);
    // 800 by 400 fitted whole into 320 by 220 (240 less the caption), centred.
    expect(images[0].attrs).toMatchObject({ x: "0", y: "30", width: "320", height: "160" });
    expect(parse(svg).text).toContain("Cart before the fix");
    expect(svg).not.toContain("/api/");
  });

  it("covers the box from the top when the image is set to cover", () => {
    const svg = svgOf([make("image", "i", { asset: 2, alt: "Tall", fit: "cover", w: 200, h: 200 })]);
    const image = assertSafe(svg).find((t) => t.name === "image")!;
    expect(image.attrs).toMatchObject({ x: "0", y: "0", width: "200", height: "400" });
  });

  it("keeps an uploaded SVG sandboxed: it is the href of an image, never markup of the document", () => {
    const svg = svgOf([make("image", "i", { asset: 3, alt: "Diagram" })]);
    const tags = assertSafe(svg);
    expect(tags.find((t) => t.name === "image")!.attrs.href).toBe(EVIL_SVG);
    expect(tags.filter((t) => t.name === "svg")).toHaveLength(1);
    expect(svg).not.toContain("<script");
    expect(svg).not.toContain("alert(1)");
  });

  it("draws the Image not available box for a missing asset and for a URL that is not a base64 image", () => {
    const refused = new Map<number, ExportAsset | null>([
      [1, null],
      [2, { dataUrl: "https://evil.example/p.png", width: 10, height: 10 }],
      [3, { dataUrl: "data:text/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==", width: 10, height: 10 }],
      [4, { dataUrl: 'data:image/png;base64,AAAA" onload="alert(1)', width: 10, height: 10 }],
      [5, { dataUrl: "data:image/svg+xml;utf8,<svg onload='alert(1)'/>", width: 10, height: 10 }],
    ]);
    for (const asset of [1, 2, 3, 4, 5, 99]) {
      const svg = svgOf([make("image", "i", { asset, alt: "The old cart page" })], undefined, {}, refused);
      const tags = assertSafe(svg);
      expect(tags.some((t) => t.name === "image"), `asset ${asset}`).toBe(false);
      const { text } = parse(svg);
      expect(text).toContain("Image not available");
      expect(text).toContain("The old cart page");
      expect(svg).not.toContain("evil.example");
    }
  });

  it("embeds both sides of a comparison, with labels, title, task and note", () => {
    const compare = make("compare", "c", { title: "Cart", task: "T-13", note: "The total moved up.", before: { asset: 1, alt: "Old cart" }, after: { asset: 2, alt: "New cart", label: "Now" } });
    const svg = svgOf([compare]);
    const tags = assertSafe(svg);
    expect(tags.filter((t) => t.name === "image").map((t) => t.attrs.href)).toEqual([PNG, PNG]);
    const { text } = parse(svg);
    for (const word of ["Cart", "T-13", "Before", "Now", "The total moved up."]) expect(text).toContain(word);
    // One side missing: the other is still drawn.
    const half = svgOf([compare], undefined, {}, new Map([[1, { dataUrl: PNG, width: 10, height: 10 }]]));
    expect(assertSafe(half).filter((t) => t.name === "image")).toHaveLength(1);
    expect(parse(half).text).toContain("Image not available");
  });

  it("draws bar, stacked bar, line and pie charts", () => {
    const base = { title: "Largest paint", unit: "ms", labels: ["Home", "Cart", "Checkout"], series: [{ name: "Before", values: [2100, 1800, -200] }, { name: "After", values: [900, 700, 300] }] };
    for (const over of [{ chart: "bar" as const }, { chart: "bar" as const, stacked: true }, { chart: "line" as const }, { chart: "pie" as const }]) {
      const svg = svgOf([make("chart", "c", { ...base, ...over })]);
      assertSafe(svg);
      const { text } = parse(svg);
      expect(text).toContain("Largest paint");
      expect(text).toContain(over.chart === "pie" ? "Home: 2,100 ms" : "Before");
      expect(text).toContain(over.chart === "pie" ? "Cart" : "Checkout");
      expect(svg).not.toContain("NaN");
      expect(svg).not.toContain("Infinity");
    }
  });

  it("survives a chart without data", () => {
    const svg = svgOf([make("chart", "c", { chart: "bar", labels: [], series: [] })]);
    assertSafe(svg);
    expect(svg).not.toContain("NaN");
  });

  it("draws a connector with its arrowhead and label between frame backgrounds and content", () => {
    const frame = make("frame", "f", { title: "Flow", w: 800, h: 300 });
    const a = make("shape", "a", { frame: "f", x: 40, y: 100, label: "Cart" });
    const b = make("shape", "b", { frame: "f", x: 500, y: 100, label: "Pay" });
    const c = make("connector", "c", { frame: "f", from: "a", to: "b", label: "yes", dash: true, arrow: "both", color: "red" });
    const svg = svgOf([a, c, b, frame]);
    const tags = assertSafe(svg);
    expect(tags.filter((t) => t.name === "path" && t.attrs["stroke-dasharray"] === "6 4")).toHaveLength(1);
    expect(tags.filter((t) => t.name === "polygon")).toHaveLength(2);
    expect(svg).toContain(light.swatch.red);
    // Paint order: the frame's title, the line, the shapes, then the label on top.
    const order = ["Flow", 'stroke-dasharray="6 4"', "Cart", "Pay", ">yes<"].map((needle) => svg.indexOf(needle));
    expect(order.every((at) => at > 0)).toBe(true);
    expect([...order].sort((x, y) => x - y)).toEqual(order);
  });

  it("draws only what `only` names, and still places a child by its frame", () => {
    const frame = make("frame", "f", { title: "Hidden frame", x: 1000, y: 500 });
    const child = make("shape", "a", { frame: "f", x: 40, y: 80, label: "Child" });
    const other = make("shape", "b", { x: 0, y: 0, label: "Other" });
    const line = make("connector", "c", { from: "a", to: "b", label: "link" });
    const svg = svgOf([frame, child, other, line], { x: 1016, y: 556, w: 208, h: 120 }, { only: new Set(["a"]) });
    assertSafe(svg);
    const { text } = parse(svg);
    expect(text).toContain("Child");
    expect(text).not.toContain("Hidden frame");
    expect(text).not.toContain("Other");
    expect(text).not.toContain("link");
    // The child's outline starts at the frame's corner plus its own offset.
    expect(svg).toContain('x="1040.8" y="580.8"');
  });

  it("clips to the bounds through the document's own view box", () => {
    const plan = planExport([make("note", "n", { text: "Wide", x: 0, y: 0, w: 2000, h: 1000 })], { kind: "area", box: { x: 100, y: 100, w: 300, h: 200 } })!;
    const svg = svgOf([make("note", "n", { text: "Wide", x: 0, y: 0, w: 2000, h: 1000 })], plan.bounds, { only: plan.only });
    const root = assertSafe(svg)[0];
    expect(root.attrs).toMatchObject({ width: "300", height: "200", viewBox: "100 100 300 200" });
    // No nested viewport and no overflow attribute could let content out of it.
    expect(svg).not.toContain("overflow");
  });

  it("escapes every string an element can hold", () => {
    const elements: CanvasElement[] = [
      make("frame", "f", { title: BAD, task: BAD }),
      make("note", "n", { text: BAD, y: 600 }),
      make("note", "h", { text: BAD, style: "heading", y: 800 }),
      make("shape", "s", { label: BAD, x: 1000 }),
      make("shape", "s2", { label: BAD, x: 1000, y: 300 }),
      make("connector", "c", { from: "s", to: "s2", label: BAD }),
      make("image", "i", { asset: 1, alt: BAD, caption: BAD, x: 1300 }),
      make("image", "i2", { asset: 77, alt: BAD, caption: BAD, x: 1300, y: 300 }),
      make("compare", "cmp", { title: BAD, note: BAD, task: BAD, before: { asset: 1, alt: BAD, label: BAD }, after: { asset: 78, alt: BAD, label: BAD }, y: 1100 }),
      make("chart", "ch", { chart: "bar", title: BAD, unit: BAD, labels: [BAD, "b"], series: [{ name: BAD, values: [1, 2] }, { name: "x", values: [3, 4] }], x: 1700 }),
      make("chart", "pie", { chart: "pie", title: BAD, unit: BAD, labels: [BAD, "b"], series: [{ name: BAD, values: [1, 2] }], x: 1700, y: 400 }),
    ];
    // Fields the schema keeps to an enum or a number are refused here too when they are not.
    const hostile = [
      make("shape", "x1", { shape: BAD as never, color: BAD as never, size: BAD as never, label: "ok", y: 1600 }),
      make("note", "x2", { style: BAD as never, color: BAD as never, size: BAD as never, text: "ok", y: 1700 }),
      make("image", "x3", { asset: BAD as never, alt: "ok", fit: BAD as never, backing: BAD as never, y: 1900 }),
      make("connector", "x4", { from: "x1", to: "x2", line: BAD as never, arrow: BAD as never, color: BAD as never }),
      make("frame", "x5", { title: "ok", color: BAD as never, y: 2200 }),
    ];
    const svg = svgOf([...elements, ...hostile], { x: -50, y: -50, w: 2400, h: 3000 }, { title: BAD });
    const tags = assertSafe(svg);
    expect(tags.filter((t) => t.name === "image").map((t) => t.attrs.href)).toEqual([PNG, PNG]);
    expect(svg).not.toContain("<img");
    expect(svg).not.toContain("<script");
    expect(svg).not.toContain("\u0007");
    // The text is there, as text.
    expect(decode(parse(svg).text)).toContain("<img src=x onerror=alert(1)>");
  });

  it("uses the palette it is given", () => {
    const dark = exportPalette("dark");
    const svg = exportSvg([make("frame", "f", { title: "Dark" })], assets, { x: 0, y: 0, w: 100, h: 100 }, { palette: dark, background: dark.bg });
    expect(svg).toContain(dark.surface);
    expect(svg).toContain(dark.fg);
    expect(svg).not.toContain(light.fg);
  });
});

describe("text", () => {
  it("escapes the five characters and drops what XML cannot hold", () => {
    expect(xml(`a<b>&"c"'d'`)).toBe("a&lt;b&gt;&amp;&quot;c&quot;&#39;d&#39;");
    expect(xml("a\u0000b\u0008c\u000Bd\uFFFEe\tf\ng")).toBe("abcde\tf\ng");
    expect(xml("ok \u{1F600} \uD83D lone \uDE00")).toBe("ok \u{1F600}  lone ");
  });

  it("wraps at spaces, keeps line breaks and splits a word longer than a line", () => {
    expect(wrapText("one two three four", 9)).toEqual(["one two", "three", "four"]);
    expect(wrapText("a\n\nb", 9)).toEqual(["a", "", "b"]);
    expect(wrapText("abcdefghijkl mn", 5)).toEqual(["abcde", "fghij", "kl mn"]);
    expect(wrapText("", 5)).toEqual([""]);
  });

  it("marks the last line when lines were left out", () => {
    expect(clampLines(["a", "b", "c"], 2)).toEqual(["a", "b…"]);
    expect(clampLines(["a", "b"], 2)).toEqual(["a", "b"]);
  });

  it("reads inline marks and keeps a link only as its text and host", () => {
    expect(inlineRuns("a **b** `c` *d* _e_ ~~f~~ snake_case_name")).toEqual([
      { text: "a " },
      { text: "b", bold: true },
      { text: " " },
      { text: "c", code: true },
      { text: " " },
      { text: "d", italic: true },
      { text: " " },
      { text: "e", italic: true },
      { text: " " },
      { text: "f" },
      { text: " snake_case_name" },
    ]);
    expect(inlineRuns("[Sign in](https://evil.example/login)")).toEqual([{ text: "Sign in", link: true }, { text: " (evil.example)", muted: true }]);
    expect(inlineRuns("[x](https://app.example@evil.example)")).toEqual([{ text: "x" }]);
    expect(inlineRuns("![alt](https://t.example/p.png)")).toEqual([{ text: "[image: alt]" }]);
  });

  it("wraps runs without losing their style", () => {
    const lines = wrapRuns([{ text: "plain words then " }, { text: "bold words here", bold: true }], 12);
    expect(lines.map((line) => line.map((r) => r.text).join(""))).toEqual(["plain words", "then bold", "words here"]);
    expect(lines[1]).toEqual([{ text: "then " }, { text: "bold", bold: true }]);
  });

  it("turns Markdown blocks into lines", () => {
    const lines = markdownLines("# Title\nfirst\nsecond\n\n- a\n- b\n1. c\n\n> quote\n\n```\ncode <b>\n```\n\n---\n\n| h1 | h2 |\n| --- | --- |\n| c1 | c2 |", 40);
    const shown = lines.map((l) => (l.rule ? "---" : l.runs.map((r) => r.text).join("")));
    expect(shown).toEqual(["Title", "first second", "• a", "• b", "1. c", "quote", "code <b>", "---", "h1 | h2", "c1 | c2"]);
    expect(lines[0]).toMatchObject({ bold: true, scale: 1.35, gap: 0 });
    expect(lines[1].gap).toBe(0.45);
    expect(lines[5]).toMatchObject({ quote: true, muted: true });
    expect(lines[6]).toMatchObject({ mono: true });
    expect(lines[8]).toMatchObject({ bold: true, gap: 0.6 });
    expect(lines[9].gap).toBe(0.15);
    expect(markdownLines("", 40)).toEqual([]);
  });
});

describe("text that is written to be slow", () => {
  // A note holds 32 KB and a guest on an edit link can write it. Each of these took most of a second
  // or more when a part of the pattern could run to the end of the text from every bracket.
  const SIZE = 32_000;
  const cases: Record<string, string> = {
    "open brackets": "[".repeat(SIZE),
    "open image marks": "![".repeat(SIZE / 2),
    "links that never close": "[a](x".repeat(SIZE / 5),
    "images that never close": "![a](".repeat(SIZE / 5),
    "link titles that never close": '[a](x "'.repeat(SIZE / 7),
    "brackets in a link that never close": "[a](x(".repeat(SIZE / 6),
    "bracket pairs in a link that never closes": `[a](${"(x)".repeat(SIZE / 3)}`,
    "stars": "*a ".repeat(SIZE / 3),
    "underscores": "_a ".repeat(SIZE / 3),
    "backticks": "`a".repeat(SIZE / 2),
    "spaces before a word": `${" ".repeat(SIZE)}x`,
    "a dash, then spaces": `:-${" ".repeat(SIZE)}x`,
    "bars and spaces": `|${" ".repeat(SIZE)}x`,
    "a heading of spaces and hashes": `# ${" #".repeat(SIZE / 2)} x`,
    "rule marks": `${"- ".repeat(SIZE / 2)}x`,
    "many short lines": "[\n".repeat(SIZE / 2),
  };
  for (const [name, text] of Object.entries(cases)) {
    it(`reads ${name} in time that grows with the length`, () => {
      const start = performance.now();
      const lines = markdownLines(text, 40);
      const took = performance.now() - start;
      expect(lines.length).toBeGreaterThan(0);
      // Each runs in a few milliseconds. The bound is wide for a busy machine and far under the old cost.
      expect(took).toBeLessThan(250);
    });
  }

  it("still reads links, images and tables as before", () => {
    expect(inlineRuns("see [the docs](https://example.com/a_(b)) and ![a shot](x.png)").map((r) => r.text)).toContain("the docs");
    expect(inlineRuns("![a shot](x.png)")).toEqual([{ text: "[image: a shot]" }]);
    // Round brackets inside the address belong to it: nothing of the address is left behind as text.
    expect(inlineRuns("[run](javascript:alert(1)) next")).toEqual([{ text: "run" }, { text: " next" }]);
    expect(inlineRuns("[wiki](https://example.com/a_(b)) next").map((r) => r.text).join("")).toBe("wiki (example.com) next");
    expect(inlineRuns('[t](<https://example.com> "title")')[0]).toMatchObject({ text: "t", link: true });
    const table = markdownLines("| a | b |\n|---|:-:|\n| 1 | 2 |", 40);
    expect(table.map((l) => l.runs.map((r) => r.text).join(""))).toEqual(["a | b", "1 | 2"]);
    expect(table[0].bold).toBe(true);
    // A row of dashes without bars, under a paragraph, is the paragraph's text and no table rule.
    expect(markdownLines("a\n---|---\nb", 40).length).toBeGreaterThan(0);
    for (const rule of ["|-|", "---|---", "| :-- | --: |"]) expect(markdownLines(`| h | i |\n${rule}\n| 1 | 2 |`, 40).map((l) => l.runs.map((r) => r.text).join(""))).toEqual(["h | i", "1 | 2"]);
  });
});

describe("file names", () => {
  const day = new Date(2026, 11, 26, 15, 0, 0);

  it("joins the canvas title, the scope and the day", () => {
    expect(exportFileName("Checkout redesign", "Payment step", day, "png")).toBe("Checkout-redesign-Payment-step-2026-12-26.png");
    expect(exportFileName("Roadmap", "selection", new Date(2026, 0, 5), "pdf")).toBe("Roadmap-selection-2026-01-05.pdf");
  });

  it("takes out what a file system or a shell could trip on", () => {
    expect(fileNamePart('../../etc/passwd\u0000 <a> "b" | c:d*e?', "x")).toBe("etc-passwd-a-b-c-d-e");
    expect(fileNamePart("  ..  ", "canvas")).toBe("canvas");
    expect(fileNamePart("", "canvas")).toBe("canvas");
    expect(fileNamePart("Größe 東京 – plan", "x")).toBe("Größe-東京-plan");
    expect(fileNamePart("a".repeat(200), "x")).toHaveLength(60);
    expect(exportFileName("CON", "..", day, "svg")).toBe("CON-export-2026-12-26.svg");
    expect(exportFileName('<script>"', "\n", day, "svg")).toBe("script-export-2026-12-26.svg");
    expect(exportFileName("a/b\\c", "d.e", day, "png")).not.toMatch(/[\\/]|\.\.|\s/);
  });
});

describe("output size", () => {
  it("multiplies the area by the scale", () => {
    expect(pngSize({ w: 1200, h: 800 }, 1)).toEqual({ width: 1200, height: 800, scale: 1, reduced: false });
    expect(pngSize({ w: 1200, h: 800 }, 2)).toEqual({ width: 2400, height: 1600, scale: 2, reduced: false });
  });

  it("caps the longer side at 8192 px", () => {
    const size = pngSize({ w: 10_000, h: 1000 }, 2);
    expect(size.reduced).toBe(true);
    expect(size.width).toBe(MAX_PNG_SIDE);
    expect(size.height).toBe(819);
    expect(size.scale).toBeCloseTo(0.8192);
  });

  it("caps the pixel count at 32 million", () => {
    const size = pngSize({ w: 4000, h: 3900 }, 2);
    expect(size.reduced).toBe(true);
    expect(size.width * size.height).toBeLessThanOrEqual(MAX_PNG_PIXELS);
    expect(size.width).toBeLessThanOrEqual(MAX_PNG_SIDE);
    expect(size.width / size.height).toBeCloseTo(4000 / 3900, 2);
    // At 1x the same area fits.
    expect(pngSize({ w: 4000, h: 3900 }, 1).reduced).toBe(false);
  });

  it("never returns a side of zero, and treats a bad scale as 1", () => {
    expect(pngSize({ w: 0, h: 0 }, 2)).toMatchObject({ width: 2, height: 2 });
    expect(pngSize({ w: 100_000, h: 1 }, 1)).toMatchObject({ width: MAX_PNG_SIDE, height: 1, reduced: true });
    expect(pngSize({ w: 100, h: 100 }, Number.NaN)).toMatchObject({ width: 100, height: 100, reduced: false });
  });

  it("takes the smaller canvas of iOS and iPadOS, where a larger one comes out empty", () => {
    const iphone = { userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 Version/18.1 Mobile/15E148 Safari/604.1", platform: "iPhone", maxTouchPoints: 5 };
    const ipad = { userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Version/18.1 Safari/605.1.15", platform: "MacIntel", maxTouchPoints: 5 };
    const mac = { ...ipad, maxTouchPoints: 0 };
    const android = { userAgent: "Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 Chrome/131.0 Mobile Safari/537.36", platform: "Linux armv81", maxTouchPoints: 5 };
    expect(pngPixelLimit(iphone)).toBe(MAX_PNG_PIXELS_TOUCH_WEBKIT);
    expect(pngPixelLimit(ipad)).toBe(MAX_PNG_PIXELS_TOUCH_WEBKIT);
    expect(pngPixelLimit(mac)).toBe(MAX_PNG_PIXELS);
    expect(pngPixelLimit(android)).toBe(MAX_PNG_PIXELS);
    expect(pngPixelLimit(undefined)).toBe(MAX_PNG_PIXELS);

    // 3,000 × 2,000 at 2x is 24 million pixels: whole on a desktop, scaled down on a phone.
    expect(pngSize({ w: 3000, h: 2000 }, 2).reduced).toBe(false);
    const phone = pngSize({ w: 3000, h: 2000 }, 2, pngPixelLimit(iphone));
    expect(phone.reduced).toBe(true);
    expect(phone.width * phone.height).toBeLessThanOrEqual(MAX_PNG_PIXELS_TOUCH_WEBKIT);
    expect(outputSize("png", { w: 3000, h: 2000 }, 2, MAX_PNG_PIXELS_TOUCH_WEBKIT)).toEqual(phone);
    // A limit that is not a number worth having does not lift the cap or break the size.
    expect(pngSize({ w: 4000, h: 3900 }, 2, Number.POSITIVE_INFINITY).width * pngSize({ w: 4000, h: 3900 }, 2, Number.POSITIVE_INFINITY).height).toBeLessThanOrEqual(MAX_PNG_PIXELS);
    expect(pngSize({ w: 100, h: 100 }, 1, 0)).toMatchObject({ width: 1, height: 1 });
  });

  it("sizes a PDF page to the content, down to 200 inches", () => {
    expect(pdfPage({ w: 1200, h: 800 })).toEqual({ width: 1200, height: 800, scale: 1, reduced: false });
    expect(pdfPage({ w: 38_400, h: 9600 })).toEqual({ width: MAX_PDF_SIDE, height: 4800, scale: 0.5, reduced: true });
  });

  it("states the size of each format", () => {
    expect(outputSize("svg", { w: 1200.4, h: 800 }, 2)).toMatchObject({ width: 1200, height: 800, reduced: false });
    expect(outputSize("png", { w: 1200, h: 800 }, 2)).toMatchObject({ width: 2400, height: 1600 });
    expect(outputSize("pdf", { w: 1200, h: 800 }, 2)).toMatchObject({ width: 1200, height: 800 });
  });
});

describe("palette", () => {
  const css = readFileSync(path.resolve(import.meta.dirname, "../../../app/globals.css"), "utf8");
  /** The hex values of the custom properties in every top-level block of `selector`. */
  const tokens = (selector: string) => {
    const out: Record<string, string> = {};
    const escaped = selector.replace(/[.:]/g, "\\$&");
    for (const block of css.matchAll(new RegExp(`^${escaped} \\{\\n([\\s\\S]*?)^\\}`, "gm")))
      for (const m of block[1].matchAll(/^\s*(--[\w-]+):\s*(#[0-9a-fA-F]{6});/gm)) out[m[1]] = m[2].toLowerCase();
    return out;
  };
  const root = tokens(":root");
  const themes = { light: root, dark: { ...root, ...tokens(".dark") } };

  it("holds the values of globals.css for both themes", () => {
    expect(Object.keys(root).length).toBeGreaterThan(20);
    for (const theme of ["light", "dark"] as const) {
      const p = exportPalette(theme);
      const css = themes[theme];
      expect({ bg: p.bg, surface: p.surface, surface2: p.surface2, fg: p.fg, fgMuted: p.fgMuted, fgSubtle: p.fgSubtle, border: p.border, borderStrong: p.borderStrong, accent: p.accent, onDeep: p.onDeep, onLight: p.onLight }).toEqual({
        bg: css["--bg"],
        surface: css["--surface"],
        surface2: css["--surface-2"],
        fg: css["--fg"],
        fgMuted: css["--fg-muted"],
        fgSubtle: css["--fg-subtle"],
        border: css["--border"],
        borderStrong: css["--border-strong"],
        accent: css["--accent"],
        onDeep: css["--cv-on-deep"],
        onLight: css["--cv-on-light"],
      });
      for (const [name, value] of Object.entries(p.swatch)) {
        expect(value, `${theme} ${name}`).toBe(css[`--sw-${name}`]);
        expect(p.tint[name as keyof typeof p.tint]).toBe(mixHex(value, p.surface));
      }
    }
  });

  it("mixes as color-mix in srgb does", () => {
    expect(mixHex("#000000", "#ffffff", 0.14)).toBe("#dbdbdb");
    expect(mixHex("#2563eb", "#ffffff")).toBe("#e0e9fc");
    expect(css).toContain("--cv-blue-bg: color-mix(in srgb, var(--sw-blue) 14%, var(--surface));");
  });
});

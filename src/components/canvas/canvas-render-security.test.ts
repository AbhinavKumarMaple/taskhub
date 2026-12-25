import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { canvasUrlTransform, linkHost } from "@/lib/canvas/links";
import type { CanvasElement } from "@/lib/canvas/types";
import { CanvasStatic, type CanvasStaticProps } from "./canvas-static";

const ASSETS = "/api/v1/canvases/CV-3/assets";
const IMG = "<img src=x onerror=alert(1)>";
const SCRIPT = '"><script>alert(1)</script>';
const BAD = `${IMG} ${SCRIPT}`;

let n = 0;
function el(kind: CanvasElement["kind"], id: string, fields: Record<string, unknown> = {}): CanvasElement {
  n++;
  return {
    id,
    kind,
    frame: null,
    x: n * 40,
    y: n * 24,
    w: 320,
    h: 200,
    z: n,
    locked: false,
    seq: n,
    createdBy: BAD,
    createdAt: "2026-12-20T09:40:00.000Z",
    updatedBy: BAD,
    updatedAt: "2026-12-24T10:15:00.000Z",
    ...fields,
  } as CanvasElement;
}

const render = (elements: CanvasElement[], over: Partial<CanvasStaticProps> = {}) =>
  renderToStaticMarkup(
    createElement(CanvasStatic, {
      canvas: { ref: "CV-3", title: BAD, description: BAD, seq: 9, archived: false },
      elements,
      assetBase: ASSETS,
      mode: "owner",
      taskLinks: true,
      ...over,
    }),
  );

const decode = (s: string) =>
  s.replace(/&(amp|lt|gt|quot|#x27|#39);/g, (_, e: string) => ({ amp: "&", lt: "<", gt: ">", quot: '"', "#x27": "'", "#39": "'" })[e] ?? "");
const tags = (html: string) => html.match(/<[a-zA-Z][^>]*>/g) ?? [];
const attr = (html: string, name: string) => [...html.matchAll(new RegExp(`\\s${name}="([^"]*)"`, "g"))].map((m) => decode(m[1]));

/** The links of edge case 129, and the two of the test plan. */
const NOTE_LINKS = [
  "[click](javascript:alert(1))",
  "[x](https://app.example@evil.example)",
  "[x](//evil.example)",
  "![x](https://tracker.example/p.png)",
  "[kept](HTTPS://a.example)",
  "[tab](<\tjavascript:alert(1)>)",
  "[data](data:text/html,<script>alert(1)</script>)",
  "<script>alert(1)</script>",
  IMG,
].join("\n\n");

function hostile(): CanvasElement[] {
  return [
    el("frame", "f1", { title: BAD, task: "T-12", w: 1200, h: 900, color: "blue" }),
    el("note", "n1", { frame: "f1", text: BAD }),
    el("note", "n2", { frame: "f1", text: BAD, style: "sticky" }),
    el("note", "n3", { frame: "f1", text: BAD, style: "heading" }),
    el("note", "n4", { frame: "f1", text: NOTE_LINKS }),
    el("shape", "s1", { frame: "f1", shape: "diamond", label: BAD }),
    el("shape", "s2", { label: BAD }),
    el("connector", "c1", { frame: "f1", from: "s1", to: "n1", label: BAD }),
    el("connector", "c2", { frame: "f1", from: "s1", to: "s2", label: BAD }),
    el("image", "i1", { frame: "f1", asset: 91, alt: BAD, caption: BAD }),
    el("compare", "cmp", {
      frame: "f1",
      title: BAD,
      note: BAD,
      task: "T-12",
      before: { asset: 91, alt: BAD, label: BAD },
      after: { asset: 92, alt: BAD, label: BAD },
    }),
    el("chart", "ch1", { frame: "f1", chart: "bar", title: BAD, unit: BAD, labels: [BAD, "b"], series: [{ name: BAD, values: [1, 2] }, { name: "s2", values: [3, 4] }] }),
    el("chart", "ch2", { chart: "line", title: BAD, labels: [BAD, "b"], series: [{ name: BAD, values: [1, -2] }] }),
    el("chart", "ch3", { chart: "pie", title: BAD, labels: [BAD, "b"], series: [{ name: BAD, values: [1, 2] }] }),
  ];
}

describe("CanvasStatic renders canvas content as text", () => {
  const html = render(hostile());

  it("draws every kind", () => {
    for (const id of ["f1", "n1", "s1", "i1", "cmp", "ch1", "c1"]) expect(html).toContain(`data-el="${id}"`);
    expect(html).toContain("<h2");
    expect(html).toContain("Not in a frame");
    expect(html).toContain("Connections between frames");
  });

  it("holds no script element and no event attribute [129, 130]", () => {
    expect(html.toLowerCase()).not.toContain("<script");
    // The hostile text is there, escaped.
    expect(html).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    for (const tag of tags(html)) {
      const bare = tag.replace(/"[^"]*"/g, '""');
      expect(bare).not.toMatch(/\son[a-z]+\s*=/i);
      expect(bare).not.toMatch(/\sstyle=""[^>]*\sstyle=/i);
    }
  });

  it("keeps only safe links, and prints the host of a kept link [129]", () => {
    const hrefs = attr(html, "href");
    expect(hrefs).toContain("https://a.example/");
    for (const href of hrefs) {
      expect(href).not.toMatch(/^\s*(javascript|data|vbscript):/i);
      if (href.startsWith("/")) expect(href).toMatch(/^\/tasks\/T-\d+$/);
      else expect(new URL(href).username).toBe("");
    }
    expect(hrefs.filter((h) => !h.startsWith("/"))).toEqual(["https://a.example/"]);
    expect(html).toContain("(a.example)");
    expect(html).toContain('rel="noreferrer noopener nofollow ugc"');
  });

  it("requests no picture but canvas assets [129]", () => {
    const sources = attr(html, "src");
    expect(sources.length).toBeGreaterThanOrEqual(3);
    for (const src of sources) expect(src).toMatch(/^\/api\/v1\/canvases\/CV-3\/assets\/\d+$/);
    expect(html).toContain("[image: x]");
    expect(html).not.toContain("tracker.example/p.png\"");
    expect(html).not.toMatch(/srcset=|<object|<embed|<iframe/i);
  });

  it("gives every picture lazy loading and its box size", () => {
    for (const tag of tags(html).filter((t) => t.startsWith("<img"))) {
      expect(tag).toContain('loading="lazy"');
      expect(tag).toContain('decoding="async"');
      expect(tag).toMatch(/\swidth="\d+"/);
      expect(tag).toMatch(/\sheight="\d+"/);
      expect(tag).toMatch(/\salt="[^"]+"/);
    }
  });

  it("makes a task chip a link only on the owner page", () => {
    expect(html).toContain('aria-label="Task T-12"');
    const shared = render(hostile(), { mode: "view", taskLinks: false, assetBase: "/api/share/tok/assets" });
    expect(attr(shared, "href").filter((h) => h.startsWith("/tasks"))).toEqual([]);
    expect(shared).toContain("T-12");
  });

  it("ignores stored values that are not in their enum", () => {
    const odd = render([
      el("note", "n1", { text: "x", style: "constructor", color: "url(https://evil.example/x)", size: "__proto__" }),
      el("shape", "s1", { label: "x", shape: "toString", color: "red;background:url(//evil.example)" }),
      el("image", "i1", { asset: 91, alt: "x", fit: "constructor", backing: "constructor" }),
      el("chart", "ch1", { chart: "valueOf", labels: ["a"], series: [{ name: "s", values: [1], color: "url(x)" }] }),
    ]);
    expect(odd).not.toContain("evil.example");
    expect(odd).not.toContain("function ");
    expect(odd).not.toContain("url(");
  });
});

describe("caller-chosen ids never become DOM ids [226]", () => {
  const names = ["TURBOPACK", "location", "forms", "cookie", "constructor", "toString"];
  const html = render([
    el("frame", "TURBOPACK", { title: "location", w: 900, h: 600 }),
    el("note", "location", { frame: "TURBOPACK", text: "forms" }),
    el("shape", "forms", { frame: "TURBOPACK", label: "cookie" }),
    el("shape", "cookie", { label: "TURBOPACK" }),
    el("image", "constructor", { asset: 91, alt: "toString" }),
    el("chart", "toString", { chart: "bar", title: "cookie", labels: ["forms"], series: [{ name: "location", values: [1] }] }),
    el("connector", "c1", { frame: "TURBOPACK", from: "forms", to: "location" }),
    el("connector", "c2", { frame: "TURBOPACK", from: "forms", to: "cookie" }),
  ]);

  it("keeps the ids in data-el", () => {
    for (const name of names) expect(html).toContain(`data-el="${name}"`);
  });

  it("writes no id, name, for or class that a caller chose", () => {
    for (const a of ["id", "name", "for"]) for (const value of attr(html, a)) expect(names).not.toContain(value);
    for (const id of attr(html, "id")) expect(id).toMatch(/^cv-\d+$|^[:_«»a-zA-Z0-9]+$/);
    for (const cls of attr(html, "class")) for (const c of cls.split(/\s+/)) expect(names).not.toContain(c);
    for (const ref of attr(html, "aria-labelledby")) expect(ref).toMatch(/^cv-\d+$/);
  });
});

describe("Markdown in a note names no element [226]", () => {
  const text = [
    "Footnote here[^cv-1] and[^main] and[^TURBOPACK].",
    "",
    "[^cv-1]: first",
    "[^main]: second",
    "[^TURBOPACK]: third",
    "",
    "- [ ] task item",
    "- [x] done item",
    "",
    "```location",
    "code",
    "```",
  ].join("\n");
  const html = render([el("note", "n1", { text })]);

  it("writes no id from a footnote label and no class from a code fence", () => {
    expect(html).toContain("first");
    expect(html).toContain("<code>code");
    for (const id of attr(html, "id")) expect(id).toMatch(/^cv-\d+$/);
    for (const a of ["for", "aria-describedby"]) expect(attr(html, a)).toEqual([]);
    // The one name in the output is fixed: the task list boxes carry it, and nothing the text says becomes a name.
    expect(attr(html, "name")).toEqual(["task-item", "task-item"]);
    for (const ref of attr(html, "aria-labelledby")) expect(ref).toMatch(/^cv-\d+$/);
    expect(html).not.toMatch(/user-content|language-location|TURBOPACK"/);
    // A footnote's own links point at ids that are gone, and are dropped like any relative link.
    expect(attr(html, "href").filter((h) => h.startsWith("#"))).toEqual([]);
  });

  it("renders a task list box as a plain disabled checkbox", () => {
    const boxes = tags(html).filter((t) => t.startsWith("<input"));
    expect(boxes).toEqual(['<input type="checkbox" disabled="" name="task-item"/>', '<input type="checkbox" disabled="" name="task-item" checked=""/>']);
  });
});

describe("canvasUrlTransform", () => {
  it("keeps http, https and mailto without credentials", () => {
    expect(canvasUrlTransform("https://a.example/x?y=1#z")).toBe("https://a.example/x?y=1#z");
    expect(canvasUrlTransform("HTTPS://a.example")).toBe("https://a.example/");
    expect(canvasUrlTransform("http://a.example")).toBe("http://a.example/");
    expect(canvasUrlTransform("mailto:someone@a.example")).toBe("mailto:someone@a.example");
  });

  it("drops everything else [129]", () => {
    for (const url of [
      "javascript:alert(1)",
      "JaVaScRiPt:alert(1)",
      "\tjavascript:alert(1)",
      " javascript:alert(1)",
      "java\nscript:alert(1)",
      "\u0001javascript:alert(1)",
      "https://app.example@evil.example",
      "https://user:pw@evil.example",
      "//evil.example",
      "/tasks/T-1",
      "evil.example",
      "data:text/html,x",
      "vbscript:x",
      "file:///etc/passwd",
      "blob:https://a.example/1",
      "",
    ])
      expect(canvasUrlTransform(url), JSON.stringify(url)).toBeNull();
  });

  it("names the host when the text is not the URL", () => {
    expect(linkHost("https://evil.example/login", "Sign in")).toBe("evil.example");
    expect(linkHost("https://evil.example/login", "https://bank.example/login")).toBe("evil.example");
    expect(linkHost("https://a.example/x", "https://a.example/x")).toBeNull();
    expect(linkHost("https://a.example/", "a.example")).toBeNull();
    expect(linkHost("https://a.example/", "https://a.example")).toBeNull();
    expect(linkHost("mailto:someone@a.example", "someone@a.example")).toBeNull();
    expect(linkHost("mailto:someone@a.example", "Write to us")).toBe("someone@a.example");
  });
});

describe("source rules for src/components/canvas", () => {
  const root = path.resolve(import.meta.dirname);
  const files = (dir: string): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
      e.isDirectory() ? files(path.join(dir, e.name)) : /\.tsx?$/.test(e.name) && !e.name.endsWith(".test.ts") ? [path.join(dir, e.name)] : [],
    );
  const sources = [...files(root), ...files(path.resolve(root, "../../lib/canvas"))].map((file) => ({ file, text: readFileSync(file, "utf8") }));

  it("finds the files", () => {
    expect(sources.length).toBeGreaterThan(15);
  });

  it("never sets HTML from a string and never uses next/image", () => {
    const setHtml = ["dangerously", "SetInnerHTML"].join("");
    for (const { file, text } of sources) {
      expect(text.includes(setHtml), file).toBe(false);
      expect(/from\s+["']next\/image["']/.test(text), file).toBe(false);
    }
  });

  it("imports from src/server only as types", () => {
    const fromServer = /(?:^|\n)\s*(import|export)\b([^;'"]*?)from\s+["'](?:@\/server\/|(?:\.\.\/)+server\/)[^"']*["']/g;
    for (const { file, text } of sources) {
      for (const m of text.matchAll(fromServer)) expect(/^\s*type\b/.test(m[2]), `${file}: ${m[0].trim()}`).toBe(true);
      expect(/import\(\s*["'](?:@\/server\/|(?:\.\.\/)+server\/)/.test(text), file).toBe(false);
      expect(/(?:^|\n)\s*import\s+["'](?:@\/server\/|(?:\.\.\/)+server\/)/.test(text), file).toBe(false);
    }
  });
});

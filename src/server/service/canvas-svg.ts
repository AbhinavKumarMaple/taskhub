/**
 * The SVG safety check at upload (docs/canvas/SPEC.md 5.13): a hand-written tokenizer that rejects a
 * file and says why, and never rewrites it. It has to agree with the browser's XML parser, so
 * anything it does not fully recognise is a rejection. One pass, linear in the length of the file.
 */
import { Invalid } from "../errors";
import { SVG_MAX_DEPTH, SVG_MAX_ELEMENTS, SVG_MAX_FILTER_PRIMITIVES, SVG_MAX_USE } from "@/lib/canvas/limits";

export type SvgInfo = { width: number | null; height: number | null };

const SVG_NS = "http://www.w3.org/2000/svg";
const XLINK_NS = "http://www.w3.org/1999/xlink";

/** The primitives that produce a result. `SVG_MAX_FILTER_PRIMITIVES` counts these. */
const FILTER_PRIMITIVES = [
  "feBlend",
  "feColorMatrix",
  "feComponentTransfer",
  "feComposite",
  "feConvolveMatrix",
  "feDiffuseLighting",
  "feDisplacementMap",
  "feDropShadow",
  "feFlood",
  "feGaussianBlur",
  "feImage",
  "feMerge",
  "feMorphology",
  "feOffset",
  "feSpecularLighting",
  "feTile",
  "feTurbulence",
];
const FILTER_PARTS = ["feDistantLight", "feFuncA", "feFuncB", "feFuncG", "feFuncR", "feMergeNode", "fePointLight", "feSpotLight"];

const ELEMENTS: ReadonlySet<string> = new Set([
  "svg",
  "g",
  "defs",
  "symbol",
  "use",
  "path",
  "rect",
  "circle",
  "ellipse",
  "line",
  "polyline",
  "polygon",
  "text",
  "tspan",
  "textPath",
  "title",
  "desc",
  "linearGradient",
  "radialGradient",
  "stop",
  "clipPath",
  "mask",
  "pattern",
  "marker",
  "image",
  "style",
  "filter",
  ...FILTER_PRIMITIVES,
  ...FILTER_PARTS,
]);
const PRIMITIVES: ReadonlySet<string> = new Set(FILTER_PRIMITIVES);

const ENTITIES: ReadonlyMap<string, string> = new Map([
  ["amp", "&"],
  ["lt", "<"],
  ["gt", ">"],
  ["quot", '"'],
  ["apos", "'"],
]);

const ATTR_NAME = /^[A-Za-z_][A-Za-z0-9_.-]*(?::[A-Za-z_][A-Za-z0-9_.-]*)?$/;
const XML_DECLARATION =
  /^<\?xml[ \t\r\n]+version[ \t\r\n]*=[ \t\r\n]*(?:"1\.0"|'1\.0')(?:[ \t\r\n]+encoding[ \t\r\n]*=[ \t\r\n]*(?:"([^"]*)"|'([^']*)'))?(?:[ \t\r\n]+standalone[ \t\r\n]*=[ \t\r\n]*(?:"(?:yes|no)"|'(?:yes|no)'))?[ \t\r\n]*\?>/;
const DECLARATION = /<!(DOCTYPE|ENTITY)/i;
// What XML 1.0 cannot hold at all.
const BAD_CHAR = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/;
const FRAGMENT = /^#[^\s\u0000-\u0020\u007f-\u009f]*$/;
const DATA_IMAGE = /^data:image\/(?:png|jpeg|gif|webp);base64,[A-Za-z0-9+/= \t\r\n]*$/;
// A URL parser skips tabs and line breaks, so `java&#9;script:` is `javascript:`. These go before a value is searched for a scheme.
const INVISIBLE = /[\u0000-\u0020\u007f-\u00a0\u1680\u2000-\u200f\u2028-\u202f\u205f-\u2064\u3000\ufeff]/g;
const BANNED_ANYWHERE = ["javascript:", "@import"];
/** CSS functions. `image-set(`, `image(` and `src(` load a file without `url(`. */
const BANNED_FUNCTIONS = ["expression(", "image-set(", "image(", "src("];
const NUMBER = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i;

// XML white space, exactly. `\s` would also split a tag at characters the browser keeps inside a name.
const isSpace = (c: string | undefined) => c === " " || c === "\n" || c === "\t" || c === "\r";

/** A name from the file, short and printable, for a message. */
const shown = (name: string) => name.slice(0, 40).replace(/[^\x20-\x7e]/g, "?");

function lineAt(text: string, at: number): number {
  let line = 1;
  for (let i = 0; i < at && i < text.length; i++) {
    const c = text.charCodeAt(i);
    if (c === 10 || (c === 13 && text.charCodeAt(i + 1) !== 10)) line++;
  }
  return line;
}

// A name from the file can be as long as the file. The answer stays short.
const rejected = (reason: string, line: number) =>
  new Invalid(`SVG rejected: ${reason.length > 200 ? `${reason.slice(0, 200)}…` : reason} (line ${line})`);

/** The text of the file, or a rejection for anything but UTF-8. A UTF-8 byte order mark is dropped. */
function decode(data: Uint8Array): string {
  const starts = (...bytes: number[]) => bytes.every((b, i) => data[i] === b);
  if (starts(0xff, 0xfe) || starts(0xfe, 0xff) || starts(0x00, 0x00, 0xfe, 0xff))
    throw rejected("the file has a byte order mark that is not UTF-8. Save it as UTF-8", 1);
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(data);
  } catch {
    throw rejected("the file is not valid UTF-8", 1);
  }
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  const bad = BAD_CHAR.exec(text);
  if (bad)
    throw rejected(bad[0] === "\u0000" ? "the character U+0000 is not allowed" : "a control character that XML cannot hold", lineAt(text, bad.index));
  return text;
}

/** Past white space, XML declarations and comments. -1 when one of them does not end. */
function skipProlog(s: string, from: number): number {
  let i = from;
  for (;;) {
    while (isSpace(s[i])) i++;
    const [open, end] = s.startsWith("<?", i) ? ["<?", "?>"] : s.startsWith("<!--", i) ? ["<!--", "-->"] : ["", ""];
    if (!open) return i;
    const close = s.indexOf(end, i + open.length);
    if (close === -1) return -1;
    i = close + end.length;
  }
}

/**
 * True when the bytes are UTF-8 text whose first tag, after an optional XML declaration and comments,
 * is `<svg`. A file that opens with `<!DOCTYPE svg` counts too, so that `checkSvg` can say why it is refused.
 */
export function looksLikeSvg(data: Uint8Array): boolean {
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(data);
  } catch {
    return false;
  }
  const i = skipProlog(text, text.charCodeAt(0) === 0xfeff ? 1 : 0);
  if (i === -1) return false;
  if (text.startsWith("<svg", i)) return isSpace(text[i + 4]) || text[i + 4] === ">" || text[i + 4] === "/";
  return text.startsWith("<!DOCTYPE", i) && /^[ \t\r\n]+svg[ \t\r\n>[]/.test(text.slice(i + 9, i + 64));
}

type Open = {
  name: string;
  at: number;
  ids: string[];
  /** This element is a `use`, or holds one. */
  holdsUse: boolean;
  /** `xmlns:xlink` is declared here or on an ancestor. */
  xlink: boolean;
  /** The text of a `style` element, joined across text and CDATA as the browser joins it. */
  css: string;
};

class Checker {
  private readonly stack: Open[] = [];
  private rootDone = false;
  private elements = 0;
  private uses = 0;
  private primitives = 0;
  private size: SvgInfo = { width: null, height: null };
  /** Whether any element with this id is a `use` or holds one. A Map: an id such as `constructor` is just an id. */
  private readonly idHoldsUse = new Map<string, boolean>();
  private readonly useTargets: { id: string; at: number }[] = [];

  constructor(private readonly s: string) {}

  private reject(reason: string, at: number): never {
    throw rejected(reason, lineAt(this.s, at));
  }

  run(): SvgInfo {
    const s = this.s;
    let i = 0;
    if (s.startsWith("<?xml") && (isSpace(s[5]) || s[5] === "?")) {
      const m = XML_DECLARATION.exec(s);
      if (!m) this.reject("the XML declaration is not recognised", 0);
      const encoding = m[1] ?? m[2];
      if (encoding !== undefined && encoding.toLowerCase() !== "utf-8")
        this.reject(`the encoding "${shown(encoding)}" is not allowed. Save the file as UTF-8`, 0);
      i = m[0].length;
    }
    while (i < s.length) {
      const lt = s.indexOf("<", i);
      const textEnd = lt === -1 ? s.length : lt;
      if (textEnd > i) this.text(s.slice(i, textEnd), i);
      if (lt === -1) break;
      if (s.startsWith("<!--", lt)) i = this.comment(lt);
      else if (s.startsWith("<![CDATA[", lt)) i = this.cdata(lt);
      else if (s[lt + 1] === "!") {
        const m = DECLARATION.exec(s.slice(lt, lt + 9));
        this.reject(m ? `<!${m[1].toUpperCase()} is not allowed` : "markup that is not recognised", lt);
      } else if (s[lt + 1] === "?")
        this.reject(
          s.startsWith("<?xml", lt) && isSpace(s[lt + 5])
            ? "the XML declaration must be the very first thing in the file"
            : "a processing instruction is not allowed",
          lt,
        );
      else if (s[lt + 1] === "/") i = this.endTag(lt);
      else i = this.startTag(lt);
    }
    const open = this.stack[this.stack.length - 1];
    if (open) this.reject(`<${open.name}> is not closed`, open.at);
    if (!this.rootDone) this.reject("there is no <svg> element", 0);
    for (const t of this.useTargets)
      if (this.idHoldsUse.get(t.id)) this.reject(`a <use> points at "${shown(t.id)}", which holds another <use>`, t.at);
    return this.size;
  }

  /** Replaces the five predefined entities and numeric references. Any other `&` is a rejection. */
  private decodeRefs(raw: string, at: number): string {
    let amp = raw.indexOf("&");
    if (amp === -1) return raw;
    let out = "";
    let from = 0;
    for (; amp !== -1; amp = raw.indexOf("&", from)) {
      const semi = raw.indexOf(";", amp);
      const char = semi === -1 || semi - amp > 12 ? null : referenceChar(raw.slice(amp + 1, semi));
      if (char === null)
        this.reject(
          `the reference ${shown(raw.slice(amp, amp + 12))} is not allowed. Only &amp; &lt; &gt; &quot; &apos; and numeric references are`,
          at + amp,
        );
      out += raw.slice(from, amp) + char;
      from = semi + 1;
    }
    return out + raw.slice(from);
  }

  private text(raw: string, at: number): void {
    const top = this.stack[this.stack.length - 1];
    if (!top) {
      for (let k = 0; k < raw.length; k++) if (!isSpace(raw[k])) this.reject("text outside the <svg> element", at + k);
      return;
    }
    const stray = raw.indexOf("]]>");
    if (stray !== -1) this.reject("]]> outside a CDATA section", at + stray);
    const decoded = this.decodeRefs(raw, at);
    if (top.name === "style") top.css += decoded;
  }

  private comment(at: number): number {
    const s = this.s;
    const end = s.indexOf("-->", at + 4);
    if (end === -1) this.reject("a comment is not closed", at);
    const body = s.slice(at + 4, end);
    const dashes = body.endsWith("-") ? body.length - 1 : body.indexOf("--");
    if (dashes !== -1) this.reject("a comment holds --", at + 4 + dashes);
    this.noDeclaration(body, at + 4);
    return end + 3;
  }

  private cdata(at: number): number {
    const s = this.s;
    const top = this.stack[this.stack.length - 1];
    if (top?.name !== "style") this.reject("a CDATA section is only allowed inside <style>", at);
    const end = s.indexOf("]]>", at + 9);
    if (end === -1) this.reject("a CDATA section is not closed", at);
    const body = s.slice(at + 9, end);
    this.noDeclaration(body, at + 9);
    top.css += body;
    return end + 3;
  }

  /** `<!DOCTYPE` and `<!ENTITY` may not appear anywhere in the text, comments and CDATA included. */
  private noDeclaration(body: string, at: number): void {
    const m = DECLARATION.exec(body);
    if (m) this.reject(`<!${m[1].toUpperCase()} is not allowed`, at + m.index);
  }

  private endTag(at: number): number {
    const s = this.s;
    const gt = s.indexOf(">", at);
    if (gt === -1) this.reject("a tag is not closed", at);
    let end = gt;
    while (end > at + 2 && isSpace(s[end - 1])) end--;
    const name = s.slice(at + 2, end);
    const top = this.stack.pop();
    if (!top || top.name !== name) this.reject(`</${shown(name)}> does not close ${top ? `<${top.name}>` : "any element"}`, at);
    this.close(top);
    return gt + 1;
  }

  private startTag(at: number): number {
    const s = this.s;
    let j = at + 1;
    while (j < s.length && !isSpace(s[j]) && s[j] !== "/" && s[j] !== ">" && s[j] !== "<") j++;
    const name = s.slice(at + 1, j);
    if (!name) this.reject("a < that does not start a tag", at);
    const parent = this.stack[this.stack.length - 1];
    if (!parent) {
      if (this.rootDone) this.reject("there is more than one root element", at);
      if (name !== "svg") this.reject(`the root element must be <svg>, not <${shown(name)}>`, at);
    }
    if (!ELEMENTS.has(name)) this.reject(`<${shown(name)}> is not allowed`, at);
    if (parent?.name === "style") this.reject("<style> cannot hold elements", at);
    if (++this.elements > SVG_MAX_ELEMENTS) this.reject(`more than ${SVG_MAX_ELEMENTS.toLocaleString("en-US")} elements`, at);
    if (this.stack.length + 1 > SVG_MAX_DEPTH) this.reject(`elements nested more than ${SVG_MAX_DEPTH} deep`, at);
    if (name === "use" && ++this.uses > SVG_MAX_USE) this.reject(`more than ${SVG_MAX_USE} <use> elements`, at);
    if (PRIMITIVES.has(name) && ++this.primitives > SVG_MAX_FILTER_PRIMITIVES)
      this.reject(`more than ${SVG_MAX_FILTER_PRIMITIVES} filter primitives`, at);

    const el: Open = { name, at, ids: [], holdsUse: name === "use", xlink: parent?.xlink ?? false, css: "" };
    const attrs = new Map<string, string>();
    let usesXlink = -1;
    let selfClosing = false;
    for (;;) {
      const gap = j;
      while (isSpace(s[j])) j++;
      if (j >= s.length || s[j] === "<") this.reject("a tag is not closed", at);
      if (s[j] === ">") {
        j++;
        break;
      }
      if (s[j] === "/") {
        if (s[j + 1] !== ">") this.reject("a / inside a tag", j);
        selfClosing = true;
        j += 2;
        break;
      }
      if (j === gap) this.reject("attributes must be separated by a space", j);
      const nameAt = j;
      while (j < s.length && !isSpace(s[j]) && s[j] !== "=" && s[j] !== ">" && s[j] !== "/") j++;
      const attr = s.slice(nameAt, j);
      if (!ATTR_NAME.test(attr)) this.reject(`the attribute name "${shown(attr)}" is not recognised`, nameAt);
      while (isSpace(s[j])) j++;
      if (s[j] !== "=") this.reject(`the attribute ${attr} has no value`, nameAt);
      j++;
      while (isSpace(s[j])) j++;
      const quote = s[j];
      if (quote !== '"' && quote !== "'") this.reject(`the value of ${attr} is not in quotes`, nameAt);
      const close = s.indexOf(quote, j + 1);
      if (close === -1) this.reject(`the value of ${attr} is not closed`, nameAt);
      const raw = s.slice(j + 1, close);
      const inner = raw.indexOf("<");
      if (inner !== -1) this.reject(`< inside the value of ${attr}`, j + 1 + inner);
      if (attrs.has(attr)) this.reject(`the attribute ${attr} appears twice`, nameAt);
      const value = this.decodeRefs(raw, j + 1);
      attrs.set(attr, value);
      if (this.attribute(el, attr, value, nameAt) && usesXlink === -1) usesXlink = nameAt;
      j = close + 1;
    }
    if (usesXlink !== -1 && !el.xlink) this.reject(`the xlink prefix is used without xmlns:xlink="${XLINK_NS}"`, usesXlink);
    if (!parent) {
      if (!attrs.has("xmlns")) this.reject(`the <svg> element needs xmlns="${SVG_NS}"`, at);
      if (!attrs.has("viewBox") && !(attrs.has("width") && attrs.has("height")))
        this.reject("the <svg> element needs a viewBox, or both width and height", at);
      this.size = sizeOf(attrs);
      this.rootDone = true;
    }
    if (selfClosing) this.close(el);
    else this.stack.push(el);
    return j;
  }

  /** The rules for one attribute, on its decoded value. True when the name uses the `xlink` prefix. */
  private attribute(el: Open, attr: string, value: string, at: number): boolean {
    const lower = attr.toLowerCase();
    const colon = lower.indexOf(":");
    const prefix = colon === -1 ? "" : lower.slice(0, colon);
    const local = lower.slice(colon + 1);

    if (lower.startsWith("on") || local.startsWith("on")) this.reject(`the attribute ${attr} is not allowed: event handlers are refused`, at);
    if (lower === "xmlns" || prefix === "xmlns") {
      if (attr === "xmlns") {
        if (value !== SVG_NS) this.reject(`xmlns must be "${SVG_NS}"`, at);
      } else if (attr === "xmlns:xlink" && value === XLINK_NS) el.xlink = true;
      else this.reject(`the namespace declaration ${attr} is not allowed`, at);
      return false;
    }
    if (lower === "xml:base" || lower === "src") this.reject(`the attribute ${attr} is not allowed`, at);
    // No other prefix can be bound, and a prefix in another letter case is another prefix.
    if (prefix && ((prefix !== "xlink" && prefix !== "xml") || !attr.startsWith(`${prefix}:`)))
      this.reject(`the attribute ${attr} uses a prefix that is not declared`, at);

    if (local === "href") {
      if (FRAGMENT.test(value)) {
        if (el.name === "use") this.useTargets.push({ id: value.slice(1), at });
      } else if (!(el.name === "image" && DATA_IMAGE.test(value)))
        this.reject(
          el.name === "image"
            ? `${attr} must be a #fragment or an embedded data:image (png, jpeg, gif or webp, base64)`
            : `${attr} must be a #fragment: a link out of the file is not allowed`,
          at,
        );
    }
    if (lower === "id" || lower === "xml:id") el.ids.push(value);
    this.value(value, `the value of ${attr}`, at);
    return prefix === "xlink";
  }

  /** The rules for an attribute value and for the text of a style sheet. */
  private value(value: string, where: string, at: number): void {
    // A CSS escape can spell `url(` and `@import` without those letters, in a presentation attribute as in a style sheet.
    if (value.includes("\\")) this.reject(`a backslash in ${where}`, at);
    const lower = value.toLowerCase();
    const flat = lower.replace(INVISIBLE, "");
    for (const banned of BANNED_ANYWHERE) if (flat.includes(banned)) this.reject(`${banned} in ${where}`, at);
    for (const banned of BANNED_FUNCTIONS) if (lower.includes(banned)) this.reject(`${banned} in ${where}`, at);
    for (let u = lower.indexOf("url("); u !== -1; u = lower.indexOf("url(", u + 4))
      if (lower[u + 4] !== "#") this.reject(`a url( in ${where} that is not url(#...)`, at);
  }

  private close(el: Open): void {
    if (el.name === "style") {
      // Text to an XML parser, a way out of the style sheet to an HTML one. No style sheet needs it.
      if (/<[A-Za-z/!?]/.test(el.css)) this.reject("markup inside a <style> element", el.at);
      this.value(el.css, "a <style> element", el.at);
    }
    const parent = this.stack[this.stack.length - 1];
    if (el.holdsUse && parent) parent.holdsUse = true;
    for (const id of el.ids) this.idHoldsUse.set(id, el.holdsUse || this.idHoldsUse.get(id) === true);
  }
}

/** The character of `&name;` without the `&` and `;`, or null when the reference is not allowed. */
function referenceChar(name: string): string | null {
  const entity = ENTITIES.get(name);
  if (entity !== undefined) return entity;
  const m = /^#(?:x([0-9a-fA-F]{1,6})|([0-9]{1,7}))$/.exec(name);
  if (!m) return null;
  const code = m[1] !== undefined ? parseInt(m[1], 16) : Number(m[2]);
  const allowed =
    code === 0x9 || code === 0xa || code === 0xd || (code >= 0x20 && code <= 0xd7ff) || (code >= 0xe000 && code <= 0xfffd) || (code >= 0x10000 && code <= 0x10ffff);
  return allowed ? String.fromCodePoint(code) : null;
}

/** `width` and `height` when both are plain numbers or px values, otherwise the `viewBox`, otherwise unknown. */
function sizeOf(attrs: ReadonlyMap<string, string>): SvgInfo {
  const px = (v: string | undefined): number | null => {
    const t = v === undefined || v.length > 40 ? "" : v.trim().replace(/px$/, "");
    const n = /^\+?(?:\d+(?:\.\d*)?|\.\d+)$/.test(t) ? Number(t) : 0;
    return n > 0 ? Math.max(1, Math.round(n)) : null;
  };
  const width = px(attrs.get("width"));
  const height = px(attrs.get("height"));
  if (width !== null && height !== null) return { width, height };
  const box = (attrs.get("viewBox") ?? "").slice(0, 200).trim().split(/[ \t\r\n,]+/);
  if (box.length === 4 && box.every((n) => NUMBER.test(n))) {
    const w = Number(box[2]);
    const h = Number(box[3]);
    if (w > 0 && h > 0 && Number.isFinite(w) && Number.isFinite(h)) return { width: Math.max(1, Math.round(w)), height: Math.max(1, Math.round(h)) };
  }
  return { width: null, height: null };
}

/**
 * Checks an SVG and returns its pixel size, from `width` and `height` or else the `viewBox`.
 * Throws 400 `SVG rejected: <reason> (line N)` for anything it does not fully recognise.
 */
export function checkSvg(data: Uint8Array): SvgInfo {
  return new Checker(decode(data)).run();
}

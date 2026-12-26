/**
 * Text for the exported SVG (docs/canvas/SPEC.md 8.19): escaping, wrapping by character count, and a
 * note's Markdown as styled lines. A file that stands alone has no layout engine, so lines break
 * where the size estimates of `estimate.ts` say they do, and each element is cut at its box.
 */
import { canvasUrlTransform, linkHost } from "../links";

/** Characters XML 1.0 cannot hold: control characters and the two non-characters. */
const CONTROL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g;
/** A surrogate pair, or a surrogate on its own, which XML cannot hold either. */
const SURROGATES = /[\uD800-\uDBFF][\uDC00-\uDFFF]|[\uD800-\uDFFF]/g;
const ENTITIES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };

/** A string as XML text or as an attribute value. */
export function xml(text: string): string {
  return text
    .replace(CONTROL, "")
    .replace(SURROGATES, (m) => (m.length === 2 ? m : ""))
    .replace(/[&<>"']/g, (ch) => ENTITIES[ch]);
}

/** A number as an attribute: one decimal, no `-0`. */
export function n(value: number): string {
  return String(Math.round(value * 10) / 10 + 0);
}

/** The width of a character as a share of the font size: the 7 px at 14 px that the size estimates count with. */
export const CHAR_EM = 0.5;
export const BOLD_EM = 0.54;
export const MONO_EM = 0.6;

/** The text cut to `chars` characters, with a mark for what went. */
export function clipText(text: string, chars: number): string {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length > chars ? `${line.slice(0, Math.max(1, Math.floor(chars) - 1)).trimEnd()}…` : line;
}

/** One line that fits `width` px at `fontPx`, by the estimate. */
export function fitText(text: string, width: number, fontPx: number, em = CHAR_EM): string {
  return clipText(text, Math.max(1, Math.floor(width / (fontPx * em))));
}

/** Lines of at most `perLine` characters. Breaks at spaces, keeps the text's own line breaks, and splits a word longer than a line. */
export function wrapText(text: string, perLine: number): string[] {
  const max = Math.max(1, Math.floor(perLine));
  const out: string[] = [];
  for (const paragraph of text.split(/\r\n|\r|\n/)) {
    let line = "";
    for (let word of paragraph.split(/[ \t]+/)) {
      if (!word) continue;
      if (line && line.length + 1 + word.length > max) {
        out.push(line);
        line = "";
      }
      while (word.length > max) {
        if (line) {
          out.push(line);
          line = "";
        }
        out.push(word.slice(0, max));
        word = word.slice(max);
      }
      line = line ? `${line} ${word}` : word;
    }
    out.push(line);
  }
  return out;
}

/** The first `max` lines, with a mark on the last one when lines were left out. */
export function clampLines(lines: readonly string[], max: number): string[] {
  if (lines.length <= max) return [...lines];
  const kept = lines.slice(0, Math.max(1, max));
  const last = kept[kept.length - 1];
  kept[kept.length - 1] = `${last.replace(/[\s.,;:]+$/, "")}…`;
  return kept;
}

// ── Markdown ─────────────────────────────────────────────────────────────────

export type Run = { text: string; bold?: boolean; italic?: boolean; code?: boolean; link?: boolean; muted?: boolean };

export type MarkdownLine = {
  runs: Run[];
  /** Left indent in em of the note's font. */
  indent: number;
  /** Font size as a multiple of the note's. */
  scale: number;
  bold?: boolean;
  muted?: boolean;
  mono?: boolean;
  /** Space above the line, in em of the note's font. */
  gap: number;
  /** A horizontal rule, with no text. */
  rule?: boolean;
  /** A block quote: a bar is drawn left of the line. */
  quote?: boolean;
};

/**
 * Every part is bounded or stops at the character that opens it, so text made of unclosed brackets
 * costs time in step with its length: a guest on an edit link can write such a note.
 * A link's address may hold one level of round brackets, as `javascript:alert(1)` and many real URLs do.
 */
const INLINE =
  /!\[([^\]\[]{0,500})\]\([^)]{0,2000}\)|\[([^\]\[]{1,500})\]\(\s{0,8}<?((?:[^()\s<>]|\([^()\s<>]{0,500}\)){1,2000})>?(?:\s{1,8}(?:"[^"]{0,500}"|'[^']{0,500}'))?\s{0,8}\)|`([^`]+)`|\*\*([^*]+)\*\*|__([^_]+)__|~~([^~]+)~~|\*([^*\s](?:[^*]*[^*\s])?)\*|\b_([^_\s](?:[^_]*[^_\s])?)_\b/gu;

/**
 * The inline marks of one paragraph as runs. Images become `[image: alt]`, as on the page. A link
 * keeps its text, in the accent colour, and its host follows in brackets when the text is not the
 * URL. A link the page would not keep is plain text. No URL is written: the file links nowhere.
 */
export function inlineRuns(text: string): Run[] {
  const runs: Run[] = [];
  let at = 0;
  for (const m of text.matchAll(INLINE)) {
    if (m.index > at) runs.push({ text: text.slice(at, m.index) });
    at = m.index + m[0].length;
    if (m[1] !== undefined) runs.push({ text: `[image: ${m[1]}]` });
    else if (m[2] !== undefined) {
      const url = canvasUrlTransform(m[3]);
      runs.push(url ? { text: m[2], link: true } : { text: m[2] });
      const host = url ? linkHost(url, m[2]) : null;
      if (host) runs.push({ text: ` (${host})`, muted: true });
    } else if (m[4] !== undefined) runs.push({ text: m[4], code: true });
    else if (m[5] !== undefined || m[6] !== undefined) runs.push({ text: m[5] ?? m[6], bold: true });
    else if (m[7] !== undefined) runs.push({ text: m[7] });
    else runs.push({ text: m[8] ?? m[9], italic: true });
  }
  if (at < text.length) runs.push({ text: text.slice(at) });
  return runs;
}

const sameStyle = (a: Run, b: Run) => !a.bold === !b.bold && !a.italic === !b.italic && !a.code === !b.code && !a.link === !b.link && !a.muted === !b.muted;

/** Runs broken into lines of at most `perLine` characters, at spaces. */
export function wrapRuns(runs: readonly Run[], perLine: number): Run[][] {
  const max = Math.max(1, Math.floor(perLine));
  const lines: Run[][] = [[]];
  let length = 0;
  const push = (run: Run) => {
    const line = lines[lines.length - 1];
    const last = line[line.length - 1];
    if (last && sameStyle(last, run)) last.text += run.text;
    else line.push({ ...run });
    length += run.text.length;
  };
  const newLine = () => {
    lines.push([]);
    length = 0;
  };
  for (const run of runs) {
    // Words and the spaces between them, so a break only ever falls on a space.
    for (let piece of run.text.split(/(\s+)/)) {
      if (!piece) continue;
      if (/^\s+$/.test(piece)) {
        if (length > 0 && length < max) push({ ...run, text: " " });
        continue;
      }
      if (length > 0 && length + piece.length > max) newLine();
      while (piece.length > max) {
        push({ ...run, text: piece.slice(0, max) });
        piece = piece.slice(max);
        newLine();
      }
      if (piece) push({ ...run, text: piece });
    }
  }
  for (const line of lines) {
    const last = line[line.length - 1];
    if (last) last.text = last.text.replace(/\s+$/, "");
  }
  return lines.filter((line, i) => i === 0 || line.some((r) => r.text));
}

const HEADING_SCALE = [1.35, 1.18, 1.05];
const FENCE = /^\s*(```|~~~)/;
const HEADING = /^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/;
const RULE = /^\s{0,3}([-*_])(?:\s*\1){2,}\s*$/;
const ITEM = /^(\s*)(?:([-*+])|(\d{1,9})[.)])\s+(.*)$/;
const TASK = /^\[( |x|X)\]\s+(.*)$/;
const QUOTE = /^\s{0,3}>\s?(.*)$/;
const TABLE_ROW = /^\s*\|(.*)\|\s*$/;
/** The line under a table's head: cells of dashes, with or without colons and outer bars. Read cell by cell, in one pass. */
const TABLE_RULE = {
  test(line: string): boolean {
    const row = line.trim();
    if (!row.includes("-")) return false;
    return row
      .slice(row.startsWith("|") ? 1 : 0, row.endsWith("|") && row.length > 1 ? -1 : undefined)
      .split("|")
      .every((cell) => /^:?-+:?$/.test(cell.trim()));
  },
};

/**
 * A note's Markdown as lines to draw, wrapped at `perLine` characters of the note's own font size.
 * It covers what notes hold in practice: paragraphs, headings, lists with task boxes, block quotes,
 * code, rules and tables as rows of text. It is an approximation of the page, not a second renderer:
 * nested marks print as typed.
 */
export function markdownLines(markdown: string, perLine: number): MarkdownLine[] {
  const out: MarkdownLine[] = [];
  const source = markdown.trim().split(/\r\n|\r|\n/);
  const add = (line: Omit<MarkdownLine, "gap">, gap: number) => out.push({ ...line, gap: out.length ? gap : 0 });
  /** A block of runs, with `first` in front of its first line and the rest hanging under the text. */
  const block = (text: string, o: { indent?: number; hang?: number; scale?: number; bold?: boolean; muted?: boolean; quote?: boolean; first?: string; gap: number; after?: number }) => {
    const scale = o.scale ?? 1;
    const indent = o.indent ?? 0;
    const hang = o.hang ?? 0;
    const room = Math.max(4, Math.floor((perLine - (indent + hang) / CHAR_EM) / scale));
    const lines = wrapRuns(inlineRuns(text), room - (o.first?.length ?? 0));
    lines.forEach((runs, i) =>
      add(
        { runs: i === 0 && o.first ? [{ text: o.first }, ...runs] : runs, indent: indent + (i === 0 ? 0 : hang), scale, bold: o.bold, muted: o.muted, quote: o.quote },
        i === 0 ? o.gap : 0,
      ),
    );
    pending = o.after ?? null;
  };
  /** The gap a heading leaves under itself, taken by whatever comes next. */
  let pending: number | null = null;
  const gapOf = (own: number) => {
    const gap = pending ?? own;
    pending = null;
    return gap;
  };

  let paragraph: string[] = [];
  const flush = () => {
    if (!paragraph.length) return;
    const text = paragraph.join(" ");
    paragraph = [];
    block(text, { gap: gapOf(0.6) });
  };
  let inList = false;
  let inTable: boolean = false;

  for (let i = 0; i < source.length; i++) {
    const line = source[i];
    const wasTable: boolean = inTable;
    inTable = false;
    if (FENCE.test(line)) {
      flush();
      const mark = FENCE.exec(line)![1];
      let first = true;
      for (i++; i < source.length && !source[i].trimStart().startsWith(mark); i++) {
        for (const piece of source[i].length ? chunks(source[i].replace(/\t/g, "  "), Math.max(4, Math.floor((perLine * CHAR_EM) / (MONO_EM * 0.88)))) : [""]) {
          add({ runs: [{ text: piece, code: true }], indent: 0.6, scale: 0.88, mono: true }, first ? gapOf(0.6) : 0);
          first = false;
        }
      }
      pending = 0.6;
      inList = false;
      continue;
    }
    if (!line.trim()) {
      flush();
      inList = false;
      continue;
    }
    const heading = HEADING.exec(line);
    if (heading) {
      flush();
      block(heading[2], { scale: HEADING_SCALE[Math.min(heading[1].length, 3) - 1], bold: true, gap: gapOf(1.1), after: 0.45 });
      inList = false;
      continue;
    }
    if (RULE.test(line) && !paragraph.length) {
      add({ runs: [], indent: 0, scale: 1, rule: true }, gapOf(0.6));
      pending = 0.6;
      inList = false;
      continue;
    }
    const item = ITEM.exec(line);
    if (item) {
      flush();
      const task = TASK.exec(item[4]);
      const mark = task ? (task[1] === " " ? "☐ " : "☑ ") : item[2] ? "• " : `${item[3]}. `;
      const level = Math.min(4, Math.floor(item[1].replace(/\t/g, "  ").length / 2));
      block(task ? task[2] : item[4], { indent: 0.4 + level * 1.2, hang: mark.length * CHAR_EM, first: mark, gap: gapOf(inList ? 0.15 : 0.6) });
      inList = true;
      continue;
    }
    const quote = QUOTE.exec(line);
    if (quote) {
      flush();
      block(quote[1], { indent: 0.9, muted: true, quote: true, gap: gapOf(out[out.length - 1]?.quote ? 0 : 0.6) });
      inList = false;
      continue;
    }
    if (TABLE_ROW.test(line) || (TABLE_RULE.test(line) && line.includes("|") && !paragraph.length)) {
      flush();
      inTable = wasTable;
      if (TABLE_RULE.test(line)) continue;
      const cells = TABLE_ROW.exec(line)![1].split("|").map((c) => c.trim());
      const head = TABLE_RULE.test(source[i + 1] ?? "") && (source[i + 1] ?? "").includes("-");
      block(cells.join(" | "), { bold: head, gap: gapOf(wasTable ? 0.15 : 0.6) });
      inList = false;
      inTable = true;
      continue;
    }
    paragraph.push(line.trim());
  }
  flush();
  return out;
}

function chunks(text: string, size: number): string[] {
  const out: string[] = [];
  for (let i = 0; i < text.length; i += size) out.push(text.slice(i, i + size));
  return out.length ? out : [""];
}

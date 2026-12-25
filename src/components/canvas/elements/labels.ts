/**
 * The words an element is known by (docs/canvas/SPEC.md 8.9 and 10.7): outline rows, the hidden
 * connection lists of the static view and the node names of the editor all come from here.
 */
import type { CanvasElement, ElementKind, ShapeName } from "@/lib/canvas/types";

export const LABEL_MAX = 60;

export const KIND_NAMES: Record<ElementKind, string> = {
  frame: "Frame",
  note: "Note",
  shape: "Shape",
  connector: "Connector",
  image: "Image",
  compare: "Comparison",
  chart: "Chart",
};

export const SHAPE_NAMES: Record<ShapeName, string> = {
  rect: "Rectangle",
  pill: "Pill",
  ellipse: "Ellipse",
  diamond: "Diamond",
  cylinder: "Cylinder",
};

/** One line, cut at `max` characters. */
export function cut(text: string, max = LABEL_MAX): string {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length > max ? `${line.slice(0, max - 1).trimEnd()}…` : line;
}

/** A note's Markdown without its marks, enough for a one-line label. */
const plain = (markdown: string) => markdown.replace(/^[#>\-*+\s]+/gm, "").replace(/\*\*|__|`/g, "");

/** The title, text, label, alt text or chart title of an element. Empty when it has none. */
export function elementText(el: CanvasElement): string {
  switch (el.kind) {
    case "frame":
      return el.title;
    case "note":
      return plain(el.text ?? "");
    case "shape":
    case "connector":
      return el.label ?? "";
    case "image":
      return el.alt;
    case "compare":
      return el.title || el.after.alt;
    case "chart":
      return el.title ?? "";
  }
}

/** What a connector's end is called: its text, or its kind and id. */
function endName(id: string, byId: ReadonlyMap<string, CanvasElement>): string {
  const el = byId.get(id);
  const text = el ? cut(elementText(el), 40) : "";
  return text || (el ? `${KIND_NAMES[el.kind]} ${id}` : id);
}

/** `Cart to Card valid?, yes` */
export function connectionLabel(el: Extract<CanvasElement, { kind: "connector" }>, byId: ReadonlyMap<string, CanvasElement>): string {
  const label = cut(el.label ?? "", 40);
  return `${endName(el.from, byId)} to ${endName(el.to, byId)}${label ? `, ${label}` : ""}`;
}

/** The label of an outline row: the element's text cut at 60 characters, or its kind and id. */
export function elementLabel(el: CanvasElement, byId: ReadonlyMap<string, CanvasElement>): string {
  if (el.kind === "connector") return connectionLabel(el, byId);
  return cut(elementText(el)) || `${KIND_NAMES[el.kind]} ${el.id}`;
}

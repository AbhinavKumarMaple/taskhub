/** Elements for the editor's logic tests. */
import type { CanvasElement, ConnectorElement, ElementKind, ElementOf, FrameElement, OpsResponse } from "@/lib/canvas/types";

const AT = "2026-12-24T09:00:00.000Z";
const SIZES: Record<ElementKind, { w: number; h: number }> = {
  frame: { w: 960, h: 540 },
  note: { w: 280, h: 64 },
  shape: { w: 160, h: 72 },
  connector: { w: 0, h: 0 },
  image: { w: 320, h: 240 },
  compare: { w: 1008, h: 400 },
  chart: { w: 480, h: 320 },
};

const base = (id: string, kind: ElementKind) => ({
  id,
  kind,
  frame: null,
  x: 0,
  y: 0,
  ...SIZES[kind],
  z: 0,
  locked: false,
  seq: 1,
  createdBy: "claude:shop",
  createdAt: AT,
  updatedBy: "claude:shop",
  updatedAt: AT,
});

export function make<K extends ElementKind>(kind: K, id: string, fields: Partial<ElementOf<K>> = {}): ElementOf<K> {
  return { ...base(id, kind), ...fields } as ElementOf<K>;
}

export const frame = (id: string, fields: Partial<FrameElement> = {}) => make("frame", id, { title: id, ...fields });
export const note = (id: string, fields: Partial<ElementOf<"note">> = {}) => make("note", id, { text: "", ...fields });
export const shape = (id: string, fields: Partial<ElementOf<"shape">> = {}) => make("shape", id, fields);
export const image = (id: string, fields: Partial<ElementOf<"image">> = {}) => make("image", id, { asset: 1, alt: id, ...fields });
export const connector = (id: string, from: string, to: string, fields: Partial<ConnectorElement> = {}) => make("connector", id, { from, to, ...fields });

export function canvas(...elements: CanvasElement[]): Map<string, CanvasElement> {
  return new Map(elements.map((e) => [e.id, e]));
}

/** An ops answer as the server gives it with `elements=1&outline=0`. */
export function answer(seq: number, elements: CanvasElement[] = [], removed: string[] = []): OpsResponse {
  return { seq, created: [], updated: elements.map((e) => e.id), removed, frames: [], warnings: [], version: null, elements: elements.map((e) => ({ ...e, seq })) };
}

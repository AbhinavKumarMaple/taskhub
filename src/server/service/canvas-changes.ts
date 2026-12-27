/**
 * The change feed (docs/canvas/SPEC.md 5.10).
 */
import { and, eq, gt, isNull } from "drizzle-orm";
import { getDb, type DbOrTx } from "../db";
import { canvasElements, type CanvasRow } from "../db/schema";
import { parseCanvas, seqNumber } from "../validation";
import type { Access, CanvasChanges, CanvasElement, RemovedElement } from "@/lib/types";
import { toElement } from "./canvas-elements";
import { canvasRead, loadCanvas } from "./canvases";
import { isOwner } from "./context";
import { requestPulse } from "./request-pulse";

/**
 * The changes after `since` for a canvas row the caller has already read. The `seq` returned is the
 * one on that row, read before the elements: a row newer than it may be in the answer, and the
 * caller gets it again on its next poll. Reading the elements first could skip a write for good.
 */
export async function changesSince(q: DbOrTx, canvas: CanvasRow, since: number): Promise<Omit<CanvasChanges, "canvas">> {
  const reset = since < canvas.purgedSeq || since > canvas.seq;
  if (!reset && since === canvas.seq) return { seq: canvas.seq, reset, elements: [], removed: [] };
  const rows = await q
    .select()
    .from(canvasElements)
    .where(and(eq(canvasElements.canvasId, canvas.id), reset ? isNull(canvasElements.deletedAt) : gt(canvasElements.seq, since)));
  const elements: CanvasElement[] = [];
  const removed: RemovedElement[] = [];
  for (const r of rows) {
    if (r.deletedAt) removed.push({ id: r.id, seq: r.seq, by: r.updatedBy });
    else elements.push(toElement(r));
  }
  return { seq: canvas.seq, reset, elements, removed };
}

/**
 * Every live element and every tombstone with `seq > since`. Reads the canvas row first, and costs
 * one single-row select when nothing changed. `reset` is true when `since` is older than the purge
 * or newer than the canvas.
 */
export async function getChanges(access: Access, ref: string, since: number): Promise<CanvasChanges> {
  const from = parseCanvas(seqNumber, since, "since");
  return canvasRead(ref, async () => {
    const q = await getDb();
    const canvas = await loadCanvas(q, access, ref);
    return {
      ...(await changesSince(q, canvas, from)),
      canvas: { ref: canvas.ref, title: canvas.title, description: canvas.description, archivedAt: canvas.archivedAt },
      // The owner's editor polls this feed and not `seq`: the requests marker rides on it, so the page asks once.
      ...(isOwner(access) ? { requests: await requestPulse(q, canvas) } : {}),
    };
  });
}

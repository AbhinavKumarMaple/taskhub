/** Shared set-up for the canvas service tests. Not a test file. */
import { createHash } from "node:crypto";
import { eq } from "drizzle-orm";
import { getDb } from "../db";
import { canvasAssets, canvasElements, canvases } from "../db/schema";
import { parseGuestOpsInput } from "../validation";
import type { Access, CanvasElement, OpsResponse, Writer } from "@/lib/types";
import { applyOps, applyOpsTx, toElement, type ApplyOpsOptions } from "./canvas-elements";
import { createCanvas } from "./canvases";
import { withTx } from "./context";
import { makeSpace, OWNER } from "./test-helpers";

let n = 0;

/** A Space named "Shop" with a canvas, a chat that holds the Space, and a second chat name for it. */
export async function makeCanvas(title = `Shop UI changes ${++n}`) {
  const { space, chat } = await makeSpace(`Shop ${++n}`);
  const claude: Access = { actor: "claude:shop", spaces: chat.spaces };
  const canvas = await createCanvas(OWNER, { spaceId: space.id, title });
  return { space, chat, claude, canvas, ref: canvas.ref };
}

/** An asset row put straight into the table: uploads belong to another build unit. */
export async function insertAsset(spaceId: string, o: { width?: number | null; height?: number | null; filename?: string; contentType?: string } = {}): Promise<number> {
  const db = await getDb();
  const data = Buffer.from(`asset ${++n}`);
  const [row] = await db
    .insert(canvasAssets)
    .values({
      spaceId,
      sha256: createHash("sha256").update(data).digest("hex"),
      contentType: o.contentType ?? "image/webp",
      size: data.length,
      width: o.width === undefined ? 1440 : o.width,
      height: o.height === undefined ? 900 : o.height,
      filename: o.filename ?? `shot-${n}.webp`,
      data,
      createdBy: "claude:shop",
    })
    .returning({ id: canvasAssets.id });
  return row.id;
}

/** Every row of a canvas by id, tombstones included, as stored. */
export async function storedRows(ref: string) {
  const db = await getDb();
  const [c] = await db.select().from(canvases).where(eq(canvases.ref, ref));
  const rows = await db.select().from(canvasElements).where(eq(canvasElements.canvasId, c.id));
  return new Map(rows.map((r) => [r.id, r]));
}

/** The live elements of a canvas by id, in the wire format. */
export async function liveById(ref: string): Promise<Map<string, CanvasElement>> {
  const rows = await storedRows(ref);
  return new Map([...rows].filter(([, r]) => !r.deletedAt).map(([id, r]) => [id, toElement(r)]));
}

export async function canvasRow(ref: string) {
  const db = await getDb();
  const [c] = await db.select().from(canvases).where(eq(canvases.ref, ref));
  return c;
}

/** `applyOps` with a list of ops. */
export function ops(access: Access, ref: string, list: unknown[], extra: Record<string, unknown> = {}, opts: Parameters<typeof applyOps>[3] = {}): Promise<OpsResponse> {
  return applyOps(access, ref, { ops: list, ...extra }, opts);
}

export const REVIEWER: Writer = { actor: "guest:reviewer", role: "guest" };

/** A batch as a share link would send it: the guest options of 5.1, without the share row. */
export async function guestOps(ref: string, list: unknown[], opts: ApplyOpsOptions = {}): Promise<OpsResponse> {
  const parsed = parseGuestOpsInput({ ops: list });
  return withTx(async (tx) => {
    const [canvas] = await tx.select().from(canvases).where(eq(canvases.ref, ref)).for("update");
    return applyOpsTx(tx, canvas, REVIEWER, parsed, {
      allowedOps: ["set", "remove", "layout"],
      maxOps: 50,
      maxLayoutOps: 1,
      assetScope: "canvas",
      displayName: "this canvas",
      ...opts,
    });
  });
}

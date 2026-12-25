/**
 * Frame replace, frame removal and compare (docs/canvas/SPEC.md 5.7 and 5.8). All three run a batch on
 * the working copy that `applyOpsTx` uses, so they obey the same rules and store the same way.
 */
import { createHash } from "node:crypto";
import { AppError, Conflict, Invalid, isAppError, NotFound } from "../errors";
import { COMPARE_CALL_FIELDS, compareInput, elementId, parseCanvas, parseOp, replaceFrameInput, seqNumber, type CompareInput, type ReplaceFrameInput } from "../validation";
import { graphNodeSize } from "@/lib/canvas/estimate";
import { MAX_ID_LENGTH, MAX_SUMMARY, MAX_TITLE } from "@/lib/canvas/limits";
import { isPersonActor, type ErrorRule, type ShapeName, type TextSize } from "@/lib/canvas/types";
import type { Access, CompareResponse, OpsResponse, SetOp } from "@/lib/types";
import { addCanvasAsset } from "./canvas-assets";
import { runBatch, TASK_REF, withCanvasWrite, writerOf, type OpsResponseOptions, type WorkRow } from "./canvas-elements";

/** An error about one listed element reads `element 2 "n1": ...` in place of the op wording. */
function asElementError(err: unknown): unknown {
  if (!isAppError(err) || typeof err.extra?.op !== "number") return err;
  const message = err.message.replace(/^op (\d+)(?: \(set(?: ("[^"]*"))?\))?:/, (_m, n: string, id?: string) => `element ${n}${id ? ` ${id}` : ""}:`);
  const out = new AppError(err.code, err.status, message, err.extra);
  Object.setPrototypeOf(out, Object.getPrototypeOf(err));
  out.name = err.name;
  return out;
}

/** Makes one frame hold exactly the listed elements. Running it twice gives the same canvas. */
export async function replaceFrame(
  access: Access,
  ref: string,
  key: string,
  input: ReplaceFrameInput,
  opts: OpsResponseOptions = {},
): Promise<OpsResponse> {
  const frameKey = parseCanvas(elementId, key, "frame key");
  const p = parseCanvas(replaceFrameInput, input);
  const writer = writerOf(access);
  const now = new Date();
  let listed: SetOp[];
  try {
    // Each listed element is a `set` with `frame` forced to the key.
    listed = p.elements.map((el, i) => parseOp({ ...el, op: "set", frame: frameKey }, i + 1) as SetOp);
  } catch (err) {
    throw asElementError(err);
  }
  const ids = listed.map((l) => l.id as string);
  const repeat = ids.findIndex((id, i) => ids.indexOf(id) !== i);
  if (repeat >= 0) throw new Invalid(`element ${repeat + 1} repeats the id "${ids[repeat]}".`);
  const summary = p.summary?.trim().slice(0, MAX_SUMMARY) || undefined;

  try {
    return await withCanvasWrite(access, ref, now, (tx, canvas, freed) =>
      runBatch(tx, canvas, writer, { ...opts, now, ifSeq: p.ifSeq, summary, onAssetsFreed: freed }, async (b) => {
        const before = await b.live(frameKey);
        if (before && before.kind !== "frame")
          throw new Conflict(`"${frameKey}" is a ${before.kind}, not a frame. Use another key.`, { rule: "id_other_frame" satisfies ErrorRule });
        b.assertUnlocked(before);
        if (!before && p.title === undefined && (!TASK_REF.test(frameKey) || (await b.taskTitle(frameKey)) === null))
          throw new Invalid(`title is required to create frame "${frameKey}"`);
        const children = before ? await b.frameRows(frameKey) : [];

        await b.getMany(ids);
        for (const id of ids) {
          const cur = await b.live(id);
          if (!cur || cur.frame === frameKey) continue;
          const where = cur.kind === "frame" ? "a frame" : cur.frame === null ? "outside every frame" : `in frame "${cur.frame}"`;
          throw new Conflict(`"${id}" is ${where}. Remove it there first, or use another id.`, { rule: "id_other_frame" satisfies ErrorRule });
        }

        const frameOp: SetOp = { op: "set", id: frameKey };
        if (!before) frameOp.kind = "frame";
        for (const field of ["title", "layout", "direction", "task", "color"] as const) if (p[field] !== undefined) frameOp[field] = p[field];
        const frame = await b.set(frameOp);

        // Unlisted elements go first, so new ones are placed in the room they leave.
        const named = new Set(ids);
        const unlisted = children.filter((c) => !named.has(c.id));
        const kept = writer.role === "chat" && !p.force ? unlisted.filter((c) => isPersonActor(c.createdBy)) : [];
        for (const c of unlisted) if (!kept.includes(c)) await b.removeRow(c, { force: true, unlistedIn: frameKey });
        b.warnKept(kept.filter((c) => !c.deletedAt).map((c) => c.id));

        // In a flow frame the graph is laid out as a whole, for everything that came without x and y.
        const flow = frame.props?.layout === "flow";
        const auto: WorkRow[] = [];
        for (let i = 0; i < listed.length; i++) {
          const el = listed[i];
          const isNew = !(await b.live(el.id as string));
          const float = flow && el.x === undefined && el.kind !== "connector";
          const size =
            float && isNew && el.kind === "shape" && el.w === undefined && el.h === undefined
              ? graphNodeSize(typeof el.label === "string" ? el.label.trim() : "", { shape: el.shape as ShapeName | undefined, size: el.size as TextSize | undefined })
              : undefined;
          const row = await b.at(i + 1, el, () => b.set(el, { noPlace: float, size }));
          if (float && row.kind !== "connector") auto.push(row);
          if (row.kind !== "connector") continue;
          const from = await b.live(row.props?.from as string);
          if (from && from.id !== frameKey && from.frame !== frameKey)
            throw new Invalid(`element ${i + 1} "${row.id}": its "from" end "${from.id}" is not in frame "${frameKey}", so the connector would belong to another frame.`, {
              rule: "connector_end" satisfies ErrorRule,
            });
        }
        if (flow) {
          const shapes = auto.filter((r) => r.kind === "shape");
          const shapeIds = new Set(shapes.map((s) => s.id));
          // By connector id: a connector that is stored and listed again is one edge, so the layout limit counts it once.
          const edges = new Map<string, { from: string; to: string }>();
          for (const r of await b.frameRows(frameKey)) {
            if (r.kind === "connector" && named.has(r.id) && shapeIds.has(r.props?.from as string) && shapeIds.has(r.props?.to as string))
              edges.set(r.id, { from: r.props?.from as string, to: r.props?.to as string });
          }
          // Connectors made in this batch get their frame when the batch ends, so they are read from the list too.
          for (const el of listed) {
            if (typeof el.from === "string" && typeof el.to === "string" && shapeIds.has(el.from) && shapeIds.has(el.to))
              edges.set(el.id as string, { from: el.from, to: el.to });
          }
          await b.flowLayout(frame, { nodes: shapes, edges: [...edges.values()], stack: auto.filter((r) => r.kind !== "shape") });
        }

        if (before && children.length) b.trigger("frame_replace");
        b.checkSeqFrame(frameKey);
        b.address(frameKey);
      }),
    );
  } catch (err) {
    throw asElementError(err);
  }
}

/** Removes a frame with what is in it. A chat needs `force` when a person made any of it. */
export async function removeFrame(
  access: Access,
  ref: string,
  key: string,
  input: { force?: boolean; ifSeq?: number } = {},
  opts: OpsResponseOptions = {},
): Promise<OpsResponse> {
  const frameKey = parseCanvas(elementId, key, "frame key");
  const ifSeq = input.ifSeq === undefined || input.ifSeq === null ? undefined : parseCanvas(seqNumber, input.ifSeq, "if_seq");
  const now = new Date();
  return withCanvasWrite(access, ref, now, (tx, canvas, freed) =>
    runBatch(tx, canvas, writerOf(access), { ...opts, now, ifSeq, onAssetsFreed: freed }, async (b) => {
      const row = await b.get(frameKey);
      b.checkSeq([frameKey]);
      if (!row) throw new NotFound(`frame "${frameKey}" not found on ${canvas.ref}.${await b.didYouMean(frameKey)}`, { rule: "frame_missing" satisfies ErrorRule });
      if (row.deletedAt) return b.warn({ code: "already_removed", id: frameKey, message: `${frameKey} is not on ${canvas.ref}, so there was nothing to remove.` });
      if (row.kind !== "frame") throw new Invalid(`"${frameKey}" is a ${row.kind}, not a frame. Remove it with a remove op.`);
      await b.removeRow(row, { force: input.force === true });
    }),
  );
}

/** The whole before and after job in one call: the frame, the compare element, its size and its place. */
export async function setCompare(access: Access, ref: string, input: CompareInput, opts: OpsResponseOptions = {}): Promise<CompareResponse> {
  const p = parseCanvas(compareInput, input, "", COMPARE_CALL_FIELDS);
  const now = new Date();
  // A screenshot that is on a task is copied into the canvas's Space first, once, in its own transaction (5.13).
  const side = async (s: (typeof p)["before"]) => ({
    asset: s.asset ?? (await addCanvasAsset(access, ref, { attachment: `${s.attachment?.task}/${s.attachment?.id}` })).asset,
    alt: s.alt,
    ...(s.label === undefined ? {} : { label: s.label }),
  });
  const before = await side(p.before);
  const after = await side(p.after);
  const frameKey = p.frame ?? (p.task as string);
  let id = p.id ?? `cmp-${frameKey}`;
  if (id.length > MAX_ID_LENGTH) id = `cmp-${createHash("sha256").update(frameKey).digest("hex").slice(0, 10)}`;

  const res = await withCanvasWrite(access, ref, now, (tx, canvas, freed) =>
    runBatch(tx, canvas, writerOf(access), { ...opts, now, ifSeq: p.ifSeq, onAssetsFreed: freed }, async (b) => {
      let taskTitle: string | null = null;
      if (p.task !== undefined) {
        taskTitle = await b.taskTitle(p.task);
        if (taskTitle === null) throw new Invalid(`Task ${p.task} not found in this Space`, { rule: "task_missing" satisfies ErrorRule });
      }
      const frame = await b.live(frameKey);
      if (frame && frame.kind !== "frame")
        throw new Conflict(`"${frameKey}" is a ${frame.kind}, not a frame. Send another frame key.`, { rule: "id_other_frame" satisfies ErrorRule });
      if (!frame) {
        const title = p.task !== undefined ? `${p.task} ${taskTitle}`.slice(0, MAX_TITLE).trim() : p.title || frameKey;
        await b.set({ op: "set", id: frameKey, kind: "frame", layout: "column", title, ...(p.task === undefined ? {} : { task: p.task }) });
      }

      const cur = await b.live(id);
      if (cur && cur.kind !== "compare")
        throw new Conflict(`"${id}" is a ${cur.kind}, not a comparison. Send another id.`, { rule: "kind_change" satisfies ErrorRule });
      if (cur && cur.frame !== frameKey)
        throw new Conflict(`"${id}" is ${cur.frame === null ? "outside every frame" : `in frame "${cur.frame}"`}. Send another id.`, {
          rule: "id_other_frame" satisfies ErrorRule,
        });
      if (cur) {
        const was = { before: (cur.props?.before as { asset: number }).asset, after: (cur.props?.after as { asset: number }).asset };
        if (was.before !== before.asset || was.after !== after.asset) {
          // Without an id this would overwrite the record of an earlier change by accident.
          if (p.id === undefined)
            throw new Conflict(
              `Frame "${frameKey}" already holds the comparison ${id} (assets ${was.before} -> ${was.after}). To add a second comparison send a new id, for example "id":"${id}-2". To replace the pictures of the first, send "id":"${id}".`,
              { rule: "compare_exists" satisfies ErrorRule },
            );
          b.trigger("compare_replace");
          b.warn({ code: "replaced_images", id, message: `${id} showed assets ${was.before} -> ${was.after} before this call.` });
        }
      }

      const op: SetOp = { op: "set", id, before, after };
      if (!cur) Object.assign(op, { kind: "compare", frame: frameKey });
      for (const field of ["task", "title", "note", "mode"] as const) if (p[field] !== undefined) op[field] = p[field];
      await b.set(op);
      b.checkSeq([frameKey, id]);
      b.address(frameKey);
    }),
  );
  return { ...res, frame: frameKey, id, assets: { before: before.asset, after: after.asset } };
}

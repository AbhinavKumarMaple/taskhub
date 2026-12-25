/**
 * Undo and redo (docs/canvas/SPEC.md 8.12): two stacks, local to one tab and one visit. A step holds
 * the inverse of one action of this person as normal ops, worked out from what the action changed on
 * screen, so an undo writes only the fields its own action changed. Changes by other people and by
 * chats are never on a stack. What they did to an element a step targets is looked at when the step
 * is used, not before: an op whose target is gone is left out, and a step with nothing left is dropped.
 *
 * Pure functions over plain data. The caller sends the ops a function returns as one action through
 * `enqueue` of `sync-logic.ts`, with the action id it passed in.
 */
import type { CanvasElement, CanvasOp, SetOp } from "@/lib/canvas/types";
import { applyOps, childrenFit, createOp, frameChildren, opIds, removeIds, sameValue, setFields, type Elements, type Stamp } from "./local-ops";

/** The inverse and the repeat of one saved action. */
export type StepPart = {
  /** The action in `pending` these ops went out with. A refused action takes its part off the stack. */
  action: number;
  undo: CanvasOp[];
  redo: CanvasOp[];
  /** Frames the action made grow. Their earlier size is set back only when their children still fit. */
  grown: string[];
  /**
   * The ops in `undo` that put back a frame which moved out of the way of a frame that grew, each with
   * the place the action left that frame at. Such an op is used only when the grown frames have their
   * size back and nobody has moved the frame since.
   */
  shifted?: { op: SetOp; x: number; y: number }[];
};

export type UndoStep = {
  /** One part per action. Several when actions were recorded as one step: all changes to one inspector field between focus and blur. */
  parts: StepPart[];
  /** What the step did, for the Undo button: "move", "delete". */
  label?: string;
  /** A later step with the same key joins this one. */
  mergeKey?: string;
};

export type RedoStep = {
  /** The action the undo went out with. If the server refuses it, the step is taken off. */
  action: number;
  ops: CanvasOp[];
  label?: string;
};

export type UndoStacks = {
  undo: readonly UndoStep[];
  redo: readonly RedoStep[];
  /** Who removed an element a step still names, for "Nothing to undo there". */
  removedBy: ReadonlyMap<string, string>;
};

export const MAX_UNDO_STEPS = 100;

export const EMPTY_STACKS: UndoStacks = { undo: [], redo: [], removedBy: new Map() };

export type UndoOptions = {
  /** True on an edit link: ops carry no `task` and no `locked`. */
  guest?: boolean;
  /** The actor and time for the elements the ops are tried on. Any value gives the same ops. */
  stamp?: Stamp;
  /** The actions still in `pending` (`unsavedActions` of sync-logic.ts). A `layout` among them cannot be undone yet. */
  unsaved?: ReadonlySet<number>;
};

const NO_STAMP: Stamp = { actor: "", at: "" };
const STAMPS = new Set(["id", "kind", "seq", "createdBy", "createdAt", "updatedBy", "updatedAt"]);
const DERIVED = new Set(["frame", "x", "y", "w", "h", "z"]);
const PLACE = ["frame", "x", "y"] as const;
type Loose = Record<string, unknown>;

/** The fields of `before` that `after` changed, as the patch that sets them back. `null` removes a field that was not there. */
function patchBack(before: CanvasElement, after: CanvasElement): SetOp | null {
  const a = before as Loose;
  const b = after as Loose;
  const fields: Loose = {};
  for (const key of new Set([...Object.keys(a), ...Object.keys(b)])) {
    if (STAMPS.has(key) || (before.kind === "connector" && DERIVED.has(key))) continue;
    if (!sameValue(a[key], b[key])) fields[key] = a[key] ?? null;
  }
  if (!Object.keys(fields).length) return null;
  // `frame`, `x` and `y` are one group: numbers always travel with the frame they are relative to (9.3).
  if (PLACE.some((k) => k in fields)) for (const k of PLACE) fields[k] = a[k];
  return { op: "set", id: before.id, ...fields };
}

const placeOp = (el: CanvasElement): SetOp => ({ op: "set", id: el.id, frame: el.frame, x: el.x, y: el.y, w: el.w, h: el.h });

/**
 * The step for one action, from the elements as they were before it. Its inverse brings back what the
 * action removed with its cascades, sets back each field the action changed, and removes what the
 * action created, in that order. A `layout` op is undone by the earlier place and size of everything
 * it could have moved. Null when the action changes nothing that could be undone.
 */
export function stepFor(view: Elements, action: { id: number; ops: readonly CanvasOp[] }, opts: UndoOptions & { label?: string; mergeKey?: string } = {}): UndoStep | null {
  // With the shift of the neighbours of a frame that grows, as the server and the screen have it.
  const after = applyOps(view, action.ops, opts.stamp ?? NO_STAMP, { shift: true });
  const named = new Set(action.ops.flatMap((op) => (op.op === "set" ? opIds(op) : [])));

  const removed: CanvasElement[] = [];
  const patches = new Map<string, SetOp>();
  const grown: string[] = [];
  const sizes: SetOp[] = [];
  const places: SetOp[] = [];
  const shifted: { op: SetOp; x: number; y: number }[] = [];
  for (const [id, before] of view) {
    const now = after.get(id);
    if (!now) removed.push(before);
    else if (now !== before) {
      if (before.kind === "frame" && !named.has(id)) {
        // A frame no op named changed only as a result: it grew around what was put into it, or made room for a frame that did.
        if (now.w !== before.w || now.h !== before.h) {
          grown.push(id);
          sizes.push({ op: "set", id, w: before.w, h: before.h });
        }
        if (now.x !== before.x || now.y !== before.y) {
          const place: SetOp = { op: "set", id, frame: null, x: before.x, y: before.y };
          shifted.push({ op: place, x: now.x, y: now.y });
          places.push(place);
        }
        continue;
      }
      const patch = patchBack(before, now);
      if (patch) patches.set(id, patch);
    }
  }
  // Only the server can lay a frame out, so the step keeps the place and size of all it may move.
  for (const op of action.ops) {
    if (op.op !== "layout") continue;
    for (const el of after.values()) {
      const target = op.frame === undefined ? el.kind === "frame" : el.id === op.frame || (el.frame === op.frame && el.kind !== "connector");
      if (target && view.has(el.id)) patches.set(el.id, { ...placeOp(view.get(el.id)!), ...patches.get(el.id) });
    }
  }
  const created = [...after.keys()].filter((id) => !view.has(id));

  const rank = (e: CanvasElement) => (e.kind === "frame" ? 0 : e.kind === "connector" ? 2 : 1);
  // The frames last: a frame gets its earlier size back once what the action put into it is out again,
  // and its neighbours their earlier place once it has.
  const undo: CanvasOp[] = [
    ...removed.sort((a, b) => rank(a) - rank(b)).map((el) => createOp(el, opts)),
    ...patches.values(),
    ...(created.length ? [{ op: "remove", ids: created } satisfies CanvasOp] : []),
    ...sizes,
    ...places,
  ];
  if (!undo.length) return null;
  return { parts: [{ action: action.id, undo, redo: [...action.ops], grown, ...(shifted.length ? { shifted } : {}) }], label: opts.label, mergeKey: opts.mergeKey };
}

/** Every id a step names or points at: its targets, and the frames and connector ends they need. */
const mentioned = (stacks: Pick<UndoStacks, "undo" | "redo">): Set<string> => {
  const ids = new Set<string>();
  const add = (op: CanvasOp) => {
    for (const id of opIds(op)) ids.add(id);
    if (op.op === "set") for (const ref of [op.frame, op.from, op.to]) if (typeof ref === "string") ids.add(ref);
  };
  for (const step of stacks.undo) for (const part of step.parts) [...part.undo, ...part.redo].forEach(add);
  for (const step of stacks.redo) step.ops.forEach(add);
  return ids;
};

const prune = (stacks: UndoStacks): UndoStacks => {
  if (!stacks.removedBy.size) return stacks;
  const ids = mentioned(stacks);
  const removedBy = new Map([...stacks.removedBy].filter(([id]) => ids.has(id)));
  return removedBy.size === stacks.removedBy.size ? stacks : { ...stacks, removedBy };
};

/**
 * Puts a new action's step on the stack. The redo list is cleared, and the stack keeps its newest 100
 * steps. A step whose `mergeKey` equals that of the step on top joins it.
 */
export function record(stacks: UndoStacks, step: UndoStep | null): UndoStacks {
  if (!step) return stacks;
  const top = stacks.undo[stacks.undo.length - 1];
  const undo =
    top && step.mergeKey !== undefined && top.mergeKey === step.mergeKey
      ? [...stacks.undo.slice(0, -1), { ...top, parts: [...top.parts, ...step.parts] }]
      : [...stacks.undo, step].slice(-MAX_UNDO_STEPS);
  return prune({ ...stacks, undo, redo: [] });
}

/** Ends the step on top, so the next step with the same key starts a new one: an inspector field lost focus. */
export function seal(stacks: UndoStacks): UndoStacks {
  const top = stacks.undo[stacks.undo.length - 1];
  if (!top || top.mergeKey === undefined) return stacks;
  return { ...stacks, undo: [...stacks.undo.slice(0, -1), { parts: top.parts, label: top.label }] };
}

/** The server refused these actions (9.5): their steps leave both stacks. */
export function dropActions(stacks: UndoStacks, actions: Iterable<number>): UndoStacks {
  const gone = new Set(actions);
  const undo = stacks.undo.map((s) => ({ ...s, parts: s.parts.filter((p) => !gone.has(p.action)) })).filter((s) => s.parts.length);
  return prune({ ...stacks, undo, redo: stacks.redo.filter((s) => !gone.has(s.action)) });
}

/** Call with the removals by others that a feed answer reported, so a dropped step can say who removed its target. */
export function remoteRemoved(stacks: UndoStacks, removed: Iterable<{ id: string; by: string }>): UndoStacks {
  const names = mentioned(stacks);
  let removedBy: Map<string, string> | null = null;
  for (const r of removed) if (names.has(r.id)) (removedBy ??= new Map(stacks.removedBy)).set(r.id, r.by);
  return removedBy ? { ...stacks, removedBy } : stacks;
}

/** A restore clears both lists in the tab that ran it. */
export function clearStacks(): UndoStacks {
  return EMPTY_STACKS;
}

export const canUndo = (stacks: UndoStacks) => stacks.undo.length > 0;
export const canRedo = (stacks: UndoStacks) => stacks.redo.length > 0;

/**
 * The ops of a step that can still be applied to what is on the canvas now. Left out: a patch or a
 * removal of an element that is gone, an element brought back into a frame that is gone, a connector
 * that would lack an end, an element that is live again, a frame's earlier size when its children no
 * longer fit, and an op that would change nothing. `missing` lists the ids that were not there.
 */
function usable(
  ops: readonly CanvasOp[],
  view: Elements,
  grown: ReadonlySet<string>,
  stamp: Stamp,
  shifted: ReadonlyMap<CanvasOp, { x: number; y: number }> = new Map(),
): { ops: CanvasOp[]; missing: string[] } {
  let working = view;
  const kept: CanvasOp[] = [];
  const missing: string[] = [];
  /** True once a grown frame could not have its size back: its neighbours then stay out of its way. */
  let stillGrown = false;
  const isFrame = (id: unknown) => typeof id === "string" && working.get(id)?.kind === "frame";
  for (let op of ops) {
    if (op.op === "remove") {
      const ids = removeIds(op).filter((id) => working.has(id));
      if (!ids.length) {
        missing.push(...removeIds(op));
        continue;
      }
      op = { op: "remove", ids };
    } else if (op.op === "set") {
      const set = op;
      const id = set.id as string;
      const el = working.get(id);
      const refs = [set.from, set.to].filter((v): v is string => typeof v === "string");
      const lost = [...(typeof set.frame === "string" && !isFrame(set.frame) ? [set.frame] : []), ...refs.filter((v) => !working.has(v))];
      if (set.kind !== undefined ? el !== undefined : el === undefined) {
        if (!el) missing.push(id);
        continue;
      }
      if (lost.length) {
        missing.push(...lost);
        continue;
      }
      if (el) {
        const fields = setFields(set);
        if (fields.every((k) => sameValue((el as Loose)[k] ?? null, set[k] ?? null))) continue;
        const sizeOnly = fields.every((k) => k === "w" || k === "h");
        if (grown.has(id) && sizeOnly && !childrenFit({ w: (set.w as number | undefined) ?? el.w, h: (set.h as number | undefined) ?? el.h }, frameChildren(working, id))) {
          stillGrown = true;
          continue;
        }
        const left = shifted.get(set);
        if (left && (stillGrown || el.x !== left.x || el.y !== left.y)) continue;
      }
    }
    kept.push(op);
    working = applyOps(working, [op], stamp);
  }
  return { ops: kept, missing };
}

export type UndoResult = {
  stacks: UndoStacks;
  /** The ops to send as one action with the id that was passed in, or null when there is nothing to send. */
  ops: CanvasOp[] | null;
  /** A step was dropped because what it targets is gone. `by` is who removed it, when a feed answer said so. */
  dropped?: { id: string; by: string | null };
  /** The step on top is a `layout` whose answer has not arrived, so what it moved is not known yet. Nothing changed: try again after the save. */
  waiting?: boolean;
};

function droppedOf(stacks: UndoStacks, missing: readonly string[]): { id: string; by: string | null } | undefined {
  if (!missing.length) return undefined;
  const id = missing.find((m) => stacks.removedBy.has(m)) ?? missing[0];
  return { id, by: stacks.removedBy.get(id) ?? null };
}

/**
 * Undo. The step on top leaves the stack and its inverse comes back as ops for the action `action`.
 * A step whose targets are all gone is dropped and reported. A step that would change nothing any
 * more is dropped in silence and the one below it is tried.
 */
export function undo(stacks: UndoStacks, view: Elements, action: number, opts: UndoOptions = {}): UndoResult {
  let rest = stacks.undo;
  while (rest.length) {
    const step = rest[rest.length - 1];
    if (step.parts.some((p) => opts.unsaved?.has(p.action) && p.redo.some((op) => op.op === "layout"))) break;
    rest = rest.slice(0, -1);
    const parts = [...step.parts].reverse();
    const shifted = new Map(parts.flatMap((p) => p.shifted ?? []).map((f) => [f.op, f]));
    const { ops, missing } = usable(parts.flatMap((p) => p.undo), view, new Set(parts.flatMap((p) => p.grown)), opts.stamp ?? NO_STAMP, shifted);
    if (ops.length) {
      const redo: RedoStep = { action, ops: step.parts.flatMap((p) => p.redo), label: step.label };
      return { stacks: { ...stacks, undo: rest, redo: [...stacks.redo, redo] }, ops };
    }
    const dropped = droppedOf(stacks, missing);
    if (dropped) return { stacks: prune({ ...stacks, undo: rest }), ops: null, dropped };
  }
  return { stacks: rest === stacks.undo ? stacks : prune({ ...stacks, undo: rest }), ops: null, ...(rest.length ? { waiting: true } : {}) };
}

/**
 * Redo sends the action again, as far as its targets are still there, for the action `action`. The
 * step that goes back on the undo stack is worked out from the canvas as it is now, so undoing it
 * returns to this moment and not to an older one.
 */
export function redo(stacks: UndoStacks, view: Elements, action: number, opts: UndoOptions = {}): UndoResult {
  let rest = stacks.redo;
  while (rest.length) {
    const step = rest[rest.length - 1];
    rest = rest.slice(0, -1);
    const { ops, missing } = usable(step.ops, view, new Set(), opts.stamp ?? NO_STAMP);
    const back = ops.length ? stepFor(view, { id: action, ops }, { ...opts, label: step.label }) : null;
    if (back) return { stacks: { ...stacks, undo: [...stacks.undo, back].slice(-MAX_UNDO_STEPS), redo: rest }, ops };
    const dropped = droppedOf(stacks, missing);
    if (dropped) return { stacks: prune({ ...stacks, redo: rest }), ops: null, dropped };
  }
  return { stacks: rest === stacks.redo ? stacks : prune({ ...stacks, redo: rest }), ops: null };
}

/** "Nothing to undo there: co-valid was removed by claude:shop" */
export function droppedText(dropped: { id: string; by: string | null }, what: "undo" | "redo" = "undo"): string {
  return `Nothing to ${what} there: ${dropped.id} ${dropped.by ? `was removed by ${dropped.by}` : "is no longer on this canvas"}`;
}

/**
 * Zod inputs for Canvas (docs/canvas/SPEC.md sections 3 to 6). Re-exported from ./validation.
 *
 * ./validation and this file import each other, so nothing here may use a value from ./validation
 * while the module loads: `taskRef` is only reached through `z.lazy`.
 */
import { z } from "zod";
import { folderProblem, normalizeFolder } from "@/lib/canvas/folders";
import { ID_PATTERN, idProblem, RESERVED_ID } from "@/lib/canvas/ids";
import {
  COORD_MAX,
  COORD_MIN,
  formatBytes,
  formatLimit,
  GUEST_MAX_OPS_BODY_BYTES,
  GUEST_MAX_OPS_PER_BATCH,
  MAX_ALT,
  MAX_ATTACHMENT_BYTES,
  MAX_CAPTION,
  MAX_CHART_LABEL,
  MAX_CHART_LABELS,
  MAX_CHART_POINTS,
  MAX_CHART_SERIES,
  MAX_CHART_UNIT,
  MAX_CHART_VALUE,
  MAX_COMPARE_LABEL,
  MAX_COMPARE_NOTE,
  MAX_CONNECTOR_LABEL,
  MAX_DESCRIPTION,
  MAX_ELEMENT_SIDE,
  MAX_ELEMENTS_PER_CANVAS,
  MAX_FOLDER,
  MAX_FRAMES_PER_CANVAS,
  MAX_GRAPH_EDGES,
  MAX_GRAPH_NODES,
  MAX_NOTE_TEXT,
  MAX_OPS_BODY_BYTES,
  MAX_UPLOAD_BODY_BYTES,
  MAX_OPS_PER_BATCH,
  MAX_PIE_LABELS,
  MAX_PROPS_BYTES,
  MAX_REQUEST_BODY,
  MAX_REQUEST_ELEMENTS,
  MAX_REQUEST_REFS,
  MAX_REQUEST_REPLY,
  MAX_REQUEST_RESOLUTION,
  MAX_SEQ,
  MAX_SHAPE_LABEL,
  MAX_SHARE_LABEL,
  MAX_SUMMARY,
  MAX_TITLE,
  MAX_VERSION_LABEL,
  MIN_SIZE,
  SHARE_MAX_EXPIRY_SECONDS,
  SHARE_MIN_EXPIRY_SECONDS,
  Z_MAX,
  Z_MIN,
} from "@/lib/canvas/limits";
import {
  ARROWS,
  CHART_TYPES,
  COLUMN_FIELDS,
  COMPARE_MODES,
  ELEMENT_KINDS,
  FLOW_DIRECTIONS,
  FRAME_LAYOUTS,
  IMAGE_BACKINGS,
  IMAGE_FITS,
  KIND_FIELDS,
  LINE_STYLES,
  NOTE_STYLES,
  OP_NAMES,
  REQUIRED_FIELDS,
  SERVER_FIELDS,
  SHAPES,
  SHARE_MODES,
  TEXT_SIZES,
  type CanvasOp,
  type ElementKind,
  type ErrorRule,
  type GraphOp,
  type LayoutOp,
  type OpsInput,
  type PropsByKind,
  type RemoveOp,
  type SetOp,
} from "@/lib/canvas/types";
import {
  AGENT_REQUEST_STATUSES,
  cleanRequestText,
  IDEMPOTENCY_KEY_PATTERN,
  REQUEST_REF_PATTERN,
  REQUEST_STATUSES,
  type AgentRequestStatus,
} from "@/lib/canvas/requests";
import { SPACE_COLORS } from "@/lib/types";
import { AppError, Invalid, isAppError } from "./errors";
import { taskRef } from "./validation";

// ── Refs and small parts ─────────────────────────────────────────────────────

export const canvasRef = z
  .string()
  .trim()
  .toUpperCase()
  .regex(/^CV-\d+$/, "must look like CV-3");

/** A task ref, stored in upper case. */
const taskField = z.lazy(() => taskRef);

const count = (n: number) => n.toLocaleString("en-US");
const text = (max: number) => z.string().trim().max(max, `must be at most ${count(max)} characters.`);
const requiredText = (max: number) => text(max).min(1, "must not be empty.");

const ID_RULE = "must be 1 to 64 letters, digits, dots, dashes or underscores, starting with a letter or digit.";

/** An element id or frame key: used exactly as sent. */
export const elementId = z
  .string()
  .refine((v) => v !== RESERVED_ID, `cannot be "${RESERVED_ID}"`)
  .refine((v) => ID_PATTERN.test(v), ID_RULE);

export const canvasColor = z.enum(SPACE_COLORS);
const textSize = z.enum(TEXT_SIZES);
const assetId = z.number().int().min(1, "must be an asset id.");

const SEQ_MESSAGE = `must be a whole number from 0 to ${MAX_SEQ}.`;
/** `since` and `if_seq`: a whole number from 0 to 2^53 - 1, as a number or as digits in a query string. */
export const seqNumber = z.unknown().transform((v, ctx) => {
  const n = typeof v === "number" ? v : typeof v === "string" && /^\d{1,16}$/.test(v.trim()) ? Number(v.trim()) : NaN;
  if (Number.isInteger(n) && n >= 0 && n <= MAX_SEQ) return n;
  ctx.addIssue({ code: "custom", message: SEQ_MESSAGE });
  return z.NEVER;
});

const bool = z.union([z.boolean(), z.enum(["true", "false", "1", "0"])]).transform((v) => v === true || v === "true" || v === "1");
const stringOrList = z.union([z.string(), z.array(z.string())]).transform((v) =>
  (Array.isArray(v) ? v : v.split(","))
    .map((s) => s.trim())
    .filter(Boolean),
);

// ── Strings the database cannot store ────────────────────────────────────────

/** Postgres `text` and `jsonb` refuse U+0000 and unpaired surrogates. */
export function isStorable(s: string): boolean {
  return !s.includes("\u0000") && s.isWellFormed();
}

/** A real body nests a handful of levels. Far past that, a check that walks it would run out of stack. */
export const MAX_JSON_DEPTH = 32;

function tooDeep(): Invalid {
  return new Invalid("The body is nested too deeply.", { rule: "bad_value" satisfies ErrorRule });
}

/**
 * Checks every string inside `value`, before any length limit. Without it a bad character would
 * surface as a 500 from the database.
 */
export function assertStorable(value: unknown, field = "", depth = 0): void {
  if (typeof value === "string") {
    if (!isStorable(value))
      throw new Invalid(`${field || "The text"} holds a character that cannot be stored.`, { rule: "bad_value" satisfies ErrorRule });
  } else if (Array.isArray(value)) {
    if (depth >= MAX_JSON_DEPTH) throw tooDeep();
    value.forEach((v, i) => assertStorable(v, `${field}[${i}]`, depth + 1));
  } else if (value && typeof value === "object") {
    if (depth >= MAX_JSON_DEPTH) throw tooDeep();
    for (const k of Object.keys(value)) {
      if (!isStorable(k)) throw new Invalid("A field name holds a character that cannot be stored.", { rule: "bad_value" satisfies ErrorRule });
      assertStorable((value as Record<string, unknown>)[k], field ? `${field}.${k}` : k, depth + 1);
    }
  }
}

const PROTO_KEYS = ["__proto__", "constructor", "prototype"];

/** These keys are refused as unknown fields at any depth, before any merge. */
export function assertNoProtoKeys(value: unknown, depth = 0): void {
  if (value === null || typeof value !== "object") return;
  if (depth >= MAX_JSON_DEPTH) throw tooDeep();
  if (Array.isArray(value)) {
    for (const v of value) assertNoProtoKeys(v, depth + 1);
    return;
  }
  for (const k of Object.keys(value)) {
    if (PROTO_KEYS.includes(k)) throw new Invalid(`unknown field "${k}".`, { rule: "unknown_field" satisfies ErrorRule });
    assertNoProtoKeys((value as Record<string, unknown>)[k], depth + 1);
  }
}

// ── Messages ─────────────────────────────────────────────────────────────────

function pathText(path: readonly PropertyKey[]): string {
  let s = "";
  for (const p of path) s += typeof p === "number" ? `[${p}]` : s ? `.${String(p)}` : String(p);
  return s;
}

function valueAt(data: unknown, path: readonly PropertyKey[]): unknown {
  let v = data;
  for (const p of path) {
    if (v === null || typeof v !== "object" || !Object.hasOwn(v, p)) return undefined;
    v = (v as Record<PropertyKey, unknown>)[p];
  }
  return v;
}

function show(value: unknown): string {
  const s = JSON.stringify(value) ?? String(value);
  return s.length > 60 ? `${s.slice(0, 57)}…` : s;
}

const EXPECTED: Record<string, string> = {
  string: "text",
  number: "a number",
  int: "a whole number",
  boolean: "true or false",
  array: "a list",
  object: "an object",
  tuple: "a list",
};

/** The fields of the nested objects, for the unknown-field message. */
const NESTED_FIELDS: Record<string, readonly string[]> = {
  before: ["asset", "alt", "label"],
  after: ["asset", "alt", "label"],
  "series[]": ["name", "values", "color"],
  "nodes[]": ["id", "label", "shape", "color", "size"],
  "edges[]": ["from", "to", "label", "line", "arrow", "dash", "color"],
};

/** The compare call also takes a task screenshot on each side (5.8), which a stored compare element does not. */
export const COMPARE_CALL_FIELDS: Record<string, readonly string[]> = {
  before: ["asset", "attachment", "alt", "label"],
  after: ["asset", "attachment", "alt", "label"],
};

type Problem = { message: string; rule: ErrorRule };

/** A message that starts with one of these continues the field's name: `x must be ...`. */
const CONTINUES = /^(must|is|needs|takes|can|cannot|holds)\b/;

/**
 * One zod issue as a sentence that names the field and, for an enum, the value that was sent.
 * `field` names the value itself when the schema is not an object (`x`, `kind`, `if_seq`).
 */
function problemOf(issue: z.core.$ZodIssue, data: unknown, field: string, nested: Record<string, readonly string[]> = {}): Problem {
  const rest = pathText(issue.path);
  const path = field && rest ? `${field}${rest.startsWith("[") ? "" : "."}${rest}` : field || rest;
  const value = valueAt(data, issue.path);
  const named = (message: string) => (!path ? message : CONTINUES.test(message) ? `${path} ${message}` : `${path}: ${message}`);
  switch (issue.code) {
    case "invalid_value":
      return { message: named(`must be one of ${issue.values.join(", ")} (got ${show(value)}).`), rule: "bad_value" };
    case "invalid_type":
      if (value === undefined || value === null) return { message: named("is required"), rule: "bad_value" };
      return { message: named(`must be ${EXPECTED[issue.expected] ?? issue.expected} (got ${show(value)}).`), rule: "bad_value" };
    case "unrecognized_keys": {
      const key = path.replace(/\[\d+\]/g, "[]");
      const fields = nested[key] ?? NESTED_FIELDS[key];
      const where = path ? ` in ${path}` : "";
      return {
        message: `unknown field "${issue.keys[0]}"${where}.${fields ? ` Fields: ${fields.join(", ")}.` : ""}`,
        rule: "unknown_field",
      };
    }
    case "too_big":
      if (issue.origin === "array") return { message: named(`can hold at most ${count(Number(issue.maximum))} items.`), rule: "bad_value" };
      return { message: named(issue.message), rule: issue.origin === "string" ? "text_too_long" : "bad_value" };
    case "too_small":
      if (issue.origin === "array") return { message: named(`needs at least ${count(Number(issue.minimum))}.`), rule: "bad_value" };
      return { message: named(issue.message), rule: "bad_value" };
    default:
      return { message: named(issue.message), rule: "bad_value" };
  }
}

/**
 * Parse with a canvas schema. Throws `Invalid` for the first issue, with its `rule` in `extra`.
 * The message names the field, which the ops code then prefixes with the op. Every string in the
 * input is checked first, so a character the database cannot store is a 400 on every canvas call (3.6).
 */
export function parseCanvas<S extends z.ZodType>(
  schema: S,
  input: unknown,
  field = "",
  nested?: Record<string, readonly string[]>,
): z.output<S> {
  assertStorable(input, field);
  const r = schema.safeParse(input);
  if (r.success) return r.data;
  const { message, rule } = problemOf(r.error.issues[0], input, field, nested);
  throw new Invalid(message, { rule });
}

/** `op 2 (set "co-valid")`, `op 1 (graph "checkout-flow")`, `op 3 (set)`, or `op 1` for an unknown op. */
export function opLabel(position: number, op: unknown): string {
  const o = (op && typeof op === "object" ? op : {}) as Record<string, unknown>;
  const name = OP_NAMES.find((n) => n === o.op);
  if (!name) return `op ${position}`;
  const target = opTarget(o);
  return `op ${position} (${name}${target === undefined ? "" : ` "${target}"`})`;
}

/** The id a `set` or `remove` names, or the frame of a `graph` or `layout`. */
function opTarget(o: Record<string, unknown>): string | undefined {
  const t = o.op === "graph" || o.op === "layout" ? o.frame : o.op === "set" || o.op === "remove" ? o.id : undefined;
  return typeof t === "string" ? t : undefined;
}

/** The same error with the op's position and id in front, and `op` and `id` in its `extra` (5.16). */
export function withOp<E extends AppError>(err: E, position: number, op: unknown): E {
  const target = opTarget((op && typeof op === "object" ? op : {}) as Record<string, unknown>);
  const out = new AppError(err.code, err.status, `${opLabel(position, op)}: ${err.message}`, {
    ...err.extra,
    op: position,
    ...(target === undefined ? {} : { id: target }),
  });
  Object.setPrototypeOf(out, Object.getPrototypeOf(err));
  out.name = err.name;
  if (err.retryAfter !== undefined) Object.assign(out, { retryAfter: err.retryAfter });
  return out as E;
}

/** Runs `fn` for one op of a batch. An error it throws names the op, unless it already names one. */
export function inOp<T>(position: number, op: unknown, fn: () => T): T {
  try {
    return fn();
  } catch (err) {
    if (isAppError(err) && err.extra?.op === undefined) throw withOp(err, position, op);
    throw err;
  }
}

// ── Fields of each kind (3.7) ────────────────────────────────────────────────

const compareSide = z.strictObject({
  asset: assetId,
  alt: requiredText(MAX_ALT),
  label: text(MAX_COMPARE_LABEL).optional(),
});

const chartValue = z
  .number()
  .min(-MAX_CHART_VALUE, "must be between -1e12 and 1e12.")
  .max(MAX_CHART_VALUE, "must be between -1e12 and 1e12.");

const chartFields = z
  .strictObject({
    chart: z.enum(CHART_TYPES),
    title: text(MAX_TITLE).optional(),
    unit: text(MAX_CHART_UNIT).optional(),
    labels: z.array(requiredText(MAX_CHART_LABEL)).min(1).max(MAX_CHART_LABELS),
    series: z
      .array(z.strictObject({ name: requiredText(MAX_CHART_LABEL), values: z.array(chartValue), color: canvasColor.optional() }))
      .min(1)
      .max(MAX_CHART_SERIES),
    stacked: z.boolean().optional(),
  })
  .superRefine((c, ctx) => {
    const issue = (message: string, path: PropertyKey[] = []) => ctx.addIssue({ code: "custom", message, path });
    const n = c.labels.length;
    c.series.forEach((s, i) => {
      if (s.values.length !== n) issue(`must have ${n} number${n === 1 ? "" : "s"}, one per label`, ["series", i, "values"]);
    });
    const points = n * c.series.length;
    if (points > MAX_CHART_POINTS)
      issue(`A chart can hold at most ${MAX_CHART_POINTS} values (labels times series); this one has ${count(points)}.`);
    if (c.chart !== "pie") return;
    if (c.series.length !== 1) return issue("A pie chart takes exactly one series.");
    if (n > MAX_PIE_LABELS) return issue(`A pie chart takes at most ${MAX_PIE_LABELS} labels.`);
    if (c.series[0].values.some((v) => v < 0)) return issue("A pie chart cannot hold a negative value.");
    if (!(c.series[0].values.reduce((a, b) => a + b, 0) > 0)) issue("The values of a pie chart must add up to more than zero.");
  });

/** One strict schema per kind, over the `props` fields only. Optional fields stay out when not sent. */
export const KIND_SCHEMAS = {
  frame: z.strictObject({
    title: requiredText(MAX_TITLE),
    layout: z.enum(FRAME_LAYOUTS).optional(),
    direction: z.enum(FLOW_DIRECTIONS).optional(),
    task: taskField.optional(),
    color: canvasColor.optional(),
  }),
  note: z.strictObject({
    text: text(MAX_NOTE_TEXT).optional(),
    style: z.enum(NOTE_STYLES).optional(),
    color: canvasColor.optional(),
    size: textSize.optional(),
  }),
  shape: z.strictObject({
    shape: z.enum(SHAPES).optional(),
    label: text(MAX_SHAPE_LABEL).optional(),
    color: canvasColor.optional(),
    size: textSize.optional(),
  }),
  connector: z
    .strictObject({
      from: elementId,
      to: elementId,
      label: text(MAX_CONNECTOR_LABEL).optional(),
      line: z.enum(LINE_STYLES).optional(),
      arrow: z.enum(ARROWS).optional(),
      dash: z.boolean().optional(),
      color: canvasColor.optional(),
    })
    .refine((c) => c.from !== c.to, "a connector cannot join an element to itself"),
  image: z.strictObject({
    asset: assetId,
    alt: requiredText(MAX_ALT),
    caption: text(MAX_CAPTION).optional(),
    fit: z.enum(IMAGE_FITS).optional(),
    backing: z.enum(IMAGE_BACKINGS).optional(),
  }),
  compare: z.strictObject({
    title: text(MAX_TITLE).optional(),
    before: compareSide,
    after: compareSide,
    note: text(MAX_COMPARE_NOTE).optional(),
    task: taskField.optional(),
    mode: z.enum(COMPARE_MODES).optional(),
  }),
  chart: chartFields,
} satisfies Record<ElementKind, z.ZodType>;

/** The fields error messages list for a kind: its own, then the column fields. */
export function fieldsOf(kind: ElementKind): string[] {
  return [...KIND_FIELDS[kind], ...COLUMN_FIELDS];
}

function unknownField(key: string, kind: ElementKind): Invalid {
  return new Invalid(`unknown field "${key}" for kind ${kind}. Fields: ${fieldsOf(kind).join(", ")}.`, {
    rule: "unknown_field" satisfies ErrorRule,
  });
}

const BETWEEN_COORDS = `must be between ${COORD_MIN} and ${COORD_MAX}.`;
const round = (n: number) => Math.round(n) + 0;
const coord = z.number().min(COORD_MIN, BETWEEN_COORDS).max(COORD_MAX, BETWEEN_COORDS).transform(round);
const side = z.number().min(0, "must be at least 0.").max(MAX_ELEMENT_SIDE, `must be at most ${MAX_ELEMENT_SIDE}.`).transform(round);

const COLUMN_SCHEMAS = {
  frame: elementId.nullable(),
  x: coord,
  y: coord,
  w: side,
  h: side,
  z: z.number().min(Z_MIN, `must be between ${Z_MIN} and ${Z_MAX}.`).max(Z_MAX, `must be between ${Z_MIN} and ${Z_MAX}.`),
  locked: z.boolean(),
};

export type ElementColumns = { frame: string | null; x: number; y: number; w: number; h: number; z: number; locked: boolean };
const COLUMN_KEYS = Object.keys(COLUMN_SCHEMAS) as (keyof ElementColumns)[];
const OP_KEYS = ["op", "id", "kind"];

/** The fields of one `set` op, split the way the row stores them. */
export type SetFields = {
  /** Column fields the op sent, checked and rounded. */
  columns: Partial<ElementColumns>;
  /** `props` keys the op sent, unchecked: null means "remove this field". On an object without a prototype. */
  props: Record<string, unknown>;
};

/**
 * Splits a `set` op into column fields and `props` fields for an element of `kind`, which is the op's
 * own kind on a create and the stored kind on a patch. Server-stamped keys are dropped. An unknown key
 * is a 400 that names it and lists the fields that exist. The `props` values are checked later, on the
 * merged element, by `parseProps`.
 */
export function splitSetOp(kind: ElementKind, op: Record<string, unknown>): SetFields {
  const columns: Record<string, unknown> = {};
  const props: Record<string, unknown> = Object.create(null);
  const known = KIND_FIELDS[kind] as readonly string[];
  for (const key of Object.keys(op)) {
    if (OP_KEYS.includes(key) || (SERVER_FIELDS as readonly string[]).includes(key)) continue;
    if (key === "type") throw new Invalid(`unknown field "type". Did you mean "kind"?`, { rule: "unknown_field" satisfies ErrorRule });
    if (known.includes(key)) props[key] = op[key];
    else if ((COLUMN_KEYS as string[]).includes(key)) {
      // A connector's geometry and frame are derived, so what the caller sends for them is ignored.
      if (kind === "connector" && key !== "locked") continue;
      columns[key] = parseCanvas(COLUMN_SCHEMAS[key as keyof ElementColumns], op[key], key);
    } else throw unknownField(key, kind);
  }
  if (("x" in columns) !== ("y" in columns)) throw new Invalid("send both x and y, or neither", { rule: "bad_value" satisfies ErrorRule });
  if (kind === "frame" && columns.frame != null)
    throw new Invalid("a frame cannot be inside another frame", { rule: "bad_value" satisfies ErrorRule });
  const min = MIN_SIZE[kind];
  for (const k of ["w", "h"] as const) {
    if (k in columns && (columns[k] as number) < min[k])
      throw new Invalid(`${k} must be at least ${min[k]}.`, { rule: "bad_value" satisfies ErrorRule });
  }
  return { columns: columns as Partial<ElementColumns>, props };
}

/**
 * The stored `props` with a patch laid over them, one level deep: each key sent replaces the stored
 * value of that key whole, and keys not sent stay. `null` removes an optional field, so its default
 * applies again, and is a 400 on a required one. The result has no prototype.
 */
export function mergeProps(
  kind: ElementKind,
  stored: Record<string, unknown> | null,
  patch: Record<string, unknown>,
): Record<string, unknown> {
  const known = KIND_FIELDS[kind] as readonly string[];
  const required = REQUIRED_FIELDS[kind] as readonly string[];
  const out: Record<string, unknown> = Object.create(null);
  for (const key of known) if (stored && Object.hasOwn(stored, key) && stored[key] != null) out[key] = stored[key];
  for (const key of Object.keys(patch)) {
    if (!known.includes(key)) throw unknownField(key, kind);
    const v = patch[key];
    if (v === undefined) continue;
    if (v !== null) out[key] = v;
    else if (required.includes(key)) throw new Invalid(`${key} is required`, { rule: "bad_value" satisfies ErrorRule });
    else delete out[key];
  }
  return out;
}

/** Checks the whole `props` of an element against the strict schema of its kind. */
export function parseProps<K extends ElementKind>(kind: K, props: Record<string, unknown>): PropsByKind[K] {
  assertNoProtoKeys(props);
  return parseCanvas(KIND_SCHEMAS[kind] as z.ZodType, props) as PropsByKind[K];
}

/** The UTF-8 length of `JSON.stringify(props)`: the one way `MAX_PROPS_BYTES` is counted. */
export function propsBytes(props: Record<string, unknown>): number {
  return Buffer.byteLength(JSON.stringify(props), "utf8");
}

export function assertPropsBytes(props: Record<string, unknown>): void {
  const bytes = propsBytes(props);
  if (bytes > MAX_PROPS_BYTES)
    throw new Invalid(`this element holds ${formatBytes(bytes)} of data; the limit is ${formatLimit(MAX_PROPS_BYTES)}.`, {
      rule: "props_limit" satisfies ErrorRule,
    });
}

// ── Ops (5.3) ────────────────────────────────────────────────────────────────

const bad = (message: string, rule: ErrorRule = "bad_value") => new Invalid(message, { rule });

function assertKeys(o: Record<string, unknown>, allowed: readonly string[]) {
  for (const k of Object.keys(o)) {
    if (!allowed.includes(k)) throw bad(`unknown field "${k}". Fields: ${allowed.filter((a) => a !== "op").join(", ")}.`, "unknown_field");
  }
}

function checkId(value: unknown, field = "id"): string {
  const problem = idProblem(value);
  if (!problem) return value as string;
  if (value === RESERVED_ID) throw bad(problem, "id_reserved");
  throw bad(field === "id" ? problem : `${field} ${ID_RULE}`);
}

function parseSetOp(o: Record<string, unknown>): SetOp {
  if (Object.hasOwn(o, "type")) throw bad(`unknown field "type". Did you mean "kind"?`, "unknown_field");
  const out: SetOp = { ...o, op: "set" };
  if (o.id === undefined || o.id === null) delete out.id;
  else out.id = checkId(o.id);
  if (o.kind === undefined || o.kind === null) delete out.kind;
  else out.kind = parseCanvas(z.enum(ELEMENT_KINDS), o.kind, "kind");
  return out;
}

function parseRemoveOp(o: Record<string, unknown>): RemoveOp {
  assertKeys(o, ["op", "id", "ids", "force"]);
  const out: RemoveOp = { op: "remove" };
  if (o.id !== undefined && o.id !== null) {
    if (typeof o.id !== "string" || !o.id) throw bad(`id must be text (got ${show(o.id)}).`);
    out.id = o.id;
  }
  if (o.ids !== undefined && o.ids !== null) {
    if (!Array.isArray(o.ids) || o.ids.some((i) => typeof i !== "string" || !i)) throw bad("ids must be a list of ids.");
    if (o.ids.length > MAX_ELEMENTS_PER_CANVAS) throw bad(`ids can hold at most ${count(MAX_ELEMENTS_PER_CANVAS)} items.`);
    out.ids = [...new Set(o.ids as string[])];
  }
  if (out.id === undefined && !out.ids?.length) throw bad("send id or ids.", "id_required");
  if (o.force !== undefined && o.force !== null) out.force = parseCanvas(z.boolean(), o.force, "force");
  return out;
}

const graphNode = z.strictObject({
  id: elementId,
  label: text(MAX_SHAPE_LABEL),
  shape: z.enum(SHAPES).optional(),
  color: canvasColor.optional(),
  size: textSize.optional(),
});
const graphEdge = z.strictObject({
  from: elementId,
  to: elementId,
  label: text(MAX_CONNECTOR_LABEL).optional(),
  line: z.enum(LINE_STYLES).optional(),
  arrow: z.enum(ARROWS).optional(),
  dash: z.boolean().optional(),
  color: canvasColor.optional(),
});
const graphFields = z.strictObject({
  op: z.literal("graph"),
  frame: elementId,
  title: requiredText(MAX_TITLE).optional(),
  direction: z.enum(FLOW_DIRECTIONS).optional(),
  task: taskField.nullable().optional(),
  relayout: z.boolean().optional(),
  nodes: z.array(graphNode),
  edges: z.array(graphEdge).optional(),
});

function parseGraphOp(o: Record<string, unknown>): GraphOp {
  if (Array.isArray(o.nodes) && o.nodes.length > MAX_GRAPH_NODES) throw bad(`at most ${MAX_GRAPH_NODES} nodes.`, "layout_limit");
  if (Array.isArray(o.edges) && o.edges.length > MAX_GRAPH_EDGES) throw bad(`at most ${MAX_GRAPH_EDGES} edges.`, "layout_limit");
  const edges = Array.isArray(o.edges)
    ? o.edges.map((e, i) => {
        if (!Array.isArray(e)) return e;
        if (e.length < 2 || e.length > 3) throw bad(`edges[${i}] must be [from, to] or [from, to, label].`);
        return e.length === 3 ? { from: e[0], to: e[1], label: e[2] } : { from: e[0], to: e[1] };
      })
    : o.edges;
  const g = parseCanvas(graphFields, { ...o, edges });
  const ids = new Set<string>();
  for (const n of g.nodes) {
    if (ids.has(n.id)) throw bad(`node "${n.id}" is listed twice.`);
    ids.add(n.id);
  }
  (g.edges ?? []).forEach((e, i) => {
    for (const end of [e.from, e.to]) {
      if (!ids.has(end)) throw bad(`edge ${i + 1}: "${end}" is not a node of this graph.`, "connector_end");
    }
    if (e.from === e.to) throw bad(`edge ${i + 1}: a connector cannot join an element to itself`, "connector_end");
  });
  return { ...g, edges: g.edges ?? [] };
}

function parseLayoutOp(o: Record<string, unknown>): LayoutOp {
  assertKeys(o, ["op", "frame"]);
  return o.frame === undefined || o.frame === null ? { op: "layout" } : { op: "layout", frame: checkId(o.frame, "frame") };
}

/** One op, checked as far as it can be without the canvas. `position` is 1-based. */
export function parseOp(op: unknown, position: number): CanvasOp {
  return inOp(position, op, () => {
    if (!op || typeof op !== "object" || Array.isArray(op)) throw bad(`an op must be an object such as {"op":"set", ...}.`);
    const o = op as Record<string, unknown>;
    assertNoProtoKeys(o);
    switch (o.op) {
      case "set":
        return parseSetOp(o);
      case "remove":
        return parseRemoveOp(o);
      case "graph":
        return parseGraphOp(o);
      case "layout":
        return parseLayoutOp(o);
      default:
        throw bad(
          o.op === undefined ? `missing "op". Use ${OP_LIST}.` : `unknown op ${show(o.op)}. Use ${OP_LIST}.`,
          "unknown_op",
        );
    }
  });
}

const OP_LIST = "set, remove, graph or layout";

/**
 * The body of an ops call: `{ops, ifSeq?, summary?}`. `maxOps` is 200, or 50 through a share link.
 * `strict` refuses every key but `ops`, as a share link must.
 */
export function parseOpsInput(input: unknown, opts: { maxOps?: number; strict?: boolean } = {}): OpsInput {
  if (!input || typeof input !== "object" || Array.isArray(input)) throw bad("Body must be a JSON object");
  const body = input as Record<string, unknown>;
  assertStorable(body);
  if (opts.strict) {
    for (const k of Object.keys(body)) if (k !== "ops") throw bad(`unknown field "${k}". Send only ops.`, "unknown_field");
  }
  const max = opts.maxOps ?? MAX_OPS_PER_BATCH;
  if (!Array.isArray(body.ops)) throw bad("ops must be a list of ops.");
  if (!body.ops.length) throw bad("ops needs at least one op.");
  if (body.ops.length > max) throw bad(`A batch can hold at most ${max} ops; this one has ${count(body.ops.length)}.`);
  const out: OpsInput = { ops: body.ops.map((op, i) => parseOp(op, i + 1)) };
  if (body.ifSeq !== undefined && body.ifSeq !== null) out.ifSeq = parseCanvas(seqNumber, body.ifSeq, "if_seq");
  if (body.summary !== undefined && body.summary !== null) {
    if (typeof body.summary !== "string") throw bad("summary must be text.");
    const summary = body.summary.trim().slice(0, MAX_SUMMARY);
    if (summary) out.summary = summary;
  }
  return out;
}

/** The ops body through a share link: only `ops`, and at most 50 of them. */
export const parseGuestOpsInput = (input: unknown) => parseOpsInput(input, { maxOps: GUEST_MAX_OPS_PER_BATCH, strict: true });

/** 400 when a request body is over its limit. `bytes` comes from `Content-Length` before the body is read. */
export function assertOpsBodyBytes(bytes: number, opts: { guest?: boolean } = {}): void {
  const limit = opts.guest ? GUEST_MAX_OPS_BODY_BYTES : MAX_OPS_BODY_BYTES;
  if (bytes <= limit) return;
  throw new Invalid(
    `The request body is ${formatBytes(bytes)}; the limit is ${formatLimit(limit)}.${opts.guest ? "" : " Send fewer ops per call."}`,
    { rule: "body_too_large" satisfies ErrorRule },
  );
}

/** 400 when the body of an image upload is larger than any accepted image can be, base64 included. */
export function assertImageBodyBytes(bytes: number): void {
  if (bytes <= MAX_UPLOAD_BODY_BYTES) return;
  throw new Invalid(
    `The upload is ${formatBytes(bytes)}; the limit is 4.5 MB for the whole request. An image can be at most ${formatLimit(MAX_ATTACHMENT_BYTES)}.`,
    { rule: "body_too_large" satisfies ErrorRule },
  );
}

// ── Canvases (5.2) ───────────────────────────────────────────────────────────

const spaceIdField = z
  .string()
  .trim()
  .regex(/^sp_[a-z2-7]{10}$/, "must be a Space id (sp_…)");
const title = z.string().trim().min(1, "required").max(MAX_TITLE);
const description = z.string().trim().max(MAX_DESCRIPTION);
/** A folder name as it is stored. "" and null both mean no folder. */
const folder = z
  .string()
  .nullable()
  .transform((v) => normalizeFolder(v))
  .superRefine((v, ctx) => {
    const problem = folderProblem(v);
    if (problem) ctx.addIssue({ code: "custom", message: problem });
  });

export const createCanvasInput = z.object({
  title,
  description: description.optional(),
  folder: folder.optional(),
  spaceId: spaceIdField.optional(),
});
export const updateCanvasInput = z.object({ title: title.optional(), description: description.optional(), folder: folder.optional() });
export const listCanvasesInput = z
  .object({
    spaces: stringOrList.optional(),
    q: z.string().trim().max(500).optional(),
    /** Only canvases that hold a live frame or compare with this task. */
    task: taskField.optional(),
    /** Only this folder, case ignored. `none` means the canvases in no folder. */
    folder: z.string().transform((v) => normalizeFolder(v)).pipe(z.string().min(1, "required").max(MAX_FOLDER)).optional(),
    includeArchived: bool.optional(),
    archivedOnly: bool.optional(),
  })
  .default({});
export type ListCanvasesInput = z.input<typeof listCanvasesInput>;
export const listFoldersInput = z.object({ spaces: stringOrList.optional() }).default({});
/** `to: ""` takes every canvas out of the folder. */
export const renameFolderInput = z.object({
  from: folder.pipe(z.string().min(1, "required")),
  to: folder,
  spaceId: spaceIdField.optional(),
});
export const getCanvasInput = z.object({ include: z.enum(["elements"]).optional() }).default({});

// A canvas holds at most this many, so a longer list cannot name things that exist.
const frameKeys = stringOrList.pipe(z.array(z.string()).max(MAX_FRAMES_PER_CANVAS + 1));
const idList = stringOrList.pipe(z.array(z.string()).max(MAX_ELEMENTS_PER_CANVAS));

/** `frame` takes frame keys, or `none` for loose elements. */
export const listElementsInput = z
  .object({
    frame: frameKeys.optional(),
    ids: idList.optional(),
    kind: z.enum(ELEMENT_KINDS).optional(),
  })
  .default({});
export type ListElementsInput = z.input<typeof listElementsInput>;
export const outlineInput = z.object({ frame: frameKeys.optional() }).default({});

// ── Frames and compare (5.7, 5.8) ────────────────────────────────────────────

export const replaceFrameInput = z
  .object({
    title: requiredText(MAX_TITLE).optional(),
    layout: z.enum(FRAME_LAYOUTS).optional(),
    direction: z.enum(FLOW_DIRECTIONS).optional(),
    task: taskField.nullable().optional(),
    color: canvasColor.nullable().optional(),
    /** Each one is a `set` without its `op`, and must carry an id. */
    elements: z.array(z.record(z.string(), z.unknown())).max(MAX_ELEMENTS_PER_CANVAS),
    ifSeq: seqNumber.optional(),
    force: z.boolean().optional(),
    summary: z.string().optional(),
  })
  .superRefine((f, ctx) => {
    const i = f.elements.findIndex((e) => e.id === undefined || e.id === null || e.id === "");
    if (i >= 0) ctx.addIssue({ code: "custom", message: `element ${i + 1} needs an id, so the replace can be repeated` });
  });
export type ReplaceFrameInput = z.input<typeof replaceFrameInput>;

/** `T-12/45`: attachment 45 on task T-12. */
export const attachmentRef = z
  .string()
  .trim()
  .regex(/^T-\d+(\.\d+)*\/\d+$/i, "must look like T-12/45")
  .transform((s) => {
    const [task, id] = s.split("/");
    return { task: task.toUpperCase(), id: Number(id) };
  });
export type AttachmentRef = z.output<typeof attachmentRef>;

const compareSideInput = z
  .strictObject({
    asset: assetId.optional(),
    attachment: attachmentRef.optional(),
    alt: requiredText(MAX_ALT),
    label: text(MAX_COMPARE_LABEL).optional(),
  })
  .superRefine((s, ctx) => {
    if ((s.asset === undefined) === (s.attachment === undefined))
      ctx.addIssue({ code: "custom", message: s.asset === undefined ? "needs asset or attachment" : "takes asset or attachment, not both" });
  });

export const compareInput = z
  .object({
    task: taskField.optional(),
    frame: elementId.optional(),
    id: elementId.optional(),
    title: text(MAX_TITLE).optional(),
    before: compareSideInput,
    after: compareSideInput,
    note: text(MAX_COMPARE_NOTE).optional(),
    mode: z.enum(COMPARE_MODES).optional(),
    ifSeq: seqNumber.optional(),
  })
  .refine((c) => c.task !== undefined || c.frame !== undefined, "Send task or frame, so the comparison has a frame to live in");
export type CompareInput = z.input<typeof compareInput>;

// ── Assets, versions and share links (5.12 to 5.14) ──────────────────────────

export const assetFilename = z.string().trim().max(200);
/** An asset or version id from a URL. */
export const numericId = z.coerce.number().int().min(1);
export const saveVersionInput = z.object({ label: requiredText(MAX_VERSION_LABEL) });

export const shareId = z.string().regex(/^[a-z2-7]{32}$/, "is not a share id");

export const EXPIRES_IN_MESSAGE = `expires_in must be between ${SHARE_MIN_EXPIRY_SECONDS} and ${SHARE_MAX_EXPIRY_SECONDS} seconds. Leave it out for a permanent link.`;
const EXPIRES_AT_MESSAGE = "expires_at must be an ISO time with a zone, for example 2026-12-31T10:00:00Z.";
const NOT_BOTH = "Send expires_in or expires_at, not both.";

// The two expiry fields are checked on the object, so their messages can name them in snake_case.
const expiryFields = { expiresIn: z.unknown().optional(), expiresAt: z.unknown().optional() };
type Expiry = { expiresIn?: number; expiresAt?: Date | null };

/** Seconds from now, or an ISO time: at most one of them. The service checks the time against its own `now`. */
function parseExpiry(s: { expiresIn?: unknown; expiresAt?: unknown }, ctx: z.RefinementCtx, allowNull: boolean): Expiry {
  const out: Expiry = {};
  const fail = (message: string) => ctx.addIssue({ code: "custom", message });
  const hasIn = s.expiresIn !== undefined && s.expiresIn !== null;
  const hasAt = s.expiresAt !== undefined && (allowNull || s.expiresAt !== null);
  if (hasIn && hasAt) fail(NOT_BOTH);
  if (hasIn) {
    const n = s.expiresIn;
    if (typeof n === "number" && Number.isInteger(n) && n >= SHARE_MIN_EXPIRY_SECONDS && n <= SHARE_MAX_EXPIRY_SECONDS) out.expiresIn = n;
    else fail(EXPIRES_IN_MESSAGE);
  }
  if (hasAt) {
    const v = s.expiresAt;
    if (v === null) out.expiresAt = null;
    else if (v instanceof Date && !Number.isNaN(v.getTime())) out.expiresAt = v;
    else if (typeof v === "string" && z.iso.datetime({ offset: true }).safeParse(v).success) out.expiresAt = new Date(v);
    else fail(EXPIRES_AT_MESSAGE);
  }
  return out;
}

/** Neither expiry field means a permanent link. */
export const createShareInput = z
  .object({
    mode: z.enum(SHARE_MODES).optional(),
    label: text(MAX_SHARE_LABEL).optional(),
    ...expiryFields,
    freeze: z.boolean().optional(),
    versionId: z.number().int().min(1).optional(),
    directRequests: z.boolean().optional(),
  })
  .transform((s, ctx) => {
    if (s.freeze && s.versionId !== undefined) ctx.addIssue({ code: "custom", message: "Send freeze or version_id, not both." });
    if ((s.freeze || s.versionId !== undefined) && s.mode !== undefined && s.mode !== "view")
      ctx.addIssue({ code: "custom", message: "a frozen link can only be view" });
    if (s.directRequests && (s.mode ?? "view") === "view")
      ctx.addIssue({ code: "custom", message: "direct_requests needs an ask or edit link." });
    const { mode, label, freeze, versionId, directRequests } = s;
    return { mode, label, freeze, versionId, directRequests, ...(parseExpiry(s, ctx, false) as { expiresIn?: number; expiresAt?: Date }) };
  });
export type CreateShareInput = {
  mode?: "view" | "ask" | "edit";
  label?: string;
  expiresIn?: number;
  expiresAt?: Date | string;
  freeze?: boolean;
  versionId?: number;
  directRequests?: boolean;
};

/**
 * `expiresAt: null` makes the link permanent. `mode` and `frozen` cannot change: they are read so the
 * service can refuse a value that differs from the stored one, where dropping it would look like a success.
 */
export const updateShareInput = z
  .object({
    label: text(MAX_SHARE_LABEL).optional(),
    ...expiryFields,
    mode: z.unknown().optional(),
    frozen: z.unknown().optional(),
    directRequests: z.boolean().optional(),
  })
  .transform((s, ctx) => {
    return { label: s.label, mode: s.mode, frozen: s.frozen, directRequests: s.directRequests, ...parseExpiry(s, ctx, true) };
  });
export type UpdateShareInput = {
  label?: string;
  expiresIn?: number;
  expiresAt?: Date | string | null;
  mode?: unknown;
  frozen?: unknown;
  directRequests?: boolean;
};

export const revokeShareInput = z.object({ removeImages: bool.optional(), purgeRequests: bool.optional() }).default({});

const formNumber = z.union([z.number(), z.string().trim().regex(/^-?\d+(\.\d+)?$/)]).transform(Number);

/** The fields beside the file of an upload through an edit link. Form values arrive as text. */
export const guestUploadInput = z
  .object({
    filename: assetFilename.optional(),
    alt: requiredText(MAX_ALT),
    id: elementId.optional(),
    frame: elementId.nullable().optional(),
    x: formNumber.pipe(coord).optional(),
    y: formNumber.pipe(coord).optional(),
  })
  .refine((u) => (u.x === undefined) === (u.y === undefined), "send both x and y, or neither");
export type GuestUploadInput = z.input<typeof guestUploadInput>;

// ── Requests (section 15) ────────────────────────────────────────────────────

export const requestRef = z
  .string()
  .trim()
  .toUpperCase()
  .regex(REQUEST_REF_PATTERN, "must look like RQ-7");

const idempotencyKey = z.string().regex(IDEMPOTENCY_KEY_PATTERN, "must be 8 to 64 letters, digits, dashes or underscores.");
const elementIds = z
  .array(elementId)
  .max(MAX_REQUEST_REFS, `can name at most ${MAX_REQUEST_REFS} elements.`)
  .transform((ids) => [...new Set(ids)]);
const taskRefs = z
  .array(taskField)
  .max(MAX_REQUEST_REFS, `can name at most ${MAX_REQUEST_REFS} tasks.`)
  .transform((refs) => [...new Set(refs)]);

/** Text a person wrote on a request, cleaned of control characters before it is measured and stored. */
const requestNote = (max: number) => z.string().transform(cleanRequestText).pipe(text(max));
const requestBody = (max: number) => z.string().transform(cleanRequestText).pipe(requiredText(max));

/** `elements` empty or left out asks about the whole canvas. */
export const createRequestInput = z.object({
  body: requestBody(MAX_REQUEST_BODY),
  elements: z
    .array(elementId)
    .max(MAX_REQUEST_ELEMENTS, `can name at most ${MAX_REQUEST_ELEMENTS} elements.`)
    .transform((ids) => [...new Set(ids)])
    .default([]),
  idempotencyKey,
});
export type CreateRequestInput = { body: string; elements?: string[]; idempotencyKey: string };

export const editRequestInput = z.object({ body: requestBody(MAX_REQUEST_BODY) });
/**
 * `seen` is the `updatedAt` of the request as the owner's page showed it. The approval is refused
 * when the request changed after that, so the owner never sends a text they did not read.
 */
export const approveRequestInput = z.object({
  body: requestBody(MAX_REQUEST_BODY).optional(),
  seen: z
    .union([z.date(), z.string().refine((v) => z.iso.datetime({ offset: true }).safeParse(v).success, "must be the request's updatedAt, an ISO time.")], {
      error: "is required: send the request's updatedAt as you read it.",
    })
    .transform((v) => (v instanceof Date ? v : new Date(v))),
});
export const closeRequestInput = z.object({ reason: requestNote(MAX_REQUEST_RESOLUTION).optional() }).default({});

export const replyRequestInput = z.object({
  body: requestBody(MAX_REQUEST_REPLY),
  tasks: taskRefs.optional(),
  elements: elementIds.optional(),
});
export type ReplyRequestInput = { body: string; tasks?: string[]; elements?: string[] };

/** What a chat sets: `working`, `done` with a `summary`, `declined` with a `reason`, or `released`. */
export const agentStatusInput = z
  .object({
    status: z.enum(AGENT_REQUEST_STATUSES),
    summary: requestNote(MAX_REQUEST_RESOLUTION).optional(),
    reason: requestNote(MAX_REQUEST_RESOLUTION).optional(),
    tasks: taskRefs.optional(),
    elements: elementIds.optional(),
  })
  .superRefine((s, ctx) => {
    if (s.status === "done" && !s.summary) ctx.addIssue({ code: "custom", message: "done needs a summary of what changed.", path: ["summary"] });
    if (s.status === "declined" && !s.reason) ctx.addIssue({ code: "custom", message: "declined needs a reason.", path: ["reason"] });
  });
export type AgentStatusInput = { status: AgentRequestStatus; summary?: string; reason?: string; tasks?: string[]; elements?: string[] };

export const REQUEST_LIST_STATUSES = ["waiting", "open", "all", ...REQUEST_STATUSES] as const;
const sinceTime = z
  .union([z.date(), z.string().refine((v) => z.iso.datetime({ offset: true }).safeParse(v).success, "must be an ISO time with a zone.")])
  .transform((v) => (v instanceof Date ? v : new Date(v)));

/** `status` defaults to `waiting`: the requests a chat can take now. */
export const listRequestsInput = z
  .object({
    status: stringOrList.pipe(z.array(z.enum(REQUEST_LIST_STATUSES))).optional(),
    canvas: canvasRef.optional(),
    since: sinceTime.optional(),
    spaces: stringOrList.optional(),
    limit: z.union([z.number(), z.string().regex(/^\d{1,4}$/)]).transform(Number).pipe(z.number().int().min(1).max(200)).optional(),
  })
  .default({});
export type ListRequestsInput = z.input<typeof listRequestsInput>;

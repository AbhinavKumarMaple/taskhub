/**
 * Canvas shapes shared by the server, the API and the browser (docs/canvas/SPEC.md sections 2, 3 and 5).
 * Imports are relative, and nothing here imports from src/server, because drizzle-kit and the browser
 * bundle both load this file.
 */
import type { SpaceColor, SpaceRef } from "../types";
import type { RequestPulse } from "./requests";

export const ELEMENT_KINDS = ["frame", "note", "shape", "connector", "image", "compare", "chart"] as const;
export type ElementKind = (typeof ELEMENT_KINDS)[number];

export const FRAME_LAYOUTS = ["column", "row", "grid", "flow", "free"] as const;
export type FrameLayout = (typeof FRAME_LAYOUTS)[number];
export const FLOW_DIRECTIONS = ["LR", "TB"] as const;
export type FlowDirection = (typeof FLOW_DIRECTIONS)[number];
export const NOTE_STYLES = ["plain", "sticky", "heading"] as const;
export type NoteStyle = (typeof NOTE_STYLES)[number];
export const TEXT_SIZES = ["s", "m", "l"] as const;
export type TextSize = (typeof TEXT_SIZES)[number];
export const SHAPES = ["rect", "pill", "ellipse", "diamond", "cylinder"] as const;
export type ShapeName = (typeof SHAPES)[number];
export const LINE_STYLES = ["straight", "elbow", "curve"] as const;
export type LineStyle = (typeof LINE_STYLES)[number];
export const ARROWS = ["end", "start", "both", "none"] as const;
export type ArrowStyle = (typeof ARROWS)[number];
export const IMAGE_FITS = ["contain", "cover"] as const;
export type ImageFit = (typeof IMAGE_FITS)[number];
export const IMAGE_BACKINGS = ["white", "dark", "none"] as const;
export type ImageBacking = (typeof IMAGE_BACKINGS)[number];
export const COMPARE_MODES = ["side", "slider"] as const;
export type CompareMode = (typeof COMPARE_MODES)[number];
export const CHART_TYPES = ["bar", "line", "pie"] as const;
export type ChartType = (typeof CHART_TYPES)[number];

export const VERSION_REASONS = [
  "manual",
  "frame_replace",
  "graph_replace",
  "compare_replace",
  "layout",
  "bulk_remove",
  "restore",
  "guest_edit",
  "share_freeze",
] as const;
export type VersionReason = (typeof VERSION_REASONS)[number];

/** `ask`: view, plus sending requests to the chat (section 15). `edit` includes `ask`. */
export const SHARE_MODES = ["view", "ask", "edit"] as const;
export type ShareMode = (typeof SHARE_MODES)[number];

export const OP_NAMES = ["set", "remove", "graph", "layout"] as const;
export type OpName = (typeof OP_NAMES)[number];

export type CanvasColor = SpaceColor;

/** The actor of a write with its role. The ops code decides everything from this, never from an Access. */
export type Writer = { actor: string; role: "owner" | "chat" | "guest" };

/** `owner` or a name starting with `guest:`. Every other actor is a chat. */
export function isPersonActor(actor: string): boolean {
  return actor === "owner" || actor.startsWith("guest:");
}

// ── Fields of each kind (3.7) ────────────────────────────────────────────────
// A stored element holds only the fields that were sent. A missing optional field means its default,
// which `withDefaults` fills in for code that draws or prints the element.

export type FrameProps = {
  title: string;
  layout?: FrameLayout;
  direction?: FlowDirection;
  /** A task ref in upper case. */
  task?: string | null;
  color?: CanvasColor | null;
};
export type NoteProps = { text?: string; style?: NoteStyle; color?: CanvasColor | null; size?: TextSize };
export type ShapeProps = { shape?: ShapeName; label?: string; color?: CanvasColor; size?: TextSize };
export type ConnectorProps = {
  from: string;
  to: string;
  label?: string;
  line?: LineStyle;
  arrow?: ArrowStyle;
  dash?: boolean;
  color?: CanvasColor;
};
export type ImageProps = { asset: number; alt: string; caption?: string; fit?: ImageFit; backing?: ImageBacking };
export type CompareSide = { asset: number; alt: string; label?: string };
export type CompareProps = {
  title?: string;
  before: CompareSide;
  after: CompareSide;
  note?: string;
  task?: string | null;
  mode?: CompareMode;
};
export type ChartSeries = { name: string; values: number[]; color?: CanvasColor };
export type ChartProps = {
  chart: ChartType;
  title?: string;
  unit?: string;
  labels: string[];
  series: ChartSeries[];
  stacked?: boolean;
};

export type PropsByKind = {
  frame: FrameProps;
  note: NoteProps;
  shape: ShapeProps;
  connector: ConnectorProps;
  image: ImageProps;
  compare: CompareProps;
  chart: ChartProps;
};

/** The `props` column: the fields of one kind, or only the asset references on a tombstone. */
export type ElementProps = Record<string, unknown>;

/** Column fields, in the order error messages list them. */
export const COLUMN_FIELDS = ["frame", "x", "y", "w", "h", "z"] as const;

/** The `props` keys of each kind, in the order error messages list them. */
export const KIND_FIELDS = {
  frame: ["title", "layout", "direction", "task", "color"],
  note: ["text", "style", "color", "size"],
  shape: ["shape", "label", "color", "size"],
  connector: ["from", "to", "label", "line", "arrow", "dash", "color"],
  image: ["asset", "alt", "caption", "fit", "backing"],
  compare: ["title", "before", "after", "note", "task", "mode"],
  chart: ["chart", "title", "unit", "labels", "series", "stacked"],
} as const satisfies { [K in ElementKind]: readonly (keyof PropsByKind[K])[] };

/** The fields of a kind that a write must leave set. `null` on any other field removes it. */
export const REQUIRED_FIELDS = {
  frame: ["title"],
  note: [],
  shape: [],
  connector: ["from", "to"],
  image: ["asset", "alt"],
  compare: ["before", "after"],
  chart: ["chart", "labels", "series"],
} as const satisfies { [K in ElementKind]: readonly (keyof PropsByKind[K])[] };

/** Stamped by the server and ignored on input, in either spelling. */
export const SERVER_FIELDS = [
  "seq",
  "createdBy",
  "created_by",
  "createdAt",
  "created_at",
  "updatedBy",
  "updated_by",
  "updatedAt",
  "updated_at",
  "deletedAt",
  "deleted_at",
] as const;

// ── Wire format (3.6) ────────────────────────────────────────────────────────

/**
 * The part of an element every kind has. Timestamps are ISO strings in the wire format, so an element
 * reads the same from the API, from a stored version and from a page's props.
 */
export type ElementBase = {
  id: string;
  /** The id of the frame this element is in, or null. Always null on a frame. */
  frame: string | null;
  x: number;
  y: number;
  w: number;
  h: number;
  z: number;
  locked: boolean;
  seq: number;
  createdBy: string;
  createdAt: string;
  updatedBy: string;
  updatedAt: string;
};

export type FrameElement = ElementBase & { kind: "frame" } & FrameProps;
export type NoteElement = ElementBase & { kind: "note" } & NoteProps;
export type ShapeElement = ElementBase & { kind: "shape" } & ShapeProps;
export type ConnectorElement = ElementBase & { kind: "connector" } & ConnectorProps;
export type ImageElement = ElementBase & { kind: "image" } & ImageProps;
export type CompareElement = ElementBase & { kind: "compare" } & CompareProps;
export type ChartElement = ElementBase & { kind: "chart" } & ChartProps;

export type CanvasElement =
  | FrameElement
  | NoteElement
  | ShapeElement
  | ConnectorElement
  | ImageElement
  | CompareElement
  | ChartElement;

export type ElementOf<K extends ElementKind> = Extract<CanvasElement, { kind: K }>;

/** What is left of a removed element in the change feed. `by` is the actor that removed it. */
export type RemovedElement = { id: string; seq: number; by: string };

export const PROP_DEFAULTS = {
  frame: { layout: "column", direction: "LR", task: null, color: null },
  note: { text: "", style: "plain", color: null, size: "m" },
  shape: { shape: "rect", label: "", color: "gray", size: "m" },
  connector: { label: "", line: "elbow", arrow: "end", dash: false, color: "gray" },
  image: { caption: "", fit: "contain", backing: "white" },
  compare: { title: "", note: "", task: null, mode: "side" },
  chart: { title: "", unit: "", stacked: false },
} as const satisfies { [K in ElementKind]: Partial<PropsByKind[K]> };

export const COMPARE_LABEL_DEFAULTS = { before: "Before", after: "After" } as const;

type Defaulted<K extends ElementKind> = keyof (typeof PROP_DEFAULTS)[K] & keyof ElementOf<K>;

/** An element with every optional field present. */
export type FullElementOf<K extends ElementKind> = K extends "compare"
  ? Omit<ElementOf<K>, Defaulted<K> | "before" | "after"> &
      Required<Pick<ElementOf<K>, Defaulted<K>>> & { before: Required<CompareSide>; after: Required<CompareSide> }
  : Omit<ElementOf<K>, Defaulted<K>> & Required<Pick<ElementOf<K>, Defaulted<K>>>;
export type FullElement = { [K in ElementKind]: FullElementOf<K> }[ElementKind];

/** The element with the defaults of 3.7 filled in. Stored values win, and a stored null counts as missing. */
export function withDefaults<E extends CanvasElement>(el: E): FullElementOf<E["kind"]> {
  const out: Record<string, unknown> = { ...PROP_DEFAULTS[el.kind] };
  for (const [k, v] of Object.entries(el)) if (v !== undefined && (v !== null || k === "frame")) out[k] = v;
  if (el.kind === "compare") {
    out.before = { label: COMPARE_LABEL_DEFAULTS.before, ...el.before };
    out.after = { label: COMPARE_LABEL_DEFAULTS.after, ...el.after };
  }
  return out as FullElementOf<E["kind"]>;
}

/** The format number written into a version's data. Raise it with any change to element fields. */
export const ELEMENT_FORMAT = 1;

/** What `canvas_versions.data` holds. Asset ids only, never bytes. */
export type VersionData = { format: number; title: string; description: string; elements: CanvasElement[] };

/**
 * Brings an element stored with an older `format` to the current fields. The version preview, frozen
 * links and restore all read elements through this, so a later rename of a field adds a case here.
 */
export function upgradeElement(format: number, element: unknown): CanvasElement {
  if (!Number.isInteger(format) || format < 1 || format > ELEMENT_FORMAT)
    throw new Error(`Unknown canvas element format ${format}`);
  return element as CanvasElement;
}

// ── Ops (5.3) ────────────────────────────────────────────────────────────────

/** `set`: patch a live id, or create when `kind` is sent. Every other key is a field of the element. */
export type SetOp = { op: "set"; id?: string; kind?: ElementKind } & Record<string, unknown>;
export type RemoveOp = { op: "remove"; id?: string; ids?: string[]; force?: boolean };
export type GraphNode = { id: string; label: string; shape?: ShapeName; color?: CanvasColor; size?: TextSize };
export type GraphEdge = { from: string; to: string } & Omit<ConnectorProps, "from" | "to">;
export type GraphOp = {
  op: "graph";
  frame: string;
  title?: string;
  direction?: FlowDirection;
  task?: string | null;
  relayout?: boolean;
  nodes: GraphNode[];
  /** `[from, to]` and `[from, to, label]` on input become objects. */
  edges: GraphEdge[];
};
export type LayoutOp = { op: "layout"; frame?: string };
export type CanvasOp = SetOp | RemoveOp | GraphOp | LayoutOp;

export type OpsInput = { ops: CanvasOp[]; ifSeq?: number; summary?: string };

export const WARNING_CODES = [
  "overlap",
  "frame_overlap",
  "text_may_clip",
  "clamped",
  "not_in_layout",
  "size_mismatch",
  "weak_alt",
  "duplicate_connector",
  "already_removed",
  "kept_person_elements",
  "person_connector_removed",
  "overwrote_person_edit",
  "replaced_images",
  "near_limit",
  "more",
] as const;
export type WarningCode = (typeof WARNING_CODES)[number];
export type CanvasWarning = { code: WarningCode; id?: string; message: string };

/** Stable codes for the rule an error broke (5.16). The editor maps them to its own sentences. */
export const ERROR_RULES = [
  "stale",
  "locked",
  "locked_cascade",
  "person_elements",
  "element_missing",
  "kind_change",
  "unknown_field",
  "unknown_op",
  "id_required",
  "id_case",
  "id_reserved",
  "id_other_frame",
  "guest_id",
  "bad_value",
  "text_too_long",
  "element_limit",
  "frame_limit",
  "props_limit",
  "canvas_bytes_limit",
  "frame_missing",
  "frame_too_large",
  "connector_end",
  "asset_missing",
  "task_missing",
  "layout_limit",
  "compare_exists",
  "archived",
  "not_allowed",
  "body_too_large",
] as const;
export type ErrorRule = (typeof ERROR_RULES)[number];

/** The fields a canvas error adds to `error` through `AppError.extra`. */
export type CanvasErrorExtra = { rule?: ErrorRule; op?: number; id?: string; seq?: number; outline?: string };

export type OpsResponse = {
  seq: number;
  created: string[];
  updated: string[];
  removed: string[];
  /** The frames the ops addressed. */
  frames: string[];
  warnings: CanvasWarning[];
  /** Set when the write took an automatic version first. */
  version: { id: number; reason: VersionReason } | null;
  /** Left out with `outline: false`. */
  outline?: string;
  /** The current form of every created and updated element. Only with `elements: true`. */
  elements?: CanvasElement[];
};

export type CompareResponse = OpsResponse & { frame: string; id: string; assets: { before: number; after: number } };

// ── Canvases (6.1) ───────────────────────────────────────────────────────────

export type CanvasSummary = {
  id: number;
  ref: string;
  space: SpaceRef;
  title: string;
  description: string;
  /** The folder inside the Space, or "" for none. */
  folder: string;
  seq: number;
  /** The highest seq of a live element, 0 for an empty canvas. Unlike `seq` it does not move for a new title, an archive or a removal. */
  elementSeq: number;
  frameCount: number;
  elementCount: number;
  activeLinks: number;
  /** Bytes of the images the canvas's live elements use, each image once. An image used on two canvases counts on both. */
  imageBytes: number;
  /** How many different images those are. */
  imageCount: number;
  /** Guest requests that wait for the owner's approval. Always 0 for a chat, which never learns of them. */
  pendingRequests: number;
  createdBy: string;
  updatedBy: string;
  createdAt: Date;
  updatedAt: Date;
  archivedAt: Date | null;
  /** Only with a `task` filter: the keys of the frames that hold that task. */
  frames?: string[];
};

/** One folder of a Space, with the number of its canvases that are not archived. */
export type CanvasFolder = { space: SpaceRef; name: string; canvases: number };

export type FolderRename = { space: SpaceRef; from: string; to: string; canvases: number };

export type FrameIndexEntry = {
  id: string;
  title: string;
  layout: FrameLayout;
  task: string | null;
  x: number;
  y: number;
  w: number;
  h: number;
  elementCount: number;
  createdBy: string;
  createdAt: string;
  /** The highest seq among the frame and its elements. */
  seq: number;
};

export type CanvasFull = Omit<CanvasSummary, "frames"> & {
  frames: FrameIndexEntry[];
  looseCount: number;
  /** Only with `include: "elements"`: every live element, read after the canvas row. */
  elements?: CanvasElement[];
  /** True when a chat's create found a canvas with that title and returned it. */
  existing?: boolean;
};

/** `requests` is there for the owner only: what the page needs to know that a request changed. */
export type CanvasSeq = { seq: number; archivedAt: Date | null; requests?: RequestPulse };

export type CanvasChanges = {
  seq: number;
  /** True when the caller must replace its whole state: `elements` then holds every live element. */
  reset: boolean;
  canvas: { ref: string; title: string; description: string; archivedAt: Date | null };
  elements: CanvasElement[];
  removed: RemovedElement[];
  /**
   * Owner only (section 15.6): the marker of the canvas's requests, the counts and whether a chat is
   * connected, as on `seq`. The editor polls this feed, so its page needs no second poll for requests.
   */
  requests?: RequestPulse;
};

export type ElementsResult = { seq: number; elements: CanvasElement[]; missing?: string[] };

// ── Assets (5.13, 6.4) ───────────────────────────────────────────────────────

export const ASSET_TYPES = ["image/png", "image/jpeg", "image/gif", "image/webp", "image/svg+xml"] as const;
export type AssetType = (typeof ASSET_TYPES)[number];

export type CanvasAsset = {
  asset: number;
  contentType: AssetType;
  size: number;
  width: number | null;
  height: number | null;
  filename: string;
  sha256: string;
  reused: boolean;
  /** Path under /api/v1 that serves the image. */
  url: string;
};

/** An asset that live elements of a canvas name, without bytes. */
export type CanvasAssetUse = Omit<CanvasAsset, "reused"> & { usedBy: string[] };

export type AssetFile = { data: Buffer; contentType: AssetType; filename: string; size: number; sha256: string };
/** A file, or `notModified` when the caller's `If-None-Match` matched. `data` is then not selected. */
export type AssetFileResult = ({ notModified: false } & AssetFile) | ({ notModified: true } & Omit<AssetFile, "data">);

/** Stored amounts: every image once, however many canvases use it. */
export type ImageUsage = {
  /** Task screenshots. */
  attachmentBytes: number;
  attachmentCount: number;
  /** Canvas images, the unused ones included. */
  canvasAssetBytes: number;
  imageCount: number;
  /** The part of `canvasAssetBytes` that arrived through share links. */
  linkAssetBytes: number;
  /** The part of `canvasAssetBytes` that no live element of any canvas names. */
  unusedBytes: number;
  unusedCount: number;
  /**
   * The part of the unused images that "Remove unused images" takes away now: no saved version and
   * no removed element can bring them back, and they were stored more than 24 hours ago.
   */
  removableBytes: number;
  removableCount: number;
};

export type SpaceImageStorage = ImageUsage & { space: SpaceRef };

/** The top-level figures cover the whole database, because the cap does. `spaces` holds the caller's Spaces only. */
export type ImageStorage = ImageUsage & {
  limitBytes: number;
  spaces: SpaceImageStorage[];
};

/** What "Remove unused images" took away. */
export type UnusedImagesRemoved = { removed: number; bytes: number };

// ── Versions (5.12, 6.5) ─────────────────────────────────────────────────────

export type CanvasVersion = {
  id: number;
  seq: number;
  /** Null means automatic. */
  label: string | null;
  reason: VersionReason;
  actor: string;
  elementCount: number;
  bytes: number;
  /** A share link that is neither revoked nor expired shows this version. */
  pinned: boolean;
  createdAt: Date;
};
export type CanvasVersionFull = CanvasVersion & { title: string; description: string; elements: CanvasElement[] };

export type RestoreResult = {
  seq: number;
  restored: string[];
  removed: string[];
  skipped: { id: string; reason: string }[];
  backup: { id: number };
};

// ── Share links (5.14, 6.6, 6.7) ─────────────────────────────────────────────

export type ShareStatus = "active" | "expired" | "revoked";

/** A link as the owner sees it. The route adds `url` with `shareUrl(origin, path)`. */
export type CanvasShare = {
  id: string;
  mode: ShareMode;
  label: string;
  token: string;
  path: string;
  url?: string;
  expiresAt: Date | null;
  revokedAt: Date | null;
  status: ShareStatus;
  frozen: boolean;
  versionId: number | null;
  createdBy: string;
  createdAt: Date;
  lastUsedAt: Date | null;
  lastWriteAt: Date | null;
  /** Bytes of every upload through this link over its life, for its 20 MB allowance (section 4). */
  uploadBytes: number;
  /** An `ask` or `edit` link whose requests go to the chat without the owner's approval (section 15). */
  directRequests: boolean;
  /** In the owner's list: the link's requests that wait for approval. */
  pendingRequests?: number;
  /**
   * In the owner's list: the images in store whose bytes first came through this link. A revoke can
   * remove these and no others (5.14). A guest's upload of a picture the Space already held added no
   * image of the link's own.
   */
  images?: { count: number; bytes: number };
  /** True when a chat's create returned its link that was still usable. */
  existing?: boolean;
};

/** `purgedRequests`: the link's requests that were waiting and were removed or cancelled with the revoke. */
export type RevokeResult = { id: string; revoked: true; removedElements: number; removedAssets: number; purgedRequests: number };

/** What a guest gets. Never a ref, a Space, the link's label or a chat's name. */
export type ShareSnapshot = {
  title: string;
  description: string;
  mode: ShareMode;
  frozen: boolean;
  /** When the copy a frozen link shows was taken. Null for a link that is not frozen. */
  frozenAt: Date | null;
  expiresAt: Date | null;
  expiresInSeconds: number | null;
  seq: number;
  elements: CanvasElement[];
};
/** `requests.version` moves when a request sent through the link changes. Only on a link that can ask. */
export type ShareSeq = { seq: number; mode: ShareMode; expiresAt: Date | null; expiresInSeconds: number | null; requests?: { version: string } };
/** `requests` is the marker alone, on a link that can ask. */
export type ShareChanges = Omit<CanvasChanges, "canvas" | "requests"> & { canvas: { title: string; description: string }; requests?: { version: string } };

// ── Requests (section 15) ────────────────────────────────────────────────────

export type * from "./requests";

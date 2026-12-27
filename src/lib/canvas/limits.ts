/**
 * Every Canvas limit (docs/canvas/SPEC.md section 4) and the layout constants of 5.5.
 * Imported by the server and by the browser editor, so it may not import from src/server.
 */
import { MAX_ATTACHMENT_BYTES, MAX_ATTACHMENTS_PER_TASK, MAX_TOTAL_ATTACHMENT_BYTES } from "../limits";

export { MAX_ATTACHMENT_BYTES, MAX_ATTACHMENTS_PER_TASK, MAX_TOTAL_ATTACHMENT_BYTES };

// ── Canvases, elements and requests ──────────────────────────────────────────
export const MAX_CANVASES_PER_SPACE = 200;
export const MAX_ELEMENTS_PER_CANVAS = 1000;
/** Above this many live elements a write response carries the warning `near_limit`. */
export const NEAR_LIMIT_ELEMENTS = 900;
export const MAX_FRAMES_PER_CANVAS = 100;
export const MAX_TOMBSTONES_PER_CANVAS = 2000;
export const TOMBSTONE_DAYS = 30;
export const MAX_OPS_PER_BATCH = 200;
export const GUEST_MAX_OPS_PER_BATCH = 50;
export const MAX_LAYOUT_OPS_PER_BATCH = 5;
export const GUEST_MAX_LAYOUT_OPS_PER_BATCH = 1;
export const MAX_GRAPH_NODES = 100;
export const MAX_GRAPH_EDGES = 200;
export const MAX_ID_LENGTH = 64;
export const MAX_TITLE = 200;
export const MAX_DESCRIPTION = 5000;
export const MAX_FOLDER = 60;
export const MAX_NOTE_TEXT = 10_000;
export const MAX_SHAPE_LABEL = 500;
export const MAX_CONNECTOR_LABEL = 200;
export const MAX_ALT = 500;
export const MAX_CAPTION = 500;
export const MAX_COMPARE_NOTE = 2000;
export const MAX_COMPARE_LABEL = 60;
export const MAX_PROPS_BYTES = 32_768;
export const MAX_CANVAS_PROPS_BYTES = 1_048_576;
export const MAX_CHART_LABELS = 50;
export const MAX_CHART_SERIES = 6;
export const MAX_CHART_POINTS = 300;
export const MAX_PIE_LABELS = 12;
export const MAX_CHART_LABEL = 60;
export const MAX_CHART_UNIT = 20;
export const MAX_CHART_VALUE = 1e12;
export const COORD_MIN = -1_000_000;
export const COORD_MAX = 1_000_000;
export const Z_MIN = -1_000_000;
export const Z_MAX = 1_000_000;
export const MAX_ELEMENT_SIDE = 20_000;
export const MAX_OPS_BODY_BYTES = 1_048_576;
/** The body of an image upload: the host's own request limit, which a 3 MB image sent as base64 fits under. */
export const MAX_UPLOAD_BODY_BYTES = 4_718_592;
export const MAX_WARNINGS = 20;
export const MAX_SUMMARY = 200;
export const OUTLINE_WRITE_MAX_LINES = 150;
export const OUTLINE_FULL_MAX_ELEMENTS = 150;
export const OUTLINE_TEXT_MAX = 80;
export const JSON_VIEW_MAX_ELEMENTS = 50;
/** `if_seq` and `since` are whole numbers from 0 to this. */
export const MAX_SEQ = Number.MAX_SAFE_INTEGER;

// ── Layout (5.4, 5.5) ────────────────────────────────────────────────────────
export const FRAME_HEADER = 40;
export const FRAME_PADDING = 24;
export const CHILD_GAP = 16;
export const FRAME_GAP = 80;
export const FRAME_ROW_WRAP = 16_000;
/** The grid the editor snaps to; server placement rounds up to it. */
export const GRID = 8;
/** Two children whose tops are within this many px count as one row in reading order. */
export const READING_ROW = 16;

// ── Images ───────────────────────────────────────────────────────────────────
export const MAX_SVG_BYTES = 204_800;
export const MAX_IMAGE_SIDE = 10_000;
export const MAX_IMAGE_PIXELS = 40_000_000;
export const GUEST_MAX_IMAGE_PIXELS = 16_000_000;
export const GUEST_STORAGE_CEILING = 240 * 1024 * 1024;
export const GUEST_MAX_ASSET_BYTES = 1_048_576;
export const GUEST_UPLOAD_BYTES_PER_LINK = 20 * 1024 * 1024;
export const SVG_MAX_ELEMENTS = 5000;
export const SVG_MAX_DEPTH = 32;
export const SVG_MAX_USE = 200;
export const SVG_MAX_FILTER_PRIMITIVES = 20;
/** An asset nothing names is deleted once it has not been touched for this long. */
export const ORPHAN_ASSET_HOURS = 24;

// ── Versions ─────────────────────────────────────────────────────────────────
export const AUTO_VERSIONS_KEPT = 10;
export const AUTO_VERSION_DAYS = 7;
export const MAX_NAMED_VERSIONS = 30;
export const MAX_VERSION_BYTES_PER_CANVAS = 20 * 1024 * 1024;
export const AUTO_VERSION_REMOVE_THRESHOLD = 20;
export const MAX_VERSION_LABEL = 120;

// ── Share links ──────────────────────────────────────────────────────────────
export const MAX_SHARES_PER_CANVAS = 20;
export const MAX_CHAT_SHARES_PER_CANVAS = 3;
export const SHARE_MIN_EXPIRY_SECONDS = 60;
export const SHARE_MAX_EXPIRY_SECONDS = 31_536_000;
export const CHAT_SHARE_MAX_SECONDS = 86_400;
/** A chat's request returns its existing view link when that link has at least this long left. */
export const CHAT_SHARE_REUSE_MIN_SECONDS = 600;
export const MAX_SHARE_LABEL = 80;
export const GUEST_MAX_OPS_BODY_BYTES = 262_144;
export const GUEST_WRITES_PER_MINUTE = 60;
export const GUEST_WRITES_PER_DAY = 3000;
export const GUEST_UPLOADS_PER_10_MIN = 20;
export const SHARE_UNITS_PER_MINUTE = 240;
export const SHARE_ASSET_BYTES_PER_HOUR = 150 * 1024 * 1024;
export const DEAD_SHARE_MEMORY_SECONDS = 600;
export const GUEST_NAME_MAX = 40;
/** A link's first write after this long without one takes a `guest_edit` version first. */
export const GUEST_EDIT_VERSION_MINUTES = 60;
/** Revoked and expired links are listed for this long, then deleted. */
export const PAST_SHARE_DAYS = 30;
/** `last_used_at` is written at most once in this long. */
export const SHARE_LAST_USED_MINUTES = 5;

/** What one request made with a share token costs against `SHARE_UNITS_PER_MINUTE`. */
export const SHARE_UNIT_COST = { seq: 1, changes: 2, asset: 2, post: 4, snapshot: 20, page: 20 } as const;

// ── Requests (section 15) ────────────────────────────────────────────────────
export {
  GUEST_REQUEST_JSON_BYTES,
  GUEST_REQUESTS_PER_DAY,
  HOOK_OFFER_MINUTES,
  MAX_OPEN_REQUESTS_PER_CANVAS,
  MAX_REPLIES_PER_REQUEST,
  MAX_REQUEST_BODY,
  MAX_REQUEST_ELEMENTS,
  MAX_REQUEST_REFS,
  MAX_REQUEST_REPLY,
  MAX_REQUEST_RESOLUTION,
  PRESENCE_LISTEN_SECONDS,
  PRESENCE_RECENT_SECONDS,
  REQUEST_CLAIM_LEASE_SECONDS,
  REQUEST_EXCERPT_MAX,
  REQUEST_KEEP_DAYS,
  REQUEST_WORKING_LEASE_SECONDS,
  WAITING_COUNT_HOLD_MS,
} from "./requests";

// ── Sizes (3.7) ──────────────────────────────────────────────────────────────
type Size = { w: number; h: number };

/** The size a new element gets without `w` or `h`. Notes, images and compares are sized from their content. */
export const DEFAULT_SIZE = {
  frame: { w: 960, h: 540 },
  note: { w: 280, h: 44 },
  image: { w: 320, h: 240 },
  compare: { w: 2 * 480 + 48, h: 300 + 100 },
  chart: { w: 480, h: 320 },
} as const satisfies Record<string, Size>;

export const DEFAULT_SHAPE_SIZE = {
  rect: { w: 160, h: 72 },
  pill: { w: 160, h: 56 },
  ellipse: { w: 160, h: 88 },
  diamond: { w: 176, h: 96 },
  cylinder: { w: 140, h: 96 },
} as const satisfies Record<string, Size>;

export const MIN_SIZE = {
  frame: { w: 200, h: 120 },
  note: { w: 80, h: 32 },
  shape: { w: 48, h: 32 },
  connector: { w: 0, h: 0 },
  image: { w: 32, h: 32 },
  compare: { w: 320, h: 200 },
  chart: { w: 240, h: 160 },
} as const satisfies Record<string, Size>;

/** A new image is at most this wide, and at most this tall before it is cropped with `fit: "cover"`. */
export const IMAGE_DEFAULT_MAX_W = 640;
export const IMAGE_DEFAULT_MAX_H = 1600;
/** A compare pane is at most this wide. */
export const COMPARE_PANE_MAX_W = 560;

/** Sizes as limit messages print them: `310 KB`, `1.4 MB`, `21 MB`. */
export function formatBytes(bytes: number): string {
  if (bytes < 1_048_576) return `${Math.round(bytes / 1024)} KB`;
  const mb = bytes / 1_048_576;
  return `${mb < 10 ? mb.toFixed(1) : Math.round(mb)} MB`;
}

/** A limit as its message prints it, without a decimal: `1 MB`, `256 KB`, `3 MB`. */
export function formatLimit(bytes: number): string {
  return bytes % 1_048_576 === 0 ? `${bytes / 1_048_576} MB` : `${Math.round(bytes / 1024)} KB`;
}

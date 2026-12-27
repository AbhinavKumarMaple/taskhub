import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  date,
  foreignKey,
  doublePrecision,
  index,
  integer,
  customType,
  jsonb,
  pgSequence,
  pgTable,
  primaryKey,
  serial,
  text,
  timestamp,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import { ELEMENT_KINDS, SHARE_MODES, VERSION_REASONS, type ElementProps, type VersionData } from "../../lib/canvas/types";
import { REPLY_AUTHOR_KINDS, REQUEST_AUTHOR_KINDS, REQUEST_STATUSES, type RequestItem } from "../../lib/canvas/requests";

const ts = (name: string) => timestamp(name, { withTimezone: true, mode: "date" });
const textArray = (name: string) =>
  text(name)
    .array()
    .notNull()
    .default(sql`'{}'::text[]`);

/** Global sequence behind top-level task refs: T-<n>. */
export const taskRefSeq = pgSequence("task_ref_seq", { startWith: 1, increment: 1 });

/**
 * Named counters behind M-<n>, DOC-<n>, DEC-<n>, CV-<n> and RQ-<n> refs (rows: milestone, document, decision, canvas, request).
 * The row `image_store` is only a lock that puts image uploads in one line.
 */
export const counters = pgTable("counters", {
  name: text("name").primaryKey(),
  value: integer("value").notNull().default(0),
});

export const settings = pgTable("settings", {
  id: integer("id").primaryKey().default(1),
  statuses: textArray("statuses"),
  defaultStatus: text("default_status").notNull(),
  /** The "completed" status (ticks the box, counts as done). Empty = the last status (rows from before 0002). */
  doneStatus: text("done_status").notNull().default(""),
  /** Statuses that count as finished: excluded from "open", count toward a parent's progress, cleaned up. */
  closedStatuses: textArray("closed_statuses"),
  /** Moving into one of these needs a reason (Blocked, Cancelled). */
  reasonStatuses: textArray("reason_statuses"),
  types: textArray("types"),
  priorities: textArray("priorities"),
  labels: textArray("labels"),
  dodDefaults: textArray("dod_defaults"),
  /** Where code ships, in order (e.g. Development, Production). Deploys are recorded per environment. */
  environments: text("environments")
    .array()
    .notNull()
    .default(sql`'{Development,Production}'::text[]`),
  updatedAt: ts("updated_at").notNull().defaultNow(),
});

/** Current deploy of a task to one environment (latest wins). */
export type DeploymentState = { version: string; url: string; note: string; actor: string; at: string };

export const SPACE_COLORS = ["gray", "blue", "green", "amber", "red", "purple", "pink", "teal"] as const;

export const spaces = pgTable("spaces", {
  id: text("id").primaryKey(),
  // Unique only among the Spaces a caller can see (checked in the service), so a chat cannot probe
  // for the names of Spaces it does not hold.
  name: text("name").notNull(),
  description: text("description").notNull().default(""),
  key: text("key").notNull().unique(),
  color: text("color").notNull().default("blue"),
  createdAt: ts("created_at").notNull().defaultNow(),
  archivedAt: ts("archived_at"),
});

export const milestones = pgTable(
  "milestones",
  {
    id: serial("id").primaryKey(),
    ref: text("ref").notNull().unique(),
    spaceId: text("space_id")
      .notNull()
      .references(() => spaces.id, { onDelete: "cascade" }),
    title: text("title").notNull(),
    description: text("description").notNull().default(""),
    dueDate: date("due_date", { mode: "string" }),
    createdAt: ts("created_at").notNull().defaultNow(),
    archivedAt: ts("archived_at"),
  },
  (t) => [index("milestones_space_idx").on(t.spaceId)],
);

export const tasks = pgTable(
  "tasks",
  {
    id: serial("id").primaryKey(),
    ref: text("ref").notNull().unique(),
    spaceId: text("space_id")
      .notNull()
      .references(() => spaces.id, { onDelete: "cascade" }),
    parentId: integer("parent_id"),
    isDraft: boolean("is_draft").notNull().default(false),
    title: text("title").notNull(),
    description: text("description").notNull().default(""),
    status: text("status").notNull(),
    type: text("type").notNull(),
    priority: text("priority"),
    labels: textArray("labels"),
    assignees: textArray("assignees"),
    milestoneId: integer("milestone_id").references(() => milestones.id, { onDelete: "set null" }),
    dueDate: date("due_date", { mode: "string" }),
    plan: text("plan").notNull().default(""),
    notes: text("notes").notNull().default(""),
    finalSummary: text("final_summary").notNull().default(""),
    references: textArray("references"),
    documentation: textArray("documentation"),
    modifiedFiles: textArray("modified_files"),
    /** Why it is in its current status (required for reason statuses, cleared on leaving them). */
    statusReason: text("status_reason").notNull().default(""),
    statusChangedAt: ts("status_changed_at").notNull().defaultNow(),
    /** Ships code, so its deploys are tracked ("not deployed" shows until it is). Plain tasks stay false. */
    deployable: boolean("deployable").notNull().default(false),
    /** Environment name → its current deploy. Absent key = not deployed there. */
    deployments: jsonb("deployments").$type<Record<string, DeploymentState>>().notNull().default({}),
    ordinal: doublePrecision("ordinal").notNull().default(0),
    childCounter: integer("child_counter").notNull().default(0),
    createdAt: ts("created_at").notNull().defaultNow(),
    updatedAt: ts("updated_at").notNull().defaultNow(),
    archivedAt: ts("archived_at"),
  },
  (t) => [
    index("tasks_space_idx").on(t.spaceId),
    index("tasks_parent_idx").on(t.parentId),
    index("tasks_status_idx").on(t.status),
    foreignKey({ columns: [t.parentId], foreignColumns: [t.id], name: "tasks_parent_fk" }),
  ],
);

export const checklistItems = pgTable(
  "checklist_items",
  {
    id: serial("id").primaryKey(),
    taskId: integer("task_id")
      .notNull()
      .references(() => tasks.id, { onDelete: "cascade" }),
    list: text("list", { enum: ["ac", "dod"] }).notNull(),
    text: text("text").notNull(),
    checked: boolean("checked").notNull().default(false),
    position: integer("position").notNull().default(0),
  },
  (t) => [index("checklist_task_idx").on(t.taskId)],
);

export const taskDependencies = pgTable(
  "task_dependencies",
  {
    taskId: integer("task_id")
      .notNull()
      .references(() => tasks.id, { onDelete: "cascade" }),
    dependsOnId: integer("depends_on_id")
      .notNull()
      .references(() => tasks.id, { onDelete: "cascade" }),
  },
  (t) => [primaryKey({ columns: [t.taskId, t.dependsOnId] }), index("deps_depends_on_idx").on(t.dependsOnId)],
);

export const comments = pgTable(
  "comments",
  {
    id: serial("id").primaryKey(),
    taskId: integer("task_id")
      .notNull()
      .references(() => tasks.id, { onDelete: "cascade" }),
    author: text("author").notNull(),
    body: text("body").notNull(),
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [index("comments_task_idx").on(t.taskId)],
);

/** One row per status change (and per reason edit): the task's status trail. */
export const statusEvents = pgTable(
  "status_events",
  {
    id: serial("id").primaryKey(),
    taskId: integer("task_id")
      .notNull()
      .references(() => tasks.id, { onDelete: "cascade" }),
    spaceId: text("space_id").notNull(),
    /** Null for the first status a task got. */
    fromStatus: text("from_status"),
    toStatus: text("to_status").notNull(),
    reason: text("reason").notNull().default(""),
    actor: text("actor").notNull(),
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [index("status_events_task_idx").on(t.taskId, t.id)],
);

export const DEPLOY_ACTIONS = ["deployed", "rolled_back"] as const;

/** One row per deploy or roll-back of a task to an environment: the task's deploy history. */
export const deploymentEvents = pgTable(
  "deployment_events",
  {
    id: serial("id").primaryKey(),
    taskId: integer("task_id")
      .notNull()
      .references(() => tasks.id, { onDelete: "cascade" }),
    spaceId: text("space_id").notNull(),
    environment: text("environment").notNull(),
    action: text("action", { enum: DEPLOY_ACTIONS }).notNull(),
    /** Commit, tag or build id. */
    version: text("version").notNull().default(""),
    /** Deploy or preview link. */
    url: text("url").notNull().default(""),
    note: text("note").notNull().default(""),
    actor: text("actor").notNull(),
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [
    index("deployment_events_task_idx").on(t.taskId, t.id),
    index("deployment_events_space_idx").on(t.spaceId, t.id),
  ],
);

const bytea = customType<{ data: Buffer; driverData: Buffer | Uint8Array }>({
  dataType: () => "bytea",
  fromDriver: (v) => (Buffer.isBuffer(v) ? v : Buffer.from(v)),
});

/** Screenshots on tasks. Bytes live in Postgres; list queries never select `data`. */
export const attachments = pgTable(
  "attachments",
  {
    id: serial("id").primaryKey(),
    taskId: integer("task_id")
      .notNull()
      .references(() => tasks.id, { onDelete: "cascade" }),
    filename: text("filename").notNull(),
    contentType: text("content_type").notNull(),
    size: integer("size").notNull(),
    width: integer("width"),
    height: integer("height"),
    caption: text("caption").notNull().default(""),
    actor: text("actor").notNull(),
    data: bytea("data").notNull(),
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [index("attachments_task_idx").on(t.taskId)],
);

export const documents = pgTable(
  "documents",
  {
    id: serial("id").primaryKey(),
    ref: text("ref").notNull().unique(),
    spaceId: text("space_id")
      .notNull()
      .references(() => spaces.id, { onDelete: "cascade" }),
    title: text("title").notNull(),
    body: text("body").notNull().default(""),
    createdAt: ts("created_at").notNull().defaultNow(),
    updatedAt: ts("updated_at").notNull().defaultNow(),
    archivedAt: ts("archived_at"),
  },
  (t) => [index("documents_space_idx").on(t.spaceId)],
);

export const DECISION_STATUSES = ["proposed", "accepted", "rejected", "superseded"] as const;

export const decisions = pgTable(
  "decisions",
  {
    id: serial("id").primaryKey(),
    ref: text("ref").notNull().unique(),
    spaceId: text("space_id")
      .notNull()
      .references(() => spaces.id, { onDelete: "cascade" }),
    title: text("title").notNull(),
    status: text("status", { enum: DECISION_STATUSES }).notNull().default("proposed"),
    context: text("context").notNull().default(""),
    decision: text("decision").notNull().default(""),
    consequences: text("consequences").notNull().default(""),
    createdAt: ts("created_at").notNull().defaultNow(),
    updatedAt: ts("updated_at").notNull().defaultNow(),
    archivedAt: ts("archived_at"),
  },
  (t) => [index("decisions_space_idx").on(t.spaceId)],
);

/** One sheet of frames, notes, shapes, images, comparisons and charts. Ref CV-<n>. */
export const canvases = pgTable(
  "canvases",
  {
    id: serial("id").primaryKey(),
    ref: text("ref").notNull().unique(),
    spaceId: text("space_id")
      .notNull()
      .references(() => spaces.id, { onDelete: "cascade" }),
    title: text("title").notNull(),
    description: text("description").notNull().default(""),
    /** The folder the canvas is filed under inside its Space. "" means none. Names match with case ignored. */
    folder: text("folder").notNull().default(""),
    /** Goes up by one per changing write. Every writer locks this row first, which orders them. */
    seq: bigint("seq", { mode: "number" }).notNull().default(0),
    /** The highest seq among purged tombstones. A change feed request older than this gets a reset. */
    purgedSeq: bigint("purged_seq", { mode: "number" }).notNull().default(0),
    createdBy: text("created_by").notNull(),
    updatedBy: text("updated_by").notNull(),
    createdAt: ts("created_at").notNull().defaultNow(),
    updatedAt: ts("updated_at").notNull().defaultNow(),
    archivedAt: ts("archived_at"),
  },
  (t) => [index("canvases_space_idx").on(t.spaceId)],
);

/** One row per element. Geometry and `locked` are columns; every other field of the kind is in `props`. */
export const canvasElements = pgTable(
  "canvas_elements",
  {
    canvasId: integer("canvas_id")
      .notNull()
      .references(() => canvases.id, { onDelete: "cascade" }),
    id: text("id").notNull(),
    kind: text("kind", { enum: ELEMENT_KINDS }).notNull(),
    // No FK: removal is a soft delete, so the service keeps it valid.
    frame: text("frame"),
    x: integer("x").notNull().default(0),
    y: integer("y").notNull().default(0),
    w: integer("w").notNull().default(0),
    h: integer("h").notNull().default(0),
    z: doublePrecision("z").notNull().default(0),
    locked: boolean("locked").notNull().default(false),
    /** On a tombstone: only the asset references. */
    props: jsonb("props").$type<ElementProps>().notNull().default({}),
    /** The canvas seq of the write that last changed this row. */
    seq: bigint("seq", { mode: "number" }).notNull(),
    createdBy: text("created_by").notNull(),
    createdAt: ts("created_at").notNull().defaultNow(),
    updatedBy: text("updated_by").notNull(),
    updatedAt: ts("updated_at").notNull().defaultNow(),
    /** Set means tombstone. */
    deletedAt: ts("deleted_at"),
  },
  (t) => [
    primaryKey({ columns: [t.canvasId, t.id] }),
    index("canvas_elements_seq_idx").on(t.canvasId, t.seq),
    // The predicate must be provable from `props->>'task' = $1 and deleted_at is null`.
    index("canvas_elements_task_idx")
      .on(sql`(${t.props}->>'task')`)
      .where(sql`${t.deletedAt} is null and (${t.props}->>'task') is not null`),
  ],
);

/** A full copy of a canvas's live elements at one moment. `label` null means automatic. */
export const canvasVersions = pgTable(
  "canvas_versions",
  {
    id: serial("id").primaryKey(),
    canvasId: integer("canvas_id")
      .notNull()
      .references(() => canvases.id, { onDelete: "cascade" }),
    seq: bigint("seq", { mode: "number" }).notNull(),
    label: text("label"),
    reason: text("reason", { enum: VERSION_REASONS }).notNull().default("manual"),
    actor: text("actor").notNull(),
    elementCount: integer("element_count").notNull(),
    /** UTF-8 length of the JSON written into `data`, so the byte cap never reads `data`. */
    bytes: integer("bytes").notNull(),
    data: jsonb("data").$type<VersionData>().notNull(),
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [index("canvas_versions_canvas_idx").on(t.canvasId, t.id)],
);

/** Share links. The id is stored, never the token (id plus HMAC), so a copy of the database opens nothing. */
export const canvasShares = pgTable(
  "canvas_shares",
  {
    id: text("id").primaryKey(),
    canvasId: integer("canvas_id")
      .notNull()
      .references(() => canvases.id, { onDelete: "cascade" }),
    mode: text("mode", { enum: SHARE_MODES }).notNull(),
    label: text("label").notNull().default(""),
    /** Set at creation and never changed: the link shows one version and nothing else. */
    frozen: boolean("frozen").notNull().default(false),
    // "no action" (not "restrict"): deleting a canvas cascades to its versions and shares in one statement.
    versionId: integer("version_id").references(() => canvasVersions.id),
    expiresAt: ts("expires_at"),
    revokedAt: ts("revoked_at"),
    createdBy: text("created_by").notNull(),
    createdAt: ts("created_at").notNull().defaultNow(),
    lastUsedAt: ts("last_used_at"),
    lastWriteAt: ts("last_write_at"),
    writeWindowStart: ts("write_window_start"),
    writeCount: integer("write_count").notNull().default(0),
    writeDayStart: ts("write_day_start"),
    writeDayCount: integer("write_day_count").notNull().default(0),
    uploadWindowStart: ts("upload_window_start"),
    uploadCount: integer("upload_count").notNull().default(0),
    uploadBytes: bigint("upload_bytes", { mode: "number" }).notNull().default(0),
    readWindowStart: ts("read_window_start"),
    readBytes: bigint("read_bytes", { mode: "number" }).notNull().default(0),
    /** An `ask` or `edit` link: requests go to the chat without the owner's approval. Owner only. */
    directRequests: boolean("direct_requests").notNull().default(false),
    requestDayStart: ts("request_day_start"),
    /** Requests sent through the link in the 24 hours from `request_day_start`, failed ones included. */
    requestDayCount: integer("request_day_count").notNull().default(0),
  },
  (t) => [index("canvas_shares_canvas_idx").on(t.canvasId)],
);

/** Image bytes, stored once per Space. Elements name them by id; list queries never select `data`. */
export const canvasAssets = pgTable(
  "canvas_assets",
  {
    id: serial("id").primaryKey(),
    spaceId: text("space_id")
      .notNull()
      .references(() => spaces.id, { onDelete: "cascade" }),
    sha256: text("sha256").notNull(),
    contentType: text("content_type").notNull(),
    size: integer("size").notNull(),
    width: integer("width"),
    height: integer("height"),
    filename: text("filename").notNull(),
    data: bytea("data").notNull(),
    createdBy: text("created_by").notNull(),
    createdAt: ts("created_at").notNull().defaultNow(),
    /** Set again each time an upload reuses the row. The orphan cleanup counts its 24 hours from here. */
    touchedAt: ts("touched_at").notNull().defaultNow(),
    /** The edit link the bytes first arrived through. */
    shareId: text("share_id").references(() => canvasShares.id, { onDelete: "set null" }),
  },
  (t) => [uniqueIndex("canvas_assets_space_sha_idx").on(t.spaceId, t.sha256)],
);

/**
 * What a person asked the chat from a canvas, with the elements they selected (docs/canvas/SPEC.md 15).
 * Ref RQ-<n>. A chat sees a row only once `sent_at` is set: a guest's request on an approval link
 * has none until the owner approves it.
 */
export const canvasRequests = pgTable(
  "canvas_requests",
  {
    id: serial("id").primaryKey(),
    ref: text("ref").notNull().unique(),
    /** What a guest names the request by. A guest never sees the ref. */
    publicId: text("public_id").notNull().unique(),
    canvasId: integer("canvas_id")
      .notNull()
      .references(() => canvases.id, { onDelete: "cascade" }),
    /** The canvas's Space, kept here so the count of waiting requests reads one index. */
    spaceId: text("space_id")
      .notNull()
      .references(() => spaces.id, { onDelete: "cascade" }),
    authorKind: text("author_kind", { enum: REQUEST_AUTHOR_KINDS }).notNull(),
    /** The cleaned name a guest gave. Unverified. "" for the owner. */
    guestName: text("guest_name").notNull().default(""),
    shareId: text("share_id").references(() => canvasShares.id, { onDelete: "set null" }),
    /** SHA-256 of the secret the guest's browser keeps. Only a caller with that secret reads the request through the link. */
    guestKeyHash: text("guest_key_hash"),
    /** Sent without the owner's approval, through a link with direct delivery. */
    direct: boolean("direct").notNull().default(false),
    body: text("body").notNull(),
    /** The owner changed a guest's text before approving it. */
    edited: boolean("edited").notNull().default(false),
    /** The selected elements as they were at send time. Empty means the whole canvas. */
    selection: jsonb("selection").$type<RequestItem[]>().notNull().default([]),
    snapshotAssetId: integer("snapshot_asset_id").references(() => canvasAssets.id, { onDelete: "set null" }),
    status: text("status", { enum: REQUEST_STATUSES }).notNull(),
    /** Unique per canvas, so a double submit makes one request. A guest's is hashed with their key. */
    idempotencyKey: text("idempotency_key").notNull(),
    claimedBy: text("claimed_by"),
    claimedAt: ts("claimed_at"),
    /** Past this time a claimed or working request reads as `sent` again. */
    leaseExpiresAt: ts("lease_expires_at"),
    /** The summary of a done request, or the reason of a declined or cancelled one. */
    resolution: text("resolution").notNull().default(""),
    changedElements: textArray("changed_elements"),
    changedTasks: textArray("changed_tasks"),
    /** The owner replied while a chat holds it: it counts as waiting again until that chat reads the thread. */
    attention: boolean("attention").notNull().default(false),
    /** When the stop hook last offered it to a chat. */
    hookOfferedAt: ts("hook_offered_at"),
    createdAt: ts("created_at").notNull().defaultNow(),
    updatedAt: ts("updated_at").notNull().defaultNow(),
    /** When it first became visible to chats. Null while it waits for approval, and for one that never was approved. */
    sentAt: ts("sent_at"),
    closedAt: ts("closed_at"),
    /** Who closed it: `owner`, the chat's name, or `guest` for an author who cancelled. */
    closedBy: text("closed_by"),
  },
  (t) => [
    index("canvas_requests_space_status_idx").on(t.spaceId, t.status),
    index("canvas_requests_canvas_idx").on(t.canvasId, t.id),
    index("canvas_requests_share_idx").on(t.shareId),
    uniqueIndex("canvas_requests_idempotency_idx").on(t.canvasId, t.idempotencyKey),
  ],
);

/** The thread under a request. Only the owner and chats write here: a guest's words always go through a request. */
export const canvasRequestReplies = pgTable(
  "canvas_request_replies",
  {
    id: serial("id").primaryKey(),
    requestId: integer("request_id")
      .notNull()
      .references(() => canvasRequests.id, { onDelete: "cascade" }),
    authorKind: text("author_kind", { enum: REPLY_AUTHOR_KINDS }).notNull(),
    author: text("author").notNull(),
    body: text("body").notNull(),
    tasks: textArray("tasks"),
    elements: textArray("elements"),
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [index("canvas_request_replies_request_idx").on(t.requestId, t.id)],
);

/** The last chat seen in a Space, and until when one is listening for requests. One row per Space. */
export const agentPresence = pgTable("agent_presence", {
  spaceId: text("space_id")
    .primaryKey()
    .references(() => spaces.id, { onDelete: "cascade" }),
  actor: text("actor").notNull(),
  seenAt: ts("seen_at").notNull().defaultNow(),
  listeningUntil: ts("listening_until"),
});

export const ENTITY_TYPES = ["task", "milestone", "document", "decision", "space", "settings", "canvas"] as const;
export const ACTIVITY_ACTIONS = [
  "created",
  "updated",
  "status",
  "archived",
  "restored",
  "deleted",
  "commented",
  "promoted",
  "demoted",
  "moved",
  "attached",
  "deployed",
] as const;

export type FieldChanges = Record<string, { from: unknown; to: unknown }>;

export const activity = pgTable(
  "activity",
  {
    id: serial("id").primaryKey(),
    // No FK: activity outlives deleted tasks. Null for settings changes.
    spaceId: text("space_id"),
    entityType: text("entity_type", { enum: ENTITY_TYPES }).notNull(),
    entityRef: text("entity_ref").notNull(),
    action: text("action", { enum: ACTIVITY_ACTIONS }).notNull(),
    actor: text("actor").notNull(),
    summary: text("summary").notNull(),
    changes: jsonb("changes").$type<FieldChanges>().notNull().default({}),
    createdAt: ts("created_at").notNull().defaultNow(),
  },
  (t) => [
    index("activity_space_idx").on(t.spaceId, t.id),
    index("activity_entity_idx").on(t.entityRef),
  ],
);

/** Failed owner sign-ins per client (IP), for the login rate limit. Shared by every server instance. */
export const loginFailures = pgTable("login_failures", {
  client: text("client").primaryKey(),
  count: integer("count").notNull().default(0),
  windowStart: ts("window_start").notNull().defaultNow(),
});

export type SpaceRow = typeof spaces.$inferSelect;
export type TaskRow = typeof tasks.$inferSelect;
export type ChecklistRow = typeof checklistItems.$inferSelect;
export type CommentRow = typeof comments.$inferSelect;
export type MilestoneRow = typeof milestones.$inferSelect;
export type DocumentRow = typeof documents.$inferSelect;
export type DecisionRow = typeof decisions.$inferSelect;
export type StatusEventRow = typeof statusEvents.$inferSelect;
export type ActivityRow = typeof activity.$inferSelect;
export type SettingsRow = typeof settings.$inferSelect;
export type CanvasRow = typeof canvases.$inferSelect;
export type CanvasElementRow = typeof canvasElements.$inferSelect;
export type CanvasAssetRow = typeof canvasAssets.$inferSelect;
export type CanvasVersionRow = typeof canvasVersions.$inferSelect;
export type CanvasShareRow = typeof canvasShares.$inferSelect;
export type CanvasRequestRow = typeof canvasRequests.$inferSelect;
export type CanvasRequestReplyRow = typeof canvasRequestReplies.$inferSelect;

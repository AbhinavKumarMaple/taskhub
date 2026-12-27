/**
 * Concise text renderings for MCP tool results. The structured JSON goes alongside;
 * the text is what a chat reads first, so keep it short and scannable.
 */
import type {
  Activity,
  CanvasAsset,
  CanvasSummary,
  CanvasVersion,
  ChecklistItem,
  CompareResponse,
  DecisionFull,
  DecisionSummary,
  DeploymentLogEntry,
  DepNode,
  DocumentFull,
  DocumentSummary,
  ElementsResult,
  Milestone,
  OpsResponse,
  SearchResult,
  Settings,
  SpaceWithCounts,
  Statistics,
  TaskFull,
  TaskSummary,
} from "@/lib/types";

const iso = (d: Date | string | null | undefined) => (d ? new Date(d).toISOString().slice(0, 10) : "");

/** `T-12 [In Progress] Title (feature, High, #waiting) · AC 1/3 · 2/4 sub-tasks done` */
export function taskLine(t: TaskSummary): string {
  const bits = [t.type, t.priority, ...t.labels.map((l) => `#${l}`)].filter(Boolean);
  const extra = [
    t.acTotal ? `AC ${t.acDone}/${t.acTotal}` : "",
    t.childTotal ? `${t.childDone}/${t.childTotal} sub-tasks done` : "",
    t.milestone ? `${t.milestone.ref}` : "",
    t.isDraft ? "draft" : "",
    t.archivedAt ? "archived" : "",
    deployText(t),
  ].filter(Boolean);
  const why = t.statusReason && t.status !== "Done" ? ` — ${t.statusReason}` : "";
  return `${t.ref} [${t.status}${why}] ${t.title} (${bits.join(", ")})${extra.length ? " · " + extra.join(" · ") : ""}`;
}

/** "deployed: Development, Production" / "not deployed" / "" for plain tasks. */
function deployText(t: TaskSummary): string {
  const envs = Object.keys(t.deployments ?? {});
  if (envs.length) return `deployed: ${envs.join(", ")}`;
  return t.deployable ? "not deployed" : "";
}

function checklist(title: string, items: ChecklistItem[]): string[] {
  if (!items.length) return [];
  const done = items.filter((i) => i.checked).length;
  return [
    `${title} (${done}/${items.length}):`,
    ...items.map((i, n) => `  ${n + 1}. [${i.checked ? "x" : " "}] ${i.text}`),
  ];
}

function deps(title: string, nodes: DepNode[]): string[] {
  if (!nodes.length) return [];
  return [
    `${title}:`,
    ...nodes.map((d) => `${"  ".repeat(d.depth)}${d.ref} [${d.status}] ${d.title}${d.archivedAt ? " (archived)" : ""}`),
  ];
}

function section(title: string, body: string): string[] {
  return body.trim() ? [`${title}:`, body.trim()] : [];
}

function list(title: string, items: string[]): string[] {
  return items.length ? [`${title}: ${items.join(", ")}`] : [];
}

export function taskDetail(t: TaskFull): string {
  const meta = [
    `Space: ${t.space.name} (${t.space.id})`,
    t.parent ? `Parent: ${t.parent.ref} ${t.parent.title}` : "",
    t.priority ? `Priority: ${t.priority}` : "",
    t.labels.length ? `Labels: ${t.labels.join(", ")}` : "",
    t.assignees.length ? `Assignees: ${t.assignees.join(", ")}` : "",
    t.milestone ? `Milestone: ${t.milestone.ref} ${t.milestone.title}` : "",
    t.dueDate ? `Due: ${t.dueDate}` : "",
    t.isDraft ? "Draft" : "",
    t.archivedAt ? `Archived ${iso(t.archivedAt)}` : "",
    `Updated ${iso(t.updatedAt)}`,
  ].filter(Boolean);
  const lines = [
    `${t.ref} [${t.status}] ${t.title} (${t.type})`,
    meta.join(" · "),
    ...section("Description", t.description),
    ...checklist("Acceptance criteria", t.acceptanceCriteria),
    ...checklist("Definition of Done", t.definitionOfDone),
    ...section("Plan", t.plan),
    ...section("Notes", t.notes),
    ...section("Final summary", t.finalSummary),
    ...(t.children.length
      ? [`Sub-tasks (${t.childDone}/${t.childTotal} done):`, ...t.children.map((c) => `  ${taskLine(c)}`)]
      : []),
    ...deps("Depends on", t.dependsOn),
    ...deps("Blocks", t.blocks),
    ...list("References", t.references),
    ...list("Documentation", t.documentation),
    ...list("Modified files", t.modifiedFiles),
    ...(t.comments.length
      ? [`Comments (${t.comments.length}):`, ...t.comments.map((c) => `  ${iso(c.createdAt)} ${c.author}: ${c.body}`)]
      : []),
    ...(t.attachments.length
      ? [
          `Screenshots (${t.attachments.length}):`,
          ...t.attachments.map((a) => `  #${a.id} ${a.filename}${a.caption ? ` — ${a.caption}` : ""} (GET ${a.url})`),
        ]
      : []),
    ...(t.canvases.length
      ? [`Canvases: ${t.canvases.map((c) => `${c.ref}${c.frame === null ? "" : ` (frame ${c.frame})`}`).join(", ")}`]
      : []),
    ...(t.deployable || t.deployHistory.length
      ? [
          `Deployments: ${Object.entries(t.deployments).map(([e, d]) => `${e}${d.version ? ` ${d.version}` : ""} (${iso(d.at)})`).join(", ") || "not deployed yet"}`,
          ...t.deployHistory.map(
            (e) =>
              `  ${new Date(e.createdAt).toISOString().slice(0, 16).replace("T", " ")} ${e.action === "deployed" ? "deployed to" : "rolled back from"} ${e.environment}${e.version ? ` ${e.version}` : ""} by ${e.actor}${e.note ? `: ${e.note}` : ""}${e.url ? ` <${e.url}>` : ""}`,
          ),
        ]
      : []),
    ...(t.statusHistory.length > 1
      ? [
          "Status history:",
          ...t.statusHistory.map(
            (e) => `  ${new Date(e.createdAt).toISOString().slice(0, 16).replace("T", " ")} ${e.from ?? "created"} → ${e.to} by ${e.actor}${e.reason ? `: ${e.reason}` : ""}`,
          ),
        ]
      : []),
  ];
  return lines.join("\n");
}

export function taskListText(items: TaskSummary[], total: number): string {
  if (!items.length) return "No tasks match.";
  const head = total > items.length ? `${items.length} of ${total} tasks:` : `${total} task${total === 1 ? "" : "s"}:`;
  return [head, ...items.map(taskLine)].join("\n");
}

export function spaceInfoText(spaces: SpaceWithCounts[], settings: Settings): string {
  const lines = spaces.length
    ? spaces.map(
        (s) =>
          `- ${s.name} (${s.id})${s.archivedAt ? " archived" : ""}: ${s.counts.open} open of ${s.counts.total}, ` +
          `${s.counts.drafts} drafts, ${s.counts.archived} archived`,
      )
    : ["No Spaces: pass a space_key (or create one with space_create)."];
  return [
    "Spaces:",
    ...lines,
    `Statuses: ${settings.statuses.join(" → ")} (default ${settings.defaultStatus}; done = ${settings.doneStatus}; finished = ${settings.closedStatuses.join(", ")}; need a reason = ${settings.reasonStatuses.join(", ") || "none"})`,
    `Types: ${settings.types.join(", ")}`,
    `Priorities: ${settings.priorities.join(", ") || "none"}`,
    `Labels: ${settings.labels.join(", ") || "none"}`,
    `Environments: ${settings.environments.join(", ") || "none"}`,
    settings.dodDefaults.length ? `Definition of Done defaults: ${settings.dodDefaults.join("; ")}` : "",
  ]
    .filter(Boolean)
    .join("\n");
}

export function boardText(statuses: string[], items: TaskSummary[]): string {
  const out: string[] = [];
  for (const status of statuses) {
    const col = items.filter((t) => t.status === status);
    out.push(`## ${status} (${col.length})`);
    out.push(...(col.length ? col.map((t) => `- ${taskLine(t)}`) : ["_Empty_"]));
    out.push("");
  }
  return out.join("\n").trimEnd();
}

export function searchText(results: SearchResult[]): string {
  if (!results.length) return "No matches.";
  return results
    .map((r) => {
      const st = r.status ? ` [${r.status}]` : "";
      const snip = r.snippet ? ` — ${r.snippet}` : "";
      return `${r.ref}${st} ${r.title} (${r.kind}${r.type ? `, ${r.type}` : ""}, ${r.space.name}${r.archived ? ", archived" : ""})${snip}`;
    })
    .join("\n");
}

export function milestoneLine(m: Milestone): string {
  return `${m.ref} ${m.title} · ${m.taskDone}/${m.taskTotal} done${m.dueDate ? ` · due ${m.dueDate}` : ""}${m.archivedAt ? " · archived" : ""} (${m.space.name})`;
}

export function docLine(d: DocumentSummary): string {
  return `${d.ref} ${d.title} (${d.space.name}, updated ${iso(d.updatedAt)})${d.archivedAt ? " · archived" : ""}`;
}

export function docText(d: DocumentFull): string {
  return `${docLine(d)}\n\n${d.body || "_Empty_"}`;
}

export function decisionLine(d: DecisionSummary): string {
  return `${d.ref} [${d.status}] ${d.title} (${d.space.name})${d.archivedAt ? " · archived" : ""}`;
}

export function decisionText(d: DecisionFull): string {
  return [
    decisionLine(d),
    ...section("Context", d.context),
    ...section("Decision", d.decision),
    ...section("Consequences", d.consequences),
  ].join("\n");
}

export function activityText(items: Activity[], nextBefore: number | null): string {
  if (!items.length) return "No activity.";
  const lines = items.map((a) => `${new Date(a.createdAt).toISOString().slice(0, 16).replace("T", " ")} ${a.actor}: ${a.summary}`);
  if (nextBefore) lines.push(`(more: before=${nextBefore})`);
  return lines.join("\n");
}

export function statisticsText(s: Statistics): string {
  const rows = (r: { name: string; count: number }[]) => r.map((x) => `${x.name} ${x.count}`).join(", ") || "none";
  return [
    `${s.total} tasks · ${s.completion.percent}% complete (${s.completion.done}/${s.completion.total})`,
    `By status: ${rows(s.byStatus)}`,
    `By type: ${rows(s.byType)}`,
    `By priority: ${rows(s.byPriority)}`,
    `Weekly created/completed: ${s.weekly.map((w) => `${w.weekStart} ${w.created}/${w.completed}`).join(" · ")}`,
    s.waiting.length ? `Waiting (${s.waiting.length}):\n${s.waiting.map((t) => `  ${taskLine(t)}`).join("\n")}` : "Waiting: none",
    s.oldestOpen.length ? `Oldest open:\n${s.oldestOpen.map((t) => `  ${taskLine(t)}`).join("\n")}` : "",
  ]
    .filter(Boolean)
    .join("\n");
}

export function deploymentLogText(items: DeploymentLogEntry[]): string {
  if (!items.length) return "No deploys recorded.";
  return items
    .map(
      (e) =>
        `${new Date(e.createdAt).toISOString().slice(0, 16).replace("T", " ")} ${e.task.ref} ${e.action === "deployed" ? "→" : "⟲"} ${e.environment}${e.version ? ` ${e.version}` : ""} by ${e.actor} · ${e.task.title}${e.note ? ` — ${e.note}` : ""}`,
    )
    .join("\n");
}

// ── Canvas (docs/canvas/SPEC.md 7.2) ─────────────────────────────────────────

const LIST_DESCRIPTION_MAX = 80;
const oneLine = (s: string) => s.replace(/\s+/g, " ").trim();
const cut = (s: string, max: number) => (s.length > max ? `${s.slice(0, max - 1)}…` : s);
const plural = (n: number, word: string) => `${n.toLocaleString("en-US")} ${word}${n === 1 ? "" : "s"}`;
const sizeText = (bytes: number) =>
  bytes < 1024 ? `${bytes} B` : bytes < 1_048_576 ? `${Math.round(bytes / 1024)} KB` : `${(bytes / 1_048_576).toFixed(1)} MB`;

/** `CV-3 "Shop UI changes" (Shop) 3 frames, 14 elements, 12 images (4.2 MB), seq 43, changed 2026-12-24 by owner. <description>` */
export function canvasLine(c: CanvasSummary): string {
  const description = oneLine(c.description);
  return [
    `${c.ref} "${oneLine(c.title).replaceAll('"', "'")}" (${c.space.name}${c.folder ? `, folder "${oneLine(c.folder).replaceAll('"', "'")}"` : ""}) ${plural(c.frameCount, "frame")}, ${plural(c.elementCount, "element")}, ` +
      `${c.imageCount > 0 ? `${plural(c.imageCount, "image")} (${sizeText(c.imageBytes)}), ` : ""}seq ${c.seq}, changed ${iso(c.updatedAt)} by ${c.updatedBy}${c.archivedAt ? ", archived" : ""}.`,
    c.frames ? `frames: ${c.frames.join(", ") || "none"}.` : "",
    cut(description, LIST_DESCRIPTION_MAX),
  ]
    .filter(Boolean)
    .join(" ");
}

export function canvasListText(items: CanvasSummary[]): string {
  return items.length ? items.map(canvasLine).join("\n") : "No canvases.";
}

/**
 * An outline as an MCP chat reads it. The service writes its "read one frame" hints as REST calls, and
 * a chat on MCP has `canvas_view`.
 */
export function mcpOutline(outline: string): string {
  return outline
    .replace(/^Read one frame: GET \/canvases\/\S+\/outline\?frame=<key>$/m, "Read one frame: canvas_view with frame: <key>")
    .replace(/Read the outline with frame=<key>\.$/, "Read the outline with canvas_view and frame: <key>.");
}

/** The `seq` on line 1 of an outline, which is the value a chat sends back as `if_seq`. */
export function outlineSeq(outline: string): number | null {
  const m = /^.* seq (\d+) · [\d,]+ frames? · [\d,]+ elements?$/.exec(outline.split("\n", 1)[0]);
  return m ? Number(m[1]) : null;
}

const versionNote = (r: OpsResponse) => (r.version ? ` Version ${r.version.id} saved first.` : "");
const withOutline = (head: string, r: OpsResponse) => (r.outline === undefined ? head : `${head}\n${mcpOutline(r.outline)}`);

/** `CV-3 seq 44: 1 created, 1 updated, 0 removed.` then the outline of the addressed frames, which ends with the warnings. */
export function opsText(ref: string, r: OpsResponse): string {
  return withOutline(
    `${ref} seq ${r.seq}: ${r.created.length} created, ${r.updated.length} updated, ${r.removed.length} removed.${versionNote(r)}`,
    r,
  );
}

/** `CV-3 seq 45: comparison cmp-T-12 in frame T-12 (assets 91 -> 92).` then the frame's outline. */
export function compareText(ref: string, r: CompareResponse): string {
  return withOutline(
    `${ref} seq ${r.seq}: comparison ${r.id} in frame ${r.frame} (assets ${r.assets.before} -> ${r.assets.after}).${versionNote(r)}`,
    r,
  );
}

/** `Asset 92: image/webp 1440x900, 179 KB.` */
export function assetText(a: CanvasAsset): string {
  const size = a.width && a.height ? ` ${a.width}x${a.height}` : "";
  return `Asset ${a.asset}: ${a.contentType}${size}, ${sizeText(a.size)}${a.reused ? " (already stored)" : ""}.`;
}

export function shareText(ref: string, share: { expiresAt: Date | string | null; existing?: boolean }, url: string): string {
  const expires = share.expiresAt ? `expires ${new Date(share.expiresAt).toISOString().slice(0, 16).replace("T", " ")} UTC` : "no expiry";
  return [`View link for ${ref}, ${expires}:`, url, "Add #frame=<key> to open one frame."].join("\n");
}

/** `13 "Before the checkout redesign" seq 43, 14 elements, 2026-12-24 by claude:shop` */
export function versionLine(v: CanvasVersion): string {
  const name = v.label === null ? `(automatic: ${v.reason})` : `"${oneLine(v.label).replaceAll('"', "'")}"`;
  return `${v.id} ${name} seq ${v.seq}, ${plural(v.elementCount, "element")}, ${iso(v.createdAt)} by ${v.actor}`;
}

export function versionListText(items: CanvasVersion[]): string {
  return items.length ? items.map(versionLine).join("\n") : "No versions.";
}

/** `CV-3 seq 43: 4 elements`, then one element per line as JSON. */
export function elementsText(ref: string, r: ElementsResult): string {
  return [
    `${ref} seq ${r.seq}: ${plural(r.elements.length, "element")}`,
    ...r.elements.map((e) => JSON.stringify(e)),
    ...(r.missing?.length ? [`Not on this canvas: ${r.missing.join(", ")}`] : []),
  ].join("\n");
}

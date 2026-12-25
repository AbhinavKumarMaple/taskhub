/**
 * The rules of the Versions panel that run in the browser (docs/canvas/SPEC.md 8.10): what a version
 * is called in the list and what a restore reports. No React and no server imports.
 */
import type { CanvasVersion, RestoreResult, VersionReason } from "@/lib/canvas/types";
import type { Activity } from "@/lib/types";

/** What every version action answers with: the list, newest first, and the last activity lines of the canvas. */
export type VersionsData = { versions: CanvasVersion[]; activity: Activity[] };

const BEFORE: Record<VersionReason, string> = {
  manual: "a save",
  frame_replace: "a frame replace",
  graph_replace: "a flowchart replace",
  compare_replace: "a comparison replace",
  layout: "a layout",
  bulk_remove: "a large removal",
  restore: "a restore",
  guest_edit: "edits through a link",
  share_freeze: "a frozen link",
};

/**
 * A named version shows its label. An automatic one says what it was taken before, and the copy a
 * restore takes is "Before your restore": restoring that one is how a restore is undone.
 */
export function versionTitle(v: Pick<CanvasVersion, "label" | "reason" | "actor">): string {
  if (v.label !== null) return v.label;
  if (v.reason === "restore") return "Before your restore";
  return `Automatic, before ${BEFORE[v.reason] ?? "a change"} by ${v.actor}`;
}

/** The `?version=` value as a version id, or null when it names none. */
export function versionParam(value: string | undefined): number | null {
  return value !== undefined && /^[1-9]\d{0,9}$/.test(value) ? Number(value) : null;
}

export type RestoreReport = {
  title: string;
  description?: string;
  /** False when the canvas already matched the version and nothing was written. */
  changed: boolean;
  /** The version to restore to take this restore back, or null when the canvas already matched. */
  undo: number | null;
};

/** What the toast says after a restore of `versionId` (5.12): how many elements were skipped, and how to undo. */
export function restoreReport(ref: string, versionId: number, result: RestoreResult): RestoreReport {
  const skipped = result.skipped.length;
  const skippedText = skipped ? `${skipped} ${skipped === 1 ? "element" : "elements"} could not be restored.` : undefined;
  if (result.restored.length + result.removed.length === 0)
    return { title: `${ref} already matches this version`, description: skippedText, changed: false, undo: null };
  return { title: `${ref} restored`, description: skippedText, changed: true, undo: result.backup.id === versionId ? null : result.backup.id };
}

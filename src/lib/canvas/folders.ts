/**
 * Canvas folders (docs/canvas/SPEC.md 5.17): a canvas is filed under one optional folder inside its
 * Space. A folder is only a name on the canvas row, so it exists while a canvas carries it. Pure
 * rules shared by the service, the Canvases list and the switcher on the canvas page.
 */
import type { SpaceRef } from "../types";
import { MAX_FOLDER } from "./limits";

/** `?folder=none` and `folder: "none"` in a list filter mean "canvases in no folder". */
export const NO_FOLDER = "none";
export const NO_FOLDER_LABEL = "No folder";

/**
 * A folder name as it is stored: trimmed, runs of white space made one space, and characters that
 * draw nothing taken out (control and format characters: zero-width space, soft hyphen, direction
 * marks), so two names that look the same are the same and a name is never blank on screen.
 * "" means no folder.
 */
export function normalizeFolder(name: string | null | undefined): string {
  return (name ?? "")
    .replace(/\s+/g, " ")
    .replace(/[\p{Cc}\p{Cf}]/gu, "")
    .replace(/ +/g, " ")
    .trim();
}

/** Two names are the same folder when their keys are equal: case is ignored. */
export function folderKey(name: string | null | undefined): string {
  return normalizeFolder(name).toLowerCase();
}

export const sameFolder = (a: string | null | undefined, b: string | null | undefined) => folderKey(a) === folderKey(b);

/** Why a name cannot be a folder, or null when it can. "" is fine: it means no folder. */
export function folderProblem(name: string): string | null {
  const n = normalizeFolder(name);
  if (n.length > MAX_FOLDER) return `A folder name can be at most ${MAX_FOLDER} characters.`;
  if (folderKey(n) === NO_FOLDER) return `A folder cannot be named "${n}". That word lists the canvases in no folder.`;
  return null;
}

const byName = (a: string, b: string) => a.localeCompare(b, undefined, { sensitivity: "base", numeric: true }) || (a < b ? -1 : a > b ? 1 : 0);

type Filed = { space: SpaceRef; folder: string };

export type FolderGroup<T> = {
  /** The folder's name, or "" for the canvases in no folder. */
  name: string;
  /** Stable across pages: `<space id>/<folder key>`. */
  key: string;
  canvases: T[];
};

export type SpaceGroup<T> = { space: SpaceRef; folders: FolderGroup<T>[]; total: number };

/**
 * Canvases by Space, then by folder. Spaces and folders are in name order, the canvases in no folder
 * come last, and inside a folder the canvases keep the order they came in (newest change first).
 * The first spelling met names a folder, should two spellings ever be stored.
 */
export function groupCanvases<T extends Filed>(canvases: readonly T[]): SpaceGroup<T>[] {
  const spaces = new Map<string, { space: SpaceRef; folders: Map<string, FolderGroup<T>> }>();
  for (const c of canvases) {
    let s = spaces.get(c.space.id);
    if (!s) spaces.set(c.space.id, (s = { space: c.space, folders: new Map() }));
    const key = folderKey(c.folder);
    let f = s.folders.get(key);
    if (!f) s.folders.set(key, (f = { name: normalizeFolder(c.folder), key: `${c.space.id}/${key}`, canvases: [] }));
    f.canvases.push(c);
  }
  return [...spaces.values()]
    .sort((a, b) => byName(a.space.name, b.space.name) || byName(a.space.id, b.space.id))
    .map(({ space, folders }) => {
      const list = [...folders.values()].sort((a, b) => (a.name === "" ? 1 : b.name === "" ? -1 : byName(a.name, b.name)));
      return { space, folders: list, total: list.reduce((n, f) => n + f.canvases.length, 0) };
    });
}

/** True when the Space files at least one canvas under a folder, so folder headings are worth showing. */
export const hasFolders = <T>(group: SpaceGroup<T>) => group.folders.some((f) => f.name !== "");

/**
 * The switcher's filter: every word must be in the ref, the title or the folder name, case ignored.
 * Folders left with no canvas are dropped.
 */
export function filterFolders<T extends { ref: string; title: string }>(folders: readonly FolderGroup<T>[], query: string): FolderGroup<T>[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return [...folders];
  return folders
    .map((f) => {
      const folder = f.name.toLowerCase();
      return { ...f, canvases: f.canvases.filter((c) => words.every((w) => `${c.ref} ${c.title}`.toLowerCase().includes(w) || folder.includes(w))) };
    })
    .filter((f) => f.canvases.length > 0);
}

/** Folder names of one Space for a picker, in name order, one spelling each. */
export function folderNames(folders: readonly { space: SpaceRef; name: string }[], spaceId: string | null | undefined): string[] {
  const seen = new Map<string, string>();
  for (const f of folders) {
    if (f.space.id !== spaceId || !f.name) continue;
    if (!seen.has(folderKey(f.name))) seen.set(folderKey(f.name), normalizeFolder(f.name));
  }
  return [...seen.values()].sort(byName);
}

/**
 * The sidebar's folder rows with the id and the newest element seq of each of their canvases, which is all the
 * browser needs to show a dot on a folder that holds unseen changes (8.18). Archived canvases are
 * left out, as they are from the counts.
 */
export function withFolderMarks<F extends { name: string }>(
  folders: readonly F[],
  canvases: readonly { id: number; elementSeq: number; folder: string; archivedAt?: Date | null }[],
): (F & { marks: [id: number, seq: number][] })[] {
  const byKey = new Map<string, [number, number][]>();
  for (const c of canvases) {
    if (c.archivedAt) continue;
    const key = folderKey(c.folder);
    byKey.set(key, [...(byKey.get(key) ?? []), [c.id, c.elementSeq]]);
  }
  return folders.map((f) => ({ ...f, marks: byKey.get(folderKey(f.name)) ?? [] }));
}

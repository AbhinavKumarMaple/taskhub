"use server";

import { headers } from "next/headers";
import type { CreateShareBody, OwnerShare, SharesData } from "@/components/canvas/share-logic";
import type { VersionsData } from "@/components/canvas/version-logic";
import type { Access, CanvasShare } from "@/lib/types";
import { runAction } from "@/server/actions";
import { baseUrlFromHeaders } from "@/server/curl-guide";
import * as svc from "@/server/service";
import { shareUrl } from "@/server/share-origin";

// Server Actions for the canvas itself (docs/canvas/SPEC.md 8.1): create, rename, move to a folder, archive,
// restore and delete, and the actions of the Versions panel (8.10) and the Share dialog (8.11). Elements go
// through the REST routes. A call from the canvas page passes `{ refresh: false }`, so the whole
// canvas is not rendered again, and the page updates from the result.

type Options = { refresh?: boolean };

export async function createCanvasAction(input: { spaceId: string; title: string; description?: string; folder?: string }) {
  return runAction((a) => svc.createCanvas(a, input).then((c) => ({ ref: c.ref })));
}

export async function renameCanvasAction(ref: string, input: { title?: string; description?: string }, opts: Options = {}) {
  return runAction((a) => svc.updateCanvas(a, ref, input).then((c) => ({ ref: c.ref, title: c.title, description: c.description })), opts);
}

/** Files the canvas under a folder of its Space. "" takes it out of its folder. */
export async function moveCanvasAction(ref: string, folder: string) {
  return runAction((a) => svc.updateCanvas(a, ref, { folder }).then((c) => ({ ref: c.ref, folder: c.folder })));
}

/** Renames a folder on every canvas of the Space that is in it. `to: ""` removes the folder and keeps the canvases. */
export async function renameFolderAction(input: { spaceId: string; from: string; to: string }) {
  return runAction((a) => svc.renameCanvasFolder(a, input).then((r) => ({ to: r.to, canvases: r.canvases })));
}

export async function archiveCanvasAction(ref: string, opts: Options = {}) {
  return runAction((a) => svc.archiveCanvas(a, ref).then((c) => ({ ref: c.ref })), opts);
}

export async function restoreCanvasAction(ref: string, opts: Options = {}) {
  return runAction((a) => svc.restoreCanvas(a, ref).then((c) => ({ ref: c.ref })), opts);
}

/** Archived canvases only. */
export async function deleteCanvasAction(ref: string) {
  return runAction((a) => svc.deleteCanvas(a, ref));
}

/**
 * "Remove unused images" on the Canvases page: the images of the focused Space (of every Space under
 * All Spaces) that nothing can bring back. Answers how many went and how many bytes that freed.
 */
export async function removeUnusedImagesAction() {
  return runAction((a) => svc.removeUnusedImages(a));
}

// ── Versions (8.10) ──────────────────────────────────────────────────────────

/** The list of the panel and the last 20 activity lines of the canvas. Every version action answers with it. */
async function versionsData(a: Access, ref: string): Promise<VersionsData> {
  const versions = await svc.listVersions(a, ref);
  // Activity rows carry the ref as it is stored, whatever case the caller wrote.
  const canvas = await svc.getCanvas(a, ref);
  const activity = await svc.listActivity(a, { entityRef: canvas.ref, limit: 20 });
  return { versions, activity: activity.items };
}

export async function loadVersionsAction(ref: string) {
  return runAction((a) => versionsData(a, ref), { refresh: false });
}

export async function saveVersionAction(ref: string, label: string, opts: Options = {}) {
  return runAction(async (a) => {
    const version = await svc.saveVersion(a, ref, { label });
    return { version, panel: await versionsData(a, ref) };
  }, opts);
}

export async function renameVersionAction(ref: string, id: number, label: string, opts: Options = {}) {
  return runAction(async (a) => {
    const version = await svc.renameVersion(a, ref, id, { label });
    return { version, panel: await versionsData(a, ref) };
  }, opts);
}

export async function deleteVersionAction(ref: string, id: number, opts: Options = {}) {
  return runAction(async (a) => {
    await svc.deleteVersion(a, ref, id);
    return { panel: await versionsData(a, ref) };
  }, opts);
}

/** `restore.backup` is the copy taken first: restoring that one takes this restore back. */
export async function restoreVersionAction(ref: string, id: number, opts: Options = {}) {
  return runAction(async (a) => {
    const restore = await svc.restoreVersion(a, ref, id);
    return { restore, panel: await versionsData(a, ref) };
  }, opts);
}

// ── Share links (8.11) ───────────────────────────────────────────────────────

const requestOrigin = async () => baseUrlFromHeaders(await headers());
const withUrl = (origin: string, share: CanvasShare): OwnerShare => ({ ...share, url: shareUrl(origin, share.path) });

/** Every link of the canvas with its absolute URL. Every share action answers with it. */
async function sharesData(a: Access, ref: string, origin: string): Promise<SharesData> {
  const now = new Date();
  const canvas = await svc.getCanvas(a, ref);
  const shares = await svc.listShares(a, ref, now);
  return { shares: shares.map((s) => withUrl(origin, s)), now, archived: canvas.archivedAt !== null };
}

export async function loadSharesAction(ref: string) {
  return runAction(async (a) => sharesData(a, ref, await requestOrigin()), { refresh: false });
}

/** `expiresIn: null` is a permanent link. `versionId` pins an existing version instead of a copy of now. */
export async function createShareAction(ref: string, input: CreateShareBody, opts: Options = {}) {
  return runAction(async (a) => {
    const origin = await requestOrigin();
    const { expiresIn, ...rest } = input;
    const share = await svc.createShare(a, ref, { ...rest, ...(expiresIn === null ? {} : { expiresIn }) });
    return { share: withUrl(origin, share), data: await sharesData(a, ref, origin) };
  }, opts);
}

/** `expiresIn` counts from now, and null makes the link permanent. A field that is left out stays as it is. */
export async function updateShareAction(ref: string, id: string, input: { label?: string; expiresIn?: number | null; directRequests?: boolean }, opts: Options = {}) {
  return runAction(async (a) => {
    const { label, expiresIn, directRequests } = input;
    await svc.updateShare(a, ref, id, {
      ...(label === undefined ? {} : { label }),
      ...(directRequests === undefined ? {} : { directRequests }),
      ...(expiresIn === undefined ? {} : expiresIn === null ? { expiresAt: null } : { expiresIn }),
    });
    return { data: await sharesData(a, ref, await requestOrigin()) };
  }, opts);
}

/** Cannot be undone. `removeImages` also takes the images an edit link uploaded off the canvas. */
export async function revokeShareAction(ref: string, id: string, input: { removeImages?: boolean; purgeRequests?: boolean } = {}, opts: Options = {}) {
  return runAction(async (a) => {
    const result = await svc.revokeShare(a, ref, id, { removeImages: input.removeImages === true, purgeRequests: input.purgeRequests === true });
    return { result, data: await sharesData(a, ref, await requestOrigin()) };
  }, opts);
}

/** Removes what a link's guests asked and no chat has taken (section 15). The link itself stays as it is. */
export async function purgeShareRequestsAction(ref: string, id: string, opts: Options = {}) {
  return runAction(async (a) => {
    const result = await svc.purgeShareRequests(a, ref, id);
    return { result, data: await sharesData(a, ref, await requestOrigin()) };
  }, opts);
}

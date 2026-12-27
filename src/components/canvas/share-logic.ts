/**
 * The rules of the Share dialog that run in the browser (docs/canvas/SPEC.md 8.11): how long a link
 * lasts, what the dialog says about a link, and what a Create sends. No React and no server imports.
 */
import type { CanvasShare, ShareMode } from "@/lib/canvas/types";

/** A link as the dialog holds it: the server added the absolute URL. */
export type OwnerShare = CanvasShare & { url: string };

/** What every share action answers with. `now` is the server's clock, so no phrase depends on the visitor's. */
export type SharesData = { shares: OwnerShare[]; now: Date; archived: boolean };

/** How many links are neither revoked nor expired, and how many of those can edit. The Share button shows it. */
export type LinkCounts = { active: number; edit: number };

/** The choices of "Link lasts". `seconds: null` is the permanent link. */
export const LINK_LASTS = [
  { key: "1h", label: "1 hour", seconds: 3600 },
  { key: "1d", label: "1 day", seconds: 86_400 },
  { key: "7d", label: "7 days", seconds: 604_800 },
  { key: "30d", label: "30 days", seconds: 2_592_000 },
  { key: "never", label: "Permanent (until you turn it off)", seconds: null },
] as const;
export type LastsKey = (typeof LINK_LASTS)[number]["key"];
export const DEFAULT_LASTS: LastsKey = "7d";

/** Seconds for the action, or null for a permanent link. */
export function lastsSeconds(key: LastsKey): number | null {
  return LINK_LASTS.find((l) => l.key === key)?.seconds ?? null;
}

/** The line under "Link lasts": which of the two kinds of link this will be. */
export function lastsNote(key: LastsKey, changing = false): string {
  const choice = LINK_LASTS.find((l) => l.key === key);
  if (!choice || choice.seconds === null) return "Permanent link. It never expires.";
  return `Temporary link. It stops working ${choice.label} ${changing ? "from now" : "after you create it"}.`;
}

/** What "Can edit" lets a visitor do, and what a permanent edit link adds to that. */
export function editWarning(mode: ShareMode, lasts: LastsKey | null): string | null {
  if (mode !== "edit") return null;
  const base = "Anyone with this link can change and delete things on this canvas and upload images. They cannot see anything else in Taskhub.";
  return lasts === "never" ? `${base} This link never expires. Anyone who gets it can change this canvas until you turn it off.` : base;
}

/**
 * What the dialog says about requests on a link that can ask or edit (section 15): who reads them
 * first. `warn` marks the line that says a guest's words reach the chat unread.
 */
export function requestsNote(mode: ShareMode, direct: boolean): { text: string; warn: boolean } | null {
  if (mode === "view") return null;
  if (direct)
    return {
      warn: true,
      text: "What a person with this link writes goes to the chat on your computer without you reading it first. The chat is told it comes from a guest, and what it writes back goes to you, not to the guest. Give this link only to people you trust.",
    };
  return { warn: false, text: mode === "ask" ? "People with this link can read the canvas and send requests about it. You read each request before the chat sees it." : "People with this link can also send requests to the chat. You read each request before the chat sees it." };
}

/**
 * `versionId` is set where the link is made for one version: it pins that version and is always a view
 * link. `direct` sends the requests of an ask or edit link to the chat without the owner's approval.
 */
export type CreateForm = { mode: ShareMode; lasts: LastsKey; label: string; freeze: boolean; versionId?: number; direct?: boolean };
export type CreateShareBody = { mode: ShareMode; label?: string; expiresIn: number | null; freeze?: boolean; versionId?: number; directRequests?: boolean };

/** What Create sends. A frozen link is always a view link, so the choice is dropped for "Can edit". */
export function createBody(form: CreateForm): CreateShareBody {
  const label = form.label.trim();
  const mode = form.versionId === undefined ? form.mode : "view";
  return {
    mode,
    ...(label ? { label } : {}),
    expiresIn: lastsSeconds(form.lasts),
    ...(form.versionId !== undefined ? { versionId: form.versionId } : mode === "view" && form.freeze ? { freeze: true } : {}),
    ...(mode !== "view" && form.direct ? { directRequests: true } : {}),
  };
}

/** The copied URL, opening at one frame when asked. */
export function withFrame(url: string, frame: string | null): string {
  return frame ? `${url}#frame=${encodeURIComponent(frame)}` : url;
}

export function linkCounts(shares: readonly Pick<CanvasShare, "status" | "mode">[]): LinkCounts {
  const active = shares.filter((s) => s.status === "active");
  return { active: active.length, edit: active.filter((s) => s.mode === "edit").length };
}

/**
 * A link with images of its own to take along when it is turned off: those in store whose bytes
 * first came through it. The offer and what a revoke removes are then the same images.
 */
export function canRemoveImages(share: Pick<CanvasShare, "mode" | "images">): boolean {
  return share.mode === "edit" && (share.images?.count ?? 0) > 0;
}

/** What the dialog says after a link was turned off. `asked` is true when its images were to go too. */
export function revokedNotice(result: { removedElements: number; removedAssets: number; purgedRequests?: number }, asked: boolean): string {
  const purged = result.purgedRequests ? ` ${purgedPhrase(result.purgedRequests)}` : "";
  // Elements, not images: one image of the link can show in several places on the canvas.
  const n = result.removedElements;
  if (n) return `${n === 1 ? "Link turned off. The element that showed its image was removed." : `Link turned off. ${n} elements that showed its images were removed.`}${purged}`;
  if (!asked) return `Link turned off.${purged}`;
  return `${result.removedAssets ? "Link turned off. Its images were no longer on the canvas, and their files are deleted." : "Link turned off. No image of this link was left to remove."}${purged}`;
}

/** `2 waiting requests were removed.` */
export function purgedPhrase(n: number): string {
  return n === 1 ? "1 waiting request was removed." : `${n} waiting requests were removed.`;
}

/** A link whose guests sent requests that still wait for the owner: they can be removed with the link, or on their own. */
export function waitingRequests(share: Pick<CanvasShare, "pendingRequests">): number {
  return share.pendingRequests ?? 0;
}

/** `requests go straight to the chat`, `2 requests wait for you`, or null for a view link and a link with nothing to say. */
export function requestsPhrase(share: Pick<CanvasShare, "mode" | "directRequests" | "pendingRequests">): string | null {
  if (share.mode === "view") return null;
  const n = waitingRequests(share);
  if (n) return n === 1 ? "1 request waits for you" : `${n} requests wait for you`;
  return share.directRequests ? "requests go straight to the chat" : null;
}

/** The name of a link in the list: the owner's label, or what kind of link it is. */
export function linkTitle(share: Pick<CanvasShare, "label" | "mode" | "frozen">): string {
  return share.label || (share.frozen ? "Frozen link" : share.mode === "edit" ? "Edit link" : share.mode === "ask" ? "Ask link" : "View link");
}

type When = Date | string | null;
const ms = (d: Date | string) => new Date(d).getTime();
const plural = (n: number, unit: string) => `${n} ${unit}${n === 1 ? "" : "s"}`;

/** `40 minutes`, `2 hours`, `6 days`: a length of time to the nearest whole unit. */
export function span(seconds: number): string {
  const s = Math.max(0, seconds);
  if (s < 60) return "less than a minute";
  const minutes = Math.round(s / 60);
  if (minutes < 60) return plural(minutes, "minute");
  const hours = Math.round(s / 3600);
  if (hours < 24) return plural(hours, "hour");
  return plural(Math.round(s / 86_400), "day");
}

const ago = (then: Date | string, now: Date) => {
  const s = (now.getTime() - ms(then)) / 1000;
  return s < 60 ? "just now" : `${span(s)} ago`;
};

/** `expires in 6 days`, `permanent`, `expired 2 days ago` or `turned off 3 hours ago`. */
export function expiryPhrase(share: Pick<CanvasShare, "status" | "expiresAt" | "revokedAt">, now: Date): string {
  if (share.status === "revoked") return share.revokedAt ? `turned off ${ago(share.revokedAt, now)}` : "turned off";
  if (!share.expiresAt) return "permanent";
  if (share.status === "expired") return `expired ${ago(share.expiresAt, now)}`;
  return `expires in ${span((ms(share.expiresAt) - now.getTime()) / 1000)}`;
}

/** `last opened 2 hours ago` or `never opened`. */
export function openedPhrase(lastUsedAt: When, now: Date): string {
  return lastUsedAt ? `last opened ${ago(lastUsedAt, now)}` : "never opened";
}

/** `last edit 2 hours ago` or `no edits yet`, for an edit link. Null for a view link. */
export function editedPhrase(share: Pick<CanvasShare, "mode" | "lastWriteAt">, now: Date): string | null {
  if (share.mode !== "edit") return null;
  return share.lastWriteAt ? `last edit ${ago(share.lastWriteAt, now)}` : "no edits yet";
}

/** The hint beside a URL the clipboard refused. */
export function copyHint(platform: string): string {
  return `Press ${/mac|iphone|ipad/i.test(platform) ? "Cmd" : "Ctrl"}+C to copy`;
}

/** Element ids (docs/canvas/SPEC.md 2.1): the pattern, generated ids, the guest rule and the case rule. */
import { MAX_ID_LENGTH } from "./limits";
import { ELEMENT_KINDS, type ElementKind } from "./types";

export const ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

/** `frame=none` means "loose elements" in queries, so no element may have this id. */
export const RESERVED_ID = "none";

export const ID_MESSAGE = `id must be 1 to ${MAX_ID_LENGTH} letters, digits, dots, dashes or underscores, starting with a letter or digit.`;
export const RESERVED_ID_MESSAGE = `"${RESERVED_ID}" cannot be used as an id`;

/** Why `id` cannot be an element id, or null when it can. */
export function idProblem(id: unknown): string | null {
  if (typeof id !== "string" || !ID_PATTERN.test(id)) return ID_MESSAGE;
  if (id === RESERVED_ID) return RESERVED_ID_MESSAGE;
  return null;
}

export function isValidId(id: unknown): id is string {
  return idProblem(id) === null;
}

const B32 = "abcdefghijklmnopqrstuvwxyz234567";
const GENERATED_LENGTH = 10;
const GENERATED = new RegExp(`^(${ELEMENT_KINDS.join("|")})-[a-z2-7]{${GENERATED_LENGTH}}$`);

/** `<kind>-<10 base32 chars>`, for example `note-k3f7a2mq7x`. Works on the server and in the browser. */
export function generateId(kind: ElementKind): string {
  const bytes = crypto.getRandomValues(new Uint8Array(GENERATED_LENGTH));
  let s = "";
  for (const b of bytes) s += B32[b & 31];
  return `${kind}-${s}`;
}

/** True when `id` has the generated form. With `kind`, the prefix must be that kind. */
export function isGeneratedId(id: string, kind?: ElementKind): boolean {
  const m = GENERATED.exec(id);
  return !!m && (kind === undefined || m[1] === kind);
}

/**
 * The id a share link may create: the generated form with the prefix of its kind, or the id of a
 * tombstone of the canvas, so "Put back" works. A guest can never take an id a chat will want.
 */
export function guestMayCreateId(id: string, kind: ElementKind, isTombstone: boolean): boolean {
  return isTombstone || isGeneratedId(id, kind);
}

/** Ids are ASCII, so lower case is enough to compare them without case. */
export function sameIdIgnoringCase(a: string, b: string): boolean {
  return a.toLowerCase() === b.toLowerCase();
}

/** A live id that equals `id` when case is ignored but is not `id` itself, or null. */
export function findCaseClash(id: string, liveIds: Iterable<string>): string | null {
  const lower = id.toLowerCase();
  for (const other of liveIds) if (other !== id && other.toLowerCase() === lower) return other;
  return null;
}

/** The ending of a not-found message when a live id differs only by case: ` Did you mean "T-12"?` */
export function didYouMean(id: string, liveIds: Iterable<string>): string {
  const clash = findCaseClash(id, liveIds);
  return clash ? ` Did you mean "${clash}"?` : "";
}

/**
 * Space focus: the one Space the signed-in web app shows, and the lock that hides every other Space
 * while the screen is shared. Pure rules shared by the server (`src/server/focus.ts`) and the sidebar.
 *
 * - `taskhub_space` remembers the chosen Space. Written by the browser, so it is not httpOnly.
 * - `taskhub_space_lock` holds the id of the locked Space. Written by the server only (httpOnly).
 */

export const FOCUS_COOKIE = "taskhub_space";
export const LOCK_COOKIE = "taskhub_space_lock";
export const FOCUS_MAX_AGE_S = 365 * 24 * 60 * 60;

/** The kinds of item that have a page of their own. */
export type ItemKind = "task" | "document" | "decision" | "canvas";

const SPACE_ID = /^sp_[a-z2-7]{10}$/;
export const isSpaceId = (s: string | null | undefined): s is string => !!s && SPACE_ID.test(s);

export type FocusInput = {
  /** `?space=` of the page. */
  param?: string | null;
  /** Value of the focus cookie. */
  cookie?: string | null;
  /** Value of the lock cookie. */
  lock?: string | null;
};

export type FocusState = {
  /** The focused Space, or null for All Spaces. */
  spaceId: string | null;
  /** "Hide other Spaces" is on. */
  locked: boolean;
  /** The focus cookie names a Space that is gone or archived: clear it. */
  staleCookie: boolean;
};

/**
 * Which Space is shown. `active` holds the ids of the Spaces that exist and are not archived.
 *
 * Locked: the locked Space, whatever the URL says. A lock whose Space is gone keeps the lock and
 * focuses nothing, so the app shows no Space at all instead of every Space.
 * Not locked: a valid `?space=`, else the cookie, else All Spaces.
 */
export function resolveFocus(input: FocusInput, active: ReadonlySet<string>): FocusState {
  const cookie = input.cookie || null;
  const staleCookie = cookie !== null && !(isSpaceId(cookie) && active.has(cookie));
  if (isSpaceId(input.lock)) {
    return { spaceId: active.has(input.lock) ? input.lock : null, locked: true, staleCookie };
  }
  if (isSpaceId(input.param) && active.has(input.param)) return { spaceId: input.param, locked: false, staleCookie };
  return { spaceId: staleCookie ? null : cookie, locked: false, staleCookie };
}

/** One cookie out of a `Cookie` header or `document.cookie`. */
export function cookieValue(header: string | null | undefined, name: string): string | undefined {
  if (!header) return undefined;
  for (const part of header.split(";")) {
    const i = part.indexOf("=");
    if (i < 0) continue;
    if (part.slice(0, i).trim() !== name) continue;
    try {
      return decodeURIComponent(part.slice(i + 1).trim());
    } catch {
      return undefined;
    }
  }
  return undefined;
}

/** `?space=` of a URL (a Referer header), or undefined. */
export function spaceParamOf(url: string | null | undefined): string | undefined {
  if (!url) return undefined;
  try {
    return new URL(url, "http://taskhub.invalid").searchParams.get("space") ?? undefined;
  } catch {
    return undefined;
  }
}

/** `document.cookie` assignment that remembers `spaceId`, or forgets the focus when it is null. */
export function focusCookieString(spaceId: string | null, secure: boolean): string {
  const tail = `; Path=/; SameSite=Lax${secure ? "; Secure" : ""}`;
  return spaceId ? `${FOCUS_COOKIE}=${spaceId}; Max-Age=${FOCUS_MAX_AGE_S}${tail}` : `${FOCUS_COOKIE}=; Max-Age=0${tail}`;
}

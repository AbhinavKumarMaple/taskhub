/**
 * Space focus on the server: the ONE place the signed-in web app decides which Space it shows.
 *
 * Every (app) page calls `requireFocus(searchParams)` and every Server Action runs through
 * `runAction` (which calls `actionFocus()`). Both hand back an `Access` that is already narrowed to
 * the focused Space, so a service call cannot return another Space's rows even when the caller
 * forgets to filter. `src/server/focus-guard.test.ts` fails when a page skips this.
 *
 * The agent API, MCP and share pages do not come through here: they are scoped by Space keys.
 */
import { cache } from "react";
import { cookies, headers } from "next/headers";
import {
  FOCUS_COOKIE,
  FOCUS_MAX_AGE_S,
  LOCK_COOKIE,
  resolveFocus,
  spaceParamOf,
  type FocusInput,
  type FocusState,
  type ItemKind,
} from "@/lib/focus";
import type { SearchParamsRecord } from "@/lib/nav";
import { param } from "@/lib/nav";
import type { Access, SpaceRef } from "@/lib/types";
import { OWNER_ACCESS, requireOwner } from "./auth";
import { isAppError } from "./errors";
import { getCanvas, getDecision, getDocument, getTask, listSpaceRefs } from "./service";
import { isProduction } from "./session";

export type Focus = FocusState & {
  /** Owner Access narrowed to the focused Space (every Space when nothing is focused). Use it for every read and write. */
  access: Access;
  /** The focused Space. */
  space: SpaceRef | null;
  /** The focused Space id for links and props (`undefined` = All Spaces). */
  id: string | undefined;
  /** `spaces` filter for service calls. */
  spaces: string[] | undefined;
  /** The Spaces the page may name: only the focused one while a Space is focused, else every active Space. */
  visible: SpaceRef[];
  /** Every active Space. Only for the switcher, the Spaces page and Connect, and never while locked (then it is `visible`). */
  switchable: SpaceRef[];
};

/** Owner Access for exactly these Spaces. */
export function focusedAccess(spaceIds: string[]): Access {
  return { actor: "owner", spaces: spaceIds, owner: true };
}

/** Pure: the Focus for these cookies and this list of active Spaces. */
export function buildFocus(input: FocusInput, active: SpaceRef[]): Focus {
  const state = resolveFocus(input, new Set(active.map((s) => s.id)));
  const space = active.find((s) => s.id === state.spaceId) ?? null;
  const focused = space !== null || state.locked;
  const visible = focused ? (space ? [space] : []) : active;
  return {
    ...state,
    access: focused ? focusedAccess(space ? [space.id] : []) : OWNER_ACCESS,
    space,
    id: space?.id,
    spaces: space ? [space.id] : undefined,
    visible,
    switchable: state.locked ? visible : active,
  };
}

/** Active Spaces, read once per request (the layout and the page share it). */
const activeSpaces = cache(async (): Promise<SpaceRef[]> =>
  (await listSpaceRefs(OWNER_ACCESS)).filter((s) => !s.archived).map(({ id, name, color }) => ({ id, name, color })),
);

async function focusFor(spaceParam: string | undefined): Promise<Focus> {
  await requireOwner();
  const store = await cookies();
  return buildFocus(
    { param: spaceParam, cookie: store.get(FOCUS_COOKIE)?.value, lock: store.get(LOCK_COOKIE)?.value },
    await activeSpaces(),
  );
}

/**
 * Owner session (or redirect to /login) plus the Space focus of this page. Call it first in every
 * (app) page with the page's search params; the layout, which has none, passes nothing.
 */
export function requireFocus(sp?: SearchParamsRecord): Promise<Focus> {
  return focusFor(param(sp, "space"));
}

/**
 * The same for a Server Action: the page the action was called from is its Referer, so two tabs on
 * two Spaces each act in their own. Without a Referer the cookie decides.
 */
export async function actionFocus(): Promise<Focus> {
  return focusFor(spaceParamOf((await headers()).get("referer")));
}

const cookieOptions = (httpOnly: boolean) => ({
  httpOnly,
  sameSite: "lax" as const,
  secure: isProduction(),
  path: "/",
  maxAge: FOCUS_MAX_AGE_S,
});

/** Remember (or forget) the focused Space. Server Actions and route handlers only. */
export async function writeFocusCookie(spaceId: string | null) {
  const store = await cookies();
  if (spaceId) store.set(FOCUS_COOKIE, spaceId, cookieOptions(false));
  else store.delete(FOCUS_COOKIE);
}

/** Turn "Hide other Spaces" on for a Space, or off with null. Server Actions and route handlers only. */
export async function writeLockCookie(spaceId: string | null) {
  const store = await cookies();
  if (spaceId) store.set(LOCK_COOKIE, spaceId, cookieOptions(true));
  else store.delete(LOCK_COOKIE);
}

export type { ItemKind };

/** The Space of an item, looked up with full owner access. Never render anything else about it. */
export async function findItemSpace(kind: ItemKind, ref: string): Promise<string | null> {
  try {
    const item =
      kind === "task"
        ? await getTask(OWNER_ACCESS, ref)
        : kind === "document"
          ? await getDocument(OWNER_ACCESS, ref)
          : kind === "decision"
            ? await getDecision(OWNER_ACCESS, ref)
            : await getCanvas(OWNER_ACCESS, ref);
    return item.space.id;
  } catch (err) {
    if (isAppError(err) && (err.code === "not_found" || err.code === "invalid")) return null;
    throw err;
  }
}

/** True when a ref the focus could not read exists in a Space the focus leaves out. */
export async function isInAnotherSpace(focus: Focus, kind: ItemKind, ref: string): Promise<boolean> {
  if (focus.access.spaces === "all") return false;
  const spaceId = await findItemSpace(kind, ref);
  return spaceId !== null && spaceId !== focus.id;
}

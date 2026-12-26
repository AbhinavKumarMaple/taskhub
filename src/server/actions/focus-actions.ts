"use server";

import { refresh } from "next/cache";
import { redirect } from "next/navigation";
import { canvasHref, decisionHref, documentHref, taskHref } from "@/lib/nav";
import type { ActionResult } from "@/server/actions";
import type { ItemKind } from "@/lib/focus";
import { actionFocus, findItemSpace, writeFocusCookie, writeLockCookie } from "@/server/focus";

// Server Actions for the Space focus: the "Hide other Spaces" lock and the two buttons of the
// "This item is in another Space" page. Choosing a Space in the switcher needs none: the browser
// writes the focus cookie itself (src/components/shell/space-focus.ts).

/**
 * Turn "Hide other Spaces" on for the focused Space, or off. Off keeps the Space focused.
 * The page re-renders in the same round trip, so the other Spaces leave (or return to) what the
 * browser holds.
 */
export async function setSpaceLockAction(on: boolean): Promise<ActionResult> {
  const focus = await actionFocus();
  if (on) {
    if (!focus.id) return { ok: false, code: "invalid", error: "Choose a Space first, then hide the others." };
    await writeFocusCookie(focus.id);
    await writeLockCookie(focus.id);
  } else {
    await writeLockCookie(null);
    // A lock whose Space is gone leaves nothing to stay focused on.
    if (focus.locked) await writeFocusCookie(focus.id ?? null);
  }
  refresh();
  return { ok: true, data: undefined };
}

const ITEM_HREF: Record<ItemKind, (ref: string, space: string) => string> = {
  task: taskHref,
  document: documentHref,
  decision: decisionHref,
  canvas: canvasHref,
};

/**
 * "Switch to its Space" on the page shown for another Space's item: focus that Space and open the
 * item. Refused while "Hide other Spaces" is on.
 */
export async function switchToItemSpaceAction(kind: ItemKind, ref: string): Promise<ActionResult> {
  const focus = await actionFocus();
  if (focus.locked) return { ok: false, code: "conflict", error: "Show all Spaces first." };
  if (!(kind in ITEM_HREF)) return { ok: false, code: "invalid", error: "Unknown kind" };
  const spaceId = await findItemSpace(kind, ref);
  if (!spaceId) return { ok: false, code: "not_found", error: "This item no longer exists." };
  await writeFocusCookie(spaceId);
  redirect(ITEM_HREF[kind](ref, spaceId));
}

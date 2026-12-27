/**
 * Whether the panels beside a canvas are open (docs/canvas/SPEC.md 8.3). Both choices are kept per
 * browser in `localStorage`, for every canvas. The functions here are pure: the shell passes in what it
 * read from storage and from the media queries.
 */

/** `localStorage` key of the outline's state: "open" or "closed". */
export const OUTLINE_PREF_KEY = "canvas.outline";
/** `localStorage` key of the inspector's state: "open" or "closed" (collapsed). */
export const INSPECTOR_PREF_KEY = "canvas.inspector";

/** What this browser remembers for a panel. Null: nothing yet, so the default for the width applies. */
export type PanelPref = "open" | "closed" | null;

/** Reads a stored value. Anything that is not one of the two words counts as nothing stored. */
export function readPanelPref(raw: string | null | undefined): PanelPref {
  return raw === "open" || raw === "closed" ? raw : null;
}

export type OutlineState = {
  /** A choice that holds for this page only: a panel opened or closed by the page, or by hand below 1024 px. */
  session: boolean | null;
  pref: PanelPref;
  /** From 1280 px. */
  wide: boolean;
  /** From 1024 px: the panels sit beside the canvas. */
  beside: boolean;
};

/**
 * The outline is open when this page says so, else when the browser remembers it open, else from
 * 1280 px. Below 1024 px it floats over the canvas, so it starts closed there whatever is remembered.
 */
export function outlineIsOpen({ session, pref, wide, beside }: OutlineState): boolean {
  if (session !== null) return session;
  if (!beside) return false;
  return pref === null ? wide : pref === "open";
}

/**
 * What a press on the outline's toggle, its Close button or its shortcut stores. Beside the canvas the
 * choice is remembered and the page's own choice ends. Below 1024 px it holds for this page only.
 */
export function outlineToggled(open: boolean, beside: boolean): { pref: Exclude<PanelPref, null> | undefined; session: boolean | null } {
  return beside ? { pref: open ? "open" : "closed", session: null } : { pref: undefined, session: open };
}

/** A collapsed inspector does not open on selection. Below 1280 px it starts collapsed. */
export function inspectorIsCollapsed(pref: PanelPref, wide: boolean): boolean {
  return pref === null ? !wide : pref === "closed";
}

export type InspectorState = {
  /** The selected ids joined, "" for no selection. */
  selectedKey: string;
  beside: boolean;
  collapsed: boolean;
  /** The selection the inspector was opened for by hand (Details, a chart's data). */
  opened: string | null;
  /** The selection it was closed for by hand. */
  closed: string | null;
};

/**
 * Whether the inspector shows for this selection. Beside the canvas and not collapsed, it opens on
 * every selection it was not closed for. Collapsed, or below 1024 px, it shows only for the selection
 * it was asked for.
 */
export function inspectorShows({ selectedKey, beside, collapsed, opened, closed }: InspectorState): boolean {
  if (selectedKey === "") return false;
  return beside && !collapsed ? closed !== selectedKey : opened === selectedKey;
}

type KeyLike = { code: string; altKey: boolean; ctrlKey: boolean; metaKey: boolean; shiftKey: boolean };

/** Alt+O is the outline and Alt+I the inspector. Read from `code`: on a Mac, Option changes `key`. */
export function panelShortcut(e: KeyLike): "outline" | "inspector" | null {
  if (!e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return null;
  return e.code === "KeyO" ? "outline" : e.code === "KeyI" ? "inspector" : null;
}

/** Alt+N goes to the next unseen change and Alt+Shift+N to the previous one (8.18). Read from `code`, as above. */
export function unseenShortcut(e: KeyLike): "next" | "previous" | null {
  if (!e.altKey || e.ctrlKey || e.metaKey || e.code !== "KeyN") return null;
  return e.shiftKey ? "previous" : "next";
}

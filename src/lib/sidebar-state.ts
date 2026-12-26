/**
 * The collapsed state of the main sidebar: pure helpers shared by the server layout and the client shell.
 * The state lives in localStorage and is mirrored on <html data-sidebar="collapsed"> before paint, so the
 * prerendered shell (cacheComponents) never has to read a cookie and the page never flashes.
 */

export const SIDEBAR_KEY = "taskhub-sidebar";
export const SIDEBAR_COLLAPSED = "collapsed";
export const SIDEBAR_EXPANDED = "expanded";

/** The sidebar has two forms only from this width up; below it is an overlay drawer. */
export const SIDEBAR_RAIL_QUERY = "(min-width: 1024px)";

/** Shown beside the toggle and in the command palette. */
export const SIDEBAR_SHORTCUT_LABEL = "⌘B";

/** Inline, runs before the sidebar is painted: marks <html> when the saved state is collapsed. */
export const SIDEBAR_SCRIPT = `(function(){try{if(localStorage.getItem('${SIDEBAR_KEY}')==='${SIDEBAR_COLLAPSED}')document.documentElement.dataset.sidebar='${SIDEBAR_COLLAPSED}';}catch(e){}})();`;

/** A stored value is collapsed only when it says so; anything else (missing, garbled) is expanded. */
export function isCollapsedValue(value: string | null | undefined): boolean {
  return value === SIDEBAR_COLLAPSED;
}

export function sidebarValue(collapsed: boolean): string {
  return collapsed ? SIDEBAR_COLLAPSED : SIDEBAR_EXPANDED;
}

/** What the toggle does next, as its name. */
export function sidebarToggleLabel(collapsed: boolean): string {
  return collapsed ? "Expand sidebar" : "Collapse sidebar";
}

type KeyLike = { key: string; metaKey: boolean; ctrlKey: boolean; altKey: boolean; shiftKey: boolean };

/** Cmd+B or Ctrl+B, with no other modifier. */
export function isSidebarShortcut(e: KeyLike): boolean {
  return (e.metaKey || e.ctrlKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "b";
}

const TYPING_SELECTOR = 'input, textarea, select, [contenteditable]:not([contenteditable="false"])';

/** True when the event comes from a field that takes text itself (there Cmd+B may mean bold). */
export function isTypingTarget(target: unknown): boolean {
  if (typeof target !== "object" || target === null) return false;
  const el = target as { closest?: (selector: string) => unknown; isContentEditable?: boolean };
  if (el.isContentEditable === true) return true;
  return typeof el.closest === "function" && el.closest(TYPING_SELECTOR) != null;
}

export const THEME_CYCLE = ["light", "system", "dark"] as const;
type CyclePref = (typeof THEME_CYCLE)[number];

/** The theme after this one, for the single cycling button of the collapsed sidebar. */
export function nextThemePref(pref: CyclePref): CyclePref {
  return THEME_CYCLE[(THEME_CYCLE.indexOf(pref) + 1) % THEME_CYCLE.length];
}

"use client";

import { useSyncExternalStore } from "react";
import { isCollapsedValue, SIDEBAR_COLLAPSED, SIDEBAR_KEY, SIDEBAR_RAIL_QUERY, sidebarValue } from "@/lib/sidebar-state";

/**
 * The collapsed state at run time. <html data-sidebar> is what the CSS reads, so it is also what
 * React reads; localStorage keeps it across reloads (the inline SIDEBAR_SCRIPT applies it before paint).
 */

/** The theme control of each form: the checked radio of the expanded one, the cycling button of the rail. */
const THEME_CONTROLS = '#app-sidebar [role="radio"][aria-checked="true"], #app-sidebar [data-theme-cycle]';

function stored(): boolean {
  try {
    return isCollapsedValue(localStorage.getItem(SIDEBAR_KEY));
  } catch {
    return false;
  }
}

function apply(collapsed: boolean) {
  const root = document.documentElement;
  if (collapsed) root.dataset.sidebar = SIDEBAR_COLLAPSED;
  else delete root.dataset.sidebar;
}

const read = () => document.documentElement.dataset.sidebar === SIDEBAR_COLLAPSED;

const listeners = new Set<() => void>();
const notify = () => listeners.forEach((l) => l());

function subscribe(cb: () => void) {
  // After a client-side navigation into the app (sign-in) the inline script has not run: catch up once.
  if (listeners.size === 0 && stored() !== read()) apply(stored());
  listeners.add(cb);
  const onStorage = (e: StorageEvent) => {
    if (e.key !== null && e.key !== SIDEBAR_KEY) return;
    apply(stored());
    cb();
  };
  window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(cb);
    window.removeEventListener("storage", onStorage);
  };
}

export function setSidebarCollapsed(collapsed: boolean) {
  try {
    localStorage.setItem(SIDEBAR_KEY, sidebarValue(collapsed));
  } catch {}
  const focused = document.activeElement;
  apply(collapsed);
  notify();
  // The two forms swap the theme control; focus on the one that just went away moves to the other.
  if (focused instanceof HTMLElement && focused.closest("#app-sidebar") && focused.getClientRects().length === 0) {
    const shown = [...document.querySelectorAll<HTMLElement>(THEME_CONTROLS)].find((el) => el.getClientRects().length > 0);
    (shown ?? document.querySelector<HTMLElement>("#app-sidebar [aria-controls='app-sidebar']"))?.focus();
  }
}

export function toggleSidebar() {
  setSidebarCollapsed(!read());
}

/** True when the window is wide enough for the sidebar to sit beside the page (not the drawer). */
export function sidebarIsDocked(): boolean {
  return window.matchMedia(SIDEBAR_RAIL_QUERY).matches;
}

/** Whether the sidebar is collapsed to its icon rail. Expanded on the server and until hydration. */
export function useSidebarCollapsed(): boolean {
  return useSyncExternalStore(subscribe, read, () => false);
}

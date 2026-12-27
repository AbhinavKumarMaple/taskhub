"use client";

import { useLayoutEffect, useSyncExternalStore } from "react";

/*
 * The canvas folders listed under Canvases in the sidebar. The layout that renders the sidebar does
 * not know which Space a tab is focused on (it has no search params), so it would have to send the
 * folder names of every Space. Instead the Canvases pages, which do know, hand the focused Space's
 * folders over with <SidebarCanvasFolders>, and no other Space's folder name is sent to the browser.
 */

/** `marks` holds the id and the newest element seq of each canvas of the folder, for the dot of unseen changes (docs/canvas/SPEC.md 8.18). */
export type SidebarFolder = { name: string; canvases: number; marks?: [id: number, elementSeq: number][] };
type Held = { spaceId: string; folders: SidebarFolder[] } | null;

let held: Held = null;
const listeners = new Set<() => void>();
const set = (next: Held) => {
  held = next;
  listeners.forEach((l) => l());
};
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => {
    listeners.delete(l);
  };
};

/** The folders the open Canvases page handed over, when they belong to `spaceId`. */
export function useSidebarCanvasFolders(spaceId: string | undefined): SidebarFolder[] {
  const now = useSyncExternalStore(
    subscribe,
    () => held,
    () => null,
  );
  return now && now.spaceId === spaceId ? now.folders : NONE;
}
const NONE: SidebarFolder[] = [];

/** Rendered by a Canvases page of one focused Space: its folders, for the sidebar. Draws nothing. */
export function SidebarCanvasFolders({ spaceId, folders }: { spaceId: string; folders: SidebarFolder[] }) {
  // The list is new on every render of the page; its text says whether anything changed.
  const key = JSON.stringify(folders);
  useLayoutEffect(() => {
    const mine = { spaceId, folders: JSON.parse(key) as SidebarFolder[] };
    set(mine);
    return () => {
      if (held === mine) set(null);
    };
  }, [spaceId, key]);
  return null;
}

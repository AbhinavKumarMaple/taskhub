"use client";

import { useMemo, useSyncExternalStore } from "react";
import { cn } from "@/lib/cn";
import { badgeLabel, badgeOf, badgeText, decodeIndex, sumBadges, type SeenBadge, type SeenIndex } from "@/lib/canvas/seen";
import { readSeenIndex, SEEN_INDEX_EVENT } from "./seen-tracker";

/*
 * The mark the lists show on a canvas that holds something this browser has not seen (docs/canvas/
 * SPEC.md 8.18): the Canvases page and its folder groups, the sidebar's folder rows and the switcher
 * on a canvas. It is worked out in the browser from what the list already holds (each canvas's id and
 * the highest seq of its elements) and one `localStorage` entry, so a list asks the server for nothing more, and a canvas the
 * server did not send (a Space the focus hides) has no mark to show.
 */

function subscribe(listener: () => void) {
  window.addEventListener("storage", listener);
  window.addEventListener(SEEN_INDEX_EVENT, listener);
  return () => {
    window.removeEventListener("storage", listener);
    window.removeEventListener(SEEN_INDEX_EVENT, listener);
  };
}

/** What this browser knows of each canvas it has opened. Empty on the server and in the first render. */
export function useSeenIndex(): SeenIndex {
  const raw = useSyncExternalStore(subscribe, readSeenIndex, () => "");
  return useMemo(() => decodeIndex(raw), [raw]);
}

/** A canvas as a list knows it: its id and the highest seq of its elements. */
export type SeenListed = { id: number; elementSeq: number };

/** The mark for one canvas, or for several as one (a folder, a Space). */
export const badgeFor = (index: SeenIndex, canvases: readonly SeenListed[]): SeenBadge | null =>
  sumBadges(canvases.map((c) => badgeOf(index, String(c.id), c.elementSeq)));

/**
 * A dot in the accent colour, with the number of unseen changes when it is known. Nothing for no
 * mark. `dot` shows the dot alone, where another number stands right beside it (the sidebar's folder
 * rows). `pill` sets it apart from a count before it (the headings of a folder and a Space).
 */
export function UnseenBadge({ badge, variant = "count", className }: { badge: SeenBadge | null; variant?: "count" | "dot" | "pill"; className?: string }) {
  if (!badge) return null;
  const text = variant === "dot" ? "" : variant === "pill" ? (badge.count ? `${badgeText(badge)} unseen` : "new") : badgeText(badge);
  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center gap-1 text-[11px] leading-4 font-medium tabular-nums text-accent",
        variant === "pill" && "rounded-full bg-accent-soft px-1.5 text-accent-soft-fg",
        className,
      )}
      title={badgeLabel(badge)}
    >
      <span aria-hidden className="size-1.5 rounded-full bg-accent" />
      {text && <span aria-hidden>{text}</span>}
      <span className="sr-only">, {badgeLabel(badge)}</span>
    </span>
  );
}

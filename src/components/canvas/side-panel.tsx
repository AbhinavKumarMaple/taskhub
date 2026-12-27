"use client";

import { PanelRightClose, X } from "lucide-react";
import type { ReactNode } from "react";
import { cn } from "@/lib/cn";

/**
 * A panel beside the canvas (docs/canvas/SPEC.md 8.3). It is never modal: no backdrop and no focus
 * trap, so the canvas behind it stays usable. From 1024 px it sits beside the canvas. Below that it
 * floats over the canvas edge, and with `drawer` it becomes a bottom drawer below 768 px. Escape
 * closes it, and the page then returns focus to the canvas.
 */
export function SidePanel({
  id,
  label,
  side,
  drawer,
  onClose,
  onCollapse,
  children,
}: {
  /** For the `aria-controls` of the top bar's toggle. */
  id?: string;
  label: string;
  side: "left" | "right";
  /** Below 768 px: fixed to the bottom at half the height, as the outline is. */
  drawer?: boolean;
  onClose: () => void;
  /**
   * When given, the header's button collapses the panel for good instead of closing it for now.
   * Escape still calls `onClose`.
   */
  onCollapse?: () => void;
  children: ReactNode;
}) {
  const name = `${onCollapse ? "Collapse" : "Close"} ${label.toLowerCase()}`;
  return (
    <aside
      id={id}
      aria-label={label}
      data-cv-region=""
      // What floats over the canvas hides it: an unseen element under this panel is not in view (8.18).
      data-cv-covers=""
      onKeyDown={(e) => {
        if (e.key !== "Escape" || e.defaultPrevented) return;
        e.preventDefault();
        onClose();
      }}
      className={cn(
        "z-30 flex flex-col bg-surface",
        // Floating over the canvas edge, 280 px wide.
        "absolute inset-y-0 w-[280px] max-w-full shadow-[var(--shadow-pop)]",
        side === "left" ? "left-0 border-r border-border" : "right-0 border-l border-border",
        drawer && "max-md:fixed max-md:inset-x-0 max-md:top-auto max-md:bottom-0 max-md:h-[50dvh] max-md:w-auto max-md:border-t max-md:border-r-0",
        // Beside the canvas.
        "lg:static lg:shrink-0 lg:shadow-none",
      )}
    >
      <div className="flex h-10 shrink-0 items-center gap-2 border-b border-border pr-1.5 pl-3">
        <div className="min-w-0 flex-1 truncate text-[13px] font-semibold">{label}</div>
        <button
          type="button"
          onClick={onCollapse ?? onClose}
          aria-label={name}
          title={name}
          className="inline-flex size-7 items-center justify-center rounded-md text-fg-subtle hover:bg-surface-2 hover:text-fg pointer-coarse:size-10"
        >
          {onCollapse ? <PanelRightClose className="size-4" aria-hidden /> : <X className="size-4" aria-hidden />}
        </button>
      </div>
      <div className="flex min-h-0 flex-1 flex-col">{children}</div>
    </aside>
  );
}

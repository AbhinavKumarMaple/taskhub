"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { Dialog } from "@/components/ui/dialog";
import { cn } from "@/lib/cn";
import { useRestoreFocus } from "./use-restore-focus";

/**
 * Clips a note at its box. When text is cut off it fades the last 24 px and adds a "More" button
 * that opens the whole note (docs/canvas/SPEC.md 8.16). Without JavaScript the note is just clipped.
 */
export function NoteClip({ children, className }: { children: ReactNode; className?: string }) {
  const box = useRef<HTMLDivElement>(null);
  const [clipped, setClipped] = useState(false);
  const [open, setOpen] = useState(false);
  const remember = useRestoreFocus(open);

  useEffect(() => {
    const el = box.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => setClipped(el.scrollHeight > el.clientHeight + 1));
    ro.observe(el);
    if (el.firstElementChild) ro.observe(el.firstElementChild);
    return () => ro.disconnect();
  }, []);

  return (
    <div className="relative h-full w-full">
      <div ref={box} className={cn("h-full w-full overflow-hidden", clipped && "cv-note-fade", className)}>
        {children}
      </div>
      {clipped && (
        <button
          type="button"
          onClick={(e) => {
            remember(e.currentTarget);
            setOpen(true);
          }}
          aria-label="More: show the whole note"
          className="cv-control cv-near absolute right-1 bottom-1 inline-flex origin-bottom-right items-center justify-center rounded-md border border-border bg-surface px-1.5 text-[11px] font-medium text-fg-muted shadow-sm hover:bg-surface-2 hover:text-fg"
        >
          More
        </button>
      )}
      {open && (
        <Dialog open onClose={() => setOpen(false)} title="Note" size="lg">
          <div className="pb-3 text-[14px]">{children}</div>
        </Dialog>
      )}
    </div>
  );
}

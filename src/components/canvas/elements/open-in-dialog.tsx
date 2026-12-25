"use client";

import { useState, type ReactNode } from "react";
import { Dialog } from "@/components/ui/dialog";
import { cn } from "@/lib/cn";
import { useRestoreFocus } from "./use-restore-focus";

/** A button laid over an element that opens `children` in a dialog. Used where the canvas is too far out to read. */
export function OpenInDialog({ label, title, children, className }: { label: string; title: string; children: ReactNode; className?: string }) {
  const [open, setOpen] = useState(false);
  const remember = useRestoreFocus(open);
  return (
    <>
      <button
        type="button"
        aria-label={label}
        onClick={(e) => {
          remember(e.currentTarget);
          setOpen(true);
        }}
        className={cn("cursor-zoom-in", className)}
      />
      {open && (
        <Dialog open onClose={() => setOpen(false)} title={title} size="lg">
          {children}
        </Dialog>
      )}
    </>
  );
}

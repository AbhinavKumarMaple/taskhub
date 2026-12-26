"use client";

import { useEffect, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import type { Box, Point } from "@/lib/canvas/geometry";

/** A drag shorter than this, in screen pixels a side, is a slip of the hand and picks nothing. */
const MIN_DRAG = 8;

/**
 * "Export area" (docs/canvas/SPEC.md 8.19): a layer over the canvas on which the pointer drags a
 * rectangle. It works the same over the static view and over the editor, because neither sees the
 * drag. Escape and the Cancel button leave it. The keyboard route to the same result is the Area
 * fields of the Export dialog, which this layer says when it takes the focus.
 */
export function AreaPicker({
  toCanvas,
  onPick,
  onCancel,
}: {
  /** A point of the window in canvas coordinates. */
  toCanvas: (client: Point) => Point;
  onPick: (box: Box) => void;
  onCancel: () => void;
}) {
  const layer = useRef<HTMLDivElement>(null);
  const start = useRef<{ x: number; y: number; id: number } | null>(null);
  /** The rectangle being dragged, measured from the layer's corner. */
  const [drag, setDrag] = useState<{ left: number; top: number; width: number; height: number } | null>(null);
  const cancel = useRef(onCancel);
  useEffect(() => {
    cancel.current = onCancel;
  });

  useEffect(() => {
    layer.current?.focus({ preventScroll: true });
    // Before anything on the page: Escape here means "leave this mode" and nothing else.
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      e.stopPropagation();
      cancel.current();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);

  const rectOf = (e: React.PointerEvent) => {
    const s = start.current;
    const box = layer.current?.getBoundingClientRect();
    if (!s || !box) return null;
    const x = Math.min(Math.max(e.clientX, box.left), box.right);
    const y = Math.min(Math.max(e.clientY, box.top), box.bottom);
    return { left: Math.min(s.x, x), top: Math.min(s.y, y), width: Math.abs(x - s.x), height: Math.abs(y - s.y), offset: { x: box.left, y: box.top } };
  };

  return (
    <div
      ref={layer}
      tabIndex={-1}
      role="group"
      aria-label="Export area: drag a rectangle over the canvas. Escape cancels. The Export dialog also takes the area as numbers."
      className="absolute inset-0 z-30 cursor-crosshair touch-none bg-bg/10 outline-none select-none"
      onContextMenu={(e) => e.preventDefault()}
      onPointerDown={(e) => {
        if (e.button !== 0 || (e.target instanceof Element && e.target.closest("button"))) return;
        e.preventDefault();
        e.currentTarget.setPointerCapture(e.pointerId);
        const box = e.currentTarget.getBoundingClientRect();
        start.current = { x: e.clientX, y: e.clientY, id: e.pointerId };
        setDrag({ left: e.clientX - box.left, top: e.clientY - box.top, width: 0, height: 0 });
      }}
      onPointerMove={(e) => {
        if (start.current?.id !== e.pointerId) return;
        const r = rectOf(e);
        if (r) setDrag({ left: r.left - r.offset.x, top: r.top - r.offset.y, width: r.width, height: r.height });
      }}
      onPointerUp={(e) => {
        if (start.current?.id !== e.pointerId) return;
        const r = rectOf(e);
        start.current = null;
        setDrag(null);
        if (!r || r.width < MIN_DRAG || r.height < MIN_DRAG) return;
        const a = toCanvas({ x: r.left, y: r.top });
        const b = toCanvas({ x: r.left + r.width, y: r.top + r.height });
        onPick({ x: a.x, y: a.y, w: b.x - a.x, h: b.y - a.y });
      }}
      onPointerCancel={() => {
        start.current = null;
        setDrag(null);
      }}
    >
      <div className="pointer-events-none absolute top-3 left-1/2 flex max-w-[calc(100%-1.5rem)] -translate-x-1/2 items-center gap-2 rounded-lg border border-border bg-surface py-1 pr-1 pl-3 shadow-[var(--shadow-pop)]">
        <p role="status" className="min-w-0 truncate text-xs text-fg-muted">
          Drag over the area to export
        </p>
        <Button size="sm" variant="ghost" className="pointer-events-auto shrink-0 pointer-coarse:h-10" onClick={onCancel}>
          Cancel
        </Button>
      </div>
      {drag && (
        <div
          aria-hidden
          className="pointer-events-none absolute rounded-sm border border-accent bg-accent-soft/40"
          style={{ left: drag.left, top: drag.top, width: drag.width, height: drag.height }}
        />
      )}
    </div>
  );
}

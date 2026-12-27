"use client";

import { Check, MessageSquare, MessageSquarePlus, X } from "lucide-react";
import { useLayoutEffect, useRef, useState, type RefObject } from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/cn";
import type { Box } from "@/lib/canvas/geometry";
import { requestStatusLine, type RequestStatus } from "@/lib/canvas/requests";
import { authorText, pinTone, requestTitle, type Pin, type PinTone, type Reader } from "./request-logic";
import { boxStyle, pointStyle, type CanvasViewport } from "./request-viewport";

const PIN = 24;
const PIN_GAP = 2;
/** In the editor the pin sits above the element's top edge, clear of the resize handle and the lock badge at that corner. */
const EDIT_LIFT = 10;

const PIN_TONE: Record<PinTone, string> = {
  waiting: "bg-waiting text-surface",
  todo: "bg-surface text-fg-muted shadow-[inset_0_0_0_1.5px_var(--fg-subtle)]",
  progress: "bg-progress text-surface",
  done: "bg-done text-surface",
  danger: "bg-surface text-fg-subtle shadow-[inset_0_0_0_1.5px_var(--border-strong)]",
};
const OUTLINE_TONE: Record<PinTone, string> = {
  waiting: "border-waiting bg-waiting/10",
  todo: "border-fg-subtle bg-fg-subtle/10",
  progress: "border-progress bg-progress/10",
  done: "border-done bg-done/10",
  danger: "border-border-strong bg-fg-subtle/5",
};

function PinIcon({ status }: { status: RequestStatus }) {
  if (status === "done") return <Check className="size-3.5" strokeWidth={3} aria-hidden />;
  if (status === "declined" || status === "cancelled") return <X className="size-3.5" strokeWidth={2.5} aria-hidden />;
  return <MessageSquare className="size-3.5" aria-hidden />;
}

export type RequestLayerProps = {
  viewport: CanvasViewport;
  pins: readonly Pin[];
  reader: Reader;
  /** The request whose thread is open. */
  openId: string | null;
  onOpen: (id: string, button: HTMLElement) => void;
  /** Static view only: the boxes of the selected elements, in canvas coordinates. The editor draws its own selection. */
  selection: readonly Box[];
  /** The element that shows the rectangle being dragged. `useReadSelection` places it and shows it. */
  marqueeRef?: RefObject<HTMLDivElement | null>;
  /** The editor draws the canvas: a pin then stays off the element's own corner, which the editor's controls use. */
  editing?: boolean;
  /** Brings these elements into view. Called when the keyboard reaches a pin that is outside the visible canvas. */
  onReveal?: (ids: readonly string[]) => void;
};

/**
 * What the page draws over the canvas for requests (docs/canvas/SPEC.md 15.12): a pin on the first
 * element of each request that shows one, the outline of a request's whole selection while its pin
 * has the pointer or the focus or its thread is open, and in the static view the selection itself.
 * The layer takes no pointer events. Only the pins do.
 */
export function RequestLayer({ viewport, pins, reader, openId, onOpen, selection, marqueeRef, editing = false, onReveal }: RequestLayerProps) {
  const [hot, setHot] = useState<string | null>(null);
  const layer = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    viewport.layer(layer.current);
    return () => viewport.layer(null);
  }, [viewport]);
  const shown = pins.filter((pin) => pin.request.id === hot || pin.request.id === openId);
  /** A pin the keyboard reached while it lies outside the visible canvas: its elements are brought into view, and the pin with them. */
  const focused = (pin: Pin, button: HTMLElement) => {
    setHot(pin.request.id);
    const frame = viewport.frame();
    if (!onReveal || !frame || !pin.ids.length || !button.matches(":focus-visible")) return;
    const at = viewport.toScreen({ x: pin.at.x, y: pin.at.y, w: 0, h: 0 });
    const inside = at.x >= frame.x && at.x <= frame.x + frame.w && at.y >= frame.y && at.y <= frame.y + frame.h;
    if (!inside) onReveal(pin.ids);
  };
  return (
    // `overflow-clip`, not `hidden`: a hidden box can still be scrolled by the browser to a pin that takes the focus.
    <div ref={layer} data-rq-layer="" className="pointer-events-none absolute z-10 overflow-clip">
      {selection.map((box, i) => (
        <div key={i} aria-hidden className="absolute rounded-[3px] border-2 border-accent bg-accent/5" style={boxStyle(box)} />
      ))}
      {shown.flatMap((pin) =>
        pin.boxes.map((box, i) => (
          <div key={`${pin.request.id}:${i}`} aria-hidden className={cn("absolute rounded-[3px] border-2 border-dashed", OUTLINE_TONE[pinTone(pin.request.status)])} style={boxStyle(box)} />
        )),
      )}
      {/* In window coordinates, as the pointer gave them. Hidden until a drag starts. */}
      {marqueeRef && <div ref={marqueeRef} hidden aria-hidden className="fixed rounded-sm border border-accent bg-accent-soft/40" />}
      {pins.length > 0 && (
        <ul aria-label="Requests on the canvas" className="contents">
          {pins.map((pin) => {
            const r = pin.request;
            const open = r.id === openId;
            const name = `Request from ${authorText(r, reader)}: ${requestTitle(r.body, 60).replace(/[.!?…]+$/, "")}. ${requestStatusLine(r, reader)}`;
            return (
              <li key={r.id} className="contents">
                <button
                  type="button"
                  data-rq-pin={r.id}
                  aria-label={name}
                  aria-expanded={open}
                  aria-haspopup="dialog"
                  title={requestTitle(r.body, 60)}
                  onClick={(e) => onOpen(r.id, e.currentTarget)}
                  onPointerEnter={() => setHot(r.id)}
                  onPointerLeave={() => setHot((id) => (id === r.id ? null : id))}
                  onFocus={(e) => focused(pin, e.currentTarget)}
                  onBlur={() => setHot((id) => (id === r.id ? null : id))}
                  style={editing ? pointStyle(pin.at, -PIN - pin.stack * (PIN + PIN_GAP), -PIN - EDIT_LIFT) : pointStyle(pin.at, -PIN / 2 - pin.stack * (PIN + PIN_GAP), -PIN / 2)}
                  className={cn(
                    "pointer-events-auto absolute inline-flex size-6 items-center justify-center rounded-full outline-offset-2 ring-2 ring-surface transition-transform hover:scale-110 focus-visible:outline-2 focus-visible:outline-ring motion-reduce:transition-none",
                    // Forced colours drop backgrounds and shadows: the pin keeps an edge there.
                    "forced-colors:border forced-colors:border-[CanvasText]",
                    // The finger's target is 44 px, around the same 24 px dot.
                    "pointer-coarse:after:absolute pointer-coarse:after:-inset-2.5 pointer-coarse:after:content-['']",
                    PIN_TONE[pinTone(r.status)],
                    open && "scale-110",
                  )}
                >
                  <PinIcon status={r.status} />
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

/**
 * The bar the static view shows over a selection (docs/canvas/SPEC.md 15.12): how many are selected,
 * "Ask the chat" and a way to let the selection go. The editor has its own toolbar and menu.
 */
export function ReadSelectionBar({ count, onAsk, onClear }: { count: number; onAsk: () => void; onClear: () => void }) {
  return (
    <div
      role="toolbar"
      aria-label="Selection"
      data-cv-covers=""
      className="absolute top-2 left-1/2 z-20 flex max-w-[calc(100%-1rem)] -translate-x-1/2 items-center gap-1 rounded-lg border border-border bg-surface p-1 shadow-[var(--shadow-pop)]"
    >
      <span className="px-2 text-[13px] whitespace-nowrap text-fg-muted">{count} selected</span>
      <Button size="sm" variant="primary" className="pointer-coarse:h-10" aria-keyshortcuts="Alt+A" icon={<MessageSquarePlus className="size-3.5" aria-hidden />} onClick={onAsk}>
        Ask the chat
      </Button>
      <Button size="sm" variant="ghost" className="pointer-coarse:h-10" onClick={onClear}>
        Clear
      </Button>
    </div>
  );
}

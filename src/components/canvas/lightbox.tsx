"use client";

import { Download, Minus, Plus, X } from "lucide-react";
import { useId, useRef, useState, type ReactNode } from "react";
import { buttonClass, IconButton } from "@/components/ui/button";
import { useNativeDialog } from "@/components/ui/dialog";
import { cn } from "@/lib/cn";
import type { ImageBacking } from "@/lib/canvas/types";
import { BACKING_CLASS } from "./elements/canvas-img";
import { useRestoreFocus } from "./elements/use-restore-focus";

type LightboxImage = { src: string; alt: string; caption?: string; backing: ImageBacking; downloadHref: string };

const MIN_SCALE = 0.1;
const MAX_SCALE = 8;
const STEP = 1.25;
const DOUBLE_TAP_MS = 320;

/**
 * The picture at window size (docs/canvas/SPEC.md 8.4). It opens fitted. Click, Enter or a double tap
 * switches between fit and 100 percent, plus and minus zoom, and at any size above fit the area
 * scrolls and a drag pans. Escape closes it and focus returns to the image on the canvas.
 */
export function Lightbox({ image, onClose }: { image: LightboxImage; onClose: () => void }) {
  const dialog = useNativeDialog(true, onClose);
  const area = useRef<HTMLDivElement>(null);
  const img = useRef<HTMLImageElement>(null);
  const altId = useId();
  const captionId = useId();
  /** Null is "fitted to the window". A number is the scale against the picture's own pixels. */
  const [scale, setScale] = useState<number | null>(null);
  const [natural, setNatural] = useState<{ w: number; h: number } | null>(null);
  const drag = useRef<{ x: number; y: number; left: number; top: number; moved: boolean } | null>(null);
  const lastTap = useRef(0);

  const fitted = () => (img.current && natural ? img.current.getBoundingClientRect().width / natural.w : 1);
  const zoomBy = (factor: number) => setScale((s) => Math.min(MAX_SCALE, Math.max(MIN_SCALE, (s ?? fitted()) * factor)));
  const toggle = () => setScale((s) => (s === null ? 1 : null));

  return (
    <dialog
      ref={dialog}
      aria-label={`Image: ${image.alt}`}
      className="m-0 h-dvh max-h-dvh w-screen max-w-[100vw] bg-bg p-0 text-fg"
      onKeyDown={(e) => {
        if (e.key === "+" || e.key === "=") zoomBy(STEP);
        else if (e.key === "-") zoomBy(1 / STEP);
        else return;
        e.preventDefault();
      }}
    >
      <div className="flex h-full flex-col">
        <div
          ref={area}
          className={cn("min-h-0 flex-1 overflow-auto", scale === null ? "flex items-center justify-center p-4" : "cursor-grab p-4 active:cursor-grabbing")}
          onPointerDown={(e) => {
            if (scale === null || e.pointerType !== "mouse" || !area.current) return;
            drag.current = { x: e.clientX, y: e.clientY, left: area.current.scrollLeft, top: area.current.scrollTop, moved: false };
          }}
          onPointerMove={(e) => {
            const d = drag.current;
            if (!d || !area.current) return;
            if (Math.abs(e.clientX - d.x) + Math.abs(e.clientY - d.y) > 4) d.moved = true;
            area.current.scrollLeft = d.left - (e.clientX - d.x);
            area.current.scrollTop = d.top - (e.clientY - d.y);
          }}
          onPointerUp={() => {
            // The click that follows still sees `moved`, then the drag is over.
            setTimeout(() => (drag.current = null));
          }}
          onPointerLeave={() => (drag.current = null)}
        >
          <button
            type="button"
            aria-label={scale === null ? "Show at full size" : "Fit to the window"}
            data-autofocus=""
            className={cn("block rounded-sm", scale === null ? "flex max-h-full max-w-full items-center justify-center" : "mx-auto")}
            style={scale === null ? { height: "100%" } : undefined}
            onClick={(e) => {
              if (drag.current?.moved) return;
              // A touch needs two taps, so one finger can still scroll the picture.
              if ((e.nativeEvent as PointerEvent).pointerType === "touch") {
                const now = e.timeStamp;
                const double = now - lastTap.current < DOUBLE_TAP_MS;
                lastTap.current = double ? 0 : now;
                if (!double) return;
              }
              toggle();
            }}
          >
            {/* eslint-disable-next-line @next/next/no-img-element -- canvas pictures are plain images, see docs/canvas/SPEC.md 8.1 */}
            <img
              ref={img}
              src={image.src}
              alt={image.alt}
              aria-describedby={image.caption ? `${altId} ${captionId}` : altId}
              draggable={false}
              onLoad={(e) => setNatural({ w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight })}
              className={cn(Object.hasOwn(BACKING_CLASS, image.backing) ? BACKING_CLASS[image.backing] : BACKING_CLASS.white, scale === null ? "max-h-full max-w-full object-contain" : "max-w-none")}
              style={scale !== null && natural ? { width: natural.w * scale, height: natural.h * scale } : undefined}
            />
          </button>
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-2 border-t border-border bg-surface px-4 py-2.5">
          <div className="min-w-0 flex-1 basis-64 text-[13px]">
            <p id={altId} className="text-fg">
              {image.alt}
            </p>
            {image.caption && (
              <p id={captionId} className="mt-0.5 text-fg-muted">
                {image.caption}
              </p>
            )}
          </div>
          <div className="flex items-center gap-1">
            <IconButton label="Zoom out" onClick={() => zoomBy(1 / STEP)}>
              <Minus className="size-4" aria-hidden />
            </IconButton>
            <button type="button" onClick={toggle} className={buttonClass("ghost", "sm", "min-w-14 tabular-nums")} aria-label={scale === null ? "Fitted. Show at full size" : `${Math.round(scale * 100)} percent. Fit to the window`}>
              {scale === null ? "Fit" : `${Math.round(scale * 100)}%`}
            </button>
            <IconButton label="Zoom in" onClick={() => zoomBy(STEP)}>
              <Plus className="size-4" aria-hidden />
            </IconButton>
            <a href={image.downloadHref} download className={buttonClass("secondary", "sm", "ml-2")}>
              <Download className="size-3.5" aria-hidden /> Download
            </a>
            <IconButton label="Close" onClick={onClose} className="ml-1">
              <X className="size-4" aria-hidden />
            </IconButton>
          </div>
        </div>
      </div>
    </dialog>
  );
}

/** The button around a picture on the canvas, named "Open image: <alt>", that opens the lightbox. */
export function LightboxTrigger({ image, children, className }: { image: LightboxImage; children: ReactNode; className?: string }) {
  const [open, setOpen] = useState(false);
  const remember = useRestoreFocus(open);
  return (
    <>
      <button
        type="button"
        aria-label={`Open image: ${image.alt}`}
        onClick={(e) => {
          remember(e.currentTarget);
          setOpen(true);
        }}
        className={cn("block cursor-zoom-in", className)}
      >
        {children}
      </button>
      {open && <Lightbox image={image} onClose={() => setOpen(false)} />}
    </>
  );
}

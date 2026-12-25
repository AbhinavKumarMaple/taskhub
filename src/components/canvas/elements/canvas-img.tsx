"use client";

import { ImageOff } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { cn } from "@/lib/cn";
import type { ImageBacking, ImageFit } from "@/lib/canvas/types";

export type PixelSize = { width: number; height: number };

/** What is drawn behind a picture, so dark strokes on a transparent background stay readable in both themes. */
export const BACKING_CLASS: Record<ImageBacking, string> = { white: "bg-[#ffffff]", dark: "bg-[#111113]", none: "" };

/**
 * One canvas picture: a plain lazy `<img>` with its box size set, and a box that says
 * "Image not available" with the alt text when the asset does not load (docs/canvas/SPEC.md 8.13).
 */
export function CanvasImg({
  src,
  alt,
  width,
  height,
  fit = "contain",
  backing = "white",
  align = "center",
  className,
  describedBy,
  onSize,
}: {
  src: string;
  alt: string;
  width: number;
  height: number;
  fit?: ImageFit | "width";
  backing?: ImageBacking;
  /** Where a picture that does not fill its box sits in it. */
  align?: "center" | "top";
  className?: string;
  describedBy?: string;
  /** Called with the picture's own pixel size once it has loaded. */
  onSize?: (size: PixelSize) => void;
}) {
  const img = useRef<HTMLImageElement>(null);
  const [failed, setFailed] = useState(false);
  const [natural, setNatural] = useState<PixelSize | null>(null);
  const report = useRef(onSize);
  useEffect(() => {
    report.current = onSize;
  });

  // The picture may have loaded, or failed, before React attached its handlers.
  useEffect(() => {
    const el = img.current;
    if (!el) return;
    const check = () => {
      if (!el.complete) return;
      if (el.naturalWidth > 0) {
        const size = { width: el.naturalWidth, height: el.naturalHeight };
        setNatural((known) => (known?.width === size.width && known.height === size.height ? known : size));
        report.current?.(size);
      } else if (el.currentSrc || el.src) setFailed(true);
    };
    const frame = requestAnimationFrame(check);
    el.addEventListener("load", check);
    el.addEventListener("error", check);
    return () => {
      cancelAnimationFrame(frame);
      el.removeEventListener("load", check);
      el.removeEventListener("error", check);
    };
  }, [src]);

  if (failed)
    return (
      <div
        role="img"
        aria-label={alt}
        className={cn("flex flex-col items-center justify-center gap-1 overflow-hidden bg-surface-2 p-3 text-center text-xs text-fg-muted", className)}
      >
        <ImageOff className="size-4 shrink-0 text-fg-subtle" aria-hidden />
        <span className="font-medium text-fg">Image not available</span>
        <span className="line-clamp-3">{alt}</span>
      </div>
    );
  const backingClass = Object.hasOwn(BACKING_CLASS, backing) ? BACKING_CLASS[backing] : BACKING_CLASS.white;
  const common = { ref: img, src, width, height, loading: "lazy", decoding: "async", draggable: false, "aria-describedby": describedBy } as const;
  if (fit === "contain") {
    // Once the picture's own size is known, the image box is the drawn picture and nothing more, so the
    // backing never fills the empty part of a box that the picture does not cover.
    const ratio = natural && natural.height > 0 ? natural.width / natural.height : null;
    return (
      <span className={cn("flex justify-center [container-type:size]", align === "top" ? "items-start" : "items-center", className)}>
        {/* eslint-disable-next-line @next/next/no-img-element -- canvas pictures are plain images, see docs/canvas/SPEC.md 8.1 */}
        <img
          {...common}
          alt={alt}
          className={ratio ? cn("block max-w-none", backingClass) : cn("h-full w-full object-contain", align === "top" && "object-top")}
          style={ratio ? { width: `min(100cqw, calc(100cqh * ${ratio}))`, height: "auto", aspectRatio: String(ratio) } : undefined}
        />
      </span>
    );
  }
  return (
    // eslint-disable-next-line @next/next/no-img-element -- canvas pictures are plain images, see docs/canvas/SPEC.md 8.1
    <img {...common} alt={alt} className={cn(fit === "cover" ? "object-cover object-top" : "h-auto", backingClass, className)} />
  );
}

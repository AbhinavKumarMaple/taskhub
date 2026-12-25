"use client";

import { Download, X } from "lucide-react";
import { useId, useState } from "react";
import { buttonClass, IconButton } from "@/components/ui/button";
import { useNativeDialog } from "@/components/ui/dialog";
import { cn } from "@/lib/cn";
import { sliderFits } from "@/lib/canvas/estimate";
import type { CompareMode } from "@/lib/canvas/types";
import { CanvasImg, type PixelSize } from "./elements/canvas-img";

export type CompareSideView = { src: string; alt: string; label: string; downloadHref: string };
export type CompareSides = { before: CompareSideView; after: CompareSideView };
export type CompareSizes = { before: PixelSize | null; after: PixelSize | null };

/** Why the slider cannot be used, or null when it can or when the pictures have not loaded yet. */
export function sliderProblem(sizes: CompareSizes): string | null {
  if (!sizes.before || !sizes.after || sliderFits(sizes.before, sizes.after)) return null;
  return `The slider needs two captures of the same width. Before is ${sizes.before.width} px wide, after is ${sizes.after.width} px.`;
}

export const sliderReady = (sizes: CompareSizes) => sliderFits(sizes.before, sizes.after);

/** "Side by side" and "Slider". The second is disabled, with its reason, when the pictures do not match. */
export function ModeSwitch({
  mode,
  sizes,
  onChange,
  className,
}: {
  mode: CompareMode;
  sizes: CompareSizes;
  onChange: (mode: CompareMode) => void;
  className?: string;
}) {
  const reasonId = useId();
  const problem = sliderProblem(sizes);
  const ready = sliderReady(sizes);
  const item = (pressed: boolean) =>
    cn(
      "inline-flex h-6 items-center rounded-[4px] px-2 text-xs font-medium whitespace-nowrap",
      pressed ? "bg-surface text-fg shadow-[0_0_0_1px_var(--border)]" : "text-fg-muted hover:text-fg",
      "disabled:cursor-not-allowed disabled:opacity-50 disabled:hover:text-fg-muted",
    );
  return (
    <div role="group" aria-label="Show the comparison" className={cn("inline-flex shrink-0 rounded-md bg-surface-2 p-0.5", className)}>
      <button type="button" aria-pressed={mode === "side"} onClick={() => onChange("side")} className={item(mode === "side")}>
        Side by side
      </button>
      <button
        type="button"
        aria-pressed={mode === "slider"}
        disabled={!ready}
        title={problem ?? undefined}
        aria-describedby={problem ? reasonId : undefined}
        onClick={() => onChange("slider")}
        className={item(mode === "slider")}
      >
        Slider
      </button>
      {problem && (
        <span id={reasonId} className="sr-only">
          {problem}
        </span>
      )}
    </div>
  );
}

const PANE_LABEL = "truncate text-xs font-medium text-fg-muted";

/**
 * Two pictures, each under its label. On the canvas each pane fills its half of the box. In the
 * dialog both are fitted to the width and scroll together.
 */
export function SidePanes({
  sides,
  variant,
  box,
  onOpen,
  onSize,
}: {
  sides: CompareSides;
  variant: "canvas" | "dialog";
  /** The size attributes of the pictures: the element's box on the canvas. */
  box: { w: number; h: number };
  /** Canvas only: makes each pane a button that opens the dialog. */
  onOpen?: () => void;
  onSize?: (side: "before" | "after", size: PixelSize) => void;
}) {
  const pane = (side: "before" | "after") => {
    const s = sides[side];
    const picture = (
      <CanvasImg
        key={s.src}
        src={s.src}
        alt={s.alt}
        width={box.w}
        height={box.h}
        fit={variant === "dialog" ? "width" : "contain"}
        align="top"
        className={variant === "dialog" ? "w-full" : "h-full w-full"}
        onSize={onSize && ((size) => onSize(side, size))}
      />
    );
    return (
      <div className={cn("flex min-w-0 flex-col gap-1", variant === "canvas" && "h-full min-h-0")}>
        <div className={PANE_LABEL} title={s.label}>
          {s.label}
        </div>
        <div className={cn("cv-hairline overflow-hidden rounded-[3px]", variant === "canvas" && "min-h-0 flex-1")}>
          {onOpen ? (
            <button type="button" onClick={onOpen} aria-label={`Open comparison, ${s.label}: ${s.alt}`} className="block h-full w-full cursor-zoom-in">
              {picture}
            </button>
          ) : (
            picture
          )}
        </div>
      </div>
    );
  };
  return (
    <div className={cn("grid grid-cols-2 gap-4", variant === "canvas" && "h-full min-h-0")}>
      {pane("before")}
      {pane("after")}
    </div>
  );
}

/**
 * The two pictures stacked, with the "after" picture shown from the divider to the right. `value` is
 * the percentage of "after" on show. The range input runs right to left, so its thumb sits on the
 * divider and a higher value shows more of the "after" picture.
 */
export function SliderPanes({
  sides,
  sizes,
  variant,
  width,
  value,
  onChange,
  onOpen,
}: {
  sides: CompareSides;
  sizes: { before: PixelSize; after: PixelSize };
  variant: "canvas" | "dialog";
  /** Canvas only: the width of the stage in canvas pixels. */
  width?: number;
  value: number;
  onChange: (value: number) => void;
  onOpen?: () => void;
}) {
  const beforeRatio = sizes.before.height / sizes.before.width;
  const afterRatio = sizes.after.height / sizes.after.width;
  const ratio = Math.max(beforeRatio, afterRatio);
  const divider = 100 - value;
  const shorter = Math.abs(beforeRatio - afterRatio) > 0.01 * ratio ? (beforeRatio < afterRatio ? "before" : "after") : null;

  const layer = (side: "before" | "after") => (
    // eslint-disable-next-line @next/next/no-img-element -- canvas pictures are plain images, see docs/canvas/SPEC.md 8.1
    <img
      src={sides[side].src}
      alt={sides[side].alt}
      width={sizes[side].width}
      height={sizes[side].height}
      loading="lazy"
      draggable={false}
      decoding="async"
      className="absolute top-0 left-0 h-auto w-full max-w-none bg-[#ffffff]"
      style={{ clipPath: side === "before" ? `inset(0 ${value}% 0 0)` : `inset(0 0 0 ${divider}%)` }}
    />
  );
  const chip = "pointer-events-none absolute top-2 rounded bg-surface/90 px-1.5 py-0.5 text-[11px] font-medium text-fg shadow-[0_0_0_1px_var(--border)]";
  const range = (
    <input
      type="range"
      name="compare-slider"
      dir="rtl"
      min={0}
      max={100}
      step={1}
      value={value}
      aria-label="Show more of the after image"
      aria-valuetext={`${value} percent after`}
      onChange={(e) => onChange(Number(e.target.value))}
      onKeyDown={(e) => {
        if (e.key !== "PageUp" && e.key !== "PageDown") return;
        e.preventDefault();
        onChange(Math.min(100, Math.max(0, value + (e.key === "PageUp" ? 10 : -10))));
      }}
      className={
        variant === "dialog"
          ? "peer absolute inset-0 h-full w-full cursor-ew-resize opacity-0"
          : "mt-1 block w-full cursor-ew-resize touch-none accent-[var(--accent)]"
      }
      style={variant === "canvas" ? { height: "calc(24px / var(--cv-zoom))" } : undefined}
    />
  );

  const stage = (
    <div className="cv-hairline relative overflow-hidden rounded-[3px] bg-bg" style={{ aspectRatio: `1 / ${ratio}` }}>
      {layer("before")}
      {layer("after")}
      {shorter && (
        <div
          className="absolute overflow-hidden text-center text-xs whitespace-nowrap text-fg-subtle"
          style={{
            top: `calc(${((shorter === "before" ? beforeRatio : afterRatio) / ratio) * 100}% + 8px)`,
            left: shorter === "before" ? 0 : `${divider}%`,
            width: shorter === "before" ? `${divider}%` : `${value}%`,
          }}
        >
          {shorter === "before" ? "Before ends here" : "After ends here"}
        </div>
      )}
      <span className={cn(chip, "left-2")}>{sides.before.label}</span>
      <span className={cn(chip, "right-2")}>{sides.after.label}</span>
      {onOpen && <button type="button" onClick={onOpen} aria-label={`Open comparison: ${sides.after.alt}`} className="absolute inset-0 cursor-zoom-in" />}
      {variant === "dialog" && range}
      <div
        aria-hidden
        className="pointer-events-none absolute inset-y-0 w-0.5 -translate-x-1/2 bg-accent peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-ring"
        style={{ left: `${divider}%` }}
      >
        <span className="absolute top-1/2 left-1/2 h-11 w-3 -translate-x-1/2 -translate-y-1/2 rounded-full border border-accent bg-surface shadow-sm" />
      </div>
    </div>
  );

  if (variant === "dialog") return stage;
  return (
    <div className="mx-auto max-w-full" style={{ width }}>
      {stage}
      {range}
    </div>
  );
}

/**
 * The comparison at window size (docs/canvas/SPEC.md 8.8): the same two modes, both alt texts printed
 * under the pictures and a Download link for each.
 */
export function CompareDialog({
  title,
  sides,
  sizes: known,
  box,
  initialMode,
  initialValue = 50,
  onClose,
}: {
  title: string;
  sides: CompareSides;
  sizes: CompareSizes;
  box: { w: number; h: number };
  initialMode: CompareMode;
  initialValue?: number;
  onClose: () => void;
}) {
  const dialog = useNativeDialog(true, onClose);
  const titleId = useId();
  const [sizes, setSizes] = useState(known);
  const [choice, setChoice] = useState<CompareMode>(initialMode);
  const [value, setValue] = useState(initialValue);
  const mode: CompareMode = choice === "slider" && sizes.before && sizes.after && sliderReady(sizes) ? "slider" : "side";
  const problem = sliderProblem(sizes);

  return (
    <dialog ref={dialog} aria-labelledby={titleId} className="m-0 h-dvh max-h-dvh w-screen max-w-[100vw] bg-bg p-0 text-fg">
      <div className="flex h-full flex-col">
        <header className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-2 border-b border-border bg-surface px-4 py-2.5">
          <h2 id={titleId} className="min-w-0 flex-1 truncate text-[15px] font-semibold" title={title}>
            {title}
          </h2>
          <ModeSwitch mode={mode} sizes={sizes} onChange={setChoice} />
          <IconButton label="Close" onClick={onClose}>
            <X className="size-4" aria-hidden />
          </IconButton>
        </header>
        {problem && <p className="shrink-0 border-b border-border bg-surface px-4 py-1.5 text-xs text-fg-muted">{problem}</p>}
        <div className="min-h-0 flex-1 overflow-y-auto p-4">
          <div className="mx-auto max-w-[1600px]">
            {mode === "slider" && sizes.before && sizes.after ? (
              <SliderPanes sides={sides} sizes={{ before: sizes.before, after: sizes.after }} variant="dialog" value={value} onChange={setValue} />
            ) : (
              <SidePanes sides={sides} variant="dialog" box={box} onSize={(side, size) => setSizes((s) => ({ ...s, [side]: size }))} />
            )}
            <dl className="mt-4 grid grid-cols-1 gap-4 text-[13px] sm:grid-cols-2">
              {(["before", "after"] as const).map((side) => (
                <div key={side} className="min-w-0">
                  <dt className="text-xs font-medium text-fg-muted">{sides[side].label}</dt>
                  <dd className="mt-0.5">{sides[side].alt}</dd>
                  <dd className="mt-2">
                    <a href={sides[side].downloadHref} download className={buttonClass("secondary", "sm")}>
                      <Download className="size-3.5" aria-hidden /> Download
                    </a>
                  </dd>
                </div>
              ))}
            </dl>
          </div>
        </div>
      </div>
    </dialog>
  );
}

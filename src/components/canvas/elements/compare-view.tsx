"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import type { CompareMode } from "@/lib/canvas/types";
import { useRestoreFocus } from "./use-restore-focus";
import { CompareDialog, ModeSwitch, SidePanes, SliderPanes, sliderReady, type CompareSides, type CompareSizes } from "../compare-dialog";

const TRACK_HEIGHT = 32;

/**
 * The inside of a comparison on the canvas (docs/canvas/SPEC.md 8.8): the header with its switch and
 * the two panes. It always renders side by side first, which needs no script, and moves to the slider
 * when the element opens that way and the two pictures turn out to match. The switch changes the view
 * for this visitor only.
 */
export function CompareView({
  title,
  chip,
  sides,
  defaultMode,
  box,
  interactive,
}: {
  title: string;
  /** The task chip, drawn by the plain component. */
  chip?: ReactNode;
  sides: CompareSides;
  defaultMode: CompareMode;
  box: { w: number; h: number };
  interactive?: boolean;
}) {
  const [sizes, setSizes] = useState<CompareSizes>({ before: null, after: null });
  const [choice, setChoice] = useState<CompareMode | null>(null);
  const [value, setValue] = useState(50);
  const [open, setOpen] = useState(false);
  const remember = useRestoreFocus(open);
  const [area, setArea] = useState<{ w: number; h: number } | null>(null);
  const stage = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = stage.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => setArea({ w: el.clientWidth, h: el.clientHeight }));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const mode: CompareMode = (choice ?? defaultMode) === "slider" && sliderReady(sizes) ? "slider" : "side";
  const show = () => {
    remember(document.activeElement instanceof HTMLElement ? document.activeElement : null);
    setOpen(true);
  };
  const onOpen = interactive ? show : undefined;

  let panes: ReactNode;
  if (mode === "slider" && sizes.before && sizes.after && area) {
    const ratio = Math.max(sizes.before.height / sizes.before.width, sizes.after.height / sizes.after.width);
    const width = Math.max(40, Math.min(area.w, (area.h - TRACK_HEIGHT) / ratio));
    panes = (
      <SliderPanes sides={sides} sizes={{ before: sizes.before, after: sizes.after }} variant="canvas" width={width} value={value} onChange={setValue} onOpen={onOpen} />
    );
  } else {
    panes = <SidePanes sides={sides} variant="canvas" box={box} onOpen={onOpen} onSize={(side, size) => setSizes((s) => ({ ...s, [side]: size }))} />;
  }

  return (
    <div className="relative flex min-h-0 flex-1 flex-col gap-2">
      <div className="flex h-7 shrink-0 items-center gap-2">
        {title && (
          <div className="min-w-0 truncate text-[14px] font-semibold" title={title}>
            {title}
          </div>
        )}
        {chip}
        {interactive && <ModeSwitch mode={mode} sizes={sizes} onChange={setChoice} className="cv-control cv-near ml-auto origin-right" />}
      </div>
      <div ref={stage} className="min-h-0 flex-1">
        {panes}
      </div>
      {interactive && (
        <button type="button" onClick={show} aria-label={`Open comparison: ${title || sides.after.alt}`} className="cv-far absolute inset-0 cursor-zoom-in" />
      )}
      {open && (
        <CompareDialog title={title || "Comparison"} sides={sides} sizes={sizes} box={box} initialMode={mode} initialValue={value} onClose={() => setOpen(false)} />
      )}
    </div>
  );
}

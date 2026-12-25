"use client";

import { Minus, Plus } from "lucide-react";
import { buttonClass } from "@/components/ui/button";
import { DropdownMenu } from "@/components/ui/dropdown-menu";
import type { ViewApi } from "./canvas-view";

/** The zoom control of a canvas bar (docs/canvas/SPEC.md 8.4): minus, the percentage with its menu, plus. */
export function ZoomControl({ zoom, api }: { zoom: number; api: Pick<ViewApi, "zoomIn" | "zoomOut" | "zoomTo" | "fitAll" | "fitFrame"> }) {
  const percent = Math.round(zoom * 100);
  return (
    <div className="flex shrink-0 items-center" role="group" aria-label="Zoom">
      <button type="button" aria-label="Zoom out" title="Zoom out" onClick={api.zoomOut} className={buttonClass("ghost", "md", "pointer-coarse:size-10", true)}>
        <Minus className="size-4" aria-hidden />
      </button>
      <DropdownMenu
        label={`Zoom, ${percent} percent`}
        trigger={<span className="min-w-10 text-center text-[13px] tabular-nums">{percent}%</span>}
        triggerClassName="h-8 pointer-coarse:h-10"
        items={[
          { label: "Fit", onSelect: api.fitAll },
          { label: "Fit frame", onSelect: api.fitFrame },
          "separator",
          { label: "50%", onSelect: () => api.zoomTo(0.5) },
          { label: "100%", onSelect: () => api.zoomTo(1) },
          { label: "200%", onSelect: () => api.zoomTo(2) },
        ]}
      />
      <button type="button" aria-label="Zoom in" title="Zoom in" onClick={api.zoomIn} className={buttonClass("ghost", "md", "pointer-coarse:size-10", true)}>
        <Plus className="size-4" aria-hidden />
      </button>
    </div>
  );
}

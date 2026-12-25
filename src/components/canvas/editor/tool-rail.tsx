"use client";

import { BarChart3, ChevronRight, Circle, Columns2, Cylinder, Diamond, Frame, Hand, Image as ImageIcon, MousePointer2, Pill, Redo2, Spline, Square, StickyNote, Undo2 } from "lucide-react";
import { useState } from "react";
import { cn } from "@/lib/cn";
import type { ShapeName } from "@/lib/canvas/types";
import { SHAPE_NAMES } from "../elements/labels";
import { useEditorState } from "./context";
import type { EditorController, Tool } from "./controller";
import { handleToolKey, SHAPE_ORDER } from "./keys";

const SHAPE_ICONS: Record<ShapeName, typeof Square> = { rect: Square, pill: Pill, ellipse: Circle, diamond: Diamond, cylinder: Cylinder };

const railButton = (pressed: boolean) =>
  cn(
    "inline-flex size-8 shrink-0 items-center justify-center rounded-md text-fg-muted transition-colors hover:bg-surface-2 hover:text-fg disabled:pointer-events-none disabled:opacity-40 pointer-coarse:size-10",
    pressed && "bg-accent-soft text-accent-soft-fg hover:bg-accent-soft hover:text-accent-soft-fg",
  );

/**
 * The tool rail (docs/canvas/SPEC.md 8.5): the tools top to bottom with their keys, the shape flyout,
 * and Undo and Redo at the bottom. Choosing a tool by click moves focus to the canvas, and Shift with
 * the click keeps the tool armed.
 */
export function ToolRail({ controller: ctrl }: { controller: EditorController }) {
  const tool = useEditorState(ctrl, (s) => s.tool);
  const shape = useEditorState(ctrl, (s) => s.shape);
  const canUndo = useEditorState(ctrl, (s) => s.canUndo);
  const canRedo = useEditorState(ctrl, (s) => s.canRedo);
  const ready = useEditorState(ctrl, (s) => s.ready && !s.gone);
  /** Where the shape flyout opens: beside its button, outside the rail, which scrolls. */
  const [shapes, setShapes] = useState<{ left: number; top: number } | null>(null);
  const ShapeIcon = SHAPE_ICONS[shape];

  const arm = (next: Tool, e: React.MouseEvent, pick?: ShapeName) => {
    ctrl.setTool(next, { sticky: e.shiftKey, shape: pick });
    setShapes(null);
    ctrl.focusCanvas();
  };
  const tools: { tool: Tool; label: string; key: string; icon: typeof Square }[] = [
    { tool: "select", label: "Select", key: "V", icon: MousePointer2 },
    { tool: "hand", label: "Hand", key: "H", icon: Hand },
    { tool: "frame", label: "Frame", key: "F", icon: Frame },
    { tool: "note", label: "Note", key: "N", icon: StickyNote },
  ];
  const actions: { label: string; key: string; icon: typeof Square; run: () => void; hidden?: boolean }[] = [
    { label: "Image", key: "I", icon: ImageIcon, run: ctrl.openImagePicker },
    { label: "Compare", key: "P", icon: Columns2, run: () => ctrl.openDialog({ kind: "compare" }), hidden: ctrl.guest },
    { label: "Chart", key: "G", icon: BarChart3, run: () => ctrl.openDialog({ kind: "chart" }) },
  ];

  return (
    <div
      role="toolbar"
      aria-label="Tools"
      aria-orientation="vertical"
      data-cv-region=""
      onKeyDown={(e) => {
        if (e.key === "Escape" && shapes) {
          setShapes(null);
          e.stopPropagation();
        } else if (handleToolKey(ctrl, e)) {
          e.preventDefault();
          ctrl.focusCanvas();
        }
      }}
      className="relative z-30 flex w-11 shrink-0 flex-col items-center gap-1 overflow-y-auto border-r border-border bg-surface py-1.5 pointer-coarse:w-12"
    >
      {tools.map(({ tool: t, label, key, icon: Icon }) => (
        <button key={t} type="button" disabled={!ready} aria-pressed={tool === t} aria-label={`${label} (${key})`} title={`${label} (${key})`} onClick={(e) => arm(t, e)} className={railButton(tool === t)}>
          <Icon className="size-4" aria-hidden />
        </button>
      ))}
      <div className="relative flex flex-col items-center">
        <button
          type="button"
          disabled={!ready}
          aria-pressed={tool === "shape"}
          aria-label={`Shape, ${SHAPE_NAMES[shape].toLowerCase()} (R)`}
          title={`Shape, ${SHAPE_NAMES[shape].toLowerCase()} (R)`}
          onClick={(e) => arm("shape", e)}
          className={railButton(tool === "shape")}
        >
          <ShapeIcon className="size-4" aria-hidden />
        </button>
        <button
          type="button"
          disabled={!ready}
          aria-label="Choose a shape"
          title="Choose a shape"
          aria-haspopup="menu"
          aria-expanded={shapes !== null}
          onClick={(e) => {
            const rect = e.currentTarget.getBoundingClientRect();
            setShapes((open) => (open ? null : { left: rect.right + 10, top: rect.top - 28 }));
          }}
          className="absolute -right-1.5 bottom-0 inline-flex size-3.5 items-center justify-center rounded-sm text-fg-subtle hover:bg-surface-3 hover:text-fg pointer-coarse:size-5"
        >
          <ChevronRight className="size-3" aria-hidden />
        </button>
      </div>
      <button type="button" disabled={!ready} aria-pressed={tool === "connector"} aria-label="Connector (C)" title="Connector (C)" onClick={(e) => arm("connector", e)} className={railButton(tool === "connector")}>
        <Spline className="size-4" aria-hidden />
      </button>
      {actions
        .filter((a) => !a.hidden)
        .map(({ label, key, icon: Icon, run }) => (
          <button key={label} type="button" disabled={!ready} aria-label={`${label} (${key})`} title={`${label} (${key})`} onClick={run} className={railButton(false)}>
            <Icon className="size-4" aria-hidden />
          </button>
        ))}
      <div className="min-h-2 flex-1" />
      <button type="button" disabled={!canUndo} aria-label="Undo" title="Undo" onClick={ctrl.undo} className={railButton(false)}>
        <Undo2 className="size-4" aria-hidden />
      </button>
      <button type="button" disabled={!canRedo} aria-label="Redo" title="Redo" onClick={ctrl.redo} className={railButton(false)}>
        <Redo2 className="size-4" aria-hidden />
      </button>
      {shapes && (
        <div role="menu" aria-label="Shapes" style={shapes} className="fixed z-50 flex flex-col gap-0.5 rounded-lg border border-border bg-surface p-1 shadow-[var(--shadow-pop)]">
          {SHAPE_ORDER.map((name) => {
            const Icon = SHAPE_ICONS[name];
            return (
              <button
                key={name}
                type="button"
                role="menuitemradio"
                aria-checked={shape === name}
                onClick={(e) => arm("shape", e, name)}
                className={cn("flex items-center gap-2 rounded-[5px] px-2 py-1.5 text-left text-[13px] hover:bg-surface-2", shape === name && "bg-surface-2 font-medium")}
              >
                <Icon className="size-3.5 text-fg-subtle" aria-hidden />
                {SHAPE_NAMES[name]}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

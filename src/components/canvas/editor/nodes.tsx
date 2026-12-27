"use client";

import { EdgeLabelRenderer, Handle, NodeResizeControl, Position, ResizeControlVariant, ViewportPortal, type ControlPosition, type EdgeProps, type NodeProps } from "@xyflow/react";
import { Lock } from "lucide-react";
import { memo, useContext, useRef, useState } from "react";
import { cn } from "@/lib/cn";
import { textHeightOf } from "@/lib/canvas/estimate";
import { MAX_CONNECTOR_LABEL, MAX_NOTE_TEXT, MAX_SHAPE_LABEL, MAX_TITLE } from "@/lib/canvas/limits";
import { TEXT_SIZES, type CanvasElement, type NoteElement } from "@/lib/canvas/types";
import { ConnectorLabel, ConnectorPath, ElementBox, NoteBox } from "../elements";
import { oneOf, TEXT_PX } from "../elements/shared";
import { GeometryContext, useEditorEnv, useEditorState } from "./context";
import type { EditorSnapshot } from "./controller";
import { FRAME_GRIP_CLASS, minSizeOf, type CanvasEdge, type CanvasNode } from "./mapping";

const EDITING = 1;
const FADING = 2;
const CHANGED = 4;
const TARGET = 8;
const CONNECTING = 16;
const HOLDS_CHANGED = 32;

/** What the editor's state says about one node, as one number, so a node is drawn again only when its own answer changes. */
const flagsOf = (s: EditorSnapshot, id: string): number =>
  (s.editing?.id === id ? EDITING : 0) |
  (s.fading.has(id) ? FADING : 0) |
  (s.changed.has(id) ? CHANGED : 0) |
  (s.changedFrames.has(id) ? HOLDS_CHANGED : 0) |
  (s.dropFrame === id || s.connecting?.over === id ? TARGET : 0) |
  (s.connecting ? CONNECTING : 0);

const ELEMENT_HANDLES: ControlPosition[] = ["top-left", "top", "top-right", "right", "bottom-right", "bottom", "bottom-left", "left"];
const FRAME_HANDLES: ControlPosition[] = ["right", "bottom-right", "bottom"];
const SIDES = ["top", "right", "bottom", "left"] as const;

const counterOf = (length: number, max: number) => (length >= max * 0.9 ? `${length.toLocaleString("en-US")} / ${max.toLocaleString("en-US")}` : null);

/** A text field on the canvas. Blur commits, Escape restores the old text, and the keys stay inside it. */
function InlineText({
  initial,
  max,
  multiline,
  submitOnEnter,
  label,
  className,
  style,
  measure,
}: {
  initial: string;
  max: number;
  multiline?: boolean;
  /** Enter commits and Shift+Enter adds a line. Without it, Cmd/Ctrl+Enter commits. */
  submitOnEnter?: boolean;
  label: string;
  className?: string;
  style?: React.CSSProperties;
  /** A note's editor: draws the text as it will show, at this width, to measure the height it needs. */
  measure?: { width: number; draw: (text: string) => React.ReactNode };
}) {
  const { ctrl } = useEditorEnv();
  const [value, setValue] = useState(initial);
  const mirror = useRef<HTMLDivElement>(null);
  const done = useRef(false);
  const commit = () => {
    if (done.current) return;
    done.current = true;
    ctrl.commitEdit(value, mirror.current?.offsetHeight);
  };
  const focus = (el: HTMLInputElement | HTMLTextAreaElement | null) => {
    if (!el || document.activeElement === el) return;
    el.focus({ preventScroll: true });
    if (ctrl.getSnapshot().editing?.preset) el.select();
    else el.setSelectionRange(el.value.length, el.value.length);
  };
  const common = {
    value,
    maxLength: max,
    "aria-label": label,
    onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
      setValue(e.target.value);
      ctrl.setDraft(e.target.value);
    },
    // The name dialog of an edit link opens over the first edit and gives the focus back when it closes.
    onBlur: () => {
      if (!ctrl.namePending) commit();
    },
    onKeyDown: (e: React.KeyboardEvent) => {
      e.stopPropagation();
      if (e.key === "Escape") {
        done.current = true;
        ctrl.cancelEdit();
      } else if (e.key === "Enter" && (!multiline || (submitOnEnter ? !e.shiftKey : e.metaKey || e.ctrlKey))) {
        e.preventDefault();
        const id = ctrl.getSnapshot().editing?.id;
        commit();
        if (id !== undefined) ctrl.focusOn(id);
      }
    },
    onDoubleClick: (e: React.MouseEvent) => e.stopPropagation(),
    className: cn("nodrag nopan nowheel cv-inline-text", className),
    style,
  };
  const counter = counterOf(value.length, max);
  return (
    <>
      {multiline ? <textarea ref={focus} {...common} /> : <input ref={focus} type="text" {...common} />}
      {counter && (
        <span aria-live="polite" className="cv-control pointer-events-none absolute right-1 bottom-1 z-10 origin-bottom-right rounded bg-surface px-1.5 text-[11px] leading-6 text-fg-muted shadow-sm">
          {counter}
        </span>
      )}
      {measure && (
        <div ref={mirror} aria-hidden className="pointer-events-none invisible absolute top-0 left-0" style={{ width: measure.width }}>
          {measure.draw(value)}
        </div>
      )}
    </>
  );
}

function NodeText({ el }: { el: Exclude<CanvasElement, { kind: "connector" }> }) {
  if (el.kind === "note") {
    const note: NoteElement = el;
    const px = TEXT_PX[oneOf(TEXT_SIZES, note.size, "m")];
    return (
      <InlineText
        initial={note.text ?? ""}
        max={MAX_NOTE_TEXT}
        multiline
        label="Note text"
        className="absolute inset-0 h-full w-full resize-none rounded-md bg-surface p-3 text-fg"
        style={{ fontSize: px, lineHeight: 1.45 }}
        measure={{ width: note.w, draw: (text) => <NoteBox element={{ ...note, text }} semantics="node" assetBase="" /> }}
      />
    );
  }
  if (el.kind === "shape")
    return (
      <div className="absolute inset-0 flex items-center justify-center p-2">
        <InlineText
          initial={el.label ?? ""}
          max={MAX_SHAPE_LABEL}
          multiline
          submitOnEnter
          label="Shape label"
          className="max-h-full w-full resize-none rounded bg-surface px-1 py-0.5 text-center font-medium text-fg"
          style={{ fontSize: TEXT_PX[oneOf(TEXT_SIZES, el.size, "m")], lineHeight: 1.35, fieldSizing: "content" } as React.CSSProperties}
        />
      </div>
    );
  if (el.kind === "frame")
    return (
      <InlineText
        initial={el.title}
        max={MAX_TITLE}
        label="Frame title"
        className="pointer-events-auto absolute top-1.5 left-2 h-7 w-[min(calc(100%-16px),360px)] rounded bg-surface px-1.5 text-[14px] font-semibold text-fg"
      />
    );
  return null;
}

/** One element as a node: the same component the static view draws, with what the editor adds around it. */
function ElementNodeInner({ id, data, selected, draggable, dragging }: NodeProps<CanvasNode>) {
  const { ctrl, assetBase, connectFrom } = useEditorEnv();
  const el = data.element;
  const flags = useEditorState(ctrl, (s) => flagsOf(s, id));
  const freeRatio = useEditorState(ctrl, (s) => selected && s.shift);
  const editing = (flags & EDITING) !== 0;
  const connecting = (flags & CONNECTING) !== 0;
  const frame = el.kind === "frame";
  const box = useRef<HTMLDivElement>(null);
  const resizable = selected && draggable && !editing && !connecting;
  const min = resizable ? minSizeOf(ctrl.getSnapshot().elements, id) : null;
  const keepRatio = (el.kind === "image" || el.kind === "compare") && !freeRatio;
  const fitsText = el.kind === "note" || el.kind === "shape";

  const fit = () => {
    if (el.kind === "note") {
      // The text's own height with the note's padding: the box around it is as tall as the note is now.
      const inner = box.current?.querySelector<HTMLElement>(".overflow-hidden");
      const body = inner?.firstElementChild;
      if (!inner || !(body instanceof HTMLElement)) return;
      const style = getComputedStyle(inner);
      ctrl.fitHeight(id, body.offsetHeight + parseFloat(style.paddingTop) + parseFloat(style.paddingBottom));
    } else if (el.kind === "shape") ctrl.fitHeight(id, textHeightOf("shape", el as unknown as Record<string, unknown>, el.w) ?? el.h);
  };

  return (
    <div
      ref={box}
      data-cv-unseen={flags & (CHANGED | FADING) ? "" : undefined}
      data-cv-seen={flags & FADING ? "" : undefined}
      data-cv-unseen-in={flags & HOLDS_CHANGED ? "" : undefined}
      data-cv-over={flags & TARGET ? "" : undefined}
      data-cv-dragging={dragging ? "" : undefined}
      className="cv-node relative h-full w-full"
    >
      <ElementBox element={el} semantics="node" assetBase={assetBase} interactive={el.kind === "note" && !editing} />
      {frame && (
        <>
          <div className={cn(FRAME_GRIP_CLASS, "cv-frame-bar")} />
          {(["left", "right", "bottom"] as const).map((side) => (
            <div key={side} className={cn(FRAME_GRIP_CLASS, "cv-frame-edge")} data-side={side} />
          ))}
        </>
      )}
      {editing && <NodeText el={el} />}
      {el.locked && (
        <span className="cv-control cv-badge pointer-events-none absolute -top-2 -right-2 z-10 inline-flex origin-top-right items-center justify-center rounded-full border border-border bg-surface text-fg-muted shadow-sm">
          <Lock className="size-3" aria-hidden />
        </span>
      )}
      {el.kind === "image" && ctrl.weakAlt(el) && !editing && (
        <button
          type="button"
          tabIndex={-1}
          onClick={(e) => {
            e.stopPropagation();
            ctrl.select([id]);
            ctrl.focusField("alt");
          }}
          className="cv-control cv-near nodrag absolute bottom-1 left-1 z-10 inline-flex origin-bottom-left items-center rounded-md border border-waiting bg-waiting-soft px-1.5 text-[11px] font-medium text-waiting-fg shadow-sm"
        >
          Add a description
        </button>
      )}
      {min &&
        (frame ? FRAME_HANDLES : ELEMENT_HANDLES).map((position) => (
          <NodeResizeControl
            key={position}
            position={position}
            variant={ResizeControlVariant.Handle}
            className="cv-resize"
            autoScale={false}
            minWidth={min.w}
            minHeight={min.h}
            keepAspectRatio={keepRatio}
            onResizeStart={() => ctrl.resizeStart(id)}
            onResizeEnd={(event) => ctrl.resizeEnd(id, event.sourceEvent ?? {})}
          >
            {position === "bottom" && fitsText ? (
              <span
                className="absolute inset-0"
                onDoubleClick={(e) => {
                  // A double click on the element itself edits its text. This one only fits the height.
                  e.stopPropagation();
                  fit();
                }}
              />
            ) : null}
          </NodeResizeControl>
        ))}
      {!editing &&
        !connecting &&
        SIDES.map((side) => (
          <span key={side} aria-hidden data-side={side} className="cv-connect nodrag nopan" onPointerDown={(e) => connectFrom(e, id)} />
        ))}
      <Handle type="source" position={Position.Right} isConnectable={false} className="cv-rf-handle" />
      <Handle type="target" position={Position.Left} isConnectable={false} className="cv-rf-handle" />
    </div>
  );
}

export const ElementNode = memo(ElementNodeInner);

/** The first and the last point of a path made by `connectorPath`. */
function endsOf(path: string): [{ x: number; y: number }, { x: number; y: number }] | null {
  const points = [...path.matchAll(/(-?\d+(?:\.\d+)?),(-?\d+(?:\.\d+)?)/g)].map((m) => ({ x: Number(m[1]), y: Number(m[2]) }));
  return points.length >= 2 ? [points[0], points[points.length - 1]] : null;
}

/** One connector as an edge: the path and the label of the static view, a wide line to click, and a handle at each end while it is selected. */
function ConnectorEdgeInner({ id, data, selected }: EdgeProps<CanvasEdge>) {
  const { ctrl, connectFrom } = useEditorEnv();
  const geometry = useContext(GeometryContext).get(id);
  const editing = useEditorState(ctrl, (s) => s.editing?.id === id);
  // 0: seen. 1: not seen yet, the line glows. 2: seen a moment ago, the glow fades (8.18).
  const unseen = useEditorState(ctrl, (s) => (s.fading.has(id) ? 2 : s.changed.has(id) ? 1 : 0));
  const el = data?.element;
  if (!geometry?.path || !el) return null;
  const ends = selected && !el.locked ? endsOf(geometry.path) : null;
  return (
    <>
      <path d={geometry.path} fill="none" className="cv-edge-hit" />
      {selected && <path d={geometry.path} fill="none" className="cv-edge-selected" />}
      <ConnectorPath element={el} geometry={geometry} mark={unseen === 2 ? "seen" : unseen === 1 ? "unseen" : undefined} />
      {ends && (
        // Above the elements: an end sits on the border of the element it is attached to, which would cover a handle drawn with the line.
        <ViewportPortal>
          {ends.map((p, i) => (
            <span
              key={i}
              aria-hidden
              className="cv-overlay cv-edge-end nodrag nopan"
              style={{ left: p.x, top: p.y }}
              onPointerDown={(e) => connectFrom(e, i === 0 ? el.to : el.from, { id, end: i === 0 ? "from" : "to" })}
            />
          ))}
        </ViewportPortal>
      )}
      <EdgeLabelRenderer>
        {editing ? (
          <div className="pointer-events-auto absolute -translate-x-1/2 -translate-y-1/2" style={{ left: geometry.label.x, top: geometry.label.y }}>
            <InlineText initial={el.label ?? ""} max={MAX_CONNECTOR_LABEL} label="Connector label" className="h-6 w-40 rounded bg-surface px-1.5 text-center text-xs text-fg" />
          </div>
        ) : (
          <ConnectorLabel element={el} geometry={geometry} />
        )}
      </EdgeLabelRenderer>
    </>
  );
}

export const ConnectorEdge = memo(ConnectorEdgeInner);

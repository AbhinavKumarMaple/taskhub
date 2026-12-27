"use client";

import "@xyflow/react/dist/base.css";
import "./editor.css";

import { ReactFlow, SelectionMode, useReactFlow, useReactFlowStoreApi, ViewportPortal, type CoordinateExtent } from "@xyflow/react";
import { Loader2 } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { SWATCH_CLASS } from "@/components/ui/chip";
import type { MenuItem } from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/cn";
import { CANVAS_COLORS, COLOR_LABELS } from "@/lib/canvas/colors";
import { contentBounds, MAX_ZOOM, MIN_ZOOM, type Viewport } from "@/lib/canvas/geometry";
import { GRID } from "@/lib/canvas/limits";
import { ContextMenu, FloatingMenu, selectionActions } from "./context-menu";
import { EditorContext, GeometryContext, useEditorState, type EditorEnv } from "./context";
import { EditorController, type Connecting, type EditorConfig } from "./controller";
import { EditorDialogs } from "./dialogs";
import { elementOf, handleCanvasKey } from "./keys";
import { EDGE_DESCRIPTION, EDGE_TYPE, edgeGeometry, isFixed, movedMessage, NODE_DESCRIPTION, nodeBoxes, type CanvasEdge, type CanvasNode } from "./mapping";
import { ConnectorEdge, ElementNode } from "./nodes";
import { SAVE_STATUS_TEXT } from "./sync-logic";

export { Inspector } from "./inspector";
export { ToolRail } from "./tool-rail";
export { selectionActions } from "./context-menu";
export type { EditorController, EditorSnapshot } from "./controller";

export function createEditor(config: EditorConfig): EditorController {
  return new EditorController(config);
}

const nodeTypes = { frame: ElementNode, note: ElementNode, shape: ElementNode, image: ElementNode, compare: ElementNode, chart: ElementNode };
const edgeTypes = { [EDGE_TYPE]: ConnectorEdge };
const SNAP_GRID: [number, number] = [GRID, GRID];
const DRAW_MIN = 4;
const LONG_PRESS_MS = 500;
/** The kinds that have a colour to set. */
const COLOURED: ReadonlySet<string> = new Set(["frame", "note", "shape", "connector"]);
const ARIA = {
  "node.a11yDescription.default": NODE_DESCRIPTION,
  "edge.a11yDescription.default": EDGE_DESCRIPTION,
  "node.a11yDescription.ariaLiveMessage": ({ x, y }: { direction: string; x: number; y: number }) => movedMessage("the element", x, y),
};

/** Hands the controller React Flow's instance and the two things it needs from React Flow's own state. */
function Bridge({ ctrl, root }: { ctrl: EditorController; root: React.RefObject<HTMLDivElement | null> }) {
  const rf = useReactFlow<CanvasNode, CanvasEdge>();
  const store = useReactFlowStoreApi();
  useEffect(() => {
    if (!root.current) return;
    ctrl.attach(rf, root.current, {
      endBoxSelection: () => store.optionsStore.setState({ nodesSelectionActive: false }),
      setMultiSelect: (on) => store.optionsStore.setState({ multiSelectionActive: on }),
    });
    // The library's credit stays on screen and out of the Tab order, which is the order of the elements (10.2).
    root.current.querySelector(".react-flow__attribution a")?.setAttribute("tabindex", "-1");
    return () => ctrl.detach();
  }, [ctrl, rf, store, root]);
  return null;
}

/** The line that follows the pointer while a connector is drawn. */
function ConnectLine({ ctrl }: { ctrl: EditorController }) {
  const connecting = useEditorState(ctrl, (s) => s.connecting);
  const nodes = useEditorState(ctrl, (s) => s.nodes);
  if (!connecting?.at) return null;
  const box = nodeBoxes(nodes).get(connecting.from);
  if (!box) return null;
  return (
    <ViewportPortal>
      <svg aria-hidden className="cv-overlay overflow-visible" style={{ left: 0, top: 0, width: 1, height: 1 }}>
        <line x1={box.x + box.w / 2} y1={box.y + box.h / 2} x2={connecting.at.x} y2={connecting.at.y} className="cv-connect-line" />
      </svg>
    </ViewportPortal>
  );
}

/** Images on their way: each a box at its final place, with the file name, and with Retry and Remove when the upload failed (8.5). */
function Uploads({ ctrl }: { ctrl: EditorController }) {
  const uploads = useEditorState(ctrl, (s) => s.uploads);
  if (!uploads.length) return null;
  return (
    <ViewportPortal>
      {uploads.map((u) => (
        <div
          key={u.key}
          role="status"
          aria-busy={u.status === "busy"}
          className="cv-overlay pointer-events-auto flex flex-col items-center justify-center gap-1.5 overflow-hidden rounded-md border border-dashed border-border-strong bg-surface p-2 text-center text-xs text-fg-muted"
          style={{ left: u.box.x, top: u.box.y, width: u.box.w, height: u.box.h }}
        >
          {u.status === "busy" ? (
            <>
              <Loader2 className="size-4 shrink-0 animate-spin text-fg-subtle motion-reduce:animate-none" aria-hidden />
              <span className="max-w-full truncate">{u.name}</span>
            </>
          ) : (
            <>
              <span className="line-clamp-3 font-medium text-danger">Upload failed: {u.error}</span>
              <span className="max-w-full truncate">{u.name}</span>
              <span className="flex gap-1.5">
                <Button size="xs" onClick={() => ctrl.retryUpload(u.key)}>
                  Retry
                </Button>
                <Button size="xs" variant="ghost" onClick={() => ctrl.removeUpload(u.key)}>
                  Remove
                </Button>
              </span>
            </>
          )}
        </div>
      ))}
    </ViewportPortal>
  );
}

/** Below 1024 px the inspector does not open by itself: the selection gets this bar instead (8.3). */
function SelectionBar({ ctrl }: { ctrl: EditorController }) {
  const count = useEditorState(ctrl, (s) => s.selected.length);
  const several = useEditorState(ctrl, (s) => s.several);
  const editing = useEditorState(ctrl, (s) => s.editing !== null);
  const [colours, setColours] = useState<{ x: number; y: number } | null>(null);
  if ((!count && !several) || editing) return null;
  const snapshot = ctrl.getSnapshot();
  const first = snapshot.selected[0];
  const text = selectionActions(ctrl).some((it) => typeof it === "object" && "label" in it && it.label === "Edit text" && !it.disabled);
  // Colour shows when everything selected has one to set and may be changed by this person.
  const picked = snapshot.selected.map((id) => snapshot.elements.get(id)).filter((el) => el !== undefined);
  const coloured = picked.length > 0 && picked.every((el) => COLOURED.has(el.kind) && !(ctrl.guest && isFixed(el, snapshot.elements, true)));
  const optional = picked.every((el) => el.kind === "frame" || el.kind === "note");
  const colourItems: MenuItem[] = [
    ...(optional ? [{ label: "No colour", onSelect: () => ctrl.patch(snapshot.selected, { color: null }, { label: "colour" }) }] : []),
    ...CANVAS_COLORS.map((color) => ({
      label: COLOR_LABELS[color],
      icon: <span aria-hidden className={cn("size-3 shrink-0 rounded-full", SWATCH_CLASS[color])} />,
      onSelect: () => ctrl.patch(snapshot.selected, { color }, { label: "colour" }),
    })),
  ];
  return (
    <>
      {/* Outside the bar: the bar is moved by a transform, which a menu at a point of the screen must not inherit. */}
      {colours && coloured && <FloatingMenu at={colours} label="Colour" items={colourItems} onClose={() => setColours(null)} />}
      <div role="toolbar" aria-label="Selection" className="absolute top-2 left-1/2 z-20 flex -translate-x-1/2 items-center gap-1 rounded-lg border border-border bg-surface p-1 shadow-[var(--shadow-pop)]">
      {several && (
        <Button size="sm" variant="primary" className="pointer-coarse:h-10" onClick={() => ctrl.setSeveral(false)}>
          Done
        </Button>
      )}
      {count > 0 && (
        <>
          {text && (
            <Button size="sm" variant="ghost" className="pointer-coarse:h-10" onClick={() => ctrl.beginEdit(first)}>
              Edit text
            </Button>
          )}
          {coloured && (
            <Button
              size="sm"
              variant="ghost"
              className="pointer-coarse:h-10"
              aria-haspopup="menu"
              aria-expanded={colours !== null}
              onClick={(e) => {
                const rect = e.currentTarget.getBoundingClientRect();
                setColours({ x: rect.left, y: rect.bottom + 4 });
              }}
            >
              Colour
            </Button>
          )}
          <Button size="sm" variant="ghost" className="pointer-coarse:h-10" onClick={ctrl.requestAsk}>
            Ask
          </Button>
          <Button size="sm" variant="ghost" className="pointer-coarse:h-10" onClick={ctrl.showInspector}>
            Details
          </Button>
          <Button
            size="sm"
            variant="ghost"
            className="pointer-coarse:h-10"
            aria-haspopup="menu"
            onClick={(e) => {
              const rect = e.currentTarget.getBoundingClientRect();
              ctrl.openMenu({ x: rect.left, y: rect.bottom + 4 });
            }}
          >
            More
          </Button>
          <Button size="sm" variant="ghost" className="text-danger pointer-coarse:h-10" onClick={ctrl.removeSelection}>
            Delete
          </Button>
        </>
      )}
      </div>
    </>
  );
}

export type CanvasEditorProps = {
  controller: EditorController;
  assetBase: string;
  /** The view the static canvas had at the swap, in React Flow's form. */
  initialViewport: Viewport;
  /**
   * What had the focus on the static view: an element id, the canvas itself, or nothing (8.3 step 5).
   * `select` marks the element the URL hash named, which is also selected.
   */
  initialFocus: { id: string; select?: boolean } | "canvas" | null;
  /** True below 1024 px: the selection toolbar shows, because the inspector does not open by itself. */
  compact: boolean;
};

/**
 * The editor (docs/canvas/SPEC.md 8.1, 8.5 and 8.6): React Flow over the nodes and edges that
 * `mapping.ts` makes, with the element components of the static view inside the nodes. Everything it
 * does goes through the controller.
 */
export function CanvasEditor({ controller: ctrl, assetBase, initialViewport, initialFocus, compact }: CanvasEditorProps) {
  const root = useRef<HTMLDivElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const nodes = useEditorState(ctrl, (s) => s.nodes);
  const edges = useEditorState(ctrl, (s) => s.edges);
  const elements = useEditorState(ctrl, (s) => s.elements);
  const tool = useEditorState(ctrl, (s) => s.tool);
  const snap = useEditorState(ctrl, (s) => s.snap);
  const zoom = useEditorState(ctrl, (s) => s.zoom);
  const space = useEditorState(ctrl, (s) => s.panning);
  const several = useEditorState(ctrl, (s) => s.several);
  const connectingByTool = useEditorState(ctrl, (s) => s.connecting !== null && s.tool === "connector");
  const adrift = useEditorState(ctrl, (s) => s.adrift);
  const hint = useEditorState(ctrl, (s) => s.hint);
  const empty = useEditorState(ctrl, (s) => s.ready && s.elements.size === 0 && s.uploads.length === 0);
  const [area, setArea] = useState({ w: 0, h: 0 });
  const [coarse, setCoarse] = useState(false);
  const [preview, setPreview] = useState<{ left: number; top: number; width: number; height: number } | null>(null);
  const suppressClick = useRef(false);

  const geometry = useMemo(() => edgeGeometry(nodes, edges), [nodes, edges]);

  useEffect(() => {
    const el = root.current;
    if (!el) return;
    const mq = window.matchMedia("(pointer: coarse)");
    const onPointer = () => setCoarse(mq.matches);
    const ro = new ResizeObserver(() => {
      setArea({ w: el.clientWidth, h: el.clientHeight });
      ctrl.areaResized(el.clientWidth);
      onPointer();
    });
    ro.observe(el);
    mq.addEventListener("change", onPointer);
    return () => {
      ro.disconnect();
      mq.removeEventListener("change", onPointer);
    };
  }, [ctrl]);

  useEffect(() => {
    ctrl.setPicker(() => fileInput.current?.click());
    return () => ctrl.setPicker(null);
  }, [ctrl]);

  // Focus moves to the element that had it on the static view, or to the editor itself. It never drops to the top of the page.
  const focused = useRef(false);
  useEffect(() => {
    if (focused.current || initialFocus === null) return;
    focused.current = true;
    if (initialFocus === "canvas") ctrl.focusCanvas();
    else if (initialFocus.select) ctrl.focusElement(initialFocus.id);
    else ctrl.focusOn(initialFocus.id);
  }, [ctrl, initialFocus]);

  // Copy, cut and paste go through the clipboard events, which is the one way a page may always write and read the clipboard.
  useEffect(() => {
    const inScope = () => {
      const active = document.activeElement;
      if (document.querySelector("dialog[open]")) return false;
      if (!active || active === document.body) return true;
      if (active.closest('input, textarea, select, [contenteditable="true"]')) return false;
      return !!root.current?.contains(active) || active.closest("[data-cv-region]") !== null;
    };
    const onCopy = (e: ClipboardEvent) => {
      if (!inScope() || window.getSelection()?.toString()) return;
      const text = ctrl.copyText();
      if (text === null || !e.clipboardData) return;
      e.clipboardData.setData("text/plain", text);
      e.preventDefault();
      ctrl.announce("Copied");
      if (e.type === "cut") ctrl.removeSelection();
    };
    const onPaste = (e: ClipboardEvent) => {
      if (!inScope() || !e.clipboardData) return;
      if (ctrl.pasteData(e.clipboardData)) e.preventDefault();
    };
    document.addEventListener("copy", onCopy);
    document.addEventListener("cut", onCopy);
    document.addEventListener("paste", onPaste);
    return () => {
      document.removeEventListener("copy", onCopy);
      document.removeEventListener("cut", onCopy);
      document.removeEventListener("paste", onPaste);
    };
  }, [ctrl]);

  const point = useCallback((e: { clientX: number; clientY: number }) => ctrl.canvasPoint({ x: e.clientX, y: e.clientY }), [ctrl]);

  const connectFrom = useCallback(
    (e: React.PointerEvent, from: string, reattach?: Connecting["reattach"]) => {
      if (e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
      ctrl.startConnect(from, reattach);
      const move = (ev: PointerEvent) => ctrl.moveConnect(point(ev));
      const stop = () => {
        window.removeEventListener("pointermove", move);
        window.removeEventListener("pointerup", up);
        window.removeEventListener("pointercancel", cancel);
        window.removeEventListener("keydown", key, true);
      };
      const up = (ev: PointerEvent) => {
        stop();
        ctrl.finishConnect(ctrl.targetAt(point(ev)));
      };
      const cancel = () => {
        stop();
        ctrl.cancelConnect();
      };
      const key = (ev: KeyboardEvent) => {
        if (ev.key !== "Escape") return;
        ev.stopPropagation();
        cancel();
      };
      window.addEventListener("pointermove", move);
      window.addEventListener("pointerup", up);
      window.addEventListener("pointercancel", cancel);
      window.addEventListener("keydown", key, true);
    },
    [ctrl, point],
  );

  const env = useMemo<EditorEnv>(() => ({ ctrl, assetBase, connectFrom }), [ctrl, assetBase, connectFrom]);

  /** A press with the Frame, Note or Shape tool: a click places the default size, a drag draws it. */
  const draw = (kind: "frame" | "note" | "shape", e: React.PointerEvent) => {
    const start = { x: e.clientX, y: e.clientY };
    const rect = root.current?.getBoundingClientRect();
    const move = (ev: PointerEvent) => {
      if (!rect) return;
      setPreview({ left: Math.min(start.x, ev.clientX) - rect.left, top: Math.min(start.y, ev.clientY) - rect.top, width: Math.abs(ev.clientX - start.x), height: Math.abs(ev.clientY - start.y) });
    };
    const stop = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", cancel);
      window.removeEventListener("keydown", key, true);
      setPreview(null);
    };
    const up = (ev: PointerEvent) => {
      stop();
      const w = Math.abs(ev.clientX - start.x);
      const h = Math.abs(ev.clientY - start.y);
      const z = ctrl.getSnapshot().zoom;
      if (w < DRAW_MIN && h < DRAW_MIN) ctrl.createAt(kind, point(ev), null);
      else ctrl.createAt(kind, ctrl.canvasPoint({ x: Math.min(start.x, ev.clientX), y: Math.min(start.y, ev.clientY) }), { w: w / z, h: h / z });
    };
    const cancel = () => stop();
    const key = (ev: KeyboardEvent) => {
      if (ev.key !== "Escape") return;
      ev.stopPropagation();
      stop();
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", cancel);
    window.addEventListener("keydown", key, true);
  };

  const inFlow = (target: EventTarget) => target instanceof Element && target.closest(".react-flow__renderer") !== null && target.closest("button, a, input, textarea") === null;
  const armed = tool === "frame" || tool === "note" || tool === "shape" || tool === "connector";

  // A press with a tool armed is the tool's, not React Flow's: it never selects, drags or pans.
  const onPointerDownCapture = (e: React.PointerEvent) => {
    if (!armed || e.button !== 0 || !inFlow(e.target)) return;
    e.preventDefault();
    e.stopPropagation();
    suppressClick.current = true;
    if (tool === "connector") {
      const target = ctrl.targetAt(point(e));
      if (!ctrl.getSnapshot().connecting) {
        if (target) ctrl.startConnect(target);
      } else ctrl.finishConnect(target);
    } else draw(tool, e);
  };
  const block = (e: React.SyntheticEvent) => {
    if (armed && inFlow(e.target)) e.stopPropagation();
  };

  // Touch: a long press opens the context menu (8.6).
  const press = useRef<{ timer: ReturnType<typeof setTimeout>; x: number; y: number } | null>(null);
  const endPress = () => {
    if (press.current) clearTimeout(press.current.timer);
    press.current = null;
  };
  const onPointerDown = (e: React.PointerEvent) => {
    if (e.pointerType !== "touch" || armed) return;
    endPress();
    const id = elementOf(e.target);
    const at = { x: e.clientX, y: e.clientY };
    press.current = {
      ...at,
      timer: setTimeout(() => {
        press.current = null;
        if (id !== null && !ctrl.getSnapshot().selected.includes(id)) ctrl.select([id]);
        ctrl.openMenu(at);
      }, LONG_PRESS_MS),
    };
  };

  const openMenu = (e: React.MouseEvent | MouseEvent, id: string | null) => {
    e.preventDefault();
    if (id !== null && !ctrl.getSnapshot().selected.includes(id)) ctrl.select([id]);
    ctrl.openMenu({ x: e.clientX, y: e.clientY });
  };

  // The view stays within half the area's size of the content on every side (8.6). An empty canvas stays around 0, 0.
  const extent = useMemo<CoordinateExtent | undefined>(() => {
    if (!area.w || !area.h) return undefined;
    const b = contentBounds([...elements.values()]) ?? { x: 0, y: 0, w: 0, h: 0 };
    const hw = area.w / 2 / zoom;
    const hh = area.h / 2 / zoom;
    return [
      [b.x - hw, b.y - hh],
      [b.x + b.w + hw, b.y + b.h + hh],
    ];
  }, [elements, area, zoom]);

  // With the Hand tool or with Space held every drag pans, wherever it starts (8.5 and 8.6).
  const panning = tool === "hand" || space;
  const selecting = tool === "select" && !space;
  return (
    <EditorContext value={env}>
      <GeometryContext value={geometry}>
        <div
          ref={root}
          data-cv-editor=""
          data-tool={tool}
          data-cv-pan={panning ? "" : undefined}
          role="region"
          aria-label="Canvas"
          tabIndex={0}
          className="cv-editor relative min-h-0 min-w-0 flex-1 outline-none focus-visible:shadow-[inset_0_0_0_2px_var(--ring)]"
          onKeyDownCapture={(e) => {
            if (!handleCanvasKey(ctrl, e)) return;
            e.preventDefault();
            e.stopPropagation();
          }}
          onPointerDownCapture={onPointerDownCapture}
          onMouseDownCapture={block}
          onTouchStartCapture={block}
          onClickCapture={(e) => {
            if (!suppressClick.current) return;
            suppressClick.current = false;
            if (inFlow(e.target)) e.stopPropagation();
          }}
          onPointerDown={onPointerDown}
          onPointerMove={(e) => {
            if (connectingByTool) ctrl.moveConnect(point(e));
            if (press.current && Math.hypot(e.clientX - press.current.x, e.clientY - press.current.y) > 8) endPress();
          }}
          onPointerUp={endPress}
          onPointerCancel={endPress}
          onDragOver={(e) => {
            if (![...e.dataTransfer.types].includes("Files")) return;
            e.preventDefault();
            e.dataTransfer.dropEffect = "copy";
          }}
          onDrop={(e) => {
            const files = [...e.dataTransfer.files];
            if (!files.length) return;
            e.preventDefault();
            void ctrl.addImages(files, point(e));
          }}
        >
          <ReactFlow<CanvasNode, CanvasEdge>
            nodes={nodes}
            edges={edges}
            nodeTypes={nodeTypes}
            edgeTypes={edgeTypes}
            onNodesChange={ctrl.onNodesChange}
            onEdgesChange={ctrl.onEdgesChange}
            defaultViewport={initialViewport}
            minZoom={MIN_ZOOM}
            maxZoom={MAX_ZOOM}
            translateExtent={extent}
            zIndexMode="manual"
            elevateNodesOnSelect={false}
            elevateEdgesOnSelect={false}
            snapToGrid={snap}
            snapGrid={SNAP_GRID}
            selectionMode={SelectionMode.Full}
            selectionOnDrag={selecting && !coarse}
            panOnDrag={panning || coarse ? true : [1]}
            selectionKeyCode={null}
            multiSelectionKeyCode={several ? null : "Shift"}
            deleteKeyCode={null}
            panActivationKeyCode="Space"
            panOnScroll
            zoomOnDoubleClick={false}
            nodesDraggable={selecting}
            nodesConnectable={false}
            elementsSelectable={selecting}
            onlyRenderVisibleElements={false}
            ariaLabelConfig={ARIA}
            onSelectionStart={() => ctrl.boxSelecting(true)}
            onSelectionEnd={() => ctrl.boxSelecting(false)}
            onNodeDragStart={(e, _node, dragged) => ctrl.dragStart(e, dragged)}
            onNodeDrag={(_e, node) => ctrl.dragMove(node)}
            onNodeDragStop={(e, node) => ctrl.dragStop(e, node)}
            onNodeDoubleClick={(_e, node) => ctrl.activate(node.id)}
            onEdgeDoubleClick={(_e, edge) => ctrl.activate(edge.id)}
            onNodeContextMenu={(e, node) => openMenu(e, node.id)}
            onEdgeContextMenu={(e, edge) => openMenu(e, edge.id)}
            onPaneContextMenu={(e) => openMenu(e, null)}
            onMove={(_e, v) => ctrl.viewportChanged(v)}
            onMoveEnd={(_e, v) => ctrl.viewportChanged(v, true)}
          >
            <Bridge ctrl={ctrl} root={root} />
            <ConnectLine ctrl={ctrl} />
            <Uploads ctrl={ctrl} />
          </ReactFlow>

          {preview && <div aria-hidden className="pointer-events-none absolute z-20 rounded-sm border border-accent bg-accent-soft/40" style={preview} />}
          {compact && <SelectionBar ctrl={ctrl} />}
          {empty && (
            <div className="pointer-events-none absolute inset-0 z-10 flex items-center justify-center p-6">
              <div className="pointer-events-auto flex max-w-sm flex-col items-center gap-3 text-center">
                <p className="text-[13px] text-fg-muted">
                  {ctrl.guest ? "This canvas is empty. Press F to add a frame, or drop an image." : "This canvas is empty. Press F to add a frame, drop an image, or ask a chat to post here."}
                </p>
                <div className="flex gap-2">
                  <Button
                    onClick={() => {
                      ctrl.setTool("frame");
                      ctrl.placeArmed();
                    }}
                  >
                    Add frame
                  </Button>
                  <Button onClick={ctrl.openImagePicker}>Add image</Button>
                </div>
              </div>
            </div>
          )}
          {adrift && !empty && (
            <Button className="absolute bottom-4 left-1/2 z-20 -translate-x-1/2 shadow-[var(--shadow-pop)]" onClick={ctrl.backToContent}>
              Back to content
            </Button>
          )}
          {hint && (
            <p role="status" className="pointer-events-none absolute bottom-4 left-1/2 z-20 -translate-x-1/2 rounded-md border border-border bg-surface px-3 py-1.5 text-xs text-fg-muted shadow-[var(--shadow-pop)]">
              {hint}
            </p>
          )}
          <input
            ref={fileInput}
            type="file"
            multiple
            accept={ctrl.accept}
            className="sr-only"
            tabIndex={-1}
            aria-hidden
            onChange={(e) => {
              const files = [...(e.target.files ?? [])];
              e.target.value = "";
              if (files.length) void ctrl.addImages(files, null);
            }}
          />
          <ContextMenu controller={ctrl} />
          <EditorDialogs />
        </div>
      </GeometryContext>
    </EditorContext>
  );
}

/** The save status of the top bar (8.3 and 9.5), with "Updates paused" after ten idle minutes. */
export function EditorStatus({ controller: ctrl }: { controller: EditorController }) {
  const status = useEditorState(ctrl, (s) => s.status);
  const paused = useEditorState(ctrl, (s) => s.paused);
  if (status === "gone") return null;
  if (status === "signedOut")
    return (
      <a href="/login" target="_blank" rel="noreferrer" className="text-danger underline underline-offset-2">
        {SAVE_STATUS_TEXT.signedOut}
      </a>
    );
  const text = `${SAVE_STATUS_TEXT[status]}${paused ? `${status === "offline" ? " " : ". "}Updates paused` : ""}`;
  return (
    <span className={status === "retrying" || status === "offline" ? "text-waiting-fg" : undefined} title={text}>
      {text}
    </span>
  );
}

/** "Your text was not saved": text a refused save, a dead link or a removed canvas left behind, read-only with Copy (9.5). */
export function LostTexts({ controller: ctrl }: { controller: EditorController }) {
  const texts = useEditorState(ctrl, (s) => s.lostTexts);
  const [copied, setCopied] = useState<number | null>(null);
  if (!texts.length) return null;
  return (
    <section aria-label="Your text was not saved" className="absolute right-3 bottom-3 z-40 flex max-h-[60%] w-[min(360px,calc(100%-1.5rem))] flex-col gap-2 overflow-y-auto rounded-lg border border-border bg-surface p-3 shadow-[var(--shadow-pop)]">
      <div className="flex items-center gap-2">
        <h2 className="min-w-0 flex-1 text-[13px] font-semibold">Your text was not saved</h2>
        <Button size="xs" variant="ghost" onClick={ctrl.dismissLostTexts}>
          Dismiss
        </Button>
      </div>
      {texts.map((t, i) => (
        <div key={i} className="flex flex-col gap-1.5">
          <textarea readOnly rows={Math.min(6, Math.max(2, t.text.split("\n").length))} value={t.text} aria-label={`Unsaved text ${i + 1}`} className="w-full resize-y rounded-md border border-border bg-surface-2 px-2 py-1.5 text-xs text-fg" />
          <Button
            size="xs"
            className="self-start"
            onClick={() => {
              void navigator.clipboard.writeText(t.text).then(
                () => setCopied(i),
                () => setCopied(null),
              );
            }}
          >
            {copied === i ? "Copied" : "Copy"}
          </Button>
        </div>
      ))}
    </section>
  );
}

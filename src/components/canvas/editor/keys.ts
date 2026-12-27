/**
 * The keyboard map of the editor (docs/canvas/SPEC.md 8.6 and 10.2). Every action has a route that
 * needs no pointer. Keys act only when focus is on the canvas, never in a text field, a select, a
 * menu or a dialog, and Cmd/Ctrl with 0, 1, plus or minus always stay with the browser.
 */
import type { ShapeName } from "@/lib/canvas/types";
import { isMac, type EditorController, type Tool } from "./controller";

const TOOL_KEYS: Record<string, Tool> = { v: "select", h: "hand", f: "frame", n: "note", r: "shape" };
const ARROWS: Record<string, [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
const STEP = 8;
const BIG_STEP = 32;
const PAN_STEP = 64;

/** True when the event comes from somewhere that takes the key itself. */
function typing(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  return target.closest('input, textarea, select, [contenteditable="true"], dialog, [role="menu"], [role="listbox"], [role="combobox"]') !== null;
}

/** The element id of the node or edge the event came from. */
export function elementOf(target: EventTarget | null): string | null {
  if (!(target instanceof Element)) return null;
  const el = target.closest<HTMLElement | SVGElement>(".react-flow__node, .react-flow__edge");
  return el?.dataset.id ?? null;
}

/**
 * A tool key: arms a tool, or opens the picker or the dialog of one. These also act with focus in the
 * tool rail. True when the key was taken.
 */
export function handleToolKey(ctrl: EditorController, e: { key: string; shiftKey: boolean; metaKey: boolean; ctrlKey: boolean; altKey: boolean; target: EventTarget | null }): boolean {
  if (e.metaKey || e.ctrlKey || e.altKey || typing(e.target)) return false;
  const key = e.key.toLowerCase();
  const tool = TOOL_KEYS[key];
  if (tool) ctrl.setTool(tool, { sticky: e.shiftKey });
  else if (key === "c") {
    const s = ctrl.getSnapshot();
    const only = s.selected.length === 1 ? s.elements.get(s.selected[0]) : undefined;
    if (only && only.kind !== "connector") ctrl.openDialog({ kind: "connectTo", from: only.id });
    else ctrl.setTool("connector", { sticky: e.shiftKey });
  } else if (key === "i") ctrl.openImagePicker();
  else if (key === "p" && !ctrl.guest) ctrl.openDialog({ kind: "compare" });
  else if (key === "g") ctrl.openDialog({ kind: "chart" });
  else return false;
  return true;
}

/** A key pressed with focus on the canvas. True when the editor took it: the caller then stops the event. */
export function handleCanvasKey(ctrl: EditorController, e: React.KeyboardEvent): boolean {
  if (typing(e.target)) return false;
  const s = ctrl.getSnapshot();
  const mod = e.metaKey || e.ctrlKey;
  const target = e.target instanceof Element ? e.target : null;
  const onControl = target?.closest("button, a[href], summary") != null;
  const focused = elementOf(e.target);
  const key = e.key;

  // The browser's zoom and tab keys are never taken.
  if (mod && (key === "0" || key === "1" || key === "+" || key === "-" || key === "=")) return false;

  if (key === "Tab") {
    if (mod || e.altKey) return false;
    const next = ctrl.nextFocus(focused, e.shiftKey ? "previous" : "next");
    if (next !== null) {
      ctrl.focusOn(next);
      return true;
    }
    if (e.shiftKey && focused !== null) {
      ctrl.focusCanvas();
      return true;
    }
    // Past the last element: out of the canvas, to the inspector when it is open (10.2).
    return !e.shiftKey && focused !== null && ctrl.leaveCanvas();
  }
  if (key === "PageDown" || key === "PageUp" || key === "Home" || key === "End") {
    const next = ctrl.nextFocus(focused, key === "PageDown" ? "nextFrame" : key === "PageUp" ? "previousFrame" : key === "Home" ? "first" : "last");
    if (next !== null) ctrl.focusOn(next);
    return true;
  }
  if (onControl && (key === "Enter" || key === " ")) return false;

  if (key === " ") {
    // React Flow would select the node on Space. Space is the pan key only (8.6).
    if (focused !== null) e.preventDefault();
    return focused !== null;
  }
  if (key === "Escape") {
    if (s.menu) ctrl.openMenu(null);
    else if (s.connecting) ctrl.cancelConnect();
    else if (s.several) ctrl.setSeveral(false);
    else if (s.selected.length) ctrl.clearSelection();
    else if (s.tool !== "select") ctrl.setTool("select");
    // React Flow selects a focused element on Escape when it is not selected, so the key never reaches it.
    else return focused !== null;
    return true;
  }
  if (key === "Enter") {
    if (mod || e.altKey) return false;
    if (!e.shiftKey && ctrl.placeArmed()) return true;
    if (focused === null) return false;
    if (e.shiftKey) ctrl.select([focused], { toggle: true });
    else if (!s.selected.includes(focused)) ctrl.select([focused]);
    else ctrl.activate(focused);
    return true;
  }
  if (key === "F2") {
    const id = focused ?? s.selected[0];
    if (id === undefined) return false;
    if (!s.selected.includes(id)) ctrl.select([id]);
    ctrl.activate(id);
    return true;
  }
  if (key in ARROWS) {
    if (mod) return false;
    const [x, y] = ARROWS[key];
    const step = e.shiftKey ? BIG_STEP : STEP;
    if (ctrl.nudge(x * step, y * step, e.altKey)) return true;
    if (s.selected.length || e.altKey) return true;
    ctrl.pan(x * PAN_STEP, y * PAN_STEP);
    return true;
  }
  if (key === "Delete" || key === "Backspace") {
    if (!s.selected.length) return false;
    ctrl.removeSelection();
    return true;
  }
  if (key === "ContextMenu" || (key === "F10" && e.shiftKey)) {
    const id = focused ?? s.selected[0];
    if (id !== undefined && !s.selected.includes(id)) ctrl.select([id]);
    const rect = (target?.closest(".react-flow__node, .react-flow__edge") ?? target)?.getBoundingClientRect();
    ctrl.openMenu(rect ? { x: rect.left + Math.min(rect.width / 2, 120), y: rect.top + Math.min(rect.height / 2, 40) } : { x: 80, y: 80 });
    return true;
  }

  if (mod) {
    const lower = key.toLowerCase();
    if (lower === "a") ctrl.selectAll();
    else if (lower === "d") ctrl.duplicate();
    else if (lower === "z") (e.shiftKey ? ctrl.redo : ctrl.undo)();
    else if (lower === "y" && e.ctrlKey && !e.metaKey) ctrl.redo();
    else if (lower === "l" && e.shiftKey && !ctrl.guest) {
      const locked = s.selected.some((id) => s.elements.get(id)?.locked);
      ctrl.setLocked(!locked);
    } else return false;
    return true;
  }
  if (e.altKey) return false;

  if (e.shiftKey && (e.code === "Digit1" || e.code === "Digit2" || e.code === "Digit0")) {
    if (e.code === "Digit1") ctrl.fitAll();
    else if (e.code === "Digit2") ctrl.fitSelection();
    else ctrl.zoomTo(1);
    return true;
  }
  if (key === "?") {
    ctrl.openDialog({ kind: "shortcuts" });
    return true;
  }
  if (key === "+" || key === "=") {
    ctrl.zoomIn();
    return true;
  }
  if (key === "-") {
    ctrl.zoomOut();
    return true;
  }
  if (key === "]" || key === "[") {
    ctrl.layer(key === "]" ? "front" : "back");
    return true;
  }
  return handleToolKey(ctrl, e);
}

const cmd = () => (isMac() ? "Cmd" : "Ctrl");

/** The shortcuts dialog of the editor (Shift+?). */
export function editorShortcuts(guest: boolean): [string, string][] {
  const c = cmd();
  return [
    ["V, H", "Select, and Hand. Hold Space to pan."],
    ["F, N, R, C", "Frame, Note, Shape and Connector tools. Enter places one of default size."],
    [guest ? "I, G" : "I, P, G", guest ? "Add images, or a chart" : "Add images, a comparison or a chart"],
    ["Tab, Shift+Tab", "Next or previous element"],
    ["Page Down, Page Up", "Next or previous frame"],
    ["Home, End", "First or last element"],
    ["F6, Shift+F6", "Move between the top bar, the tools, the outline, the canvas and the inspector"],
    ["Alt+O", "Show or hide the outline"],
    ["Alt+N, Alt+Shift+N", "Go to the next or the previous unseen change"],
    ["Alt+I", "Collapse the inspector, or let it open on selection again"],
    ["Alt+A, Alt+R", "Ask the chat about the selection, and open the list of requests"],
    ["Enter", "Select the focused element. On a selected one: edit its text or open it."],
    ["Shift+Enter", "Add the focused element to the selection, or take it out"],
    ["F2", "Edit the text, or open the image, the comparison or the chart data"],
    ["Arrow keys", "Move the selection 8 px, with Shift 32 px. With nothing selected, pan."],
    ["Alt+Arrow keys", "Resize the selection 8 px, with Shift 32 px"],
    ["Delete, Backspace", "Remove the selection"],
    ["Escape", "Cancel, then clear the selection, then return to Select"],
    [`${c}+A`, "Select everything in the frame of the selection, or everything"],
    [`${c}+C, ${c}+X, ${c}+V, ${c}+D`, "Copy, cut, paste, duplicate"],
    [`${c}+Z, Shift+${c}+Z`, "Undo, redo"],
    ["], [", "Bring to front, send to back"],
    ["C", "With one element selected: connect it to another"],
    ["Shift+1, Shift+2, Shift+0", "Fit all, fit the selection, 100 percent"],
    ["Plus, Minus", "Zoom in and out"],
    ...(guest ? [] : ([[`${c}+Shift+L`, "Lock or unlock"]] as [string, string][])),
    ["Shift+F10", "Actions for the selection"],
    [`${c}+Shift+E`, "Export the selection, a frame, an area or the whole canvas"],
    ["Alt+T", "Go to the newest notification"],
    ["Shift+?", "This list"],
  ];
}

export const SHAPE_ORDER: ShapeName[] = ["rect", "pill", "ellipse", "diamond", "cylinder"];

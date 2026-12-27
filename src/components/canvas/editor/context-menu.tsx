"use client";

import { ArrowDownToLine, ArrowUpToLine, ClipboardPaste, Columns2, Copy, CopyPlus, Download, FolderInput, Link2, ListChecks, Lock, LockOpen, MessageSquarePlus, Pencil, Repeat2, Trash2 } from "lucide-react";
import type { MenuItem } from "@/components/ui/dropdown-menu";
import { FloatingMenu } from "../floating-menu";
import { useEditorState } from "./context";
import { isMac, type EditorController } from "./controller";
import { isFixed } from "./mapping";

export { FloatingMenu };

/**
 * The actions for the selection (docs/canvas/SPEC.md 8.6), in the order of the context menu. The
 * outline's row menus and the selection toolbar's "More" show the same list.
 */
export function selectionActions(ctrl: EditorController): MenuItem[] {
  const s = ctrl.getSnapshot();
  const picked = s.selected.map((id) => s.elements.get(id)).filter((el) => el !== undefined);
  const mod = isMac() ? "⌘" : "Ctrl+";
  const paste: MenuItem = { label: "Paste", icon: <ClipboardPaste />, hint: `${mod}V`, onSelect: () => void ctrl.pasteFromMenu() };
  const several: MenuItem = { label: s.several ? "Done selecting" : "Select several", icon: <ListChecks />, onSelect: () => ctrl.setSeveral(!s.several) };
  // The page's composer, about the selection, or about the frame in view when nothing is selected (section 15).
  const ask: MenuItem = { label: "Ask the chat", icon: <MessageSquarePlus />, hint: "Alt+A", onSelect: () => ctrl.requestAsk() };
  if (!picked.length) return [ask, "separator", paste, several];

  const one = picked.length === 1 ? picked[0] : null;
  const fixed = picked.every((el) => isFixed(el, s.elements, ctrl.guest));
  const boxes = picked.filter((el) => el.kind !== "connector");
  const movable = boxes.filter((el) => el.kind !== "frame" && !isFixed(el, s.elements, ctrl.guest));
  const locked = picked.some((el) => el.locked);
  const text = one && (one.kind === "note" || one.kind === "shape" || one.kind === "connector" || one.kind === "frame");
  const items: MenuItem[] = [ask, "separator"];
  if (one && text) items.push({ label: "Edit text", icon: <Pencil />, hint: "Enter", disabled: ctrl.guest && fixed, onSelect: () => ctrl.beginEdit(one.id) });
  items.push(
    { label: "Duplicate", icon: <CopyPlus />, hint: `${mod}D`, disabled: !boxes.length, onSelect: () => ctrl.duplicate() },
    { label: "Copy", icon: <Copy />, hint: `${mod}C`, disabled: !boxes.length, onSelect: () => void ctrl.copy() },
    paste,
    "separator",
    { label: "Bring to front", icon: <ArrowUpToLine />, hint: "]", disabled: !boxes.length || fixed, onSelect: () => ctrl.layer("front") },
    { label: "Send to back", icon: <ArrowDownToLine />, hint: "[", disabled: !boxes.length || fixed, onSelect: () => ctrl.layer("back") },
    { label: "Move to frame", icon: <FolderInput />, disabled: !movable.length, onSelect: () => ctrl.openDialog({ kind: "moveTo", ids: movable.map((el) => el.id) }) },
  );
  if (ctrl.comparePair()) items.push({ label: "Make comparison", icon: <Columns2 />, disabled: fixed, onSelect: () => ctrl.makeComparison() });
  if (one?.kind === "compare") items.push({ label: "Swap before and after", icon: <Repeat2 />, disabled: fixed, onSelect: () => ctrl.swapCompare(one.id) });
  items.push("separator", several);
  if (!ctrl.guest) items.push({ label: locked ? "Unlock" : "Lock", icon: locked ? <LockOpen /> : <Lock />, hint: `${mod}${isMac() ? "⇧" : "Shift+"}L`, onSelect: () => ctrl.setLocked(!locked) });
  if (one) items.push({ label: "Copy link to element", icon: <Link2 />, onSelect: () => void ctrl.copyLinkTo(one.id) });
  // The page's Export dialog, set to the selection or to this frame (8.19). A connector alone is nothing to draw.
  items.push({ label: "Export selection…", icon: <Download />, disabled: !boxes.length, onSelect: () => ctrl.requestExport({ scope: "selection" }) });
  if (one?.kind === "frame") items.push({ label: "Export frame…", icon: <Download />, onSelect: () => ctrl.requestExport({ scope: "frame", frame: one.id }) });
  items.push("separator", { label: "Delete", icon: <Trash2 />, hint: "Del", danger: true, disabled: fixed, onSelect: () => ctrl.removeSelection() });
  return items;
}

/** The context menu of the canvas: right-click, Shift+F10, the menu key and a long press. */
export function ContextMenu({ controller: ctrl }: { controller: EditorController }) {
  const menu = useEditorState(ctrl, (s) => s.menu);
  if (!menu) return null;
  return (
    <FloatingMenu
      at={menu}
      label="Actions"
      items={selectionActions(ctrl)}
      onClose={(refocus) => {
        ctrl.openMenu(null);
        if (refocus) ctrl.focusAfterMenu();
      }}
    />
  );
}

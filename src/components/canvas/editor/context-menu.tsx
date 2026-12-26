"use client";

import { ArrowDownToLine, ArrowUpToLine, ClipboardPaste, Columns2, Copy, CopyPlus, Download, FolderInput, Link2, ListChecks, Lock, LockOpen, Pencil, Repeat2, Trash2 } from "lucide-react";
import { useEffect, useLayoutEffect, useRef } from "react";
import type { MenuItem } from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/cn";
import { useEditorState } from "./context";
import { isMac, type EditorController } from "./controller";
import { isFixed } from "./mapping";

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
  if (!picked.length) return [paste, several];

  const one = picked.length === 1 ? picked[0] : null;
  const fixed = picked.every((el) => isFixed(el, s.elements, ctrl.guest));
  const boxes = picked.filter((el) => el.kind !== "connector");
  const movable = boxes.filter((el) => el.kind !== "frame" && !isFixed(el, s.elements, ctrl.guest));
  const locked = picked.some((el) => el.locked);
  const text = one && (one.kind === "note" || one.kind === "shape" || one.kind === "connector" || one.kind === "frame");
  const items: MenuItem[] = [];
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

/** A menu at a point of the screen, with the keys of the app's dropdown menu. Escape and a click elsewhere close it. */
export function FloatingMenu({ at, items, label, onClose }: { at: { x: number; y: number }; items: MenuItem[]; label: string; onClose: (refocus: boolean) => void }) {
  const box = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    // Kept inside the window, and shown only once it is in place.
    el.style.left = `${Math.max(8, Math.min(at.x, window.innerWidth - el.offsetWidth - 8))}px`;
    el.style.top = `${Math.max(8, Math.min(at.y, window.innerHeight - el.offsetHeight - 8))}px`;
    el.style.visibility = "visible";
    el.querySelector<HTMLElement>('[role="menuitem"]:not([aria-disabled="true"])')?.focus({ preventScroll: true });
  }, [at.x, at.y]);

  useEffect(() => {
    const onDown = (e: PointerEvent) => {
      if (!box.current?.contains(e.target as Node)) onClose(false);
    };
    document.addEventListener("pointerdown", onDown, true);
    return () => document.removeEventListener("pointerdown", onDown, true);
  }, [onClose]);

  const onKeyDown = (e: React.KeyboardEvent) => {
    const els = [...(box.current?.querySelectorAll<HTMLElement>('[role="menuitem"]:not([aria-disabled="true"])') ?? [])];
    const i = els.indexOf(document.activeElement as HTMLElement);
    if (e.key === "ArrowDown") els[(i + 1) % els.length]?.focus();
    else if (e.key === "ArrowUp") els[(i - 1 + els.length) % els.length]?.focus();
    else if (e.key === "Home") els[0]?.focus();
    else if (e.key === "End") els[els.length - 1]?.focus();
    else if (e.key === "Escape" || e.key === "Tab") onClose(true);
    else return;
    e.preventDefault();
    e.stopPropagation();
  };

  return (
    <div
      ref={box}
      role="menu"
      aria-label={label}
      onKeyDown={onKeyDown}
      onContextMenu={(e) => e.preventDefault()}
      className="fixed z-[60] min-w-52 rounded-lg border border-border bg-surface p-1 shadow-[var(--shadow-pop)]"
      style={{ left: at.x, top: at.y, visibility: "hidden" }}
    >
      {items.map((it, i) => {
        if (it === "separator") return <div key={i} role="separator" className="my-1 h-px bg-border" />;
        if ("heading" in it) return null;
        return (
          <button
            key={i}
            type="button"
            role="menuitem"
            tabIndex={-1}
            aria-disabled={it.disabled || undefined}
            onClick={() => {
              onClose(true);
              it.onSelect?.();
            }}
            className={cn(
              "flex w-full items-center gap-2 rounded-[5px] px-2 py-1.5 text-left text-[13px] outline-none pointer-coarse:py-2.5",
              it.danger ? "text-danger hover:bg-danger-soft focus:bg-danger-soft" : "text-fg hover:bg-surface-2 focus:bg-surface-2",
              it.disabled && "pointer-events-none opacity-50",
              "[&_svg]:size-3.5 [&_svg]:shrink-0 [&_svg]:text-fg-subtle",
            )}
          >
            {it.icon}
            <span className="min-w-0 flex-1 truncate">{it.label}</span>
            {it.hint && <span className="text-xs text-fg-subtle">{it.hint}</span>}
          </button>
        );
      })}
    </div>
  );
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

"use client";

import { useEffect, useLayoutEffect, useRef } from "react";
import type { MenuItem } from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/cn";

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

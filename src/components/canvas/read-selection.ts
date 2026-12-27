"use client";

import { useEffect, useRef, useState, type RefObject } from "react";
import type { Box, Point } from "@/lib/canvas/geometry";
import { clickSelection, marqueeHits, marqueeSelection, type RequestRow } from "./request-logic";

/**
 * Selection on the static view (docs/canvas/SPEC.md 15.12): what a request is about, picked in Read
 * mode and on a share link that can ask. Nothing here edits. A click selects one element, Shift with
 * a click adds one or takes it out, and a drag that starts on the empty canvas or on a frame's own
 * background selects what its rectangle touches. With Shift the drag may start anywhere and adds.
 *
 * A link, a button and an image that opens keep their click. Text can still be selected by dragging
 * over it: a click that ended a text selection selects nothing.
 */
export type ReadSelection = {
  selected: readonly string[];
  set(ids: readonly string[]): void;
  /**
   * The element that shows the rectangle being dragged. The hook places it itself, in window
   * coordinates and at most once a frame, so a drag renders nothing in React: only the selection
   * it ends with does.
   */
  marquee: RefObject<HTMLDivElement | null>;
};

export type ReadSelectionOptions = {
  enabled: boolean;
  /** The element that holds the static canvas. */
  root: RefObject<HTMLElement | null>;
  /** The rows in canvas coordinates, as they are now. */
  rows: () => readonly RequestRow[];
  /** A point of the window in canvas coordinates. */
  toCanvas: (client: Point) => Point;
  /** Right click, the menu key or a long press: the page opens its menu at `at`. `id` was selected first when it was not. */
  onMenu: (at: Point) => void;
};

const DRAG_MIN = 4;
const CONTROL = 'a[href], button, summary, input, textarea, select, label, [role="button"], [contenteditable="true"]';

const elementOf = (target: EventTarget | null) => (target instanceof Element ? target.closest<HTMLElement>("[data-el]") : null);
const onControl = (target: EventTarget | null) => target instanceof Element && target.closest(CONTROL) !== null;

export function useReadSelection({ enabled, root, rows, toCanvas, onMenu }: ReadSelectionOptions): ReadSelection {
  const [selected, setSelected] = useState<readonly string[]>([]);
  const marquee = useRef<HTMLDivElement | null>(null);
  const now = useRef({ selected, rows, toCanvas, onMenu });
  useEffect(() => {
    now.current = { selected, rows, toCanvas, onMenu };
  });

  useEffect(() => {
    const scroller = root.current?.querySelector<HTMLElement>("[data-cv-scroll]");
    if (!enabled || !scroller) return;
    /** A click that follows a drag belongs to the drag. */
    let swallowUntil = 0;
    let endDrag: (() => void) | null = null;

    const onClick = (e: MouseEvent) => {
      if (Date.now() < swallowUntil) {
        swallowUntil = 0;
        e.preventDefault();
        e.stopPropagation();
        return;
      }
      if (e.button !== 0 || e.metaKey || e.ctrlKey || e.altKey) return;
      const id = elementOf(e.target)?.dataset.el ?? null;
      if (e.shiftKey) {
        if (id === null) return;
        // Shift with a click is the selection's, on a link and an image too.
        e.preventDefault();
        e.stopPropagation();
        window.getSelection()?.removeAllRanges();
        setSelected(clickSelection(now.current.selected, id, true));
        return;
      }
      if (onControl(e.target) || window.getSelection()?.toString()) return;
      setSelected(clickSelection(now.current.selected, id, false));
    };

    const onPointerDown = (e: PointerEvent) => {
      if (e.pointerType !== "mouse" || e.button !== 0 || e.metaKey || e.ctrlKey || e.altKey || endDrag) return;
      // A press on the scroll bar is the scroll bar's.
      if (e.target === scroller && (e.offsetX >= scroller.clientWidth || e.offsetY >= scroller.clientHeight)) return;
      const el = elementOf(e.target);
      const free = (!el || el.dataset.kind === "frame") && !onControl(e.target) && !(e.target instanceof Element && e.target.closest(".cv-frame-head"));
      if (!e.shiftKey && !free) return;
      const start = { x: e.clientX, y: e.clientY };
      const shift = e.shiftKey;
      let dragging = false;
      let frame = 0;
      let latest: Box | null = null;
      const draw = () => {
        frame = 0;
        const el = marquee.current;
        if (!el || !latest) return;
        el.style.left = `${latest.x}px`;
        el.style.top = `${latest.y}px`;
        el.style.width = `${latest.w}px`;
        el.style.height = `${latest.h}px`;
        el.hidden = false;
      };
      const rectTo = (ev: { clientX: number; clientY: number }): Box => ({
        x: Math.min(start.x, ev.clientX),
        y: Math.min(start.y, ev.clientY),
        w: Math.abs(ev.clientX - start.x),
        h: Math.abs(ev.clientY - start.y),
      });
      const move = (ev: PointerEvent) => {
        if (!dragging && Math.hypot(ev.clientX - start.x, ev.clientY - start.y) < DRAG_MIN) return;
        if (!dragging) {
          dragging = true;
          scroller.setAttribute("data-cv-selecting", "");
        }
        window.getSelection()?.removeAllRanges();
        latest = rectTo(ev);
        if (!frame) frame = requestAnimationFrame(draw);
      };
      const stop = () => {
        window.removeEventListener("pointermove", move);
        window.removeEventListener("pointerup", up);
        window.removeEventListener("pointercancel", stop);
        window.removeEventListener("keydown", key, true);
        scroller.removeAttribute("data-cv-selecting");
        cancelAnimationFrame(frame);
        frame = 0;
        latest = null;
        if (marquee.current) marquee.current.hidden = true;
        endDrag = null;
      };
      const up = (ev: PointerEvent) => {
        stop();
        if (!dragging) return;
        swallowUntil = Date.now() + 300;
        const r = rectTo(ev);
        const a = now.current.toCanvas({ x: r.x, y: r.y });
        const b = now.current.toCanvas({ x: r.x + r.w, y: r.y + r.h });
        const hits = marqueeHits(now.current.rows(), { x: a.x, y: a.y, w: b.x - a.x, h: b.y - a.y });
        setSelected(marqueeSelection(now.current.selected, hits, shift || ev.shiftKey));
      };
      const key = (ev: KeyboardEvent) => {
        if (ev.key !== "Escape" || !dragging) return;
        ev.stopPropagation();
        swallowUntil = Date.now() + 300;
        stop();
      };
      endDrag = stop;
      window.addEventListener("pointermove", move);
      window.addEventListener("pointerup", up);
      window.addEventListener("pointercancel", stop);
      window.addEventListener("keydown", key, true);
    };

    const onContextMenu = (e: MouseEvent) => {
      // A link keeps the browser's own menu, and so does selected text, which it can copy.
      if ((e.target instanceof Element && e.target.closest("a[href]")) || window.getSelection()?.toString()) return;
      e.preventDefault();
      const id = elementOf(e.target)?.dataset.el;
      if (id !== undefined && !now.current.selected.includes(id)) setSelected([id]);
      now.current.onMenu({ x: e.clientX, y: e.clientY });
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (e.defaultPrevented || onControl(e.target)) return;
      if (e.key === "Escape" && now.current.selected.length) {
        e.preventDefault();
        setSelected([]);
      } else if (e.key === "ContextMenu" || (e.key === "F10" && e.shiftKey)) {
        const el = elementOf(e.target);
        const id = el?.dataset.el;
        if (id !== undefined && !now.current.selected.includes(id)) setSelected([id]);
        const rect = (el ?? scroller).getBoundingClientRect();
        e.preventDefault();
        now.current.onMenu({ x: rect.left + Math.min(rect.width / 2, 120), y: rect.top + Math.min(rect.height / 2, 40) });
      } else if (e.key === "Enter" && e.shiftKey) {
        // The key the editor uses: add the focused element to the selection, or take it out.
        const id = elementOf(e.target)?.dataset.el;
        if (id === undefined) return;
        e.preventDefault();
        setSelected(clickSelection(now.current.selected, id, true));
      }
    };

    scroller.addEventListener("click", onClick, true);
    scroller.addEventListener("pointerdown", onPointerDown);
    scroller.addEventListener("contextmenu", onContextMenu);
    scroller.addEventListener("keydown", onKeyDown);
    return () => {
      endDrag?.();
      scroller.removeEventListener("click", onClick, true);
      scroller.removeEventListener("pointerdown", onPointerDown);
      scroller.removeEventListener("contextmenu", onContextMenu);
      scroller.removeEventListener("keydown", onKeyDown);
    };
  }, [enabled, root]);

  return { selected: enabled ? selected : EMPTY, set: setSelected, marquee };
}

const EMPTY: readonly string[] = [];

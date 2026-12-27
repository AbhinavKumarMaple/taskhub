"use client";

import { useEffect, useMemo, type RefObject } from "react";
import type { Box, Viewport } from "@/lib/canvas/geometry";

/**
 * Where the canvas is on screen, for what the page draws over it: the pins of the requests, the
 * selection of the static view and the cards anchored to them (docs/canvas/SPEC.md 15.12).
 *
 * The static view scrolls a zoomed layer and the editor moves React Flow's viewport. Both are read
 * here into one form, `screen = canvas * zoom + {x, y}` measured from the top left of the page, and
 * written as CSS variables onto the layer that holds the pins. A scroll or a zoom then moves the pins
 * with one style change and no React render.
 */
export type CanvasViewport = {
  /** Ref callback of the layer: it gets `--rq-x`, `--rq-y`, `--rq-z` and the place of the canvas on screen. */
  layer(el: HTMLElement | null): void;
  /** A box of the canvas in window coordinates, as `getBoundingClientRect` would give it. */
  toScreen(box: Box): Box;
  /** The part of the window the canvas takes, or null before it is on the page. */
  frame(): Box | null;
  /** Called after every scroll, zoom and resize. */
  subscribe(listener: () => void): () => void;
};

type Source = {
  /** The element the canvas is clipped by. */
  clip: HTMLElement;
  /** The view, measured from the top left of `clip`. */
  read(): Viewport;
  /** Calls back when the view may have changed. Returns the cleanup. */
  watch(changed: () => void): () => void;
};

const TRANSFORM = /translate\(\s*(-?[\d.e+-]+)px\s*,\s*(-?[\d.e+-]+)px\s*\)\s*scale\(\s*(-?[\d.e+-]+)\s*\)/;

/** React Flow keeps its view as the transform of one element. */
export function parseFlowTransform(text: string): Viewport | null {
  const m = TRANSFORM.exec(text);
  if (!m) return null;
  const [x, y, zoom] = [Number(m[1]), Number(m[2]), Number(m[3])];
  return [x, y, zoom].every(Number.isFinite) && zoom > 0 ? { x, y, zoom } : null;
}

function editorSource(area: HTMLElement): Source | null {
  const clip = area.querySelector<HTMLElement>("[data-cv-editor]");
  const pane = clip?.querySelector<HTMLElement>(".react-flow__viewport");
  if (!clip || !pane) return null;
  return {
    clip,
    read: () => parseFlowTransform(pane.style.transform) ?? { x: 0, y: 0, zoom: 1 },
    watch(changed) {
      const mo = new MutationObserver(changed);
      mo.observe(pane, { attributes: true, attributeFilter: ["style"] });
      return () => mo.disconnect();
    },
  };
}

function staticSource(area: HTMLElement, view: StaticView): Source | null {
  const clip = area.querySelector<HTMLElement>("[data-cv-scroll]");
  if (!clip) return null;
  return {
    clip,
    read: () => view.viewport(),
    watch(changed) {
      clip.addEventListener("scroll", changed, { passive: true });
      const off = view.subscribe(changed);
      return () => {
        clip.removeEventListener("scroll", changed);
        off();
      };
    },
  };
}

/** What the hook needs of the static view's store. */
export type StaticView = { viewport(): Viewport; subscribe(listener: () => void): () => void };

class ViewportStore implements CanvasViewport {
  private el: HTMLElement | null = null;
  private view: Viewport = { x: 0, y: 0, zoom: 1 };
  private clip: Box | null = null;
  private listeners = new Set<() => void>();
  private source: Source | null = null;

  layer = (el: HTMLElement | null) => {
    this.el = el;
    this.write();
  };

  toScreen = (box: Box): Box => {
    const { x, y, zoom } = this.view;
    const left = this.clip?.x ?? 0;
    const top = this.clip?.y ?? 0;
    return { x: left + x + box.x * zoom, y: top + y + box.y * zoom, w: box.w * zoom, h: box.h * zoom };
  };

  frame = () => this.clip;

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  setSource(source: Source | null) {
    this.source = source;
    this.update();
  }

  update = () => {
    const source = this.source;
    if (!source) return;
    const rect = source.clip.getBoundingClientRect();
    this.clip = { x: rect.left + source.clip.clientLeft, y: rect.top + source.clip.clientTop, w: source.clip.clientWidth, h: source.clip.clientHeight };
    this.view = source.read();
    this.write();
    for (const l of this.listeners) l();
  };

  /** The layer lies exactly over the canvas, so a pin that scrolled out is clipped like the element it sits on. */
  private write() {
    const el = this.el;
    const clip = this.clip;
    if (!el || !clip) return;
    const parent = el.offsetParent?.getBoundingClientRect();
    const s = el.style;
    s.left = `${clip.x - (parent?.left ?? 0)}px`;
    s.top = `${clip.y - (parent?.top ?? 0)}px`;
    s.width = `${clip.w}px`;
    s.height = `${clip.h}px`;
    // A browser may scroll even a clipped box to a child that takes the focus. The layer never scrolls:
    // a scroll here would draw every pin and outline away from its element.
    if (el.scrollLeft !== 0) el.scrollLeft = 0;
    if (el.scrollTop !== 0) el.scrollTop = 0;
    s.setProperty("--rq-x", String(this.view.x));
    s.setProperty("--rq-y", String(this.view.y));
    s.setProperty("--rq-z", String(this.view.zoom));
  }
}

/**
 * `editing` says which of the two draws the canvas now. The canvas of either may not be on the page
 * yet when this runs (the editor mounts a moment after the swap), so it looks again until it is.
 */
export function useCanvasViewport(area: RefObject<HTMLElement | null>, editing: boolean, view: StaticView): CanvasViewport {
  const store = useMemo(() => new ViewportStore(), []);
  useEffect(() => {
    const root = area.current;
    if (!root) return;
    let stop: (() => void) | null = null;
    let frame = 0;
    let tries = 0;
    const resize = new ResizeObserver(store.update);
    const attach = () => {
      const source = editing ? editorSource(root) : staticSource(root, view);
      if (!source) {
        if (tries++ < 120) frame = requestAnimationFrame(attach);
        return;
      }
      store.setSource(source);
      stop = source.watch(store.update);
      resize.observe(source.clip);
    };
    attach();
    resize.observe(root);
    window.addEventListener("resize", store.update);
    return () => {
      cancelAnimationFrame(frame);
      stop?.();
      resize.disconnect();
      window.removeEventListener("resize", store.update);
      store.setSource(null);
    };
  }, [area, editing, view, store]);
  return store;
}

/** CSS for a box of the canvas inside the layer. */
export function boxStyle(box: Box): React.CSSProperties {
  return {
    left: `calc(var(--rq-x) * 1px + var(--rq-z) * ${box.x}px)`,
    top: `calc(var(--rq-y) * 1px + var(--rq-z) * ${box.y}px)`,
    width: `calc(var(--rq-z) * ${box.w}px)`,
    height: `calc(var(--rq-z) * ${box.h}px)`,
  };
}

/** CSS for a point of the canvas inside the layer, moved by `dx`, `dy` screen pixels. */
export function pointStyle(at: { x: number; y: number }, dx = 0, dy = 0): React.CSSProperties {
  return {
    left: `calc(var(--rq-x) * 1px + var(--rq-z) * ${at.x}px + ${dx}px)`,
    top: `calc(var(--rq-y) * 1px + var(--rq-z) * ${at.y}px + ${dy}px)`,
  };
}

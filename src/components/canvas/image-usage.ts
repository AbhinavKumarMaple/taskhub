"use client";

import { useEffect, useMemo, useRef, useState } from "react";

/** The images a canvas uses, each once: what the outline's footer shows on the owner page. */
export type CanvasImages = { bytes: number; count: number };

/** How long the images of the canvas must sit still before the figure is read again. */
const SETTLE_MS = 1500;

/**
 * The canvas's own image size, kept current while the page is open: it starts from what the server
 * rendered and is read again, with one small request (`GET /canvases/{ref}/assets`), after the images
 * or comparisons on the canvas changed. Undefined on a share page, which has no such figure.
 */
export function useCanvasImages(
  ref: string,
  initial: CanvasImages | undefined,
  rows: readonly { id: string; kind: string; seq: number }[],
): CanvasImages | undefined {
  const signature = useMemo(
    () =>
      rows
        .filter((r) => r.kind === "image" || r.kind === "compare")
        .map((r) => `${r.id}:${r.seq}`)
        .join(" "),
    [rows],
  );
  const read = useRef(signature);
  const [latest, setLatest] = useState<CanvasImages | null>(null);
  const enabled = initial !== undefined;

  useEffect(() => {
    if (!enabled || signature === read.current) return;
    const abort = new AbortController();
    const timer = setTimeout(async () => {
      try {
        // The images the canvas uses, each once, without their bytes: the two figures are their sum and
        // their number. The whole canvas, with its frames and counts, is not read for that.
        const res = await fetch(`/api/v1/canvases/${encodeURIComponent(ref)}/assets`, { signal: abort.signal, cache: "no-store" });
        if (!res.ok) return;
        const assets = (await res.json()) as unknown;
        if (!Array.isArray(assets) || !assets.every((a): a is { size: number } => typeof (a as { size?: unknown })?.size === "number")) return;
        read.current = signature;
        setLatest({ bytes: assets.reduce((n, a) => n + a.size, 0), count: assets.length });
      } catch {
        // Offline or aborted: the figure stays until the next change.
      }
    }, SETTLE_MS);
    return () => {
      clearTimeout(timer);
      abort.abort();
    };
  }, [enabled, ref, signature]);

  return latest ?? initial;
}

"use client";

import { Download, SquareDashedMousePointer } from "lucide-react";
import { useEffect, useId, useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Input, Select } from "@/components/ui/input";
import { useToast } from "@/components/ui/toast";
import { exportFileName, outputSize, pngPixelLimit, type ExportFormat } from "@/lib/canvas/export/output";
import { exportFrames, MIN_EXPORT_SIDE, planExport, type ExportScope } from "@/lib/canvas/export/scope";
import type { Box } from "@/lib/canvas/geometry";
import type { CanvasElement } from "@/lib/canvas/types";
import { Segmented } from "../segmented";
import type { ExportBackground } from "./run-export";

export type ExportScopeKind = ExportScope["kind"];

/** What the dialog opens with: the menu entry that asked decides the scope. */
export type ExportPreset = { scope?: ExportScopeKind; frame?: string | null; area?: Box | null };

/** The choices that stay as they were for the next export on this page. */
export type ExportPrefs = { format: ExportFormat; scale: "1" | "2"; background: ExportBackground };
export const DEFAULT_EXPORT_PREFS: ExportPrefs = { format: "png", scale: "2", background: "theme" };

export type ExportDialogProps = {
  onClose: () => void;
  preset: ExportPreset;
  prefs: ExportPrefs;
  onPrefs: (prefs: ExportPrefs) => void;
  canvasTitle: string;
  /** The elements to draw: the editor's own state, or a fresh read of the canvas in Read mode and on a view link. */
  load: () => Promise<readonly CanvasElement[]>;
  /** The editor's selection, or null where nothing can be selected: the Selection scope is then not offered. */
  selected: readonly string[] | null;
  /** The part of the canvas on screen, in canvas coordinates: what the Area fields start with. */
  view: Box | null;
  /** Closes the dialog and lets the pointer drag the area on the canvas. The page opens the dialog again with it. */
  onDrawArea: () => void;
  assetUrl: (id: number) => string;
  credentials: RequestCredentials;
  /** One polite line for the page's live region. */
  say: (text: string) => void;
};

const FORMATS: readonly { key: ExportFormat; label: string }[] = [
  { key: "png", label: "PNG" },
  { key: "svg", label: "SVG" },
  { key: "pdf", label: "PDF" },
];
const SCALES = [
  { key: "1", label: "1x" },
  { key: "2", label: "2x" },
] as const;
const AREA_FIELDS = [
  { key: "x", label: "X" },
  { key: "y", label: "Y" },
  { key: "w", label: "Width" },
  { key: "h", label: "Height" },
] as const;

type AreaText = Record<(typeof AREA_FIELDS)[number]["key"], string>;
const areaText = (box: Box | null): AreaText =>
  box ? { x: String(Math.round(box.x)), y: String(Math.round(box.y)), w: String(Math.round(box.w)), h: String(Math.round(box.h)) } : { x: "0", y: "0", w: "1200", h: "800" };

const px = (value: number) => value.toLocaleString("en-US");
const count = (value: number, one: string, many: string) => `${value} ${value === 1 ? one : many}`;
const label = "text-xs font-medium text-fg-muted";

/**
 * The Export dialog (docs/canvas/SPEC.md 8.19): what to export, the format, the scale of a PNG and
 * the background, with a line that states the size of the result. The drawing code is loaded when
 * Export is pressed.
 */
export function ExportDialog({ onClose, preset, prefs, onPrefs, canvasTitle, load, selected, view, onDrawArea, assetUrl, credentials, say }: ExportDialogProps) {
  const toast = useToast();
  const [loaded, setLoaded] = useState<{ elements: readonly CanvasElement[] } | { failed: true } | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [busy, setBusy] = useState(false);
  const scopeId = useId();
  const frameId = useId();
  const areaId = useId();
  const formatId = useId();
  const scaleId = useId();
  const backgroundId = useId();
  const sizeId = useId();

  useEffect(() => {
    let cancelled = false;
    load().then(
      (elements) => !cancelled && setLoaded({ elements }),
      () => !cancelled && setLoaded({ failed: true }),
    );
    return () => {
      cancelled = true;
    };
    // The page hands over a new `load` with every render: one read for each time the dialog opens, and for each Retry.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [attempt]);

  const elements = loaded && "elements" in loaded ? loaded.elements : null;
  const frames = useMemo(() => (elements ? exportFrames(elements) : []), [elements]);
  const picked = useMemo(() => {
    if (!selected || !elements) return [];
    const live = new Set(elements.map((e) => e.id));
    return selected.filter((id) => live.has(id));
  }, [selected, elements]);

  // The scope the person chose, or until then the one the dialog was asked for, or the selection when there is one.
  const [chosen, setChosen] = useState<ExportScopeKind | null>(null);
  const wanted: ExportScopeKind = chosen ?? preset.scope ?? (selected && selected.length > 0 ? "selection" : "all");
  const available = (kind: ExportScopeKind) => (kind === "selection" ? picked.length > 0 : kind === "frame" ? frames.length > 0 : true);
  const kind: ExportScopeKind = elements && !available(wanted) ? "all" : wanted;
  const [frameChoice, setFrameChoice] = useState<string | null>(preset.frame ?? null);
  /** The frame under the middle of the view: the one the person is looking at. */
  const inView = useMemo(() => {
    if (!view || !elements) return null;
    const cx = view.x + view.w / 2;
    const cy = view.y + view.h / 2;
    return elements.find((e) => e.kind === "frame" && cx >= e.x && cx <= e.x + e.w && cy >= e.y && cy <= e.y + e.h)?.id ?? null;
  }, [view, elements]);
  const frame = frames.find((f) => f.id === frameChoice)?.id ?? inView ?? frames[0]?.id ?? null;
  const [area, setArea] = useState<AreaText>(() => areaText(preset.area ?? view));

  const scope = useMemo<ExportScope | null>(() => {
    if (kind === "all") return { kind };
    if (kind === "selection") return { kind, ids: picked };
    if (kind === "frame") return frame === null ? null : { kind, id: frame };
    const box = { x: Number(area.x), y: Number(area.y), w: Number(area.w), h: Number(area.h) };
    return Object.values(area).every((v) => v.trim() !== "") && Object.values(box).every(Number.isFinite) ? { kind, box } : null;
  }, [kind, picked, frame, area]);
  const plan = useMemo(() => (elements && scope ? planExport(elements, scope) : null), [elements, scope]);

  const { format, background } = prefs;
  const scale = Number(prefs.scale);
  const pixelLimit = pngPixelLimit();
  const size = plan ? outputSize(format, plan.bounds, scale, pixelLimit) : null;
  const shownBackground: ExportBackground = format === "pdf" && background === "transparent" ? "theme" : background;

  const selectedCount = elements ? picked.length : (selected?.length ?? 0);
  const scopeOptions = [
    // Until the canvas is read the selection counts as it was handed over, so the focus lands on it and stays there.
    ...(selected ? [{ key: "selection" as const, label: selectedCount ? `Selection (${selectedCount})` : "Selection", disabled: elements !== null && !picked.length }] : []),
    { key: "frame" as const, label: "Frame", disabled: elements !== null && !frames.length },
    { key: "all" as const, label: "Whole canvas" },
    { key: "area" as const, label: "Area" },
  ];

  let sizeLine: string;
  if (loaded && "failed" in loaded) sizeLine = "";
  else if (!elements) sizeLine = "Reading the canvas…";
  else if (!size || !plan)
    sizeLine =
      kind === "area"
        ? `Enter the area in canvas pixels. Width and height are at least ${MIN_EXPORT_SIDE}.`
        : elements.every((e) => e.kind === "connector")
          ? "This canvas is empty. There is nothing to export."
          : "There is nothing to export there.";
  else if (format === "pdf")
    sizeLine = `One page of ${px(size.width)} × ${px(size.height)} px.${size.reduced ? " Scaled down to the largest page a PDF holds." : ""} The print dialog opens: choose Save as PDF there.`;
  else if (format === "svg") sizeLine = `${px(size.width)} × ${px(size.height)} px. It scales to any size.`;
  else
    sizeLine = `${px(size.width)} × ${px(size.height)} px.${
      size.reduced ? ` Scaled down from ${prefs.scale}x to ${Math.round(size.scale * 100) / 100}x: a PNG holds at most 8,192 px a side and ${Math.floor(pixelLimit / 1_000_000)} million pixels${pixelLimit < 32_000_000 ? " on this device" : ""}.` : ""
    }`;
  const emptyArea = kind === "area" && plan !== null && plan.only.size === 0;

  const run = async () => {
    if (!elements || !scope || !plan || busy) return;
    const scopeName = kind === "frame" ? (frames.find((f) => f.id === frame)?.title ?? "frame") : kind === "all" ? "canvas" : kind;
    const fileName = exportFileName(canvasTitle, scopeName, new Date(), format);
    setBusy(true);
    try {
      const { runExport } = await import("./run-export");
      const outcome = await runExport({
        elements,
        scope,
        format,
        scale,
        background: shownBackground,
        theme: document.documentElement.classList.contains("dark") ? "dark" : "light",
        assetUrl,
        credentials,
        fileName,
        title: canvasTitle,
      });
      if (!outcome.ok) throw new Error(outcome.reason);
      const notes = [
        outcome.missing ? `${count(outcome.missing, "image", "images")} could not be read and ${outcome.missing === 1 ? "is" : "are"} shown as “Image not available”.` : "",
        outcome.size.reduced && !outcome.printed ? "The picture was scaled down to fit the size limit." : "",
      ].filter(Boolean);
      const done = outcome.printed ? "The PDF page went to the print dialog" : `Exported ${fileName}`;
      toast.toast({ title: done, description: notes.join(" ") || undefined, tone: "success" });
      say(notes.length ? `${done}. ${notes.join(" ")}` : done);
      onClose();
    } catch (e) {
      const reason = e instanceof Error && e.message ? e.message : "The export did not finish.";
      toast.error("The export failed", reason);
      say(`The export failed. ${reason}`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open
      onClose={() => !busy && onClose()}
      title="Export"
      description="Makes a picture or a PDF page in this browser. Nothing is uploaded."
      size="md"
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={busy}>
            Cancel
          </Button>
          <Button variant="primary" icon={<Download className="size-3.5" aria-hidden />} loading={busy} disabled={!plan || !size} aria-describedby={sizeId} onClick={() => void run()}>
            Export
          </Button>
        </>
      }
    >
      <form
        className="flex flex-col gap-4 pb-1"
        onSubmit={(e) => {
          e.preventDefault();
          void run();
        }}
      >
        <div className="flex flex-col gap-1.5">
          <span id={scopeId} className={label}>
            What to export
          </span>
          <Segmented labelledBy={scopeId} value={kind} options={scopeOptions} onChange={setChosen} autoFocus />
          {kind === "selection" && <p className="text-xs text-fg-subtle">The selected elements, what is in a selected frame, and the connectors between them.</p>}
          {kind === "frame" && frames.length > 0 && (
            <div className="flex flex-col gap-1.5 pt-1">
              <label htmlFor={frameId} className={label}>
                Frame
              </label>
              <Select id={frameId} name="export-frame" value={frame ?? ""} onChange={(e) => setFrameChoice(e.target.value)} options={frames.map((f) => ({ value: f.id, label: f.title || f.id }))} />
            </div>
          )}
          {kind === "area" && (
            <fieldset className="flex flex-col gap-1.5 pt-1" aria-describedby={areaId}>
              <legend className="sr-only">Area in canvas pixels</legend>
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                {AREA_FIELDS.map((f) => (
                  <label key={f.key} className="flex flex-col gap-1.5">
                    <span className={label}>{f.label}</span>
                    <Input
                      type="number"
                      inputMode="numeric"
                      step={1}
                      min={f.key === "w" || f.key === "h" ? MIN_EXPORT_SIDE : undefined}
                      name={`export-area-${f.key}`}
                      value={area[f.key]}
                      onChange={(e) => setArea((a) => ({ ...a, [f.key]: e.target.value }))}
                    />
                  </label>
                ))}
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Button size="sm" icon={<SquareDashedMousePointer className="size-3.5" aria-hidden />} onClick={onDrawArea} disabled={busy}>
                  Draw on the canvas
                </Button>
                {view && (
                  <Button size="sm" variant="ghost" onClick={() => setArea(areaText(view))} disabled={busy}>
                    Use the current view
                  </Button>
                )}
              </div>
              <p id={areaId} className="text-xs text-fg-subtle">
                In canvas pixels. Everything that touches the area is drawn and cut at its edge.
                {emptyArea ? " Nothing lies inside this area." : ""}
              </p>
            </fieldset>
          )}
        </div>

        <div className="flex flex-wrap gap-x-6 gap-y-4">
          <div className="flex flex-col gap-1.5">
            <span id={formatId} className={label}>
              Format
            </span>
            <Segmented labelledBy={formatId} value={format} options={FORMATS} onChange={(next) => onPrefs({ ...prefs, format: next })} />
          </div>
          {format === "png" && (
            <div className="flex flex-col gap-1.5">
              <span id={scaleId} className={label}>
                Scale
              </span>
              <Segmented labelledBy={scaleId} value={prefs.scale} options={SCALES} onChange={(next) => onPrefs({ ...prefs, scale: next })} />
            </div>
          )}
          <div className="flex flex-col gap-1.5">
            <span id={backgroundId} className={label}>
              Background
            </span>
            <Segmented
              labelledBy={backgroundId}
              value={shownBackground}
              options={[
                { key: "theme", label: "Theme" },
                { key: "white", label: "White" },
                { key: "transparent", label: "Transparent", disabled: format === "pdf" },
              ]}
              onChange={(next) => onPrefs({ ...prefs, background: next })}
            />
          </div>
        </div>

        {loaded && "failed" in loaded ? (
          <div role="alert" className="flex flex-wrap items-center gap-2 text-[13px] text-danger">
            The canvas could not be read.
            <Button
              size="sm"
              onClick={() => {
                setLoaded(null);
                setAttempt((n) => n + 1);
              }}
            >
              Retry
            </Button>
          </div>
        ) : (
          <p id={sizeId} role="status" className="text-[13px] text-fg-muted">
            <span className="font-medium text-fg">Output: </span>
            {sizeLine}
          </p>
        )}
        {/* Enter in a number field exports, as in any form. */}
        <button type="submit" hidden disabled={!plan || !size || busy} />
      </form>
    </Dialog>
  );
}

"use client";

import { ImagePlus } from "lucide-react";
import { useId, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Input, Select, Textarea } from "@/components/ui/input";
import { Kbd } from "@/components/ui/misc";
import { cn } from "@/lib/cn";
import { compareDefaultSize } from "@/lib/canvas/estimate";
import { MAX_ALT, MAX_COMPARE_LABEL, MAX_COMPARE_NOTE, MAX_TITLE } from "@/lib/canvas/limits";
import { CHART_TYPES, COMPARE_MODES, IMAGE_BACKINGS, withDefaults, type ChartType } from "@/lib/canvas/types";
import { CompareDialog } from "../compare-dialog";
import { assetUrl, oneOf } from "../elements/shared";
import { Lightbox } from "../lightbox";
import { chartDataFor } from "./chart-data";
import { useEditorEnv, useEditorState } from "./context";
import type { EditorController } from "./controller";
import { elementOptions, ElementPicker, frameOptions } from "./element-picker";
import { editorShortcuts } from "./keys";
import { imageProblem, nameWithoutExtension, pixelSizeOf, uploadProblem } from "./uploads";

export const CHART_TYPE_NAMES: Record<ChartType, string> = { bar: "Bar", line: "Line", pie: "Pie" };
const DATA_HINT = "First line: an empty cell, then the series names. Then one line per label with its values. Paste cells from a spreadsheet, or separate with commas.";

function Field({ label, children, hint, error }: { label: string; children: (ids: { id: string; describedBy?: string }) => React.ReactNode; hint?: string; error?: string | null }) {
  const id = useId();
  const noteId = useId();
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={id} className="text-xs font-medium text-fg-muted">
        {label}
      </label>
      {children({ id, describedBy: hint || error ? noteId : undefined })}
      {(error || hint) && (
        <p id={noteId} role={error ? "alert" : undefined} className={cn("text-xs", error ? "text-danger" : "text-fg-subtle")}>
          {error || hint}
        </p>
      )}
    </div>
  );
}

/** The Chart tool's dialog (8.5): Type, Title and Data, all empty. Nothing is created until the data reads. */
function ChartDialog({ ctrl }: { ctrl: EditorController }) {
  const [type, setType] = useState<ChartType>("bar");
  const [title, setTitle] = useState("");
  const [text, setText] = useState("");
  const [tried, setTried] = useState(false);
  const data = chartDataFor(type, text);
  const save = () => {
    setTried(true);
    if (!data.ok) return;
    ctrl.createChart({ chart: type, ...(title.trim() ? { title: title.trim() } : {}), labels: data.labels, series: data.series });
  };
  return (
    <Dialog
      open
      onClose={ctrl.closeDialog}
      title="New chart"
      size="md"
      footer={
        <>
          <Button variant="secondary" onClick={ctrl.closeDialog}>
            Cancel
          </Button>
          <Button variant="primary" onClick={save}>
            Save
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        <Field label="Type">{({ id }) => <Select id={id} value={type} onChange={(e) => setType(e.target.value as ChartType)} options={CHART_TYPES.map((t) => ({ value: t, label: CHART_TYPE_NAMES[t] }))} />}</Field>
        <Field label="Title">{({ id }) => <Input id={id} value={title} maxLength={MAX_TITLE} onChange={(e) => setTitle(e.target.value)} />}</Field>
        <Field label="Data" hint={DATA_HINT} error={tried && !data.ok ? data.error : null}>
          {({ id, describedBy }) => (
            <Textarea id={id} aria-describedby={describedBy} aria-invalid={tried && !data.ok} autoFocus rows={7} value={text} onChange={(e) => setText(e.target.value)} className="font-mono text-xs" spellCheck={false} />
          )}
        </Field>
      </div>
    </Dialog>
  );
}

type SideDraft = { file: File | null; label: string; alt: string };

function DropZone({ side, draft, onFile, error }: { side: "Before" | "After"; draft: SideDraft; onFile: (file: File) => void; error: string | null }) {
  const [over, setOver] = useState(false);
  const id = useId();
  return (
    <label
      htmlFor={id}
      onDragOver={(e) => {
        e.preventDefault();
        setOver(true);
      }}
      onDragLeave={() => setOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        setOver(false);
        const file = e.dataTransfer.files[0];
        if (file) onFile(file);
      }}
      className={cn(
        "flex h-24 cursor-pointer flex-col items-center justify-center gap-1 rounded-md border border-dashed px-2 text-center text-xs focus-within:border-accent",
        over ? "border-accent bg-accent-soft text-accent-soft-fg" : error ? "border-danger text-danger" : "border-border-strong text-fg-muted hover:bg-surface-2",
      )}
    >
      <ImagePlus className="size-4" aria-hidden />
      <span className="max-w-full truncate font-medium">{draft.file ? draft.file.name : `${side} image`}</span>
      <span className="text-fg-subtle">{draft.file ? "Choose another" : "Drop a file or choose one"}</span>
      <input
        id={id}
        type="file"
        accept="image/png,image/jpeg,image/gif,image/webp,image/svg+xml"
        className="sr-only"
        aria-label={`${side} image`}
        onChange={(e) => {
          const file = e.target.files?.[0];
          if (file) onFile(file);
          e.target.value = "";
        }}
      />
    </label>
  );
}

/** The Compare tool's dialog (8.5): two drop zones with their labels and descriptions, a title and a note. Both descriptions are required. */
function CompareFormDialog({ ctrl }: { ctrl: EditorController }) {
  const [sides, setSides] = useState<{ before: SideDraft; after: SideDraft }>({ before: { file: null, label: "", alt: "" }, after: { file: null, label: "", alt: "" } });
  const [title, setTitle] = useState("");
  const [note, setNote] = useState("");
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const set = (side: "before" | "after", change: Partial<SideDraft>) => setSides((s) => ({ ...s, [side]: { ...s[side], ...change } }));
  const problems = {
    before: !sides.before.file ? "Choose the before image." : imageProblem(sides.before.file, false),
    after: !sides.after.file ? "Choose the after image." : imageProblem(sides.after.file, false),
  };
  const altMissing = { before: !sides.before.alt.trim(), after: !sides.after.alt.trim() };

  const save = async () => {
    setTried(true);
    setFailure(null);
    const { before, after } = sides;
    if (!before.file || !after.file || problems.before || problems.after || altMissing.before || altMissing.after) return;
    setBusy(true);
    try {
      const [a, b, sizeA, sizeB] = await Promise.all([ctrl.uploadAsset(before.file), ctrl.uploadAsset(after.file), pixelSizeOf(before.file), pixelSizeOf(after.file)]);
      const pixels = (r: typeof a, own: typeof sizeA) => (r.width && r.height ? { width: r.width, height: r.height } : own);
      ctrl.createCompare({
        title: title.trim(),
        note: note.trim(),
        before: { asset: a.asset, alt: before.alt.trim(), ...(before.label.trim() ? { label: before.label.trim() } : {}) },
        after: { asset: b.asset, alt: after.alt.trim(), ...(after.label.trim() ? { label: after.label.trim() } : {}) },
        size: compareDefaultSize(pixels(a, sizeA), pixels(b, sizeB), note.trim() || undefined),
      });
    } catch (e) {
      setFailure(uploadProblem(e, false));
      setBusy(false);
    }
  };

  return (
    <Dialog
      open
      onClose={ctrl.closeDialog}
      title="New comparison"
      size="lg"
      footer={
        <>
          <Button variant="secondary" onClick={ctrl.closeDialog} disabled={busy}>
            Cancel
          </Button>
          <Button variant="primary" onClick={() => void save()} loading={busy}>
            Save
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          {(["before", "after"] as const).map((side) => {
            const name = side === "before" ? "Before" : "After";
            return (
              <div key={side} className="flex min-w-0 flex-col gap-2">
                <DropZone
                  side={name}
                  draft={sides[side]}
                  error={tried ? problems[side] : null}
                  onFile={(file) => set(side, { file, alt: sides[side].alt || nameWithoutExtension(file.name) })}
                />
                {tried && problems[side] && (
                  <p role="alert" className="text-xs text-danger">
                    {problems[side]}
                  </p>
                )}
                <Field label={`${name}: label`}>{({ id }) => <Input id={id} value={sides[side].label} placeholder={name} maxLength={MAX_COMPARE_LABEL} onChange={(e) => set(side, { label: e.target.value })} />}</Field>
                <Field label={`${name}: description (required)`} hint="Say what is different about this side." error={tried && altMissing[side] ? "Describe this image." : null}>
                  {({ id, describedBy }) => (
                    <Textarea id={id} aria-describedby={describedBy} aria-required aria-invalid={tried && altMissing[side]} rows={2} value={sides[side].alt} maxLength={MAX_ALT} onChange={(e) => set(side, { alt: e.target.value })} />
                  )}
                </Field>
              </div>
            );
          })}
        </div>
        <Field label="Title">{({ id }) => <Input id={id} value={title} maxLength={MAX_TITLE} onChange={(e) => setTitle(e.target.value)} />}</Field>
        <Field label="Note">{({ id }) => <Textarea id={id} rows={2} value={note} maxLength={MAX_COMPARE_NOTE} onChange={(e) => setNote(e.target.value)} />}</Field>
        {failure && (
          <p role="alert" className="text-xs text-danger">
            {failure}
          </p>
        )}
      </div>
    </Dialog>
  );
}

function ShortcutsDialog({ ctrl }: { ctrl: EditorController }) {
  return (
    <Dialog open onClose={ctrl.closeDialog} title="Shortcuts" size="lg">
      <dl className="grid grid-cols-[minmax(0,2fr)_minmax(0,3fr)] gap-x-4 gap-y-2 pb-3 text-[13px]">
        {editorShortcuts(ctrl.guest).map(([keys, what]) => (
          <div key={keys} className="contents">
            <dt className="flex flex-wrap items-start gap-1">
              {keys.split(", ").map((k) => (
                <Kbd key={k} className="h-auto min-h-[18px] py-px">
                  {k}
                </Kbd>
              ))}
            </dt>
            <dd className="text-fg-muted">{what}</dd>
          </div>
        ))}
      </dl>
    </Dialog>
  );
}

/** Whatever dialog the editor has open: the tools' dialogs, the pickers, the lightbox and the comparison at window size. */
export function EditorDialogs() {
  const { ctrl, assetBase } = useEditorEnv();
  const dialog = useEditorState(ctrl, (s) => s.dialog);
  const elements = useEditorState(ctrl, (s) => s.elements);
  if (!dialog) return null;
  const close = () => {
    const id = "id" in dialog ? dialog.id : ctrl.getSnapshot().selected[0];
    ctrl.closeDialog();
    if (id !== undefined) ctrl.focusOn(id);
    else ctrl.focusCanvas();
  };
  if (dialog.kind === "chart") return <ChartDialog ctrl={ctrl} />;
  if (dialog.kind === "compare") return <CompareFormDialog ctrl={ctrl} />;
  if (dialog.kind === "shortcuts") return <ShortcutsDialog ctrl={ctrl} />;
  if (dialog.kind === "connectTo")
    return (
      <ElementPicker
        title="Connect to"
        options={elementOptions(elements, new Set([dialog.from]))}
        onClose={close}
        onPick={(id) => {
          ctrl.closeDialog();
          if (id !== null) ctrl.connect(dialog.from, id);
        }}
      />
    );
  if (dialog.kind === "pickEnd") {
    const el = elements.get(dialog.id);
    const other = el?.kind === "connector" ? el[dialog.end === "from" ? "to" : "from"] : "";
    return (
      <ElementPicker
        title={dialog.end === "from" ? "Connector starts at" : "Connector ends at"}
        options={elementOptions(elements, new Set([other]))}
        onClose={close}
        onPick={(id) => {
          ctrl.closeDialog();
          if (id !== null) ctrl.patch([dialog.id], { [dialog.end]: id }, { label: "connect" });
        }}
      />
    );
  }
  if (dialog.kind === "moveTo") return <ElementPicker title="Move to frame" options={frameOptions(elements, ctrl.guest)} onClose={close} onPick={(id) => ctrl.moveToFrame(dialog.ids, id)} />;
  const el = elements.get(dialog.id);
  if (dialog.kind === "lightbox" && el?.kind === "image") {
    const full = withDefaults(el);
    return (
      <Lightbox
        image={{ src: assetUrl(assetBase, el.asset), alt: el.alt, caption: full.caption, backing: oneOf(IMAGE_BACKINGS, full.backing, "white"), downloadHref: assetUrl(assetBase, el.asset, true) }}
        onClose={close}
      />
    );
  }
  if (dialog.kind === "compareView" && el?.kind === "compare") {
    const full = withDefaults(el);
    const side = (s: typeof full.before) => ({ src: assetUrl(assetBase, s.asset), alt: s.alt, label: s.label, downloadHref: assetUrl(assetBase, s.asset, true) });
    return (
      <CompareDialog
        title={full.title || "Comparison"}
        sides={{ before: side(full.before), after: side(full.after) }}
        sizes={{ before: null, after: null }}
        box={{ w: el.w, h: el.h }}
        initialMode={oneOf(COMPARE_MODES, full.mode, "side")}
        onClose={close}
      />
    );
  }
  return null;
}

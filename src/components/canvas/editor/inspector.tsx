"use client";

import { ArrowDownToLine, ArrowUpToLine, Download, FolderInput, Lock, LockOpen, Repeat2, Trash2 } from "lucide-react";
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { Button, buttonClass } from "@/components/ui/button";
import { SWATCH_CLASS } from "@/components/ui/chip";
import { Checkbox, fieldClass, Select } from "@/components/ui/input";
import { cn } from "@/lib/cn";
import { relativeTime } from "@/lib/format";
import { chartDataText } from "@/lib/canvas/chart";
import { CANVAS_COLORS, COLOR_LABELS } from "@/lib/canvas/colors";
import { sliderFits } from "@/lib/canvas/estimate";
import { FRAME_HEADER, MAX_ALT, MAX_CAPTION, MAX_CHART_UNIT, MAX_COMPARE_LABEL, MAX_COMPARE_NOTE, MAX_CONNECTOR_LABEL, MAX_ELEMENT_SIDE, MAX_SHAPE_LABEL, MAX_TITLE } from "@/lib/canvas/limits";
import {
  ARROWS,
  CHART_TYPES,
  FLOW_DIRECTIONS,
  FRAME_LAYOUTS,
  IMAGE_BACKINGS,
  IMAGE_FITS,
  LINE_STYLES,
  NOTE_STYLES,
  SHAPES,
  TEXT_SIZES,
  withDefaults,
  type CanvasColor,
  type CanvasElement,
  type ChartElement,
  type CompareElement,
  type ConnectorElement,
  type FrameElement,
  type ImageElement,
  type NoteElement,
  type ShapeElement,
} from "@/lib/canvas/types";
import { sliderProblem } from "../compare-dialog";
import { cut, elementLabel, SHAPE_NAMES } from "../elements/labels";
import { assetUrl } from "../elements/shared";
import { chartDataFor } from "./chart-data";
import { useEditorState } from "./context";
import type { EditorController } from "./controller";
import { CHART_TYPE_NAMES } from "./dialogs";
import { isFixed, minSizeOf } from "./mapping";

const SAVE_MS = 300;
const TASK_REF = /^T-\d+(\.\d+)*$/i;
const NAMES: Record<string, string> = {
  column: "Column",
  row: "Row",
  grid: "Grid",
  flow: "Flow",
  free: "Free",
  LR: "Left to right",
  TB: "Top to bottom",
  plain: "Plain",
  sticky: "Sticky",
  heading: "Heading",
  s: "Small",
  m: "Medium",
  l: "Large",
  straight: "Straight",
  elbow: "Elbow",
  curve: "Curve",
  end: "At the end",
  start: "At the start",
  both: "Both ends",
  none: "None",
  contain: "Show all of it",
  cover: "Fill the box",
  white: "White",
  dark: "Dark",
  side: "Side by side",
  slider: "Slider",
};
const options = (list: readonly string[], names: Record<string, string> = NAMES) => list.map((value) => ({ value, label: names[value] ?? value }));

type Env = { ctrl: EditorController; ids: readonly string[]; disabled: boolean };

/** Saves fields of the selection. With `key` the changes of one field join one undo step until it loses focus (8.12). */
const save = (env: Env, fields: Record<string, unknown>, key?: string) => env.ctrl.patch(env.ids, fields, key ? { mergeKey: `${env.ids.join(" ")}:${key}` } : {});

function Row({ label, children, hint, error, htmlFor }: { label: string; children: ReactNode; hint?: string | null; error?: string | null; htmlFor?: string }) {
  return (
    <div className="flex flex-col gap-1">
      {htmlFor ? (
        <label htmlFor={htmlFor} className="text-xs font-medium text-fg-muted">
          {label}
        </label>
      ) : (
        <div className="text-xs font-medium text-fg-muted">{label}</div>
      )}
      {children}
      {(error || hint) && (
        <p role={error ? "alert" : undefined} className={cn("text-xs", error ? "text-danger" : "text-fg-subtle")}>
          {error || hint}
        </p>
      )}
    </div>
  );
}

/**
 * A text field of the inspector. What is typed is saved 300 ms after the last keystroke and on blur,
 * and the field shows the stored value again once it is left.
 */
function TextField({
  env,
  name,
  label,
  value,
  onSave,
  multiline,
  rows = 2,
  max,
  required,
  hint,
  check,
  mono,
}: {
  env: Env;
  /** The key of the undo step, and the name `focusField` finds the field by. */
  name: string;
  label: string;
  value: string;
  onSave: (value: string) => void;
  multiline?: boolean;
  rows?: number;
  max?: number;
  required?: boolean;
  hint?: string | null;
  /** The sentence that says why this text cannot be saved, or null. While it is not null, nothing is saved. */
  check?: (value: string) => string | null;
  mono?: boolean;
}) {
  const id = useId();
  const [draft, setDraft] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const latest = useRef(onSave);
  useEffect(() => {
    latest.current = onSave;
  });
  useEffect(() => () => clearTimeout(timer.current), []);
  const shown = draft ?? value;
  const problem = draft === null ? null : required && !draft.trim() ? "This cannot be empty." : (check?.(draft) ?? null);
  const send = (text: string) => {
    clearTimeout(timer.current);
    if (required && !text.trim()) return;
    if (check?.(text)) return;
    if (text.trim() !== value.trim()) latest.current(text);
  };
  const props = {
    id,
    "data-field": name,
    value: shown,
    disabled: env.disabled,
    maxLength: max,
    "aria-required": required || undefined,
    "aria-invalid": problem ? true : undefined,
    spellCheck: !mono,
    onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
      const text = e.target.value;
      setDraft(text);
      clearTimeout(timer.current);
      timer.current = setTimeout(() => send(text), SAVE_MS);
    },
    onBlur: () => {
      if (draft !== null) send(draft);
      setDraft(null);
      env.ctrl.sealStep();
    },
    className: cn(fieldClass, "px-2", multiline ? "min-h-14 resize-y py-1.5 leading-relaxed" : "h-7", mono && "font-mono text-xs"),
  };
  const near = max !== undefined && shown.length >= max * 0.9 ? `${shown.length.toLocaleString("en-US")} / ${max.toLocaleString("en-US")}` : null;
  return (
    <Row label={required ? `${label} (required)` : label} htmlFor={id} hint={near ?? hint} error={problem}>
      {multiline ? <textarea rows={rows} {...props} /> : <input type="text" {...props} />}
    </Row>
  );
}

/** X, Y, W or H: a whole number, saved like a text field. An empty or broken value saves nothing. */
function NumberField({ env, name, label, value, min, onSave }: { env: Env; name: string; label: string; value: number | null; min?: number; onSave: (value: number) => void }) {
  const id = useId();
  const [draft, setDraft] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const latest = useRef(onSave);
  useEffect(() => {
    latest.current = onSave;
  });
  useEffect(() => () => clearTimeout(timer.current), []);
  const send = (text: string) => {
    clearTimeout(timer.current);
    const n = Number(text);
    if (text.trim() === "" || !Number.isFinite(n)) return;
    const whole = Math.max(min ?? -Infinity, Math.round(n));
    if (whole !== value) latest.current(whole);
  };
  return (
    <label htmlFor={id} className="flex min-w-0 items-center gap-1.5 text-xs text-fg-muted">
      <span className="w-3 shrink-0 font-medium">{label}</span>
      <input
        id={id}
        data-field={name}
        type="number"
        inputMode="numeric"
        step={1}
        disabled={env.disabled}
        value={draft ?? (value === null ? "" : String(value))}
        placeholder={value === null ? "Mixed" : undefined}
        onChange={(e) => {
          const text = e.target.value;
          setDraft(text);
          clearTimeout(timer.current);
          timer.current = setTimeout(() => send(text), SAVE_MS);
        }}
        onBlur={() => {
          if (draft !== null) send(draft);
          setDraft(null);
          env.ctrl.sealStep();
        }}
        className={cn(fieldClass, "h-7 min-w-0 px-2 tabular-nums")}
      />
    </label>
  );
}

function Choice({ env, label, value, list, onSave, names, disabledValues }: { env: Env; label: string; value: string; list: readonly string[]; onSave: (value: string) => void; names?: Record<string, string>; disabledValues?: readonly string[] }) {
  const id = useId();
  return (
    <Row label={label} htmlFor={id}>
      <Select
        id={id}
        selectSize="sm"
        disabled={env.disabled}
        value={value}
        onChange={(e) => onSave(e.target.value)}
        options={options(list, names).map((o) => ({ ...o, disabled: disabledValues?.includes(o.value) }))}
      />
    </Row>
  );
}

/** A row of the eight swatches, each named. `none` adds "No colour" for a kind whose colour is optional. */
function Colour({ env, value, none }: { env: Env; value: CanvasColor | null; none?: boolean }) {
  return (
    <Row label="Colour">
      <div role="group" aria-label="Colour" className="flex flex-wrap items-center gap-1">
        {none && (
          <button
            type="button"
            disabled={env.disabled}
            aria-pressed={value === null}
            aria-label="No colour"
            title="No colour"
            onClick={() => save(env, { color: null })}
            className={cn("inline-flex size-6 items-center justify-center rounded-full border border-border-strong bg-surface text-[10px] text-fg-subtle disabled:opacity-50 pointer-coarse:size-9", value === null && "ring-2 ring-ring ring-offset-2 ring-offset-surface")}
          >
            ∅
          </button>
        )}
        {CANVAS_COLORS.map((color) => (
          <button
            key={color}
            type="button"
            disabled={env.disabled}
            aria-pressed={value === color}
            aria-label={COLOR_LABELS[color]}
            title={COLOR_LABELS[color]}
            onClick={() => save(env, { color })}
            className={cn("size-6 rounded-full disabled:opacity-50 pointer-coarse:size-9", SWATCH_CLASS[color], value === color && "ring-2 ring-ring ring-offset-2 ring-offset-surface")}
          />
        ))}
      </div>
    </Row>
  );
}

function Section({ children }: { children: ReactNode }) {
  return <div className="flex flex-col gap-3 border-b border-border px-3 py-3 last:border-b-0">{children}</div>;
}

// ── Fields of each kind ──────────────────────────────────────────────────────

function FrameFields({ env, el }: { env: Env; el: FrameElement }) {
  const full = withDefaults(el);
  const guest = env.ctrl.guest;
  return (
    <>
      <TextField env={env} name="title" label="Title" value={el.title} max={MAX_TITLE} required onSave={(title) => save(env, { title }, "title")} />
      <Choice env={env} label="Layout" value={full.layout} list={guest && full.layout !== "flow" ? FRAME_LAYOUTS.filter((l) => l !== "flow") : FRAME_LAYOUTS} onSave={(layout) => save(env, { layout })} />
      {full.layout === "flow" && <Choice env={env} label="Direction" value={full.direction} list={FLOW_DIRECTIONS} onSave={(direction) => save(env, { direction })} />}
      {!guest && (
        <TextField
          env={env}
          name="task"
          label="Task"
          value={el.task ?? ""}
          hint="A task ref, such as T-12"
          check={(text) => (text.trim() === "" || TASK_REF.test(text.trim()) ? null : "A task ref looks like T-12.")}
          onSave={(task) => save(env, { task: task.trim() ? task.trim().toUpperCase() : null }, "task")}
        />
      )}
      <Colour env={env} value={full.color} none />
      <Button size="sm" disabled={env.disabled} onClick={() => env.ctrl.layout(el.id)}>
        Lay out again
      </Button>
    </>
  );
}

function NoteFields({ env, el }: { env: Env; el: NoteElement }) {
  const full = withDefaults(el);
  return (
    <>
      <Choice env={env} label="Style" value={full.style} list={NOTE_STYLES} onSave={(style) => save(env, { style })} />
      <Colour env={env} value={full.color} none />
      <Choice env={env} label="Text size" value={full.size} list={TEXT_SIZES} onSave={(size) => save(env, { size })} />
    </>
  );
}

function ShapeFields({ env, el }: { env: Env; el: ShapeElement }) {
  const full = withDefaults(el);
  return (
    <>
      <Choice env={env} label="Shape" value={full.shape} list={SHAPES} names={SHAPE_NAMES} onSave={(shape) => save(env, { shape })} />
      <Colour env={env} value={full.color} />
      <Choice env={env} label="Text size" value={full.size} list={TEXT_SIZES} onSave={(size) => save(env, { size })} />
      <TextField env={env} name="label" label="Label" value={full.label} multiline max={MAX_SHAPE_LABEL} onSave={(label) => save(env, { label }, "label")} />
    </>
  );
}

function ConnectorFields({ env, el, elements }: { env: Env; el: ConnectorElement; elements: ReadonlyMap<string, CanvasElement> }) {
  const full = withDefaults(el);
  const endName = (id: string) => {
    const end = elements.get(id);
    return end ? cut(elementLabel(end, elements), 28) : id;
  };
  return (
    <>
      <Choice env={env} label="Line" value={full.line} list={LINE_STYLES} onSave={(line) => save(env, { line })} />
      <Choice env={env} label="Arrow" value={full.arrow} list={ARROWS} onSave={(arrow) => save(env, { arrow })} />
      <Checkbox label="Dashed" disabled={env.disabled} checked={full.dash} onChange={(e) => save(env, { dash: e.target.checked })} />
      <Colour env={env} value={full.color} />
      <TextField env={env} name="label" label="Label" value={full.label} max={MAX_CONNECTOR_LABEL} onSave={(label) => save(env, { label }, "label")} />
      {(["from", "to"] as const).map((end) => (
        <Row key={end} label={end === "from" ? "From" : "To"}>
          <Button size="sm" disabled={env.disabled} className="justify-start" onClick={() => env.ctrl.openDialog({ kind: "pickEnd", id: el.id, end })}>
            <span className="truncate">{endName(el[end])}</span>
          </Button>
        </Row>
      ))}
    </>
  );
}

function ReplaceImage({ env, id, side }: { env: Env; id: string; side?: "before" | "after" }) {
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  return (
    <>
      <Button size="sm" disabled={env.disabled} loading={busy} onClick={() => input.current?.click()}>
        Replace image
      </Button>
      <input
        ref={input}
        type="file"
        accept={env.ctrl.accept}
        className="sr-only"
        tabIndex={-1}
        aria-hidden
        onChange={(e) => {
          const file = e.target.files?.[0];
          e.target.value = "";
          if (!file) return;
          setBusy(true);
          void env.ctrl.replaceImage(id, file, side).finally(() => setBusy(false));
        }}
      />
    </>
  );
}

function ImageFields({ env, el, assetBase }: { env: Env; el: ImageElement; assetBase: string }) {
  const full = withDefaults(el);
  return (
    <>
      <TextField
        env={env}
        name="alt"
        label="Description"
        value={el.alt}
        multiline
        max={MAX_ALT}
        required
        hint={env.ctrl.weakAlt(el) ? "Say what the picture shows. It still reads like a file name." : "What the picture shows, for people who cannot see it."}
        onSave={(alt) => save(env, { alt }, "alt")}
      />
      <TextField env={env} name="caption" label="Caption" value={full.caption} multiline max={MAX_CAPTION} onSave={(caption) => save(env, { caption: caption.trim() ? caption : null }, "caption")} />
      <Choice env={env} label="Fit" value={full.fit} list={IMAGE_FITS} onSave={(fit) => save(env, { fit })} />
      <Choice env={env} label="Background" value={full.backing} list={IMAGE_BACKINGS} onSave={(backing) => save(env, { backing })} />
      <div className="flex flex-wrap gap-2">
        {!env.ctrl.guest && <ReplaceImage env={env} id={el.id} />}
        <a href={assetUrl(assetBase, el.asset, true)} download className={buttonClass("secondary", "sm")}>
          <Download className="size-3.5" aria-hidden /> Download
        </a>
      </div>
    </>
  );
}

/** The pixel size of a picture, once it has loaded. */
function usePixelSize(src: string): { width: number; height: number } | null {
  const [known, setKnown] = useState<{ src: string; width: number; height: number } | null>(null);
  useEffect(() => {
    const img = new Image();
    img.onload = () => setKnown({ src, width: img.naturalWidth, height: img.naturalHeight });
    img.src = src;
    return () => {
      img.onload = null;
    };
  }, [src]);
  return known?.src === src ? known : null;
}

function CompareFields({ env, el, assetBase }: { env: Env; el: CompareElement; assetBase: string }) {
  const full = withDefaults(el);
  const sizes = { before: usePixelSize(assetUrl(assetBase, el.before.asset)), after: usePixelSize(assetUrl(assetBase, el.after.asset)) };
  const sliderOff = sizes.before !== null && sizes.after !== null && !sliderFits(sizes.before, sizes.after);
  return (
    <>
      <TextField env={env} name="title" label="Title" value={full.title} max={MAX_TITLE} onSave={(title) => save(env, { title: title.trim() ? title : null }, "title")} />
      {(["before", "after"] as const).map((side) => {
        const name = side === "before" ? "Before" : "After";
        return (
          <div key={side} className="flex flex-col gap-2 rounded-md border border-border p-2">
            <TextField
              env={env}
              name={`${side}.label`}
              label={`${name}: label`}
              value={el[side].label ?? ""}
              max={MAX_COMPARE_LABEL}
              onSave={(label) => {
                const next = { ...el[side] };
                if (label.trim()) next.label = label.trim();
                else delete next.label;
                save(env, { [side]: next }, `${side}.label`);
              }}
            />
            <TextField env={env} name={`${side}.alt`} label={`${name}: description`} value={el[side].alt} multiline max={MAX_ALT} required onSave={(alt) => save(env, { [side]: { ...el[side], alt: alt.trim() } }, `${side}.alt`)} />
            {!env.ctrl.guest && <ReplaceImage env={env} id={el.id} side={side} />}
          </div>
        );
      })}
      <Button size="sm" disabled={env.disabled} icon={<Repeat2 className="size-3.5" aria-hidden />} onClick={() => env.ctrl.swapCompare(el.id)}>
        Swap before and after
      </Button>
      <TextField env={env} name="note" label="Note" value={full.note} multiline max={MAX_COMPARE_NOTE} onSave={(note) => save(env, { note: note.trim() ? note : null }, "note")} />
      {!env.ctrl.guest && (
        <TextField
          env={env}
          name="task"
          label="Task"
          value={el.task ?? ""}
          hint="A task ref, such as T-12"
          check={(text) => (text.trim() === "" || TASK_REF.test(text.trim()) ? null : "A task ref looks like T-12.")}
          onSave={(task) => save(env, { task: task.trim() ? task.trim().toUpperCase() : null }, "task")}
        />
      )}
      <Choice env={env} label="Opens as" value={sliderOff ? "side" : full.mode} list={["side", "slider"]} disabledValues={sliderOff ? ["slider"] : []} onSave={(mode) => save(env, { mode })} />
      {sliderOff && <p className="-mt-2 text-xs text-fg-subtle">{sliderProblem(sizes)}</p>}
    </>
  );
}

function ChartFields({ env, el }: { env: Env; el: ChartElement }) {
  const full = withDefaults(el);
  return (
    <>
      <Choice env={env} label="Type" value={el.chart} list={CHART_TYPES} names={CHART_TYPE_NAMES} disabledValues={el.series.length === 1 ? [] : ["pie"]} onSave={(chart) => save(env, { chart })} />
      <TextField env={env} name="title" label="Title" value={full.title} max={MAX_TITLE} onSave={(title) => save(env, { title: title.trim() ? title : null }, "title")} />
      <TextField env={env} name="unit" label="Unit" value={full.unit} max={MAX_CHART_UNIT} onSave={(unit) => save(env, { unit: unit.trim() ? unit : null }, "unit")} />
      {el.chart === "bar" && <Checkbox label="Stacked" disabled={env.disabled} checked={full.stacked} onChange={(e) => save(env, { stacked: e.target.checked })} />}
      <TextField
        env={env}
        name="data"
        label="Data"
        value={chartDataText(el)}
        multiline
        rows={7}
        mono
        hint="First line: an empty cell, then the series names. Then one line per label."
        check={(text) => {
          const data = chartDataFor(el.chart, text);
          return data.ok ? null : data.error;
        }}
        onSave={(text) => {
          const data = chartDataFor(el.chart, text);
          // A series keeps its colour by its place.
          if (data.ok) save(env, { labels: data.labels, series: data.series.map((s, i) => (el.series[i]?.color ? { ...s, color: el.series[i].color } : s)) }, "data");
        }}
      />
    </>
  );
}

// ── The panel ────────────────────────────────────────────────────────────────

/**
 * The inspector (docs/canvas/SPEC.md 8.7): the fields of the selection. X, Y, W and H are the
 * keyboard's way to place and size precisely. Its changes are normal ops with undo steps.
 */
export function Inspector({ controller: ctrl, assetBase }: { controller: EditorController; assetBase: string }) {
  const elements = useEditorState(ctrl, (s) => s.elements);
  const selected = useEditorState(ctrl, (s) => s.selected);
  const focusField = useEditorState(ctrl, (s) => s.focusField);
  const root = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!focusField) return;
    for (const el of root.current?.querySelectorAll<HTMLElement>("[data-field]") ?? []) {
      if (el.dataset.field !== focusField.name) continue;
      el.focus();
      break;
    }
  }, [focusField]);

  const picked = selected.map((id) => elements.get(id)).filter((el): el is CanvasElement => el !== undefined);
  if (!picked.length) return <p className="p-3 text-xs text-fg-subtle">Select an element to see its details.</p>;
  const one = picked.length === 1 ? picked[0] : null;
  const fixedAll = picked.every((el) => isFixed(el, elements, ctrl.guest));
  // The owner can still change the fields of a locked element. A guest cannot.
  const disabled = ctrl.guest && fixedAll;
  const ids = picked.filter((el) => !(ctrl.guest && isFixed(el, elements, true))).map((el) => el.id);
  const env: Env = { ctrl, ids, disabled };
  const boxes = picked.filter((el) => el.kind !== "connector");
  const movable = boxes.filter((el) => !isFixed(el, elements, ctrl.guest));
  const moveEnv: Env = { ctrl, ids: movable.map((el) => el.id), disabled: disabled || !movable.length };
  const same = (pick: (el: CanvasElement) => number) => (boxes.length && boxes.every((el) => pick(el) === pick(boxes[0])) ? pick(boxes[0]) : null);
  const locked = picked.some((el) => el.locked);
  const frameOf = one && one.kind !== "frame" && one.frame !== null ? elements.get(one.frame) : undefined;
  const colours = picked.map((el) => ("color" in el ? (el.color ?? null) : undefined));
  const sharedColour = !one && colours.every((c) => c !== undefined) ? (colours.every((c) => c === colours[0]) ? (colours[0] ?? null) : null) : undefined;
  const min = one && one.kind !== "connector" ? minSizeOf(elements, one.id) : null;

  /** One op per element, because each keeps its other coordinate. */
  const place = (axis: "x" | "y", value: number) => {
    const ops = movable.map((el) => {
      const floor = el.kind !== "frame" && el.frame !== null ? (axis === "x" ? 0 : FRAME_HEADER) : -Infinity;
      return { op: "set" as const, id: el.id, x: el.x, y: el.y, [axis]: Math.max(floor, value) };
    });
    ctrl.act(ops, { label: "move", mergeKey: `${moveEnv.ids.join(" ")}:${axis}` });
  };

  return (
    <div ref={root} data-cv-inspector="" className="flex min-h-0 flex-1 flex-col overflow-y-auto">
      {disabled && <p className="border-b border-border bg-surface-2 px-3 py-2 text-xs font-medium text-fg-muted">Locked by the owner</p>}
      <Section>
        <div className="truncate text-[13px] font-medium" title={one ? elementLabel(one, elements) : undefined}>
          {one ? elementLabel(one, elements) : `${picked.length} elements`}
        </div>
        {boxes.length > 0 && (
          <div className="grid grid-cols-2 gap-2">
            <NumberField env={moveEnv} name="x" label="X" value={same((el) => el.x)} onSave={(v) => place("x", v)} />
            <NumberField env={moveEnv} name="y" label="Y" value={same((el) => el.y)} onSave={(v) => place("y", v)} />
            {one && min && (
              <>
                <NumberField env={moveEnv} name="w" label="W" value={one.w} min={min.w} onSave={(w) => save(moveEnv, { w: Math.min(MAX_ELEMENT_SIDE, w) }, "w")} />
                <NumberField env={moveEnv} name="h" label="H" value={one.h} min={min.h} onSave={(h) => save(moveEnv, { h: Math.min(MAX_ELEMENT_SIDE, h) }, "h")} />
              </>
            )}
          </div>
        )}
        {boxes.some((el) => el.kind !== "frame") && (
          <Row label="Frame">
            <Button
              size="sm"
              disabled={moveEnv.disabled}
              className="justify-start"
              icon={<FolderInput className="size-3.5" aria-hidden />}
              onClick={() => ctrl.openDialog({ kind: "moveTo", ids: movable.filter((el) => el.kind !== "frame").map((el) => el.id) })}
            >
              <span className="truncate">{one ? (frameOf?.kind === "frame" ? cut(frameOf.title, 28) : "No frame") : "Move to frame"}</span>
            </Button>
          </Row>
        )}
        {sharedColour !== undefined && <Colour env={env} value={sharedColour} />}
        <div className="flex flex-wrap gap-1.5">
          {boxes.length > 0 && (
            <>
              <Button size="sm" disabled={moveEnv.disabled} icon={<ArrowUpToLine className="size-3.5" aria-hidden />} onClick={() => ctrl.layer("front")}>
                To front
              </Button>
              <Button size="sm" disabled={moveEnv.disabled} icon={<ArrowDownToLine className="size-3.5" aria-hidden />} onClick={() => ctrl.layer("back")}>
                To back
              </Button>
            </>
          )}
          {!ctrl.guest && (
            <Button size="sm" aria-pressed={locked} icon={locked ? <LockOpen className="size-3.5" aria-hidden /> : <Lock className="size-3.5" aria-hidden />} onClick={() => ctrl.setLocked(!locked)}>
              {locked ? "Unlock" : "Lock"}
            </Button>
          )}
          <Button size="sm" variant="outline" disabled={fixedAll} className="text-danger" icon={<Trash2 className="size-3.5" aria-hidden />} onClick={ctrl.removeSelection}>
            Delete
          </Button>
        </div>
        {one && (
          <p className="text-xs text-fg-subtle" suppressHydrationWarning>
            Added by {one.createdBy}, changed {relativeTime(one.updatedAt)} by {one.updatedBy}
          </p>
        )}
      </Section>
      {one && (
        <Section key={one.id}>
          {one.kind === "frame" && <FrameFields env={env} el={one} />}
          {one.kind === "note" && <NoteFields env={env} el={one} />}
          {one.kind === "shape" && <ShapeFields env={env} el={one} />}
          {one.kind === "connector" && <ConnectorFields env={env} el={one} elements={elements} />}
          {one.kind === "image" && <ImageFields env={env} el={one} assetBase={assetBase} />}
          {one.kind === "compare" && <CompareFields env={env} el={one} assetBase={assetBase} />}
          {one.kind === "chart" && <ChartFields env={env} el={one} />}
        </Section>
      )}
    </div>
  );
}

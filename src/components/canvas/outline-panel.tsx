"use client";

import { BarChart3, Check, ChevronRight, Columns2, Download, Frame, Image as ImageIcon, Layers, Lock, MoreHorizontal, Search, Shapes, Spline, StickyNote } from "lucide-react";
import { useRef, useState, type ReactNode } from "react";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/cn";
import { pluralize, relativeTime } from "@/lib/format";
import { formatSize } from "@/lib/canvas/storage";
import type { ElementKind } from "@/lib/canvas/types";
import { arrivalText, type Arrival, type CanvasRow } from "./canvas-view";

const ICONS: Record<ElementKind, typeof Frame> = {
  frame: Frame,
  note: StickyNote,
  shape: Shapes,
  connector: Spline,
  image: ImageIcon,
  compare: Columns2,
  chart: BarChart3,
};

/** Frames with more children than this start collapsed. */
const COLLAPSE_ABOVE = 50;
/** The key of the "Loose" group. An element id cannot start with a space. */
const LOOSE = " loose";

type TreeRow = {
  key: string;
  /** Null for the "Loose" group, which is not an element. */
  row: CanvasRow | null;
  label: string;
  level: 1 | 2;
  /** Groups only. */
  expanded?: boolean;
  count?: number;
  parent: string | null;
  setSize: number;
  posInSet: number;
};

/** What the editor adds to the outline (8.9): the tree's selection is the canvas's selection. */
export type OutlineEditing = {
  selected: ReadonlySet<string>;
  /** `only` selects these alone, `toggle` adds them or takes them out, `add` adds them. */
  onSelect: (ids: readonly string[], mode: "only" | "toggle" | "add") => void;
  /** Opens the actions of a row at a point of the screen: its menu button, Shift+F10 and the menu key. */
  onMenu: (id: string, at: { x: number; y: number }) => void;
  /** Delete: removes the selected rows. */
  onDelete: () => void;
  /** F2: edits the row's text on the canvas, or opens it. */
  onEdit: (id: string) => void;
};

/**
 * The outline panel (docs/canvas/SPEC.md 8.9): the canvas as a tree, frames first and "Loose" last,
 * with a text filter, a "Changed" filter for what this browser has not seen yet (8.18), and the keys of a standard tree. In the static view it is
 * single-select and Enter brings the element into view and moves focus to it. With `editing` it is
 * multi-select: Enter selects that element alone and focus stays in the tree, Space adds a row to the
 * selection or takes it out, Shift with Up and Down extends it, and each row has a checkbox and a
 * menu button for pointer and touch. The "Put back" rows come in through `header`.
 */
export function OutlinePanel({
  rows,
  changed,
  onlyChanged,
  onOnlyChanged,
  lastChange,
  announce,
  onAnnounce,
  onActivate,
  onReveal,
  header,
  editing,
  onExportFrame,
  images,
}: {
  rows: readonly CanvasRow[];
  /** The elements this browser has not seen yet. A row leaves the set, and loses its dot, when its element was looked at. */
  changed: ReadonlySet<string>;
  onlyChanged: boolean;
  onOnlyChanged: (on: boolean) => void;
  /** The last write by a chat that arrived in this session. */
  lastChange: Arrival | null;
  announce: boolean;
  onAnnounce: (on: boolean) => void;
  onActivate: (id: string) => void;
  onReveal: (ids: readonly string[]) => void;
  /** Rows above the tree: the editor's "Put back" rows. */
  header?: ReactNode;
  editing?: OutlineEditing;
  /**
   * Without the editor a frame's row has one action, "Export frame" (8.19): a button on the row for
   * pointer and touch, and Shift+F10 or the menu key from the keyboard. With the editor the row's
   * menu holds it.
   */
  onExportFrame?: (id: string) => void;
  /** Owner page only: what the images this canvas uses take, each image once. A quiet line in the footer. */
  images?: { bytes: number; count: number };
}) {
  const [filter, setFilter] = useState("");
  /** Groups the person opened or closed. The others follow the default. */
  const [toggled, setToggled] = useState<ReadonlyMap<string, boolean>>(new Map());
  const [activeKey, setActiveKey] = useState<string | null>(null);
  const tree = useRef<HTMLDivElement>(null);
  const typed = useRef({ text: "", at: 0 });

  const needle = filter.trim().toLowerCase();
  const filtering = needle !== "" || onlyChanged;
  const keep = (row: CanvasRow) => (!needle || row.label.toLowerCase().includes(needle)) && (!onlyChanged || changed.has(row.id));

  const groups: { key: string; row: CanvasRow | null; label: string; children: CanvasRow[] }[] = rows
    .filter((row) => row.kind === "frame")
    .map((row) => ({ key: row.id, row, label: row.label, children: [] as CanvasRow[] }));
  const byKey = new Map(groups.map((g) => [g.key, g]));
  const loose = { key: LOOSE, row: null, label: "Loose", children: [] as CanvasRow[] };
  for (const row of rows) {
    if (row.kind === "frame") continue;
    ((row.frame !== null && byKey.get(row.frame)) || loose).children.push(row);
  }
  if (loose.children.length) groups.push(loose);

  const visible: TreeRow[] = [];
  const shown = groups
    .map((g) => ({ ...g, matches: g.children.filter(keep), self: g.row !== null && keep(g.row) }))
    .filter((g) => !filtering || g.self || g.matches.length > 0);
  shown.forEach((g, gi) => {
    const kids = filtering ? g.matches : g.children;
    const expanded = filtering ? true : (toggled.get(g.key) ?? g.children.length <= COLLAPSE_ABOVE);
    visible.push({ key: g.key, row: g.row, label: g.label, level: 1, expanded, count: g.children.length, parent: null, setSize: shown.length, posInSet: gi + 1 });
    if (expanded) kids.forEach((row, i) => visible.push({ key: row.id, row, label: row.label, level: 2, parent: g.key, setSize: kids.length, posInSet: i + 1 }));
  });

  const active = visible.some((r) => r.key === activeKey) ? activeKey : (visible[0]?.key ?? null);
  const focusRow = (index: number) => {
    const next = visible[clampIndex(index, visible.length)];
    if (!next) return;
    setActiveKey(next.key);
    tree.current?.querySelector<HTMLElement>(`[data-row="${clampIndex(index, visible.length)}"]`)?.focus();
  };
  const toggle = (key: string, open: boolean) => setToggled((m) => new Map(m).set(key, open));

  const onKeyDown = (e: React.KeyboardEvent) => {
    const i = visible.findIndex((r) => r.key === active);
    const row = visible[i];
    if (!row) return;
    const menuKey = e.key === "ContextMenu" || (e.key === "F10" && e.shiftKey);
    if (editing && (e.key === "ArrowDown" || e.key === "ArrowUp") && e.shiftKey) {
      // Extends the selection over the row focus moves to.
      const next = visible[clampIndex(i + (e.key === "ArrowDown" ? 1 : -1), visible.length)];
      editing.onSelect([row.row?.id, next.row?.id].filter((id): id is string => id !== undefined), "add");
      focusRow(i + (e.key === "ArrowDown" ? 1 : -1));
    } else if (editing && e.key === " ") {
      if (row.row) editing.onSelect([row.row.id], "toggle");
    } else if (editing && (e.key === "Delete" || e.key === "Backspace")) editing.onDelete();
    else if (editing && e.key === "F2") {
      if (row.row) editing.onEdit(row.row.id);
    } else if (editing && menuKey) {
      const rect = (e.target as HTMLElement).getBoundingClientRect();
      if (row.row) editing.onMenu(row.row.id, { x: rect.left + 24, y: rect.bottom });
    } else if (!editing && onExportFrame && menuKey) {
      if (row.row?.kind === "frame") onExportFrame(row.row.id);
    } else if (e.key === "ArrowDown") focusRow(i + 1);
    else if (e.key === "ArrowUp") focusRow(i - 1);
    else if (e.key === "Home") focusRow(0);
    else if (e.key === "End") focusRow(visible.length - 1);
    else if (e.key === "ArrowRight") {
      if (row.level === 1 && !row.expanded) toggle(row.key, true);
      else if (row.level === 1 && visible[i + 1]?.level === 2) focusRow(i + 1);
    } else if (e.key === "ArrowLeft") {
      if (row.level === 1 && row.expanded && !filtering) toggle(row.key, false);
      else if (row.level === 2) focusRow(visible.findIndex((r) => r.key === row.parent));
    } else if (e.key === "Enter") {
      if (row.row) onActivate(row.row.id);
      else toggle(row.key, !row.expanded);
    } else if (e.key.length === 1 && e.key !== " " && !e.ctrlKey && !e.metaKey && !e.altKey) {
      // Typing letters jumps to the next row that starts with them.
      const now = e.timeStamp;
      typed.current = { text: (now - typed.current.at < 600 ? typed.current.text : "") + e.key.toLowerCase(), at: now };
      const from = typed.current.text.length > 1 ? i : i + 1;
      for (let step = 0; step < visible.length; step++) {
        const at = (from + step) % visible.length;
        if (visible[at].label.toLowerCase().startsWith(typed.current.text)) {
          focusRow(at);
          break;
        }
      }
    } else return;
    e.preventDefault();
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 flex-col gap-2 border-b border-border p-2">
        {lastChange && (
          <button
            type="button"
            onClick={() => onReveal(lastChange.ids)}
            className="rounded-md bg-accent-soft px-2 py-1.5 text-left text-xs text-accent-soft-fg hover:underline"
          >
            {arrivalText(lastChange)}, <span suppressHydrationWarning>{relativeTime(lastChange.at)}</span>
          </button>
        )}
        {header}
        <div className="flex items-center gap-1.5">
          <Input
            icon={<Search />}
            inputSize="sm"
            type="search"
            name="outline-filter"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            placeholder="Filter"
            aria-label="Filter the outline"
            className="min-w-0 flex-1"
          />
          <button
            type="button"
            aria-pressed={onlyChanged}
            aria-label={changed.size > 0 ? `Changed, ${changed.size} unseen` : "Changed"}
            title="Show only what you have not seen yet"
            onClick={() => onOnlyChanged(!onlyChanged)}
            className={cn(
              "inline-flex h-7 shrink-0 items-center gap-1 rounded-md border px-2 text-xs font-medium pointer-coarse:h-10",
              onlyChanged ? "border-accent bg-accent-soft text-accent-soft-fg" : "border-border text-fg-muted hover:bg-surface-2 hover:text-fg",
            )}
          >
            Changed
            {changed.size > 0 && <span className="tabular-nums">{changed.size}</span>}
          </button>
        </div>
      </div>

      <div ref={tree} role="tree" aria-label="Canvas outline" aria-multiselectable={editing ? true : undefined} onKeyDown={onKeyDown} className="min-h-0 flex-1 overflow-y-auto p-1">
        {visible.length === 0 && (
          <p className="px-2 py-3 text-xs text-fg-subtle">
            {rows.length === 0 ? "Nothing on this canvas yet." : onlyChanged && !needle ? "No unseen changes." : "No elements match."}
          </p>
        )}
        {visible.map((r, i) => {
          const Icon = r.row ? ICONS[r.row.kind] : Layers;
          const isChanged = r.row !== null && changed.has(r.row.id);
          const changedKids = r.level === 1 ? (groups.find((g) => g.key === r.key)?.children.filter((c) => changed.has(c.id)) ?? []) : [];
          const groupChanged = r.level === 1 && (isChanged || changedKids.length > 0);
          // A frame names who changed it or what is in it, as its rows do.
          const actors = [...new Set([...(isChanged && r.row?.by ? [r.row.by] : []), ...changedKids.map((c) => c.by).filter(Boolean)])];
          const by = actors.length === 0 ? "" : actors.length <= 2 ? `, by ${actors.join(" and ")}` : `, by ${actors[0]} and ${actors.length - 1} others`;
          return (
            <div
              key={r.key}
              role="treeitem"
              data-row={i}
              aria-level={r.level}
              aria-setsize={r.setSize}
              aria-posinset={r.posInSet}
              aria-selected={editing ? r.row !== null && editing.selected.has(r.row.id) : r.key === active}
              aria-expanded={r.level === 1 ? r.expanded : undefined}
              tabIndex={r.key === active ? 0 : -1}
              onFocus={() => setActiveKey(r.key)}
              onClick={() => {
                setActiveKey(r.key);
                if (r.row) onActivate(r.row.id);
                else toggle(r.key, !r.expanded);
              }}
              className={cn(
                "group/row flex h-7 cursor-pointer items-center gap-1.5 rounded-md pr-2 text-[13px] outline-none hover:bg-surface-2 focus-visible:bg-surface-2 focus-visible:shadow-[inset_0_0_0_2px_var(--ring)] pointer-coarse:h-10",
                r.level === 1 ? "pl-1 font-medium" : "pl-7 text-fg-muted",
                editing && r.row !== null && editing.selected.has(r.row.id) && "bg-accent-soft text-accent-soft-fg hover:bg-accent-soft",
              )}
            >
              {r.level === 1 && (
                <span
                  aria-hidden
                  onClick={(e) => {
                    e.stopPropagation();
                    if (!filtering) toggle(r.key, !r.expanded);
                  }}
                  className="inline-flex size-5 shrink-0 items-center justify-center rounded text-fg-subtle hover:bg-surface-3"
                >
                  <ChevronRight className={cn("size-3.5 transition-transform", r.expanded && "rotate-90")} />
                </span>
              )}
              {/* For pointer and touch only: a standard tree cannot reach controls inside a row, so the keyboard uses Space and Shift+F10. */}
              {editing && r.row && (
                <span
                  aria-hidden
                  tabIndex={-1}
                  onClick={(e) => {
                    e.stopPropagation();
                    editing.onSelect([r.row!.id], "toggle");
                  }}
                  className={cn(
                    "inline-flex size-4 shrink-0 items-center justify-center rounded-[4px] border pointer-coarse:size-6",

                    editing.selected.has(r.row.id) ? "border-accent-solid bg-accent-solid text-accent-fg" : "border-border-strong bg-surface",
                  )}
                >
                  {editing.selected.has(r.row.id) && <Check className="size-3" />}
                </span>
              )}
              <Icon className="size-3.5 shrink-0 text-fg-subtle" aria-hidden />
              <span className="min-w-0 flex-1 truncate" title={r.label}>
                {r.label}
              </span>
              {r.row?.locked && (
                <>
                  <Lock className="size-3 shrink-0 text-fg-subtle" aria-hidden />
                  <span className="sr-only">locked</span>
                </>
              )}
              {(isChanged || groupChanged) && (
                <>
                  <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-accent" />
                  <span className="sr-only">
                    {isChanged ? "unseen change" : "holds unseen changes"}
                    {by}
                  </span>
                </>
              )}
              {r.level === 1 && <span className="shrink-0 text-xs font-normal text-fg-subtle tabular-nums">{r.count}</span>}
              {!editing && onExportFrame && r.row?.kind === "frame" && (
                <span
                  aria-hidden
                  tabIndex={-1}
                  title="Export frame…"
                  onClick={(e) => {
                    e.stopPropagation();
                    onExportFrame(r.row!.id);
                  }}
                  className="inline-flex size-5 shrink-0 items-center justify-center rounded text-fg-subtle opacity-0 group-hover/row:opacity-100 hover:bg-surface-3 hover:text-fg pointer-coarse:size-8 pointer-coarse:opacity-100"
                >
                  <Download className="size-3.5" />
                </span>
              )}
              {editing && r.row && (
                <span
                  aria-hidden
                  tabIndex={-1}
                  onClick={(e) => {
                    e.stopPropagation();
                    const rect = e.currentTarget.getBoundingClientRect();
                    editing.onMenu(r.row!.id, { x: rect.left, y: rect.bottom + 2 });
                  }}
                  className="inline-flex size-5 shrink-0 items-center justify-center rounded text-fg-subtle opacity-0 group-hover/row:opacity-100 hover:bg-surface-3 hover:text-fg pointer-coarse:size-8 pointer-coarse:opacity-100"
                >
                  <MoreHorizontal className="size-3.5" />
                </span>
              )}
            </div>
          );
        })}
      </div>

      {images && (
        <p className="shrink-0 border-t border-border px-3 py-2 text-xs text-fg-subtle tabular-nums" title="The images this canvas uses, each counted once">
          {images.count === 0 ? "No images on this canvas" : `${pluralize(images.count, "image")}, ${formatSize(images.bytes)}`}
        </p>
      )}
      <label className="flex shrink-0 cursor-pointer items-center justify-between gap-2 border-t border-border px-3 py-2 text-xs text-fg-muted">
        Announce changes
        <button
          type="button"
          role="switch"
          aria-checked={announce}
          onClick={() => onAnnounce(!announce)}
          className={cn("relative h-4 w-7 shrink-0 rounded-full transition-colors", announce ? "bg-accent-solid" : "bg-surface-3")}
        >
          <span className={cn("absolute top-0.5 size-3 rounded-full bg-white shadow-sm transition-[left]", announce ? "left-3.5" : "left-0.5")} />
        </button>
      </label>
    </div>
  );
}

const clampIndex = (i: number, length: number) => Math.min(Math.max(i, 0), length - 1);

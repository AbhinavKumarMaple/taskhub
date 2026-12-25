"use client";

import { Search } from "lucide-react";
import { useId, useRef, useState } from "react";
import { Dialog } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/cn";
import { readingOrder } from "@/lib/canvas/geometry";
import type { CanvasElement } from "@/lib/canvas/types";
import { cut, elementLabel, KIND_NAMES } from "../elements/labels";
import type { Elements } from "./local-ops";

export type PickOption = { id: string | null; label: string; group: string };

const LOOSE = "Loose";

/** Every element but the connectors as options, grouped by frame and labelled like its outline row. */
export function elementOptions(elements: Elements, exclude: ReadonlySet<string> = new Set()): PickOption[] {
  const groupOf = (el: CanvasElement) => {
    const frame = el.kind === "frame" ? el : el.frame === null ? undefined : elements.get(el.frame);
    return frame?.kind === "frame" ? cut(frame.title) || frame.id : LOOSE;
  };
  return readingOrder([...elements.values()])
    .filter((el) => el.kind !== "connector" && !exclude.has(el.id))
    .map((el) => ({ id: el.id, label: el.kind === "frame" ? `Frame: ${elementLabel(el, elements)}` : `${KIND_NAMES[el.kind]}: ${elementLabel(el, elements)}`, group: groupOf(el) }));
}

/** "No frame" and every frame, for "Move to frame". A locked frame is no target on an edit link. */
export function frameOptions(elements: Elements, guest: boolean): PickOption[] {
  const frames = readingOrder([...elements.values()].filter((el) => el.kind === "frame" && !(guest && el.locked)));
  return [{ id: null, label: "No frame", group: "" }, ...frames.map((el) => ({ id: el.id, label: elementLabel(el, elements), group: "Frames" }))];
}

/**
 * The one combobox for picking an element or a frame (docs/canvas/SPEC.md 8.7): type to filter,
 * options grouped by frame. Arrow keys move, Enter picks, Escape closes.
 */
export function ElementPicker({ title, options, onPick, onClose }: { title: string; options: readonly PickOption[]; onPick: (id: string | null) => void; onClose: () => void }) {
  const [query, setQuery] = useState("");
  const [active, setActive] = useState(0);
  const listId = useId();
  const list = useRef<HTMLDivElement>(null);

  const needle = query.trim().toLowerCase();
  const shown = needle ? options.filter((o) => o.label.toLowerCase().includes(needle) || o.group.toLowerCase().includes(needle)) : options;
  const at = Math.min(active, Math.max(0, shown.length - 1));
  const groups: { name: string; items: { option: PickOption; index: number }[] }[] = [];
  shown.forEach((option, index) => {
    const last = groups[groups.length - 1];
    if (last && last.name === option.group) last.items.push({ option, index });
    else groups.push({ name: option.group, items: [{ option, index }] });
  });
  const move = (next: number) => {
    const i = Math.min(Math.max(next, 0), shown.length - 1);
    setActive(i);
    list.current?.querySelector(`[data-index="${i}"]`)?.scrollIntoView({ block: "nearest" });
  };

  return (
    <Dialog open onClose={onClose} title={title} size="sm">
      <div className="flex flex-col gap-2 pb-3">
        <Input
          icon={<Search />}
          autoFocus
          role="combobox"
          aria-expanded
          aria-controls={listId}
          aria-activedescendant={shown.length ? `${listId}-${at}` : undefined}
          aria-label={title}
          placeholder="Type to filter"
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setActive(0);
          }}
          onKeyDown={(e) => {
            if (e.key === "ArrowDown") move(at + 1);
            else if (e.key === "ArrowUp") move(at - 1);
            else if (e.key === "Home") move(0);
            else if (e.key === "End") move(shown.length - 1);
            else if (e.key === "Enter" && shown[at]) onPick(shown[at].id);
            else return;
            e.preventDefault();
          }}
        />
        <div ref={list} id={listId} role="listbox" aria-label={title} className="max-h-72 overflow-y-auto rounded-md border border-border p-1">
          {shown.length === 0 && <p className="px-2 py-3 text-xs text-fg-subtle">Nothing matches.</p>}
          {groups.map((g, gi) => (
            <div key={gi} role="group" aria-label={g.name || undefined}>
              {g.name && <div className="px-2 pt-1.5 pb-1 text-[11px] font-medium tracking-wide text-fg-subtle uppercase">{g.name}</div>}
              {g.items.map(({ option, index }) => (
                <div
                  key={index}
                  id={`${listId}-${index}`}
                  role="option"
                  aria-selected={index === at}
                  data-index={index}
                  onClick={() => onPick(option.id)}
                  onMouseMove={() => index !== at && setActive(index)}
                  className={cn("cursor-pointer truncate rounded-[5px] px-2 py-1.5 text-[13px] pointer-coarse:py-2.5", index === at && "bg-surface-2")}
                  title={option.label}
                >
                  {option.label}
                </div>
              ))}
            </div>
          ))}
        </div>
      </div>
    </Dialog>
  );
}

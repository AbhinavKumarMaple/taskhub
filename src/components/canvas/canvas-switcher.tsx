"use client";

import { Check, ChevronsUpDown, Folder, Plus, Search } from "lucide-react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import type { createCanvasAction } from "@/app/(app)/canvases/actions";
import { useActionRunner } from "@/components/content/use-action";
import { Button, buttonClass } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Field, Input } from "@/components/ui/input";
import { cn } from "@/lib/cn";
import { filterFolders, groupCanvases, NO_FOLDER_LABEL } from "@/lib/canvas/folders";
import { MAX_TITLE } from "@/lib/canvas/limits";
import { canvasHref } from "@/lib/nav";
import type { SpaceRef } from "@/lib/types";
import { badgeFor, UnseenBadge, useSeenIndex, type SeenListed } from "./unseen-badge";

/** What the switcher lists of a canvas. With `id` and `elementSeq`, the row shows a dot when the canvas holds something this browser has not seen (8.18). */
export type SwitcherCanvas = { ref: string; title: string; folder: string; id?: number; elementSeq?: number };

export type CanvasSwitcherProps = {
  current: SwitcherCanvas;
  /** The canvases of the same Space that are not archived. Never one of another Space. */
  canvases: SwitcherCanvas[];
  space: SpaceRef;
  create: typeof createCanvasAction;
  /** False keeps the page: the editor still holds changes that are not saved. */
  beforeLeave: () => Promise<boolean>;
};

/**
 * The switcher beside the canvas title (docs/canvas/SPEC.md 8.3): the other canvases of this Space,
 * grouped by folder, with a filter field. One click opens it and one more opens a canvas.
 * Owner page only: the share page never renders it.
 */
export function CanvasSwitcher({ current, canvases, space, create, beforeLeave }: CanvasSwitcherProps) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [picked, setPicked] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const router = useRouter();
  const selected = useSearchParams().get("space");
  const wrap = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const listId = useId();
  const seenIndex = useSeenIndex();
  const listed = (c: SwitcherCanvas): SeenListed[] => (c.id !== undefined && c.elementSeq !== undefined ? [{ id: c.id, elementSeq: c.elementSeq }] : []);
  // On the button: another canvas of this Space holds something unseen. The open one has its own chip in the bar.
  const elsewhere = badgeFor(seenIndex, canvases.filter((c) => c.ref !== current.ref).flatMap(listed));

  const folders = useMemo(() => {
    // An archived canvas is not in the list the server sent: it still shows where it is.
    const all = canvases.some((c) => c.ref === current.ref) ? canvases.map((c) => (c.ref === current.ref ? current : c)) : [current, ...canvases];
    return groupCanvases(all.map((c) => ({ ...c, space })))[0]?.folders ?? [];
  }, [canvases, current, space]);
  const shown = useMemo(() => filterFolders(folders, query), [folders, query]);
  const flat = shown.flatMap((f) => f.canvases);
  // The marked row: the one the arrow keys chose, else this canvas, else the first match.
  const active = flat.find((c) => c.ref === picked) ?? flat.find((c) => c.ref === current.ref) ?? flat[0];
  const optionId = (ref: string) => `${listId}-${ref}`;

  const close = (refocus = true) => {
    setOpen(false);
    setQuery("");
    setPicked(null);
    if (refocus) trigger.current?.focus();
  };

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (!wrap.current?.contains(e.target as Node)) {
        setOpen(false);
        setQuery("");
        setPicked(null);
      }
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [open]);

  // Keep the marked row in sight while the arrow keys move it.
  useEffect(() => {
    if (open && active) document.getElementById(`${listId}-${active.ref}`)?.scrollIntoView({ block: "nearest" });
  }, [open, active, listId]);

  const go = async (ref: string) => {
    close(ref === current.ref);
    if (ref === current.ref) return;
    if (await beforeLeave()) router.push(canvasHref(ref, selected));
    // Leaving was refused (unsaved changes): the page stays, so the keyboard goes back to the button.
    else trigger.current?.focus();
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      close();
    } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      if (!flat.length) return;
      e.preventDefault();
      const i = active ? flat.indexOf(active) : -1;
      setPicked(flat[(i + (e.key === "ArrowDown" ? 1 : -1) + flat.length) % flat.length].ref);
    } else if (e.key === "Home" || e.key === "End") {
      if (!flat.length || !(e.target instanceof HTMLInputElement) || e.target.value) return;
      e.preventDefault();
      setPicked(flat[e.key === "Home" ? 0 : flat.length - 1].ref);
    } else if (e.key === "Enter" && e.target instanceof HTMLInputElement) {
      e.preventDefault();
      if (active) void go(active.ref);
    }
  };

  return (
    <div
      ref={wrap}
      className="relative flex shrink-0"
      onKeyDown={open ? onKeyDown : undefined}
      onBlur={(e) => {
        // Focus that moves on to the rest of the page closes the list behind it.
        if (open && e.relatedTarget instanceof Node && !wrap.current?.contains(e.relatedTarget)) close(false);
      }}
    >
      <button
        ref={trigger}
        type="button"
        aria-label="Switch canvas"
        title="Switch canvas"
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => (open ? close(false) : setOpen(true))}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown" && !open) {
            e.preventDefault();
            setOpen(true);
          }
        }}
        className={buttonClass("ghost", "md", "relative pointer-coarse:size-10 aria-expanded:bg-surface-2", true)}
      >
        <ChevronsUpDown className="size-4" aria-hidden />
        {elsewhere && (
          <>
            <span aria-hidden className="absolute top-1 right-1 size-1.5 rounded-full bg-accent" />
            <span className="sr-only">, other canvases hold unseen changes</span>
          </>
        )}
      </button>
      {open && (
        <div
          role="dialog"
          aria-label={`Canvases of ${space.name}`}
          className="absolute top-full left-0 z-50 mt-1 flex max-h-[min(28rem,calc(100dvh-5rem))] w-80 flex-col rounded-lg border border-border bg-surface shadow-[var(--shadow-pop)] max-sm:fixed max-sm:inset-x-2 max-sm:top-12 max-sm:w-auto"
        >
          <div className="border-b border-border p-2">
            <Input
              icon={<Search />}
              inputSize="sm"
              type="search"
              role="combobox"
              aria-expanded
              aria-controls={listId}
              aria-activedescendant={active ? optionId(active.ref) : undefined}
              aria-autocomplete="list"
              aria-label={`Filter the canvases of ${space.name}`}
              placeholder="Filter canvases"
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                setPicked(null);
              }}
              autoFocus
            />
          </div>
          <div id={listId} role="listbox" aria-label={`Canvases of ${space.name}`} className="min-h-0 flex-1 overflow-y-auto p-1 text-[13px]">
            {shown.length === 0 && <p className="px-2 py-3 text-fg-muted">No canvases match.</p>}
            {shown.map((f) => (
              <div key={f.key} role="group" aria-label={f.name || NO_FOLDER_LABEL}>
                {/* One group and no folder anywhere: a plain list needs no heading. */}
                {(folders.length > 1 || f.name) && (
                  <div aria-hidden className="flex items-center gap-1.5 px-2 pt-1.5 pb-1 text-[11px] font-medium tracking-wide text-fg-subtle uppercase">
                    <Folder className="size-3 shrink-0" aria-hidden />
                    <span className="min-w-0 truncate">{f.name || NO_FOLDER_LABEL}</span>
                  </div>
                )}
                {f.canvases.map((c) => {
                  const here = c.ref === current.ref;
                  return (
                    <Link
                      key={c.ref}
                      id={optionId(c.ref)}
                      href={canvasHref(c.ref, selected)}
                      role="option"
                      aria-selected={c === active}
                      aria-current={here ? "page" : undefined}
                      tabIndex={-1}
                      onMouseMove={() => c !== active && setPicked(c.ref)}
                      onClick={(e) => {
                        // A new tab or window is the browser's to open.
                        if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return close(false);
                        e.preventDefault();
                        void go(c.ref);
                      }}
                      className={cn("flex w-full items-center gap-2 rounded-[5px] px-2 py-1.5 outline-none", c === active && "bg-surface-2", here && "font-medium")}
                    >
                      <span className="w-12 shrink-0 font-mono text-xs font-normal text-fg-muted">{c.ref}</span>
                      <span className="min-w-0 flex-1 truncate" title={c.title}>
                        {c.title}
                      </span>
                      {!here && <UnseenBadge badge={badgeFor(seenIndex, listed(c))} />}
                      {here && (
                        <>
                          <Check className="size-3.5 shrink-0 text-accent" aria-hidden />
                          <span className="sr-only">, open now</span>
                        </>
                      )}
                    </Link>
                  );
                })}
              </div>
            ))}
          </div>
          <div className="border-t border-border p-1">
            <button
              type="button"
              onClick={() => {
                close(false);
                setCreating(true);
              }}
              className="flex w-full items-center gap-2 rounded-[5px] px-2 py-1.5 text-left text-[13px] text-fg-muted outline-none hover:bg-surface-2 hover:text-fg focus-visible:bg-surface-2 focus-visible:text-fg"
            >
              <Plus className="size-3.5 shrink-0" aria-hidden />
              <span className="min-w-0 truncate">{current.folder ? "New canvas in this folder" : "New canvas"}</span>
            </button>
          </div>
        </div>
      )}
      {creating && (
        <NewCanvasDialog
          space={space}
          folder={current.folder}
          create={create}
          onCreated={async (ref) => {
            if (await beforeLeave()) router.push(canvasHref(ref, selected));
          }}
          onClose={() => {
            setCreating(false);
            trigger.current?.focus();
          }}
        />
      )}
    </div>
  );
}

/** A new canvas beside the open one: the same Space and the same folder. */
function NewCanvasDialog({
  space,
  folder,
  create,
  onCreated,
  onClose,
}: {
  space: SpaceRef;
  folder: string;
  create: typeof createCanvasAction;
  onCreated: (ref: string) => Promise<void>;
  onClose: () => void;
}) {
  const [title, setTitle] = useState("");
  const { run, pending, error } = useActionRunner();
  const ready = !!title.trim();

  const save = async () => {
    if (!ready) return;
    const r = await run(() => create({ spaceId: space.id, title: title.trim(), folder }), { inline: true });
    if (!r) return;
    onClose();
    await onCreated(r.ref);
  };

  return (
    <Dialog
      open
      onClose={onClose}
      title="New canvas"
      description={folder ? `In ${space.name}, folder ${folder}.` : `In ${space.name}.`}
      size="sm"
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={pending}>
            Cancel
          </Button>
          <Button variant="primary" onClick={save} loading={pending} disabled={!ready}>
            Create canvas
          </Button>
        </>
      }
    >
      <form
        className="flex flex-col gap-4 pb-2"
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
      >
        <Field label="Title" htmlFor="switcher-canvas-title">
          <Input id="switcher-canvas-title" value={title} onChange={(e) => setTitle(e.target.value)} autoFocus required maxLength={MAX_TITLE} />
        </Field>
        {error && (
          <p role="alert" className="text-[13px] text-danger">
            {error}
          </p>
        )}
        <button type="submit" hidden aria-hidden tabIndex={-1} />
      </form>
    </Dialog>
  );
}

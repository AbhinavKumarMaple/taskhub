"use client";

import { Archive, ExternalLink, Link2, MoreHorizontal, Pencil, Plus, Presentation, RotateCcw } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { archiveCanvasAction, createCanvasAction, renameCanvasAction, restoreCanvasAction } from "@/app/(app)/canvases/actions";
import { ArchivedChip, defaultSpaceId, ListToolbar, SpaceSelect } from "@/components/content/shared";
import { useActionRunner } from "@/components/content/use-action";
import { Button } from "@/components/ui/button";
import { SpaceChip } from "@/components/ui/chip";
import { Dialog } from "@/components/ui/dialog";
import { DropdownMenu } from "@/components/ui/dropdown-menu";
import { Field, Input, Textarea } from "@/components/ui/input";
import { EmptyState, PageHeader, RelTime } from "@/components/ui/misc";
import { useToast } from "@/components/ui/toast";
import { cn } from "@/lib/cn";
import { formatBytes, formatLimit, MAX_DESCRIPTION, MAX_TITLE } from "@/lib/canvas/limits";
import { pluralize } from "@/lib/format";
import { canvasHref } from "@/lib/nav";
import type { CanvasSummary, ImageStorage, SpaceRef } from "@/lib/types";

type Props = {
  canvases: CanvasSummary[];
  spaces: SpaceRef[];
  selectedSpace: string | null;
  archived: boolean;
  filtered: boolean;
  storage: ImageStorage;
};

/** The image store is nearly full above this share of its limit. */
const STORAGE_WARN = 0.8;

function StorageLine({ storage }: { storage: ImageStorage }) {
  const used = storage.attachmentBytes + storage.canvasAssetBytes;
  return (
    <span className={cn(used > storage.limitBytes * STORAGE_WARN && "font-medium text-waiting-fg")}>
      Images: {formatBytes(used)} of {formatLimit(storage.limitBytes)}
      {storage.linkAssetBytes > 0 && `, of which ${formatBytes(storage.linkAssetBytes)} came through links`}
    </span>
  );
}

/** The Canvases list (docs/canvas/SPEC.md 8.2): one row per canvas of the selected Space, or of all Spaces. */
export function CanvasesView({ canvases, spaces, selectedSpace, archived, filtered, storage }: Props) {
  const [creating, setCreating] = useState(false);
  const [renaming, setRenaming] = useState<CanvasSummary | null>(null);
  const toast = useToast();
  const { run } = useActionRunner();
  const canCreate = spaces.length > 0;

  const copyLink = async (ref: string) => {
    const url = `${window.location.origin}${canvasHref(ref)}`;
    try {
      await navigator.clipboard.writeText(url);
      toast.success("Link copied");
    } catch {
      toast.toast({ title: "Copy this link", description: url, durationMs: 15000 });
    }
  };

  return (
    <div>
      <PageHeader
        title="Canvases"
        description={<StorageLine storage={storage} />}
        actions={
          <Button variant="primary" icon={<Plus className="size-3.5" />} onClick={() => setCreating(true)} disabled={!canCreate}>
            New canvas
          </Button>
        }
      />
      <ListToolbar placeholder="Filter canvases" />

      {canvases.length === 0 ? (
        <EmptyState
          icon={<Presentation />}
          title={archived ? "No archived canvases" : filtered ? "No canvases match" : "No canvases yet"}
          description={
            archived
              ? "Archived canvases appear here. Turn off “Showing archived” to see active ones."
              : filtered
                ? "Try fewer words, or clear the filter."
                : canCreate
                  ? "A canvas holds before and after screenshots, flowcharts and notes for a project. Create one, or ask a chat to post to it."
                  : "Create a Space first, then add canvases to it."
          }
          action={
            !archived && !filtered && canCreate ? (
              <Button variant="primary" size="sm" icon={<Plus className="size-3.5" />} onClick={() => setCreating(true)}>
                New canvas
              </Button>
            ) : undefined
          }
        />
      ) : (
        // A container: a row is one line only where the list itself is wide enough, whatever the sidebar takes of the window.
        <ul className="@container divide-y divide-border overflow-hidden rounded-lg border border-border bg-surface text-[13px]">
          {canvases.map((c) => (
            <li key={c.ref} className="relative px-3 py-2.5 hover:bg-surface-2/60 @5xl:flex @5xl:items-center @5xl:gap-4">
              <div className="flex min-w-0 items-center gap-3 @max-5xl:pr-8 @5xl:flex-1 @5xl:gap-4">
                <span className="w-12 shrink-0 font-mono text-xs text-fg-muted @5xl:w-14">{c.ref}</span>
                {/* The link covers the row, so the whole row opens the canvas. */}
                <Link href={canvasHref(c.ref, selectedSpace)} className="min-w-0 truncate font-medium after:absolute after:inset-0 hover:text-accent" title={c.title}>
                  {c.title}
                </Link>
                {c.archivedAt && <ArchivedChip />}
              </div>
              <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-xs text-fg-muted @max-5xl:mt-1.5 @5xl:shrink-0 @5xl:flex-nowrap @5xl:gap-4">
                {!selectedSpace && <SpaceChip space={c.space} />}
                <span className="shrink-0 tabular-nums @5xl:w-40">
                  {pluralize(c.frameCount, "frame")}, {pluralize(c.elementCount, "element")}
                </span>
                <span className="min-w-0 truncate @5xl:w-52">
                  changed <RelTime date={c.updatedAt} /> by {c.updatedBy}
                </span>
                <span className={cn("inline-flex shrink-0 items-center gap-1 tabular-nums @5xl:w-10", c.activeLinks === 0 && "@max-5xl:hidden")}>
                  {c.activeLinks > 0 && (
                    <>
                      <Link2 className="size-3.5 text-fg-subtle" aria-hidden />
                      {c.activeLinks}
                      <span className="sr-only">{c.activeLinks === 1 ? " active link" : " active links"}</span>
                    </>
                  )}
                </span>
              </div>
              <div className="relative z-10 shrink-0 @max-5xl:absolute @max-5xl:top-1.5 @max-5xl:right-2">
                <DropdownMenu
                  label={`Actions for ${c.ref}`}
                  trigger={<MoreHorizontal className="size-4" aria-hidden />}
                  items={[
                    { label: "Open", icon: <ExternalLink />, href: canvasHref(c.ref, selectedSpace) },
                    { label: "Rename", icon: <Pencil />, disabled: !!c.archivedAt, onSelect: () => setRenaming(c) },
                    { label: "Copy link to canvas", icon: <Link2 />, onSelect: () => void copyLink(c.ref) },
                    "separator",
                    c.archivedAt
                      ? {
                          label: "Restore",
                          icon: <RotateCcw />,
                          onSelect: () => void run(() => restoreCanvasAction(c.ref), { success: `${c.ref} restored`, errorTitle: "Could not restore" }),
                        }
                      : {
                          label: "Archive",
                          icon: <Archive />,
                          onSelect: () => void run(() => archiveCanvasAction(c.ref), { success: `${c.ref} archived`, errorTitle: "Could not archive" }),
                        },
                  ]}
                />
              </div>
            </li>
          ))}
        </ul>
      )}

      {creating && <CanvasDialog spaces={spaces} selectedSpace={selectedSpace} onClose={() => setCreating(false)} />}
      {renaming && <CanvasDialog key={renaming.ref} canvas={renaming} spaces={spaces} selectedSpace={selectedSpace} onClose={() => setRenaming(null)} />}
    </div>
  );
}

/** New canvas, or Rename when `canvas` is given: the title and the description. */
function CanvasDialog({
  canvas,
  spaces,
  selectedSpace,
  onClose,
}: {
  canvas?: CanvasSummary;
  spaces: SpaceRef[];
  selectedSpace: string | null;
  onClose: () => void;
}) {
  const router = useRouter();
  const [title, setTitle] = useState(canvas?.title ?? "");
  const [description, setDescription] = useState(canvas?.description ?? "");
  const [spaceId, setSpaceId] = useState(defaultSpaceId(spaces, selectedSpace));
  const { run, pending, error } = useActionRunner();
  const ready = !!title.trim() && (!!canvas || !!spaceId);

  const save = async () => {
    const t = title.trim();
    if (!ready) return;
    if (canvas) {
      const r = await run(() => renameCanvasAction(canvas.ref, { title: t, description }), { inline: true });
      if (r) onClose();
    } else {
      const r = await run(() => createCanvasAction({ spaceId, title: t, description }), { inline: true });
      if (r) router.push(canvasHref(r.ref, selectedSpace));
    }
  };

  return (
    <Dialog
      open
      onClose={onClose}
      title={canvas ? `Rename ${canvas.ref}` : "New canvas"}
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={pending}>
            Cancel
          </Button>
          <Button variant="primary" onClick={save} loading={pending} disabled={!ready}>
            {canvas ? "Save" : "Create canvas"}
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
        <Field label="Title" htmlFor="canvas-title">
          <Input id="canvas-title" value={title} onChange={(e) => setTitle(e.target.value)} autoFocus required maxLength={MAX_TITLE} />
        </Field>
        <Field label="Description" htmlFor="canvas-description" hint="Optional. One or two lines on what this canvas is for.">
          <Textarea id="canvas-description" value={description} onChange={(e) => setDescription(e.target.value)} rows={3} maxLength={MAX_DESCRIPTION} />
        </Field>
        {!canvas && !selectedSpace && (
          <Field label="Space" htmlFor="canvas-space">
            <SpaceSelect id="canvas-space" spaces={spaces} value={spaceId} onChange={setSpaceId} />
          </Field>
        )}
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

"use client";

import { Archive, ArrowDownWideNarrow, ChevronRight, ExternalLink, Folder, FolderInput, FolderMinus, Link2, MoreHorizontal, Pencil, Plus, Presentation, RotateCcw, X } from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useId, useMemo, useState, useSyncExternalStore } from "react";
import {
  archiveCanvasAction,
  createCanvasAction,
  moveCanvasAction,
  renameCanvasAction,
  renameFolderAction,
  restoreCanvasAction,
} from "@/app/(app)/canvases/actions";
import { ArchivedChip, defaultSpaceId, ListToolbar, SpaceSelect, toggleLinkClass } from "@/components/content/shared";
import { useActionRunner } from "@/components/content/use-action";
import { Button, buttonClass } from "@/components/ui/button";
import { Chip, SpaceDot } from "@/components/ui/chip";
import { ConfirmDialog, Dialog } from "@/components/ui/dialog";
import { DropdownMenu } from "@/components/ui/dropdown-menu";
import { Field, Input, Textarea } from "@/components/ui/input";
import { EmptyState, PageHeader, RelTime } from "@/components/ui/misc";
import { useToast } from "@/components/ui/toast";
import { cn } from "@/lib/cn";
import { folderKey, folderNames, groupCanvases, hasFolders, NO_FOLDER, NO_FOLDER_LABEL, normalizeFolder, sameFolder, type FolderGroup } from "@/lib/canvas/folders";
import { MAX_DESCRIPTION, MAX_FOLDER, MAX_TITLE } from "@/lib/canvas/limits";
import { bySize, formatSize, groupsBySize, type StorageView } from "@/lib/canvas/storage";
import { pluralize } from "@/lib/format";
import { canvasHref, withParams } from "@/lib/nav";
import type { CanvasFolder, CanvasSummary, SpaceRef } from "@/lib/types";
import { FolderField } from "./folder-field";
import { StorageBar } from "./storage-bar";
import { badgeFor, UnseenBadge, useSeenIndex } from "./unseen-badge";

type Props = {
  canvases: CanvasSummary[];
  /** Every folder of the Spaces shown, whatever the filters leave of the list: the pickers offer them. */
  folders: CanvasFolder[];
  spaces: SpaceRef[];
  selectedSpace: string | null;
  archived: boolean;
  filtered: boolean;
  /** `?folder=`: only this folder is listed. `none` means the canvases in no folder. */
  folder: string | null;
  /** The storage figures this page may show: the focused Space's own, and the total unless other Spaces are hidden. */
  storage: StorageView | null;
};

/** The images a canvas, a folder or a Space uses: `12 images, 4.2 MB`. */
const imagesText = (count: number, bytes: number) => `${pluralize(count, "image")}, ${formatSize(bytes)}`;

/** The sum of the rows under a heading. An image used on two of them counts twice, as the page says. */
function SizeSum({ canvases }: { canvases: readonly CanvasSummary[] }) {
  const bytes = canvases.reduce((n, c) => n + c.imageBytes, 0);
  if (bytes === 0) return null;
  return (
    <span className="text-xs font-normal tabular-nums text-fg-subtle" title="Images used by the canvases listed here">
      {formatSize(bytes)}
    </span>
  );
}

// ── Collapsed folders: one list per browser, kept in localStorage ────────────

const COLLAPSED_KEY = "canvases.folders.collapsed";
const collapsedListeners = new Set<() => void>();

function readCollapsed(): string {
  try {
    return localStorage.getItem(COLLAPSED_KEY) ?? "";
  } catch {
    return "";
  }
}

function subscribeCollapsed(cb: () => void) {
  collapsedListeners.add(cb);
  window.addEventListener("storage", cb);
  return () => {
    collapsedListeners.delete(cb);
    window.removeEventListener("storage", cb);
  };
}

/** The keys of the collapsed folders, and a toggle. The server and the first render show every folder open. */
function useCollapsedFolders() {
  const raw = useSyncExternalStore(subscribeCollapsed, readCollapsed, () => "");
  const keys = useMemo(() => new Set(raw ? raw.split("\n") : []), [raw]);
  const toggle = (key: string) => {
    const next = new Set(keys);
    if (!next.delete(key)) next.add(key);
    try {
      localStorage.setItem(COLLAPSED_KEY, [...next].join("\n"));
    } catch {}
    collapsedListeners.forEach((l) => l());
  };
  return { keys, toggle };
}

type FolderTarget = { space: SpaceRef; name: string; count: number };

/**
 * The Canvases list (docs/canvas/SPEC.md 8.2): the canvases of the focused Space grouped by folder,
 * or of all Spaces grouped by Space and then by folder.
 */
export function CanvasesView({ canvases, folders, spaces, selectedSpace, archived, filtered, folder, storage }: Props) {
  const [creating, setCreating] = useState<{ spaceId?: string; folder?: string } | null>(null);
  const [renaming, setRenaming] = useState<CanvasSummary | null>(null);
  const [moving, setMoving] = useState<CanvasSummary | null>(null);
  const [renamingFolder, setRenamingFolder] = useState<FolderTarget | null>(null);
  const [removingFolder, setRemovingFolder] = useState<FolderTarget | null>(null);
  const toast = useToast();
  const router = useRouter();
  const pathname = usePathname();
  const sp = useSearchParams();
  const { run, pending } = useActionRunner();
  const collapsed = useCollapsedFolders();
  // What this browser has not seen on each canvas it has opened (8.18): a dot on the row, the folder and the Space.
  const seenIndex = useSeenIndex();
  const canCreate = spaces.length > 0;
  // `?sort=size`: inside each folder the largest canvas comes first. Without it, the newest change does.
  const sizeSorted = sp.get("sort") === "size";
  // By size, what takes the room comes first at every level: Spaces, folders, then canvases.
  const groups = useMemo(() => (sizeSorted ? groupsBySize(groupCanvases(bySize(canvases))) : groupCanvases(canvases)), [canvases, sizeSorted]);
  // A filter shows what it found: no folder stays closed over a match.
  // A closed folder would hide the rows the sort is there to show.
  const allOpen = filtered || folder !== null || sizeSorted;
  const folderLabel = folder === null ? null : folderKey(folder) === NO_FOLDER ? NO_FOLDER_LABEL : normalizeFolder(folder);

  const copyLink = async (ref: string) => {
    const url = `${window.location.origin}${canvasHref(ref)}`;
    try {
      await navigator.clipboard.writeText(url);
      toast.success("Link copied");
    } catch {
      toast.toast({ title: "Copy this link", description: url, durationMs: 15000 });
    }
  };

  /** The address follows a folder that was renamed or removed while the list is filtered to it. */
  const followFolder = (from: string, to: string) => {
    if (folder !== null && sameFolder(folder, from)) router.replace(withParams(sp, { folder: to || null }, pathname), { scroll: false });
  };

  const removeFolder = async (f: FolderTarget) => {
    const r = await run(() => renameFolderAction({ spaceId: f.space.id, from: f.name, to: "" }), {
      success: `Folder removed. ${pluralize(f.count, "canvas", "canvases")} kept`,
      errorTitle: "Could not remove the folder",
    });
    if (r) followFolder(f.name, "");
    setRemovingFolder(null);
  };

  /** Every canvas of the folder that is not archived, whatever the filter leaves of it in the list. */
  const target = (space: SpaceRef, f: FolderGroup<CanvasSummary>): FolderTarget => ({
    space,
    name: f.name,
    count: folders.find((x) => x.space.id === space.id && sameFolder(x.name, f.name))?.canvases ?? f.canvases.length,
  });

  const rowItems = (c: CanvasSummary) => [
    { label: "Open", icon: <ExternalLink />, href: canvasHref(c.ref, selectedSpace) },
    { label: "Rename", icon: <Pencil />, disabled: !!c.archivedAt, onSelect: () => setRenaming(c) },
    { label: "Move to folder", icon: <FolderInput />, disabled: !!c.archivedAt, onSelect: () => setMoving(c) },
    { label: "Copy link to canvas", icon: <Link2 />, onSelect: () => void copyLink(c.ref) },
    "separator" as const,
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
  ];

  const list = (items: CanvasSummary[], id?: string) => (
    // A container: a row is one line only where the list itself is wide enough, whatever the sidebar takes of the window.
    <ul id={id} className="@container divide-y divide-border overflow-hidden rounded-lg border border-border bg-surface text-[13px]">
      {items.map((c) => (
        <li key={c.ref} className="relative px-3 py-2.5 hover:bg-surface-2/60 @5xl:flex @5xl:items-center @5xl:gap-4">
          <div className="flex min-w-0 items-center gap-3 @max-5xl:pr-8 @5xl:flex-1 @5xl:gap-4">
            <span className="w-12 shrink-0 font-mono text-xs text-fg-muted @5xl:w-14">{c.ref}</span>
            {/* The link covers the row, so the whole row opens the canvas. */}
            <Link href={canvasHref(c.ref, selectedSpace)} className="min-w-0 truncate font-medium after:absolute after:inset-0 hover:text-accent" title={c.title}>
              {c.title}
            </Link>
            {/* Above the row's link, which covers the whole row: the mark's tooltip stays reachable. */}
            {!c.archivedAt && <UnseenBadge className="relative z-10" badge={badgeFor(seenIndex, [c])} />}
            {/* What guests of a share link asked and the owner has not approved yet (docs/canvas/SPEC.md 15.12). */}
            {!c.archivedAt && c.pendingRequests > 0 && (
              <Chip tone="waiting" size="xs" className="relative z-10" title={`${pluralize(c.pendingRequests, "request")} from a share link ${c.pendingRequests === 1 ? "waits" : "wait"} for your approval`}>
                {c.pendingRequests} to approve
              </Chip>
            )}
            {c.archivedAt && <ArchivedChip />}
          </div>
          <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-xs text-fg-muted @max-5xl:mt-1.5 @5xl:shrink-0 @5xl:flex-nowrap @5xl:gap-4">
            <span className="shrink-0 tabular-nums @5xl:w-40">
              {pluralize(c.frameCount, "frame")}, {pluralize(c.elementCount, "element")}
            </span>
            <span className={cn("shrink-0 tabular-nums @5xl:w-36", c.imageCount === 0 && "text-fg-subtle")}>
              {c.imageCount === 0 ? "No images" : imagesText(c.imageCount, c.imageBytes)}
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
            <DropdownMenu label={`Actions for ${c.ref}`} trigger={<MoreHorizontal className="size-4" aria-hidden />} items={rowItems(c)} />
          </div>
        </li>
      ))}
    </ul>
  );

  return (
    <div>
      <PageHeader
        title="Canvases"
        actions={
          <Button variant="primary" icon={<Plus className="size-3.5" />} onClick={() => setCreating({})} disabled={!canCreate}>
            New canvas
          </Button>
        }
      />
      {storage && <StorageBar view={storage} />}
      <ListToolbar placeholder="Filter canvases">
        <Link
          href={withParams(sp, { sort: sizeSorted ? null : "size" }, pathname)}
          scroll={false}
          aria-pressed={sizeSorted}
          className={toggleLinkClass(sizeSorted)}
        >
          <ArrowDownWideNarrow className="size-3.5" aria-hidden />
          {sizeSorted ? "Sorted by size" : "Sort by size"}
        </Link>
        {folderLabel !== null && (
          <Link
            href={withParams(sp, { folder: null }, pathname)}
            scroll={false}
            aria-label={`Folder: ${folderLabel}. Show every folder`}
            className={buttonClass("ghost", "sm", "max-w-64 gap-1.5")}
          >
            <X className="size-3.5 shrink-0" aria-hidden />
            <span className="truncate">Folder: {folderLabel}</span>
          </Link>
        )}
      </ListToolbar>

      {canvases.length === 0 ? (
        <EmptyState
          icon={<Presentation />}
          title={
            archived ? "No archived canvases" : filtered ? "No canvases match" : folderLabel !== null ? "No canvases in this folder" : "No canvases yet"
          }
          description={
            archived
              ? "Archived canvases appear here. Turn off “Showing archived” to see active ones."
              : filtered
                ? "Try fewer words, or clear the filter."
                : folderLabel !== null
                  ? "The folder was renamed, or its canvases were moved. Show every folder to find them."
                  : canCreate
                    ? "A canvas holds before and after screenshots, flowcharts and notes for a project. Create one, or ask a chat to post to it."
                    : "Create a Space first, then add canvases to it."
          }
          action={
            !archived && !filtered && folderLabel === null && canCreate ? (
              <Button variant="primary" size="sm" icon={<Plus className="size-3.5" />} onClick={() => setCreating({})}>
                New canvas
              </Button>
            ) : undefined
          }
        />
      ) : (
        <div className="flex flex-col gap-6">
          {groups.map((g) => (
            <section key={g.space.id} aria-label={selectedSpace ? undefined : g.space.name} className="flex flex-col gap-3">
              {!selectedSpace && (
                <h2 className="flex items-center gap-2 px-1 text-[13px] font-semibold">
                  <SpaceDot color={g.space.color} />
                  <span className="min-w-0 truncate">{g.space.name}</span>
                  <span className="text-xs font-normal tabular-nums text-fg-subtle">{g.total}</span>
                  <SizeSum canvases={g.folders.flatMap((f) => f.canvases)} />
                  {!archived && <UnseenBadge variant="pill" badge={badgeFor(seenIndex, g.folders.flatMap((f) => f.canvases))} />}
                </h2>
              )}
              {hasFolders(g) || folder !== null
                ? g.folders.map((f) => (
                    <FolderSection
                      key={f.key}
                      folder={f}
                      unseen={archived ? null : badgeFor(seenIndex, f.canvases)}
                      heading={selectedSpace ? "h2" : "h3"}
                      collapsed={!allOpen && collapsed.keys.has(f.key)}
                      onToggle={allOpen ? undefined : () => collapsed.toggle(f.key)}
                      items={
                        f.name && !archived
                          ? [
                              { label: "New canvas in this folder", icon: <Plus />, onSelect: () => setCreating({ spaceId: g.space.id, folder: f.name }) },
                              { label: "Rename folder", icon: <Pencil />, onSelect: () => setRenamingFolder(target(g.space, f)) },
                              { label: "Remove folder", icon: <FolderMinus />, onSelect: () => setRemovingFolder(target(g.space, f)) },
                            ]
                          : undefined
                      }
                    >
                      {(id) => list(f.canvases, id)}
                    </FolderSection>
                  ))
                : list(g.folders.flatMap((f) => f.canvases))}
            </section>
          ))}
        </div>
      )}

      {creating && (
        <CanvasDialog
          spaces={spaces}
          folders={folders}
          selectedSpace={creating.spaceId ?? selectedSpace}
          linkSpace={selectedSpace}
          folder={creating.folder}
          onClose={() => setCreating(null)}
        />
      )}
      {renaming && (
        <CanvasDialog key={renaming.ref} canvas={renaming} spaces={spaces} folders={folders} selectedSpace={selectedSpace} linkSpace={selectedSpace} onClose={() => setRenaming(null)} />
      )}
      {moving && <MoveDialog key={moving.ref} canvas={moving} folders={folderNames(folders, moving.space.id)} onClose={() => setMoving(null)} />}
      {renamingFolder && (
        <RenameFolderDialog
          key={`${renamingFolder.space.id}/${renamingFolder.name}`}
          target={renamingFolder}
          onRenamed={(to) => followFolder(renamingFolder.name, to)}
          onClose={() => setRenamingFolder(null)}
        />
      )}
      {removingFolder && (
        <ConfirmDialog
          open
          onClose={() => setRemovingFolder(null)}
          onConfirm={() => removeFolder(removingFolder)}
          title={`Remove folder “${removingFolder.name}”?`}
          message={`${removingFolder.count === 1 ? "Its canvas is" : `Its ${removingFolder.count} canvases are`} kept and listed under ${NO_FOLDER_LABEL}. Archived canvases of the folder leave it too.`}
          confirmLabel="Remove folder"
          pending={pending}
        />
      )}
    </div>
  );
}

/** One folder of a Space: a heading that opens and closes its list, and the folder's menu. */
function FolderSection({
  folder,
  unseen,
  heading: Heading,
  collapsed,
  onToggle,
  items,
  children,
}: {
  folder: FolderGroup<CanvasSummary>;
  /** The mark for what this browser has not seen in the folder's canvases. */
  unseen: React.ComponentProps<typeof UnseenBadge>["badge"];
  heading: "h2" | "h3";
  collapsed: boolean;
  /** Left out while a filter keeps every folder open. */
  onToggle?: () => void;
  items?: React.ComponentProps<typeof DropdownMenu>["items"];
  children: (id: string) => React.ReactNode;
}) {
  const id = useId();
  const name = folder.name || NO_FOLDER_LABEL;
  const label = (
    <>
      <Folder className="size-3.5 shrink-0 text-fg-subtle" aria-hidden />
      <span className={cn("min-w-0 truncate", !folder.name && "text-fg-muted")}>{name}</span>
      <span className="text-xs font-normal tabular-nums text-fg-subtle">{folder.canvases.length}</span>
      <SizeSum canvases={folder.canvases} />
      <UnseenBadge variant="pill" badge={unseen} />
    </>
  );
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex h-7 items-center gap-1">
        <Heading className="flex min-w-0 text-[13px] font-medium">
          {onToggle ? (
            <button
              type="button"
              aria-expanded={!collapsed}
              aria-controls={collapsed ? undefined : id}
              onClick={onToggle}
              className="flex h-7 min-w-0 items-center gap-1.5 rounded-md px-1 hover:bg-surface-2"
            >
              <ChevronRight className={cn("size-3.5 shrink-0 text-fg-subtle transition-transform", !collapsed && "rotate-90")} aria-hidden />
              {label}
            </button>
          ) : (
            <span className="flex h-7 min-w-0 items-center gap-1.5 px-1">{label}</span>
          )}
        </Heading>
        {items && <DropdownMenu label={`Actions for folder ${folder.name}`} trigger={<MoreHorizontal className="size-4" aria-hidden />} align="start" items={items} />}
      </div>
      {!collapsed && children(id)}
    </div>
  );
}

/** New canvas, or Rename when `canvas` is given: the title and the description, and for a new one its folder. */
function CanvasDialog({
  canvas,
  spaces,
  folders,
  selectedSpace,
  linkSpace,
  folder: startFolder = "",
  onClose,
}: {
  canvas?: CanvasSummary;
  spaces: SpaceRef[];
  folders: CanvasFolder[];
  /** The Space a new canvas starts in. With none, the dialog asks. */
  selectedSpace: string | null;
  /** The focused Space, kept on the link to the new canvas. */
  linkSpace: string | null;
  folder?: string;
  onClose: () => void;
}) {
  const router = useRouter();
  const [title, setTitle] = useState(canvas?.title ?? "");
  const [description, setDescription] = useState(canvas?.description ?? "");
  const [spaceId, setSpaceId] = useState(defaultSpaceId(spaces, selectedSpace));
  const [folder, setFolder] = useState(startFolder);
  const { run, pending, error } = useActionRunner();
  const ready = !!title.trim() && (!!canvas || !!spaceId);

  const save = async () => {
    const t = title.trim();
    if (!ready) return;
    if (canvas) {
      const r = await run(() => renameCanvasAction(canvas.ref, { title: t, description }), { inline: true });
      if (r) onClose();
    } else {
      const r = await run(() => createCanvasAction({ spaceId, title: t, description, folder }), { inline: true });
      if (r) router.push(canvasHref(r.ref, linkSpace));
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
            <SpaceSelect
              id="canvas-space"
              spaces={spaces}
              value={spaceId}
              onChange={(id) => {
                setSpaceId(id);
                // Folders belong to one Space.
                setFolder("");
              }}
            />
          </Field>
        )}
        {!canvas && (
          <Field label="Folder" htmlFor="canvas-folder" hint="Optional. Folders group the canvases of one Space.">
            {/* The key starts the field again when the Space changes: the folders on offer are that Space's. */}
            <FolderField key={spaceId} id="canvas-folder" folders={folderNames(folders, spaceId)} value={folder} onChange={setFolder} />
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

/** Move to folder: a folder the Space has, a new one, or none. */
function MoveDialog({ canvas, folders, onClose }: { canvas: CanvasSummary; folders: string[]; onClose: () => void }) {
  const [folder, setFolder] = useState(canvas.folder);
  const { run, pending, error } = useActionRunner();
  const next = normalizeFolder(folder);
  const changed = next !== canvas.folder;

  const save = async () => {
    if (!changed) return onClose();
    const r = await run(() => moveCanvasAction(canvas.ref, next), { inline: true, success: next ? `${canvas.ref} moved to ${next}` : `${canvas.ref} taken out of its folder` });
    if (r) onClose();
  };

  return (
    <Dialog
      open
      onClose={onClose}
      title={`Move ${canvas.ref} to a folder`}
      size="sm"
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={pending}>
            Cancel
          </Button>
          <Button variant="primary" onClick={save} loading={pending} disabled={!changed}>
            Move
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
        <Field label="Folder" htmlFor="move-folder" hint={`Folders of ${canvas.space.name}. Pick one, or choose New folder and type a name.`}>
          <FolderField id="move-folder" folders={folders} value={folder} onChange={setFolder} />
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

function RenameFolderDialog({ target, onRenamed, onClose }: { target: FolderTarget; onRenamed: (to: string) => void; onClose: () => void }) {
  const [name, setName] = useState(target.name);
  const { run, pending, error } = useActionRunner();
  const next = normalizeFolder(name);
  const ready = !!next && next !== target.name;

  const save = async () => {
    if (!ready) return;
    const r = await run(() => renameFolderAction({ spaceId: target.space.id, from: target.name, to: next }), { inline: true, success: "Folder renamed" });
    if (!r) return;
    onRenamed(r.to);
    onClose();
  };

  return (
    <Dialog
      open
      onClose={onClose}
      title="Rename folder"
      size="sm"
      footer={
        <>
          <Button variant="secondary" onClick={onClose} disabled={pending}>
            Cancel
          </Button>
          <Button variant="primary" onClick={save} loading={pending} disabled={!ready}>
            Save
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
        <Field label="Name" htmlFor="folder-name" hint="Every canvas in the folder keeps its place. A name another folder of this Space has joins the two.">
          <Input id="folder-name" value={name} onChange={(e) => setName(e.target.value)} autoFocus required maxLength={MAX_FOLDER} />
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

"use client";

import { Eye, MoreHorizontal, Pencil, Pin, RotateCcw, Snowflake, Trash2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useId, useState } from "react";
import { useActionRunner } from "@/components/content/use-action";
import { Button } from "@/components/ui/button";
import { ConfirmDialog, Dialog } from "@/components/ui/dialog";
import { DropdownMenu } from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { RelTime, Skeleton } from "@/components/ui/misc";
import { Sheet } from "@/components/ui/sheet";
import { useToast } from "@/components/ui/toast";
import { MAX_NAMED_VERSIONS, MAX_VERSION_LABEL } from "@/lib/canvas/limits";
import type { CanvasVersion, RestoreResult } from "@/lib/canvas/types";
import { formatDateTime, pluralize } from "@/lib/format";
import { href } from "@/lib/nav";
import { usePanels } from "./panel-actions";
import { CreateLinkForm } from "./share-dialog";
import { restoreReport, versionTitle, type VersionsData } from "./version-logic";

export type VersionsPanelProps = {
  open: boolean;
  onClose: () => void;
  /** The canvas ref, `CV-3`. */
  canvasRef: string;
  archived: boolean;
  /**
   * Called after a restore that changed the canvas, with what the server answered, so the page can
   * load the canvas again. `seq` is the seq of that write.
   */
  onRestored: (result: RestoreResult) => void;
};

type Asking = { kind: "restore" | "delete" | "link"; version: CanvasVersion };

/** One version: what it is, when and by whom, and what can be done with it. */
function VersionRow({
  canvasRef,
  version,
  archived,
  renaming,
  onPreview,
  onAsk,
  onRename,
  onRenamed,
}: {
  canvasRef: string;
  version: CanvasVersion;
  archived: boolean;
  renaming: boolean;
  onPreview: () => void;
  onAsk: (kind: Asking["kind"]) => void;
  onRename: (on: boolean) => void;
  onRenamed: (panel: VersionsData) => void;
}) {
  const title = versionTitle(version);
  const when = formatDateTime(version.createdAt);
  // Several versions can share a title, such as "Before your restore": the time tells them apart.
  const name = `${title}, ${when}`;
  return (
    <li className="flex flex-col gap-1.5 py-2.5">
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <p className="text-[13px] leading-5 font-medium break-words">
            {version.pinned && (
              <span title="A share link shows this version" className="mr-1 inline-flex align-[-2px] text-fg-subtle">
                <Pin className="size-3.5" aria-hidden />
                <span className="sr-only">A share link shows this version. </span>
              </span>
            )}
            {title}
          </p>
          <p className="text-xs text-fg-muted">
            {when} · {version.actor} · {pluralize(version.elementCount, "element")}
          </p>
        </div>
        <DropdownMenu
          label={`More for the version ${name}`}
          trigger={<MoreHorizontal className="size-4" aria-hidden />}
          menuClassName="min-w-52"
          items={[
            { label: version.label === null ? "Name this version" : "Rename", icon: <Pencil />, disabled: archived, onSelect: () => onRename(true) },
            { label: "Create frozen link", icon: <Snowflake />, disabled: archived, onSelect: () => onAsk("link") },
            "separator",
            {
              label: "Delete…",
              icon: <Trash2 />,
              danger: true,
              disabled: version.pinned,
              hint: version.pinned ? "A link shows it" : undefined,
              onSelect: () => onAsk("delete"),
            },
          ]}
        />
      </div>
      {renaming ? (
        <RenameForm canvasRef={canvasRef} version={version} onDone={onRenamed} onCancel={() => onRename(false)} />
      ) : (
        <div className="flex gap-1.5">
          <Button size="xs" icon={<Eye className="size-3" aria-hidden />} onClick={onPreview} aria-label={`Preview the version ${name}`}>
            Preview
          </Button>
          <Button
            size="xs"
            icon={<RotateCcw className="size-3" aria-hidden />}
            onClick={() => onAsk("restore")}
            disabled={archived}
            aria-label={`Restore the version ${name}`}
          >
            Restore
          </Button>
        </div>
      )}
    </li>
  );
}

/** The label of one version, changed in place. */
function RenameForm({
  canvasRef,
  version,
  onDone,
  onCancel,
}: {
  canvasRef: string;
  version: CanvasVersion;
  onDone: (panel: VersionsData) => void;
  onCancel: () => void;
}) {
  const panels = usePanels();
  const { run, pending, error } = useActionRunner();
  const [label, setLabel] = useState(version.label ?? "");
  const ready = !!label.trim() && label.trim() !== version.label;

  const save = async () => {
    if (!panels || !ready || pending) return;
    const r = await run(() => panels.actions.renameVersion(canvasRef, version.id, label.trim(), { refresh: false }), { inline: true });
    if (r) onDone(r.panel);
  };

  return (
    <form
      className="flex flex-col gap-2"
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
      onKeyDown={(e) => {
        if (e.key !== "Escape") return;
        // Escape leaves the field, not the whole panel.
        e.preventDefault();
        e.stopPropagation();
        onCancel();
      }}
    >
      <Input value={label} onChange={(e) => setLabel(e.target.value)} maxLength={MAX_VERSION_LABEL} aria-label="Version name" inputSize="sm" autoFocus />
      {error && (
        <p role="alert" className="text-xs text-danger">
          {error}
        </p>
      )}
      <div className="flex gap-1.5">
        <Button type="submit" size="xs" variant="primary" loading={pending} disabled={!ready}>
          Save
        </Button>
        <Button size="xs" onClick={onCancel} disabled={pending}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

/**
 * The Versions panel of the canvas page (docs/canvas/SPEC.md 8.10): name the canvas as it is now,
 * and preview, restore, rename, share or delete an earlier copy. The shell opens it from the
 * Versions button.
 */
export function VersionsPanel({ open, onClose, canvasRef, archived, onRestored }: VersionsPanelProps) {
  const panels = usePanels();
  const router = useRouter();
  const toast = useToast();
  // A refusal shows in the panel: a toast would sit under the open sheet.
  const { run, pending, error, setError } = useActionRunner();
  const inPanel = { inline: true } as const;
  const [data, setData] = useState<VersionsData | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [notice, setNotice] = useState("");
  const [name, setName] = useState("");
  const [renaming, setRenaming] = useState<number | null>(null);
  const [asking, setAsking] = useState<Asking | null>(null);
  const listId = useId();
  const activityId = useId();
  const problem = error ?? loadError;

  useEffect(() => {
    if (!open || !panels) return;
    let cancelled = false;
    panels.actions.loadVersions(canvasRef).then(
      (r) => {
        if (cancelled) return;
        if (!r.ok) return setLoadError(r.error);
        setLoadError(null);
        // A refusal of an Undo from a toast was said there, while the panel was closed.
        setError(null);
        setData(r.data);
      },
      () => !cancelled && setLoadError("The versions could not be loaded."),
    );
    return () => {
      cancelled = true;
    };
  }, [open, panels, canvasRef, setError]);

  const close = () => {
    setRenaming(null);
    setAsking(null);
    setNotice("");
    setError(null);
    onClose();
  };

  /** After a refusal: the list as the server has it, which is what the message is about. */
  const reload = () => {
    if (panels) void panels.actions.loadVersions(canvasRef).then((r) => r.ok && setData(r.data), () => {});
  };

  const save = async () => {
    const label = name.trim();
    if (!panels || !label || pending) return;
    setNotice("");
    const r = await run(() => panels.actions.saveVersion(canvasRef, label, { refresh: false }), inPanel);
    if (!r) return reload();
    setData(r.panel);
    setName("");
    setNotice(`Saved "${r.version.label ?? label}".`);
  };

  const remove = async (version: CanvasVersion) => {
    if (!panels) return;
    setNotice("");
    const r = await run(() => panels.actions.deleteVersion(canvasRef, version.id, { refresh: false }), inPanel);
    setAsking(null);
    if (!r) return reload();
    setData(r.panel);
    setNotice(`Deleted "${versionTitle(version)}".`);
  };

  /** `fromToast` is the Undo of a restore: the panel is closed by then, so a refusal is a toast. */
  const restore = async (id: number, fromToast = false) => {
    if (!panels) return;
    setNotice("");
    const r = await run(() => panels.actions.restoreVersion(canvasRef, id, { refresh: false }), fromToast ? { errorTitle: "Could not restore" } : inPanel);
    setAsking(null);
    if (!r) return;
    setData(r.panel);
    const report = restoreReport(canvasRef, id, r.restore);
    if (!report.changed) {
      // Nothing to look at on the canvas, so the panel stays open and says so itself.
      if (fromToast) toast.toast({ title: report.title, description: report.description });
      else setNotice([`${report.title}.`, report.description].filter(Boolean).join(" "));
      return;
    }
    onRestored(r.restore);
    // The panel closes, so the canvas and the toast with its Undo can be seen and reached.
    if (!fromToast) close();
    const undo = report.undo;
    toast.toast({
      title: report.title,
      description: report.description,
      tone: "success",
      action: undo === null ? undefined : { label: "Undo restore", onAction: () => void restore(undo, true) },
    });
  };

  const preview = (id: number) => router.push(href(`/canvases/${canvasRef}`, { version: id }, new URLSearchParams(window.location.search).get("space")));

  const named = data?.versions.filter((v) => v.label !== null).length ?? 0;

  return (
    <Sheet open={open} onClose={close} title="Versions" subtitle={canvasRef} width="min(420px, 100vw)">
      <div className="flex flex-col gap-5">
        <form
          className="flex flex-col gap-1.5"
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          <div className="flex gap-2">
            <Input
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Name this version"
              aria-label="Name this version"
              maxLength={MAX_VERSION_LABEL}
              disabled={archived}
              className="min-w-0 flex-1"
            />
            <Button type="submit" variant="primary" loading={pending && !asking} disabled={archived || !name.trim()}>
              Save
            </Button>
          </div>
          <p className="text-xs text-fg-subtle">
            {archived
              ? "This canvas is archived. Restore the canvas to save or restore a version."
              : `Saves the canvas as it is now. Named versions stay until you delete them${data ? ` (${named} of ${MAX_NAMED_VERSIONS})` : ""}. Automatic ones are replaced by newer ones.`}
          </p>
          {problem && (
            <p role="alert" className="text-[13px] text-danger">
              {problem}
            </p>
          )}
          <p role="status" className="text-xs text-fg-muted">
            {notice}
          </p>
        </form>

        <section aria-labelledby={listId}>
          <h3 id={listId} className="text-[13px] font-semibold">
            Versions{data ? ` (${data.versions.length})` : ""}
          </h3>
          {!data ? (
            problem ? null : (
              <div className="flex flex-col gap-2 pt-2" aria-busy="true" aria-label="Loading the versions">
                <Skeleton className="h-12" />
                <Skeleton className="h-12" />
                <Skeleton className="h-12" />
              </div>
            )
          ) : data.versions.length === 0 ? (
            <p className="pt-1 text-[13px] text-fg-muted">No versions yet. Save one above, or one is taken by itself before a large change.</p>
          ) : (
            <ul className="divide-y divide-border">
              {data.versions.map((v) => (
                <VersionRow
                  key={v.id}
                  canvasRef={canvasRef}
                  version={v}
                  archived={archived}
                  renaming={renaming === v.id}
                  onPreview={() => preview(v.id)}
                  onAsk={(kind) => setAsking({ kind, version: v })}
                  onRename={(on) => setRenaming(on ? v.id : null)}
                  onRenamed={(panel) => {
                    setData(panel);
                    setRenaming(null);
                  }}
                />
              ))}
            </ul>
          )}
        </section>

        {data && data.activity.length > 0 && (
          <section aria-labelledby={activityId} className="border-t border-border pt-4">
            <h3 id={activityId} className="text-[13px] font-semibold">
              Recent activity
            </h3>
            <ul className="flex flex-col gap-2 pt-2">
              {data.activity.map((a) => (
                <li key={a.id} className="text-xs">
                  <p className="break-words text-fg">{a.summary}</p>
                  <p className="text-fg-subtle">
                    {a.actor} · <RelTime date={a.createdAt} />
                  </p>
                </li>
              ))}
            </ul>
          </section>
        )}
      </div>

      <ConfirmDialog
        open={asking?.kind === "restore"}
        onClose={() => setAsking(null)}
        onConfirm={() => (asking ? restore(asking.version.id) : undefined)}
        title={`Restore ${canvasRef} to this version?`}
        message="The canvas as it is now is saved first, so you can come back."
        confirmLabel="Restore"
        pending={pending}
      />
      <ConfirmDialog
        open={asking?.kind === "delete"}
        onClose={() => setAsking(null)}
        onConfirm={() => (asking ? remove(asking.version) : undefined)}
        title="Delete this version?"
        message={asking ? `"${versionTitle(asking.version)}" from ${formatDateTime(asking.version.createdAt)} will be gone for good.` : undefined}
        confirmLabel="Delete"
        danger
        pending={pending}
      />
      <Dialog
        open={asking?.kind === "link"}
        onClose={() => setAsking(null)}
        title="Create frozen link"
        description={
          asking ? `The link keeps showing "${versionTitle(asking.version)}" from ${formatDateTime(asking.version.createdAt)}, whatever changes later.` : undefined
        }
      >
        {asking?.kind === "link" && panels && (
          <div className="pb-4">
            <CreateLinkForm
              key={asking.version.id}
              canvasRef={canvasRef}
              currentFrame={null}
              versionId={asking.version.id}
              onCreated={(shares) => {
                panels.publishShares(shares);
                // The version is pinned now, and an automatic one got a name.
                void panels.actions.loadVersions(canvasRef).then((r) => r.ok && setData(r.data));
              }}
            />
          </div>
        )}
      </Dialog>
    </Sheet>
  );
}

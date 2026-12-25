"use client";

import { ArrowLeft, RotateCcw } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useSyncExternalStore, type ReactNode } from "react";
import type { restoreVersionAction } from "@/app/(app)/canvases/actions";
import { useActionRunner } from "@/components/content/use-action";
import { Button, buttonClass } from "@/components/ui/button";
import { Chip } from "@/components/ui/chip";
import { ConfirmDialog } from "@/components/ui/dialog";
import { useToast } from "@/components/ui/toast";
import { canvasHref } from "@/lib/nav";
import { CanvasView, useCanvasView } from "./canvas-view";
import { restoreReport } from "./version-logic";
import { ZoomControl } from "./zoom-control";

export type VersionPreviewProps = {
  /** The canvas ref, `CV-3`, and its title as it is now. A restore brings back elements, never the title. */
  canvasRef: string;
  title: string;
  /** The key the canvas page keeps its view under, so the preview opens where the canvas was being read. */
  viewKey: string;
  archived: boolean;
  version: { id: number; name: string; createdAt: string };
  /** The owner page hands the action in, as it does for the shell. */
  restore: typeof restoreVersionAction;
  /** The static view of the version, rendered on the server. */
  children: ReactNode;
};

const noop = () => () => {};
/** `24 Dec 2026, 10:15`: in UTC from the server, in the reader's own time once the page runs. */
function useWhen(iso: string): string {
  const local = useSyncExternalStore(
    noop,
    () => true,
    () => false,
  );
  const text = new Date(iso).toLocaleString("en-GB", {
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    ...(local ? {} : { timeZone: "UTC" }),
  });
  return local ? text : `${text} UTC`;
}

/**
 * One version of a canvas, read-only (docs/canvas/SPEC.md 8.10): `/canvases/CV-3?version=12`. The
 * banner says which copy this is and offers the two ways out, Restore and Back to current. Nothing
 * here polls or edits: the page shows a copy that cannot change.
 */
export function VersionPreview({ canvasRef, title, viewKey, archived, version, restore, children }: VersionPreviewProps) {
  const router = useRouter();
  const toast = useToast();
  const { run, pending, error } = useActionRunner();
  const view = useCanvasView(viewKey, 0, { preview: true });
  const [asking, setAsking] = useState(false);
  const when = useWhen(version.createdAt);
  // Read at click time, as the shell's back link does: the selected Space stays in the URL.
  const current = () => canvasHref(canvasRef, new URLSearchParams(window.location.search).get("space"));
  const toCurrent = (e: React.MouseEvent) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey) return;
    e.preventDefault();
    router.push(current());
  };

  const restoreTo = async (id: number, undoOf = false) => {
    // Without `refresh: false`: no editor is on screen here, and the canvas page must not come back from memory.
    const r = await run(() => restore(canvasRef, id), undoOf ? { errorTitle: "Could not restore" } : { inline: true });
    if (!r) return;
    const report = restoreReport(canvasRef, id, r.restore);
    const undo = report.undo;
    // The restore is this device's own write: the canvas page does not show it as changes since the last visit.
    if (report.changed) view.store.sawOwnWrite(r.restore.seq);
    if (undoOf) router.refresh();
    else router.replace(current());
    toast.toast({
      title: report.title,
      description: report.description,
      tone: report.changed ? "success" : "default",
      action: undo === null ? undefined : { label: "Undo restore", onAction: () => void restoreTo(undo, true) },
    });
  };

  return (
    <div className="relative -m-6 flex h-[calc(100%+3rem)] flex-col bg-bg">
      <header className="flex h-12 shrink-0 items-center gap-1.5 border-b border-border bg-surface px-2 sm:px-3">
        <Link
          href={canvasHref(canvasRef)}
          onClick={toCurrent}
          aria-label="Back to the current canvas"
          title="Back to the current canvas"
          className={buttonClass("ghost", "md", "pointer-coarse:size-10", true)}
        >
          <ArrowLeft className="size-4" aria-hidden />
        </Link>
        <h1 className="min-w-0 truncate px-1 text-[14px] leading-6 font-semibold" title={title}>
          {title}
        </h1>
        <span className="shrink-0 font-mono text-xs text-fg-subtle max-sm:hidden">{canvasRef}</span>
        <Chip tone="waiting" size="xs">
          Version preview
        </Chip>
        <div className="min-w-2 flex-1" />
        <ZoomControl zoom={view.snapshot.zoom} api={view.api} />
      </header>

      <div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-2 border-b border-border bg-waiting-soft px-4 py-2 text-[13px] text-waiting-fg">
        <p className="min-w-0 flex-1 basis-64 [overflow-wrap:anywhere]">
          Version from <span suppressHydrationWarning>{when}</span>: {version.name}. Read-only.
        </p>
        <div className="flex shrink-0 items-center gap-2">
          <Button size="sm" variant="secondary" icon={<RotateCcw className="size-3.5" aria-hidden />} onClick={() => setAsking(true)} disabled={archived}>
            Restore
          </Button>
          <Link
            href={canvasHref(canvasRef)}
            onClick={toCurrent}
            className={buttonClass("secondary", "sm")}
          >
            Back to current
          </Link>
        </div>
        {archived && <p className="basis-full text-xs">This canvas is archived. Restore the canvas itself before you restore a version.</p>}
        {error && (
          <p role="alert" className="basis-full text-danger">
            {error}
          </p>
        )}
      </div>

      <div className="relative flex min-h-0 min-w-0 flex-1 flex-col">
        <CanvasView view={view}>{children}</CanvasView>
      </div>

      <ConfirmDialog
        open={asking}
        onClose={() => setAsking(false)}
        onConfirm={async () => {
          await restoreTo(version.id);
          setAsking(false);
        }}
        title={`Restore ${canvasRef} to this version?`}
        message="The canvas as it is now is saved first, so you can come back."
        confirmLabel="Restore"
        pending={pending}
      />
    </div>
  );
}

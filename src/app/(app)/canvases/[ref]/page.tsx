import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { CanvasShell } from "@/components/canvas/canvas-shell";
import { CanvasStatic } from "@/components/canvas/canvas-static";
import { PanelActionsProvider } from "@/components/canvas/panel-actions";
import { linkCounts } from "@/components/canvas/share-logic";
import { versionParam, versionTitle } from "@/components/canvas/version-logic";
import { VersionPreview } from "@/components/canvas/version-preview";
import { param } from "@/lib/nav";
import { requireOwner } from "@/server/auth";
import { isAppError } from "@/server/errors";
import { getCanvas, getCanvasVersion, listShares } from "@/server/service";
import {
  archiveCanvasAction,
  createShareAction,
  deleteVersionAction,
  loadSharesAction,
  loadVersionsAction,
  renameCanvasAction,
  renameVersionAction,
  restoreCanvasAction,
  restoreVersionAction,
  revokeShareAction,
  saveVersionAction,
  updateShareAction,
} from "../actions";

export async function generateMetadata({ params }: PageProps<"/canvases/[ref]">): Promise<Metadata> {
  const { ref } = await params;
  return { title: decodeURIComponent(ref).toUpperCase() };
}

/** A ref or a version that names nothing is the app's not-found page. */
const orNotFound = (e: unknown): never => {
  if (isAppError(e) && (e.code === "not_found" || e.code === "invalid")) notFound();
  throw e;
};

export default async function CanvasPage({ params, searchParams }: PageProps<"/canvases/[ref]">) {
  const { ref } = await params;
  const preview = param(await searchParams, "version");
  const access = await requireOwner();
  if (preview !== undefined) return <VersionPage canvasRef={decodeURIComponent(ref)} versionId={versionParam(preview)} />;

  // The canvas row is read before its elements (5.10), so `seq` is never ahead of what is drawn.
  const canvas = await getCanvas(access, decodeURIComponent(ref), { include: "elements" }).catch(orNotFound);
  const shares = await listShares(access, canvas.ref);
  const head = { ref: canvas.ref, title: canvas.title, description: canvas.description, seq: canvas.seq, archived: canvas.archivedAt !== null };
  const assetBase = `/api/v1/canvases/${canvas.ref}/assets`;
  return (
    <PanelActionsProvider
      actions={{
        loadVersions: loadVersionsAction,
        saveVersion: saveVersionAction,
        renameVersion: renameVersionAction,
        deleteVersion: deleteVersionAction,
        restoreVersion: restoreVersionAction,
        loadShares: loadSharesAction,
        createShare: createShareAction,
        updateShare: updateShareAction,
        revokeShare: revokeShareAction,
      }}
    >
      <CanvasShell
        key={canvas.ref}
        canvas={head}
        mode="owner"
        transport={{ kind: "owner", ref: canvas.ref }}
        viewKey={String(canvas.id)}
        assetBase={assetBase}
        space={canvas.space}
        actions={{ rename: renameCanvasAction, archive: archiveCanvasAction, restore: restoreCanvasAction }}
        links={linkCounts(shares)}
      >
        <CanvasStatic canvas={head} elements={canvas.elements ?? []} assetBase={assetBase} mode="owner" taskLinks />
      </CanvasShell>
    </PanelActionsProvider>
  );
}

/**
 * `/canvases/CV-3?version=12` (8.10): the static view of one version, read-only. The title is the
 * canvas's own, and its description is left out: a restore brings back elements, not those two.
 */
async function VersionPage({ canvasRef, versionId }: { canvasRef: string; versionId: number | null }) {
  const access = await requireOwner();
  if (versionId === null) notFound();
  const canvas = await getCanvas(access, canvasRef).catch(orNotFound);
  const version = await getCanvasVersion(access, canvas.ref, versionId).catch(orNotFound);
  // `seq` 0 keeps the preview out of what this device remembers as seen on the canvas itself.
  const head = { ref: canvas.ref, title: canvas.title, description: "", seq: 0, archived: canvas.archivedAt !== null };
  const assetBase = `/api/v1/canvases/${canvas.ref}/assets`;
  return (
    <VersionPreview
      key={`${canvas.ref}:${version.id}`}
      canvasRef={canvas.ref}
      title={canvas.title}
      viewKey={String(canvas.id)}
      archived={head.archived}
      version={{ id: version.id, name: versionTitle(version), createdAt: version.createdAt.toISOString() }}
      restore={restoreVersionAction}
    >
      <CanvasStatic canvas={head} elements={version.elements} assetBase={assetBase} mode="view" taskLinks />
    </VersionPreview>
  );
}

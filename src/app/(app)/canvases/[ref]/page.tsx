import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { CanvasShell } from "@/components/canvas/canvas-shell";
import { CanvasStatic } from "@/components/canvas/canvas-static";
import { OtherSpace } from "@/components/shell/other-space";
import { SidebarCanvasFolders } from "@/components/shell/sidebar-folders";
import { PanelActionsProvider } from "@/components/canvas/panel-actions";
import { linkCounts } from "@/components/canvas/share-logic";
import { versionParam, versionTitle } from "@/components/canvas/version-logic";
import { VersionPreview } from "@/components/canvas/version-preview";
import { withFolderMarks } from "@/lib/canvas/folders";
import { param } from "@/lib/nav";
import type { CanvasSummary } from "@/lib/types";
import { isInAnotherSpace, requireFocus, type Focus } from "@/server/focus";
import { isAppError } from "@/server/errors";
import { getCanvas, getCanvasVersion, listCanvases, listCanvasFolders, listShares } from "@/server/service";
import {
  archiveCanvasAction,
  createCanvasAction,
  createShareAction,
  deleteVersionAction,
  loadSharesAction,
  loadVersionsAction,
  purgeShareRequestsAction,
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

/** Not found, or the neutral page when the canvas is in a Space the focus leaves out. */
const missing = (e: unknown): null => {
  if (isAppError(e) && (e.code === "not_found" || e.code === "invalid")) return null;
  throw e;
};

async function otherSpaceOrNotFound(focus: Focus, canvasRef: string) {
  if (await isInAnotherSpace(focus, "canvas", canvasRef)) return <OtherSpace kind="canvas" itemRef={canvasRef} locked={focus.locked} />;
  notFound();
}

/**
 * The focused Space's folders for the sidebar, which lists them on every Canvases page. Nothing under
 * All Spaces. `canvases` are the focused Space's canvases when the page has read them anyway: each
 * folder row then shows a dot for unseen changes (8.18).
 */
async function FoldersForSidebar({ focus, canvases = [] }: { focus: Focus; canvases?: CanvasSummary[] }) {
  if (!focus.id) return null;
  const folders = await listCanvasFolders(focus.access, { spaces: focus.spaces });
  const mine = canvases.filter((c) => c.space.id === focus.id);
  return <SidebarCanvasFolders spaceId={focus.id} folders={withFolderMarks(folders.map((f) => ({ name: f.name, canvases: f.canvases })), mine)} />;
}

export default async function CanvasPage({ params, searchParams }: PageProps<"/canvases/[ref]">) {
  const [{ ref: raw }, sp] = await Promise.all([params, searchParams]);
  const ref = decodeURIComponent(raw);
  const preview = param(sp, "version");
  const focus = await requireFocus(sp);
  const { access } = focus;
  if (preview !== undefined) return <VersionPage focus={focus} canvasRef={ref} versionId={versionParam(preview)} />;

  // The canvas row is read before its elements (5.10), so `seq` is never ahead of what is drawn.
  const canvas = await getCanvas(access, ref, { include: "elements" }).catch(missing);
  if (!canvas) return otherSpaceOrNotFound(focus, ref);
  // The switcher beside the title: the canvases of this canvas's own Space and of no other, whatever the focus is.
  const [shares, siblings] = await Promise.all([listShares(access, canvas.ref), listCanvases(access, { spaces: [canvas.space.id] }, { images: false })]);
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
        purgeShareRequests: purgeShareRequestsAction,
      }}
    >
      <FoldersForSidebar focus={focus} canvases={siblings} />
      <CanvasShell
        key={canvas.ref}
        canvas={head}
        mode="owner"
        transport={{ kind: "owner", ref: canvas.ref }}
        viewKey={String(canvas.id)}
        assetBase={assetBase}
        space={canvas.space}
        actions={{ rename: renameCanvasAction, archive: archiveCanvasAction, restore: restoreCanvasAction, create: createCanvasAction }}
        switcher={{ folder: canvas.folder, canvases: siblings.map((c) => ({ ref: c.ref, title: c.title, folder: c.folder, id: c.id, elementSeq: c.elementSeq })) }}
        links={linkCounts(shares)}
        images={{ bytes: canvas.imageBytes, count: canvas.imageCount }}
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
async function VersionPage({ focus, canvasRef, versionId }: { focus: Focus; canvasRef: string; versionId: number | null }) {
  const { access } = focus;
  if (versionId === null) notFound();
  const canvas = await getCanvas(access, canvasRef).catch(missing);
  if (!canvas) return otherSpaceOrNotFound(focus, canvasRef);
  const version = await getCanvasVersion(access, canvas.ref, versionId).catch(orNotFound);
  // `seq` 0 keeps the preview out of what this device remembers as seen on the canvas itself.
  const head = { ref: canvas.ref, title: canvas.title, description: "", seq: 0, archived: canvas.archivedAt !== null };
  const assetBase = `/api/v1/canvases/${canvas.ref}/assets`;
  return (
    <>
      <FoldersForSidebar focus={focus} />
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
    </>
  );
}

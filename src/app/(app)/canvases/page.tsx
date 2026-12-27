import type { Metadata } from "next";
import { CanvasesView } from "@/components/canvas/canvases-view";
import { SidebarCanvasFolders } from "@/components/shell/sidebar-folders";
import { storageView } from "@/lib/canvas/storage";
import { folderKey, folderProblem, NO_FOLDER, normalizeFolder, withFolderMarks } from "@/lib/canvas/folders";
import { param } from "@/lib/nav";
import { requireFocus } from "@/server/focus";
import { getImageStorage, listCanvases, listCanvasFolders } from "@/server/service";
import { isStorable } from "@/server/validation-canvas";

export const metadata: Metadata = { title: "Canvases" };

export default async function CanvasesPage({ searchParams }: PageProps<"/canvases">) {
  const sp = await searchParams;
  const focus = await requireFocus(sp);
  const { access, id: space } = focus;
  const archived = param(sp, "archived") === "1";
  const q = param(sp, "q");
  // `?folder=` can be typed by hand. A blank one is no filter, and a name no folder can have (too
  // long, a character that cannot be stored) lists nothing, as a folder nobody uses does.
  const folder = normalizeFolder(param(sp, "folder")) || undefined;
  const impossible = folder !== undefined && folderKey(folder) !== NO_FOLDER && (!isStorable(folder) || folderProblem(folder) !== null);
  const [canvases, folders, storage] = await Promise.all([
    impossible ? [] : listCanvases(access, { spaces: focus.spaces, q, folder, archivedOnly: archived }),
    listCanvasFolders(access, { spaces: focus.spaces }),
    // `access` is the focused Space's, so the breakdown names no other Space. The totals of every Space are
    // dropped below while the other Spaces are hidden.
    getImageStorage(access),
  ]);
  // The sidebar's folder rows show a dot for unseen changes (8.18), whatever this page is filtered to. One read of
  // the focused Space's canvases covers them all: unfiltered, the list above already is that read.
  const forMarks = !space ? [] : !archived && !q && folder === undefined ? canvases : await listCanvases(access, { spaces: focus.spaces }, { images: false });
  const sidebarFolders = withFolderMarks(folders.map((f) => ({ name: f.name, canvases: f.canvases })), forMarks);
  return (
    <>
      {space && <SidebarCanvasFolders spaceId={space} folders={sidebarFolders} />}
      <CanvasesView
        canvases={canvases}
        folders={folders}
        folder={folder ?? null}
        spaces={focus.visible}
        selectedSpace={space ?? null}
        archived={archived}
        filtered={!!q}
        storage={storageView(storage, { spaceId: space, locked: focus.locked })}
      />
    </>
  );
}

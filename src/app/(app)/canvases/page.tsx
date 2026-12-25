import type { Metadata } from "next";
import { CanvasesView } from "@/components/canvas/canvases-view";
import { param, selectedSpace } from "@/lib/nav";
import { requireOwner } from "@/server/auth";
import { getImageStorage, listCanvases, listSpaceRefs } from "@/server/service";

export const metadata: Metadata = { title: "Canvases" };

export default async function CanvasesPage({ searchParams }: PageProps<"/canvases">) {
  const sp = await searchParams;
  const access = await requireOwner();
  const space = selectedSpace(sp);
  const archived = param(sp, "archived") === "1";
  const q = param(sp, "q");
  const [canvases, spaces, storage] = await Promise.all([
    listCanvases(access, { spaces: space ? [space] : undefined, q, archivedOnly: archived }),
    listSpaceRefs(access),
    getImageStorage(access),
  ]);
  return (
    <CanvasesView
      canvases={canvases}
      spaces={spaces.filter((s) => !s.archived)}
      selectedSpace={space ?? null}
      archived={archived}
      filtered={!!q}
      storage={storage}
    />
  );
}

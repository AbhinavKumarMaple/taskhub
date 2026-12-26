import type { Metadata } from "next";
import { DocumentsView } from "@/components/content/documents-view";
import { param } from "@/lib/nav";
import { requireFocus } from "@/server/focus";
import { listDocuments } from "@/server/service";

export const metadata: Metadata = { title: "Documents" };

export default async function DocumentsPage({ searchParams }: PageProps<"/documents">) {
  const sp = await searchParams;
  const focus = await requireFocus(sp);
  const { access, id: space } = focus;
  const archived = param(sp, "archived") === "1";
  const q = param(sp, "q");
  const documents = await listDocuments(access, { spaces: focus.spaces, q, archivedOnly: archived });
  return (
    <DocumentsView
      documents={documents}
      spaces={focus.visible}
      selectedSpace={space ?? null}
      archived={archived}
      filtered={!!q}
    />
  );
}

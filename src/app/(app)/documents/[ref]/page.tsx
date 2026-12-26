import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { DocumentDetail } from "@/components/content/document-detail";
import { OtherSpace } from "@/components/shell/other-space";
import { isInAnotherSpace, requireFocus } from "@/server/focus";
import { isAppError } from "@/server/errors";
import { getDocument } from "@/server/service";

export async function generateMetadata({ params }: PageProps<"/documents/[ref]">): Promise<Metadata> {
  const { ref } = await params;
  return { title: decodeURIComponent(ref).toUpperCase() };
}

export default async function DocumentDetailPage({ params, searchParams }: PageProps<"/documents/[ref]">) {
  const [{ ref }, sp] = await Promise.all([params, searchParams]);
  const focus = await requireFocus(sp);
  const name = decodeURIComponent(ref);
  const doc = await getDocument(focus.access, name).catch((e: unknown) => {
    if (isAppError(e) && (e.code === "not_found" || e.code === "invalid")) return null;
    throw e;
  });
  if (!doc) {
    if (await isInAnotherSpace(focus, "document", name)) return <OtherSpace kind="document" itemRef={name} locked={focus.locked} />;
    notFound();
  }
  return <DocumentDetail key={doc.ref} doc={doc} selectedSpace={focus.id ?? null} />;
}

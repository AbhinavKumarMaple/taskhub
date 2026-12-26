import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { DecisionDetail } from "@/components/content/decision-detail";
import { OtherSpace } from "@/components/shell/other-space";
import { isInAnotherSpace, requireFocus } from "@/server/focus";
import { isAppError } from "@/server/errors";
import { getDecision } from "@/server/service";

export async function generateMetadata({ params }: PageProps<"/decisions/[ref]">): Promise<Metadata> {
  const { ref } = await params;
  return { title: decodeURIComponent(ref).toUpperCase() };
}

export default async function DecisionDetailPage({ params, searchParams }: PageProps<"/decisions/[ref]">) {
  const [{ ref }, sp] = await Promise.all([params, searchParams]);
  const focus = await requireFocus(sp);
  const name = decodeURIComponent(ref);
  const decision = await getDecision(focus.access, name).catch((e: unknown) => {
    if (isAppError(e) && (e.code === "not_found" || e.code === "invalid")) return null;
    throw e;
  });
  if (!decision) {
    if (await isInAnotherSpace(focus, "decision", name)) return <OtherSpace kind="decision" itemRef={name} locked={focus.locked} />;
    notFound();
  }
  return <DecisionDetail key={decision.ref} decision={decision} selectedSpace={focus.id ?? null} />;
}

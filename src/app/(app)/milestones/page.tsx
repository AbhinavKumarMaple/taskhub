import type { Metadata } from "next";
import { MilestonesView } from "@/components/content/milestones-view";
import { param } from "@/lib/nav";
import { requireFocus } from "@/server/focus";
import { listMilestones } from "@/server/service";

export const metadata: Metadata = { title: "Milestones" };

export default async function MilestonesPage({ searchParams }: PageProps<"/milestones">) {
  const sp = await searchParams;
  const focus = await requireFocus(sp);
  const { access, id: space } = focus;
  const archived = param(sp, "archived") === "1";
  const q = param(sp, "q");
  const milestones = await listMilestones(access, { spaces: focus.spaces, q, archivedOnly: archived });
  return (
    <MilestonesView
      milestones={milestones}
      spaces={focus.visible}
      selectedSpace={space ?? null}
      archived={archived}
      filtered={!!q}
    />
  );
}

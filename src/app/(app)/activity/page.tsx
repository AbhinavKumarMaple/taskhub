import type { Metadata } from "next";
import { ActivityTimeline } from "@/components/lists/activity-timeline";
import { PageHeader } from "@/components/ui/misc";
import { param } from "@/lib/nav";
import { requireFocus } from "@/server/focus";
import * as svc from "@/server/service";

export const metadata: Metadata = { title: "Activity" };

export default async function ActivityPage({ searchParams }: PageProps<"/activity">) {
  const sp = await searchParams;
  const focus = await requireFocus(sp);
  const { access, id: spaceId } = focus;
  const actor = param(sp, "actor");

  const [page, spaceRefs, actors] = await Promise.all([
    svc.listActivity(access, { spaceId, actor, limit: 50 }),
    // Archived Spaces too: their rows are in the timeline and need a name. Only the focused Space while one is focused.
    svc.listSpaceRefs(access),
    svc.listActors(access),
  ]);
  const spaces = spaceRefs.map(({ id, name, color }) => ({ id, name, color }));

  return (
    <div className="flex flex-col">
      <PageHeader title="Activity" description="Every change, newest first, from you and from connected chats." />
      <ActivityTimeline
        initial={page.items}
        nextBefore={page.nextBefore}
        spaces={spaces}
        choices={focus.visible}
        actors={actor && !actors.includes(actor) ? [...actors, actor] : actors}
        spaceId={spaceId}
        actor={actor}
      />
    </div>
  );
}

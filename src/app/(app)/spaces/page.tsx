import type { Metadata } from "next";
import { SpacesView } from "@/components/content/spaces-view";
import { OWNER_ACCESS } from "@/server/auth";
import { requireFocus } from "@/server/focus";
import { getSettings, listSpaces } from "@/server/service";

export const metadata: Metadata = { title: "Spaces" };

export default async function SpacesPage({ searchParams }: PageProps<"/spaces">) {
  const focus = await requireFocus(await searchParams);
  // Managing Spaces lists every Space, focused or not. With "Hide other Spaces" on, only the locked one.
  const access = focus.locked ? focus.access : OWNER_ACCESS;
  const [spaces, settings] = await Promise.all([listSpaces(access, { includeArchived: !focus.locked }), getSettings(access)]);
  return <SpacesView spaces={spaces} statuses={settings.statuses} locked={focus.locked} />;
}

import { Suspense } from "react";
import { OWNER_ACCESS } from "@/server/auth";
import { requireFocus } from "@/server/focus";
import { getNavCounts, getSettings } from "@/server/service";
import { AppShell } from "@/components/shell/app-shell";
import { PageSkeleton, SidebarSkeleton } from "@/components/shell/skeletons";
import { Sidebar } from "@/components/shell/sidebar";
import type { NavCounts } from "@/lib/types";

/**
 * Reads the session, the Space focus and the counts; streams in behind its own Suspense boundary.
 *
 * A layout has no search params and is not rendered again when only they change, so it sends the
 * switcher every Space it may offer and the sidebar picks the focused one in the browser. With
 * "Hide other Spaces" on, that is the locked Space alone: no other name, colour or count is sent.
 * Canvas folders are not sent from here at all: the Canvases pages hand the focused Space's folders
 * to the sidebar (src/components/shell/sidebar-folders.tsx).
 */
async function SidebarLoader() {
  const focus = await requireFocus();
  const spaces = focus.switchable;
  // Counts per Space come from full owner access: unlocked, the switcher may show any of them.
  const access = focus.locked ? focus.access : OWNER_ACCESS;
  const [settings, ...entries] = await Promise.all([
    getSettings(access),
    ...(focus.locked ? [] : [getNavCounts(access).then((c) => ["all", c] as const)]),
    ...spaces.map((s) => getNavCounts(access, { spaces: [s.id] }).then((c) => [s.id, c] as const)),
  ]);
  return (
    <Sidebar
      spaces={spaces}
      counts={Object.fromEntries(entries) as Record<string, NavCounts>}
      stopped={settings.stoppedStatuses}
      locked={focus.locked}
      remembered={focus.id ?? null}
    />
  );
}

export default function AppLayout({ children }: { children: React.ReactNode }) {
  return (
    <AppShell
      sidebar={
        <Suspense fallback={<SidebarSkeleton />}>
          <SidebarLoader />
        </Suspense>
      }
    >
      <Suspense fallback={<PageSkeleton />}>{children}</Suspense>
    </AppShell>
  );
}

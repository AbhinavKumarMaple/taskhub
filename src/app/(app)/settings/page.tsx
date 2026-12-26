import type { Metadata } from "next";
import { SettingsView } from "@/components/content/settings-view";
import { SettingsHidden } from "@/components/shell/settings-hidden";
import { requireFocus } from "@/server/focus";
import { getAllSettings } from "@/server/service";

export const metadata: Metadata = { title: "Settings" };

export default async function SettingsPage({ searchParams }: PageProps<"/settings">) {
  const { access, locked } = await requireFocus(await searchParams);
  // The lists are shared by every Space and can hold words from the hidden ones.
  if (locked) return <SettingsHidden />;
  const settings = await getAllSettings(access);
  return <SettingsView key={settings.updatedAt.toISOString()} settings={settings} />;
}

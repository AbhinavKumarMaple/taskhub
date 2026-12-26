"use client";

import { EyeOff } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/misc";
import { setSpaceLockAction } from "@/server/actions/focus-actions";

/**
 * Shown in place of Settings while "Hide other Spaces" is on. The lists there (labels, statuses,
 * environments) are shared by every Space, so they can hold words from the hidden ones.
 */
export function SettingsHidden() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const show = async () => {
    setBusy(true);
    setError(null);
    const r = await setSpaceLockAction(false);
    if (!r.ok) setError(r.error);
    setBusy(false);
  };

  return (
    <EmptyState
      className="mx-auto mt-16 max-w-md"
      icon={<EyeOff />}
      title="Settings cover every Space"
      description={error ?? "Other Spaces are hidden, and these lists are shared with them. Show all Spaces to see and change settings."}
      action={
        <Button variant="secondary" onClick={() => void show()} loading={busy}>
          Show all Spaces
        </Button>
      }
    />
  );
}

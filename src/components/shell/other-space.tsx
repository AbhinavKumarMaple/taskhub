"use client";

import { EyeOff } from "lucide-react";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/misc";
import { setSpaceLockAction, switchToItemSpaceAction } from "@/server/actions/focus-actions";
import type { ItemKind } from "@/lib/focus";

/**
 * Shown in place of an item that belongs to a Space the focus leaves out. It says nothing about the
 * item: no title, no Space name. The ref it passes on is the one already in the address bar.
 */
export function OtherSpace({ kind, itemRef, locked }: { kind: ItemKind; itemRef: string; locked: boolean }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const act = async () => {
    setBusy(true);
    setError(null);
    const r = await (locked ? setSpaceLockAction(false) : switchToItemSpaceAction(kind, itemRef));
    // A switch that works ends in a redirect, and showing all Spaces re-renders this page.
    if (r && !r.ok) setError(r.error);
    setBusy(false);
  };

  return (
    <EmptyState
      className="mx-auto mt-16 max-w-md"
      icon={<EyeOff />}
      title="This item is in another Space"
      description={
        error ??
        (locked
          ? "Other Spaces are hidden. Show all Spaces to open it."
          : "You are looking at one Space. Switch to the item's Space to open it.")
      }
      action={
        <Button variant="secondary" onClick={() => void act()} loading={busy}>
          {locked ? "Show all Spaces" : "Switch to its Space"}
        </Button>
      }
    />
  );
}

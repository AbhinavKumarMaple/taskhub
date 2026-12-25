"use client";

import { useId, useState, useSyncExternalStore } from "react";
import { Button, buttonClass } from "@/components/ui/button";
import { Dialog } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { GUEST_NAME_MAX } from "@/lib/canvas/limits";
import { cn } from "@/lib/cn";
import { GUEST_NAME_KEY } from "./transport";

/** What the page shows for a visitor who gave no name. The server stores such writes as `guest:guest`. */
export const DEFAULT_GUEST_NAME = "Guest";

/**
 * A name as the server will keep it (docs/canvas/SPEC.md 5.14): Unicode letters, digits, spaces and
 * `. _ ' -`, one line, at most 40 characters. The server cleans the header again, so this only makes
 * the page show what will be stored.
 */
export function cleanGuestName(raw: string): string {
  const name = raw
    .normalize("NFC")
    .replace(/\s/gu, " ")
    .replace(/[^\p{L}\p{N}\p{M} ._'-]/gu, "")
    .replace(/(?<![\p{L}\p{N}\p{M}])\p{M}+/gu, "")
    .replace(/(\p{M}{3})\p{M}+/gu, "$1")
    .replace(/ +/g, " ")
    .trim();
  return [...name].slice(0, GUEST_NAME_MAX).join("").trim();
}

const listeners = new Set<() => void>();
function subscribe(listener: () => void) {
  listeners.add(listener);
  window.addEventListener("storage", listener);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("storage", listener);
  };
}
function readName(): string | null {
  try {
    return cleanGuestName(localStorage.getItem(GUEST_NAME_KEY) ?? "") || null;
  } catch {
    return null;
  }
}
function writeName(name: string | null) {
  try {
    if (name) localStorage.setItem(GUEST_NAME_KEY, name);
    else localStorage.removeItem(GUEST_NAME_KEY);
  } catch {
    // Not remembered on this device. The visit goes on as "Guest".
  }
  for (const l of listeners) l();
}

export type GuestName = {
  /** The name kept on this device, or null. The transport reads the same key for `X-Guest-Name`. */
  name: string | null;
  /** The name to show: the stored one, or "Guest". */
  shown: string;
  /** True once the visitor saved a name or skipped the question in this visit: the header then shows "Editing as …". */
  answered: boolean;
  /** Whether the dialog is open. While it is, the first edit should wait, so it is stored under the name given. */
  open: boolean;
  /** Opens the dialog, from the "Editing as …" button. */
  ask(): void;
  /** Call with the first edit: opens the dialog unless the visitor has answered it already. True when it opened. */
  askOnce(): boolean;
  save(name: string): void;
  skip(): void;
};

/** The visitor's name on an edit link (8.11): kept in `localStorage`, asked for with the first edit and not on load. */
export function useGuestName(): GuestName {
  const name = useSyncExternalStore(subscribe, readName, () => null);
  const [skipped, setSkipped] = useState(false);
  const [open, setOpen] = useState(false);
  const answered = name !== null || skipped;
  const done = (next: string | null) => {
    writeName(next);
    setSkipped(true);
    setOpen(false);
  };
  return {
    name,
    shown: name ?? DEFAULT_GUEST_NAME,
    answered,
    open,
    ask: () => setOpen(true),
    askOnce: () => {
      if (answered) return false;
      setOpen(true);
      return true;
    },
    save: (next) => done(cleanGuestName(next) || null),
    // Skipping the first question keeps a name that is there: closing the dialog later changes nothing.
    skip: () => done(name),
  };
}

/** The name dialog of an edit link: "Your name, shown on what you add", with Save and Skip. Closing it is Skip. */
export function GuestNameDialog({ guest }: { guest: GuestName }) {
  return (
    <Dialog open={guest.open} onClose={guest.skip} title="Your name, shown on what you add" size="sm">
      {/* Mounted with each opening, so the field starts from the name that is stored. */}
      <NameForm guest={guest} />
    </Dialog>
  );
}

function NameForm({ guest }: { guest: GuestName }) {
  const [value, setValue] = useState(guest.name ?? "");
  const hint = useId();
  return (
    <form
      className="flex flex-col gap-3 pb-2"
      onSubmit={(e) => {
        e.preventDefault();
        guest.save(value);
      }}
    >
      <Input aria-label="Your name" aria-describedby={hint} value={value} onChange={(e) => setValue(e.target.value)} maxLength={GUEST_NAME_MAX} autoComplete="nickname" autoFocus />
      <p id={hint} className="text-xs text-fg-muted">
        Without a name, what you add is marked “{DEFAULT_GUEST_NAME}”.
      </p>
      <div className="flex justify-end gap-2">
        <Button variant="secondary" onClick={guest.skip}>
          Skip
        </Button>
        <Button variant="primary" type="submit">
          Save
        </Button>
      </div>
    </form>
  );
}

/** "Editing as Reviewer" in the header of an edit link: a button that opens the dialog again. Shown once the visitor has answered. */
export function GuestNameButton({ guest, className }: { guest: GuestName; className?: string }) {
  if (!guest.answered) return null;
  return (
    <button type="button" onClick={guest.ask} title="Change your name" className={buttonClass("ghost", "md", cn("min-w-0 shrink pointer-coarse:h-10", className))}>
      <span className="shrink-0">Editing as</span>
      <span className="truncate text-fg">{guest.shown}</span>
    </button>
  );
}

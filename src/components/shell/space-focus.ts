"use client";

import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useEffect, useRef, useSyncExternalStore } from "react";
import { cookieValue, FOCUS_COOKIE, focusCookieString } from "@/lib/focus";

/*
 * The browser's side of the Space focus (rules in src/lib/focus.ts, server in src/server/focus.ts).
 * The layout is not rendered again when only `?space=` changes, so the sidebar works the focused
 * Space out here, by the same rule the server uses for the page: a valid `?space=`, else the
 * remembered Space, else All Spaces. With "Hide other Spaces" on, `spaces` holds the locked Space
 * alone and nothing else can be chosen.
 */

const CHANGED = "taskhub:space-focus";

function subscribe(onChange: () => void) {
  window.addEventListener(CHANGED, onChange);
  return () => window.removeEventListener(CHANGED, onChange);
}

/** The Space this tab shows (null = All Spaces), as of the last time it was in front. One per tab: a module is. */
let tabFocus: string | null | undefined;

const readRemembered = () => cookieValue(document.cookie, FOCUS_COOKIE) ?? null;

/**
 * Write the focus cookie and nothing else (null = All Spaces). For the switcher, which navigates
 * right after: the page it lands on reads the cookie again.
 */
export function writeSpaceCookie(spaceId: string | null) {
  document.cookie = focusCookieString(spaceId, window.location.protocol === "https:");
  tabFocus = spaceId;
}

/** Remember this Space as the focus (null = All Spaces), and let the sidebar know. */
export function rememberSpace(spaceId: string | null) {
  writeSpaceCookie(spaceId);
  window.dispatchEvent(new Event(CHANGED));
}

/**
 * The focused Space of this tab, out of `spaces`. Also keeps the cookie and the address bar in step:
 * a `?space=` that differs from the remembered Space is remembered, a remembered Space that is gone
 * is forgotten, and the address always names the focused Space, so each tab keeps its own.
 */
export function useSpaceFocus<S extends { id: string }>(
  spaces: S[],
  locked: boolean,
  /** The focus the server resolved from the cookies. */
  serverRemembered: string | null,
): S | undefined {
  const sp = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  const remembered = useSyncExternalStore(subscribe, readRemembered, () => serverRemembered);
  const fromUrl = sp.get("space");
  const byId = (id: string | null) => (id ? spaces.find((s) => s.id === id) : undefined);
  const current = locked ? spaces[0] : (byId(fromUrl) ?? byId(remembered));
  const currentId = current?.id ?? null;
  const urlIsKnown = !!byId(fromUrl);
  const rememberedIsKnown = !!byId(remembered);

  // A `?space=` is remembered once, when the address starts to name it. Not again while it stays:
  // choosing All Spaces forgets the Space a moment before the address changes.
  const synced = useRef<string | null>(null);
  useEffect(() => {
    if (locked) return;
    if (!urlIsKnown) {
      synced.current = null;
      if (remembered && !rememberedIsKnown) rememberSpace(null);
    } else if (synced.current !== fromUrl) {
      synced.current = fromUrl;
      if (fromUrl !== readRemembered()) rememberSpace(fromUrl);
    }
  }, [locked, fromUrl, remembered, urlIsKnown, rememberedIsKnown]);

  // The cookie is one value for the whole browser, and every tab keeps its own focus. So the cookie
  // follows the tab in front: when this tab is looked at again it remembers its own Space (or All
  // Spaces), and a link or an action without `?space=` resolves here as the tab shows.
  useEffect(() => {
    if (document.visibilityState === "visible") tabFocus = currentId;
  }, [currentId]);
  useEffect(() => {
    if (locked) return;
    const back = () => {
      if (document.visibilityState !== "visible" || tabFocus === undefined) return;
      if (readRemembered() !== tabFocus) rememberSpace(tabFocus);
    };
    window.addEventListener("focus", back);
    document.addEventListener("visibilitychange", back);
    return () => {
      window.removeEventListener("focus", back);
      document.removeEventListener("visibilitychange", back);
    };
  }, [locked]);

  // Through the router, not history.replaceState: the page is rendered for its search params, and
  // an address changed behind the router's back leaves it holding the page of another address, so
  // the next switch between a Space and All Spaces would keep showing the old rows.
  const query = sp.toString();
  useEffect(() => {
    if (fromUrl === currentId) return;
    const q = new URLSearchParams(query);
    if (currentId) q.set("space", currentId);
    else q.delete("space");
    const s = q.toString();
    router.replace(`${pathname}${s ? `?${s}` : ""}${window.location.hash}`, { scroll: false });
  }, [fromUrl, currentId, query, pathname, router]);

  return current;
}

const LOCK_MARK = "taskhub:space-lock";

/**
 * "Hide other Spaces" covers every tab. A tab that was open when the lock changed still holds what
 * it was sent before (the switcher's list, the page). The lock cookie cannot be read here, so each
 * tab writes what its own server render said to localStorage; a tab that sees another answer than
 * its own loads again, at once if it is open and before it is looked at if it was asleep.
 */
export function useLockAcrossTabs(locked: boolean) {
  useEffect(() => {
    const mine = locked ? "on" : "off";
    const read = () => {
      try {
        return window.localStorage.getItem(LOCK_MARK);
      } catch {
        return null;
      }
    };
    try {
      // This render is the newest answer from the server: tell the other tabs.
      if (read() !== mine) window.localStorage.setItem(LOCK_MARK, mine);
    } catch {
      return; // no storage (private mode): this tab still reloads on its own toggle
    }
    const check = () => {
      const now = read();
      if (now !== null && now !== mine) window.location.reload();
    };
    const onStorage = (e: StorageEvent) => {
      if (e.key === LOCK_MARK) check();
    };
    const onShow = () => {
      if (document.visibilityState === "visible") check();
    };
    window.addEventListener("storage", onStorage);
    window.addEventListener("pageshow", onShow);
    document.addEventListener("visibilitychange", onShow);
    return () => {
      window.removeEventListener("storage", onStorage);
      window.removeEventListener("pageshow", onShow);
      document.removeEventListener("visibilitychange", onShow);
    };
  }, [locked]);
}

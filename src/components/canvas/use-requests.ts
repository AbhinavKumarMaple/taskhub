"use client";

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { decodeRead, encodeRead, READ_REQUESTS_KEY, requestNews } from "./request-logic";
import type { RequestList, RequestTransport, WirePresence, WireRequest } from "./request-transport";
import type { RequestsMarker } from "./transport";

export type RequestsState = {
  /** Null until the first answer. */
  list: RequestList | null;
  /** The first read failed, or the last one did: the list shown may be behind. */
  failed: boolean;
  requests: readonly WireRequest[];
  /** Guests' requests that wait for the owner. Always 0 for a guest. */
  pending: number;
  /** Requests that are not closed. */
  open: number;
  /** Owner only: whether a chat is connected to the Space. */
  presence: WirePresence | null;
  /** Guest only: true when the link sends requests to the owner first. */
  approval: boolean;
  /** Puts one request, as an action answered it, into the list at once, then reads the list again. */
  put(r: WireRequest): void;
  reload(): void;
};

/**
 * The requests of the canvas this page shows (docs/canvas/SPEC.md 15.12). It reads the list once, and
 * again only when the marker on the canvas's own poll has moved, so a page with no news asks for
 * nothing more than it did before requests existed. `rt` null: this page cannot ask, and nothing is read.
 */
export function useRequests(rt: RequestTransport | null, marker: RequestsMarker | null, onNews: (text: string) => void): RequestsState {
  const [list, setList] = useState<RequestList | null>(null);
  const [failed, setFailed] = useState(false);
  const shown = useRef<RequestList | null>(null);
  const run = useRef(0);
  const news = useRef(onNews);
  useEffect(() => {
    news.current = onNews;
  });

  const load = useCallback(() => {
    if (!rt) return;
    const mine = ++run.current;
    rt.list().then(
      (next) => {
        if (mine !== run.current) return;
        const before = shown.current;
        shown.current = next;
        setList(next);
        setFailed(false);
        const text = before ? requestNews(before.requests, next.requests, rt.reader) : null;
        if (text) news.current(text);
      },
      () => mine === run.current && setFailed(true),
    );
  }, [rt]);

  useEffect(() => {
    shown.current = null;
    load();
  }, [load]);

  const version = marker?.version;
  useEffect(() => {
    if (version !== undefined && shown.current && shown.current.version !== version) load();
  }, [version, load]);

  const put = useCallback(
    (r: WireRequest) => {
      const l = shown.current;
      if (l) {
        // The news compares against what is on screen, so this tab's own action is never announced as someone's.
        const next = { ...l, requests: l.requests.some((x) => x.id === r.id) ? l.requests.map((x) => (x.id === r.id ? r : x)) : [r, ...l.requests] };
        shown.current = next;
        setList(next);
      }
      load();
    },
    [load],
  );

  return useMemo(() => {
    const requests = rt ? (list?.requests ?? []) : [];
    return {
      list: rt ? list : null,
      failed,
      requests,
      pending: rt?.reader === "owner" ? requests.filter((r) => r.status === "pending_approval").length : 0,
      open: requests.filter((r) => r.status !== "done" && r.status !== "declined" && r.status !== "cancelled").length,
      presence: rt?.reader === "owner" ? (marker?.presence ?? list?.presence ?? null) : null,
      approval: list?.approval === true,
      put,
      reload: load,
    };
  }, [rt, list, failed, marker, put, load]);
}

const readListeners = new Set<() => void>();
function subscribeRead(listener: () => void) {
  readListeners.add(listener);
  window.addEventListener("storage", listener);
  return () => {
    readListeners.delete(listener);
    window.removeEventListener("storage", listener);
  };
}

/**
 * The closed requests whose thread was opened on this device, per canvas: their pins are gone. Kept
 * in `localStorage`, so it holds across visits and tabs.
 */
export function useReadRequests(viewKey: string): { read: ReadonlySet<string>; markRead(id: string): void } {
  const key = `${READ_REQUESTS_KEY}.${viewKey}`;
  const raw = useSyncExternalStore(
    subscribeRead,
    () => {
      try {
        return localStorage.getItem(key) ?? "";
      } catch {
        return "";
      }
    },
    () => "",
  );
  const read = useMemo(() => new Set(decodeRead(raw)), [raw]);
  const markRead = useCallback(
    (id: string) => {
      try {
        const now = decodeRead(localStorage.getItem(key));
        if (now.includes(id)) return;
        localStorage.setItem(key, encodeRead(now, id));
      } catch {
        // Not remembered: the pin comes back with the next visit.
      }
      for (const l of readListeners) l();
    },
    [key],
  );
  return { read, markRead };
}

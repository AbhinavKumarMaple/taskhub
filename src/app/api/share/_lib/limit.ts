/**
 * The request budget of one share link on this server instance (docs/canvas/SPEC.md section 4 and
 * 11.1 row 13). Every request made with a token spends units, the page render included.
 */
import { SHARE_UNIT_COST, SHARE_UNITS_PER_MINUTE } from "@/lib/canvas/limits";
import { RateLimited } from "@/server/errors";

export type ShareCost = keyof typeof SHARE_UNIT_COST;

const WINDOW_MS = 60_000;
const RETRY_AFTER_SECONDS = 10;
const MAX_LINKS = 5000;

type Spent = { start: number; units: number };

// On globalThis, so the routes and the page count together however the server bundles them.
const g = globalThis as unknown as { __taskhubShareUnits?: Map<string, Spent> };
const spent = (g.__taskhubShareUnits ??= new Map<string, Spent>());

/** 429 `rate_limited` with `Retry-After: 10` once the link has spent its units for the minute. */
export function spendShareUnits(shareId: string, cost: ShareCost, now: Date = new Date()): void {
  const at = now.getTime();
  let cur = spent.get(shareId);
  if (!cur || at - cur.start >= WINDOW_MS || at < cur.start) {
    if (!cur && spent.size >= MAX_LINKS) {
      for (const [id, s] of spent) if (at - s.start >= WINDOW_MS) spent.delete(id);
      if (spent.size >= MAX_LINKS) spent.clear();
    }
    cur = { start: at, units: 0 };
    spent.set(shareId, cur);
  }
  if (cur.units + SHARE_UNIT_COST[cost] > SHARE_UNITS_PER_MINUTE)
    throw new RateLimited(`Too many requests through this link. Try again in ${RETRY_AFTER_SECONDS} seconds.`, RETRY_AFTER_SECONDS);
  cur.units += SHARE_UNIT_COST[cost];
}

/** Drops every count. For tests. */
export function forgetShareUnits(): void {
  spent.clear();
}

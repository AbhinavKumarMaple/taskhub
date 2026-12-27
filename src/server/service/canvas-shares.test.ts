import { and, eq, isNotNull } from "drizzle-orm";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as svc from ".";
import * as database from "../db";
import { getDb } from "../db";
import { canvasAssets, canvasShares, canvasVersions } from "../db/schema";
import { parseShareToken, shareToken } from "../share-token";
import { generateId } from "@/lib/canvas/ids";
import {
  GUEST_STORAGE_CEILING,
  GUEST_UPLOAD_BYTES_PER_LINK,
  GUEST_WRITES_PER_DAY,
  MAX_NAMED_VERSIONS,
  SHARE_ASSET_BYTES_PER_HOUR,
} from "@/lib/canvas/limits";
import type { CanvasElement, VersionData } from "@/lib/types";
import { forgetShareMemory, guestActor, heldShareSeq } from "./canvas-shares";
import { canvasRow, insertAsset, liveById, makeCanvas, ops, storedRows } from "./canvas-test-helpers";
import { randomBase32 } from "./context";
import { OWNER, setupTestDb } from "./test-helpers";

// A stand-in for a later release that renamed a note's `body` to `text`: stored versions still hold `body`.
vi.mock("@/lib/canvas/types", async (original) => {
  const real = await original<typeof import("@/lib/canvas/types")>();
  return {
    ...real,
    upgradeElement: (format: number, element: unknown) => {
      const el = real.upgradeElement(format, element) as unknown as Record<string, unknown>;
      if (!("body" in el)) return el as unknown as CanvasElement;
      const { body, ...rest } = el;
      return { ...rest, text: body } as unknown as CanvasElement;
    },
  };
});

setupTestDb();

afterEach(() => {
  forgetShareMemory();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const after = (from: Date, ms: number) => new Date(from.getTime() + ms);

const GONE = { status: 404, code: "not_found", message: "Link not available" };
const VIEW_ONLY = { status: 403, code: "forbidden", message: "This link is view only" };
const CANNOT = { status: 403, code: "forbidden", message: "This link cannot do that" };
/** The same refusal for one op of a batch, which the ops code prefixes with the op. */
const OP_CANNOT = { status: 403, code: "forbidden", message: expect.stringMatching(/^op 1 \(.*\): This link cannot do that$/) };
const CHAT_LINKS = { status: 403, code: "forbidden", message: "A chat can create view links that expire within 24 hours. Ask the owner for other links." };
const OWNER_ONLY = { status: 403, code: "forbidden", message: "Only the owner can do this" };

const note = (id: string, extra: Record<string, unknown> = {}) => ({ op: "set", id, kind: "note", text: "Why", ...extra });
const frame = (id: string, extra: Record<string, unknown> = {}) => ({ op: "set", id, kind: "frame", title: id, ...extra });
const image = (id: string, asset: number, extra: Record<string, unknown> = {}) => ({ op: "set", id, kind: "image", asset, alt: "Checkout page with the Pay button", ...extra });
const guestNote = (extra: Record<string, unknown> = {}) => ({ op: "set", id: generateId("note"), kind: "note", text: "Looks right to me.", ...extra });

let salt = 0;
/** A file that starts like a PNG of the given size. `bytes` pads it; every call gives other bytes. */
function png(width = 1440, height = 900, bytes = 64): Buffer {
  const b = Buffer.alloc(Math.max(bytes, 40));
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]).copy(b);
  b.writeUInt32BE(width, 16);
  b.writeUInt32BE(height, 20);
  b.writeUInt32BE(++salt, 32);
  return b;
}

async function shareRow(id: string) {
  const [row] = await (await getDb()).select().from(canvasShares).where(eq(canvasShares.id, id));
  return row;
}

const patchShare = async (id: string, set: Partial<typeof canvasShares.$inferInsert>) => {
  await (await getDb()).update(canvasShares).set(set).where(eq(canvasShares.id, id));
};

async function assetRow(id: number) {
  const [row] = await (await getDb()).select().from(canvasAssets).where(eq(canvasAssets.id, id));
  return row;
}

async function versionRows(ref: string) {
  const c = await canvasRow(ref);
  return (await getDb()).select().from(canvasVersions).where(eq(canvasVersions.canvasId, c.id)).orderBy(canvasVersions.id);
}

const summaries = async (ref: string) => (await svc.listActivity(OWNER, { entityRef: ref })).items.map((a) => a.summary);

/** A canvas of a "Shop" Space with a frame, a chat's note in it, and a link of each kind the tests ask for. */
async function shop() {
  const made = await makeCanvas();
  await ops(made.claude, made.ref, [frame("checkout-flow", { x: 0, y: 0 }), note("co-why", { frame: "checkout-flow", text: "The old button was below the fold." })]);
  return made;
}

const editLink = (ref: string, extra: Record<string, unknown> = {}) => svc.createShare(OWNER, ref, { mode: "edit", label: "Design review", ...extra });
const open = (share: { token: string }, now?: Date) => svc.resolveShare(share.token, now);

describe("resolveShare", () => {
  it("returns the link and its canvas, and nothing that could serve as an Access", async () => {
    const { ref, space } = await shop();
    const share = await svc.createShare(OWNER, ref);
    const resolved = await open(share);
    expect(Object.keys(resolved).sort()).toEqual(["canvas", "share", "version"]);
    expect(resolved).toMatchObject({ share: { id: share.id, mode: "view", frozen: false }, canvas: { ref, spaceId: space.id }, version: null });
    expect(resolved).not.toHaveProperty("spaces");
    expect(resolved).not.toHaveProperty("actor");
  });

  it("answers the same 404 for every dead or wrong link [98, 100]", async () => {
    const { ref, space } = await shop();
    const now = new Date();
    const good = await svc.createShare(OWNER, ref);
    const [id, sig] = good.token.split(".");
    const flipped = `${id.slice(0, -1)}${id.endsWith("a") ? "b" : "a"}.${sig}`;
    for (const token of ["", "not-a-token", id, `${id}.`, flipped, `${id}.${sig.slice(0, -1)}`, `${good.token}x`, `/share/${good.token}`])
      await expect(svc.resolveShare(token, now), token).rejects.toMatchObject(GONE);
    // Signed by this server, but no such row.
    await expect(svc.resolveShare(shareToken(randomBase32(32)), now)).rejects.toMatchObject(GONE);

    const revoked = await svc.createShare(OWNER, ref);
    await svc.revokeShare(OWNER, ref, revoked.id);
    await expect(open(revoked, now)).rejects.toMatchObject(GONE);

    const short = await svc.createShare(OWNER, ref, { expiresIn: 60 }, now);
    expect((await open(short, after(now, 59 * SECOND))).share.id).toBe(short.id);
    await expect(open(short, after(now, 60 * SECOND))).rejects.toMatchObject(GONE);

    // A frozen row without its version, and one whose version belongs to another canvas.
    const other = await shop();
    const foreign = await svc.saveVersion(OWNER, other.ref, { label: "Other canvas" });
    const db = await getDb();
    const canvasId = (await canvasRow(ref)).id;
    const [unpinned, crossed] = [randomBase32(32), randomBase32(32)];
    await db.insert(canvasShares).values([
      { id: unpinned, canvasId, mode: "view", frozen: true, versionId: null, createdBy: "owner" },
      { id: crossed, canvasId, mode: "view", frozen: true, versionId: foreign.id, createdBy: "owner" },
    ]);
    await expect(svc.resolveShare(shareToken(unpinned), now)).rejects.toMatchObject(GONE);
    await expect(svc.resolveShare(shareToken(crossed), now)).rejects.toMatchObject(GONE);

    await svc.archiveCanvas(OWNER, ref);
    await expect(open(good, now)).rejects.toMatchObject(GONE);
    await svc.restoreCanvas(OWNER, ref);
    expect((await open(good, now)).canvas.ref).toBe(ref);

    await svc.archiveSpace(OWNER, space.id);
    await expect(open(good, now)).rejects.toMatchObject(GONE);
    await svc.restoreSpace(OWNER, space.id);
    expect((await open(good, now)).share.id).toBe(good.id);
  });

  it("stops working when the signing secret changes [114]", async () => {
    const { ref } = await shop();
    const share = await svc.createShare(OWNER, ref);
    expect((await open(share)).share.id).toBe(share.id);
    vi.stubEnv("SESSION_SECRET", "another secret for sessions and links");
    await expect(open(share)).rejects.toMatchObject(GONE);
    // The owner's dialog now shows another URL for the same link, and that one works.
    const [listed] = await svc.listShares(OWNER, ref);
    expect(listed.id).toBe(share.id);
    expect(listed.token).not.toBe(share.token);
    expect((await open(listed)).share.id).toBe(share.id);
    vi.unstubAllEnvs();
    expect((await open(share)).share.id).toBe(share.id);
  });

  it("makes no database query for a token that does not parse [97]", async () => {
    const { ref } = await shop();
    const good = await svc.createShare(OWNER, ref);
    const spy = vi.spyOn(database, "getDb");
    const [id, sig] = good.token.split(".");
    for (const token of [`${id}.${"A".repeat(43)}`, `${"a".repeat(32)}.${sig}`, id, "x"]) await expect(svc.resolveShare(token)).rejects.toMatchObject(GONE);
    expect(spy).not.toHaveBeenCalled();
    await open(good);
    expect(spy).toHaveBeenCalled();
  });

  it("answers a revoked, expired or deleted link from memory for 10 minutes [203]", async () => {
    const { ref } = await shop();
    const now = new Date();
    const revoked = await svc.createShare(OWNER, ref);
    const expired = await svc.createShare(OWNER, ref, { expiresIn: 60 }, now);
    const missing = shareToken(randomBase32(32));
    await svc.revokeShare(OWNER, ref, revoked.id, {}, now);
    // Another instance learns it from the database on its first request.
    forgetShareMemory();
    const later = after(now, 2 * MINUTE);
    for (const token of [revoked.token, expired.token, missing]) await expect(svc.resolveShare(token, later)).rejects.toMatchObject(GONE);

    const spy = vi.spyOn(database, "getDb");
    for (const token of [revoked.token, expired.token, missing])
      await expect(svc.resolveShare(token, after(later, 9 * MINUTE))).rejects.toMatchObject(GONE);
    expect(spy).not.toHaveBeenCalled();
    await expect(svc.resolveShare(revoked.token, after(later, 10 * MINUTE))).rejects.toMatchObject(GONE);
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it("keeps its memory of dead links bounded", async () => {
    // A stand-in database that knows no link, so thousands of look-ups cost nothing.
    const none = { select: () => ({ from: () => ({ innerJoin: () => ({ innerJoin: () => ({ leftJoin: () => ({ where: async () => [] }) }) }) }) }) };
    const spy = vi.spyOn(database, "getDb").mockResolvedValue(none as never);
    const lookUp = (token: string, at: Date) => svc.resolveShare(token, at).then(null, (err: { message: string }) => err.message);
    const tokens = (n: number) => Array.from({ length: n }, () => shareToken(randomBase32(32)));
    const now = new Date();

    // 5,000 links found missing at one moment are all remembered.
    const first = tokens(5000);
    for (const token of first) expect(await lookUp(token, now)).toBe("Link not available");
    expect(spy).toHaveBeenCalledTimes(5000);
    expect(await lookUp(first[0], now)).toBe("Link not available");
    expect(spy).toHaveBeenCalledTimes(5000);
    // One more than it holds, and none past its 10 minutes: the memory starts again. Every answer stays a 404.
    const [extra] = tokens(1);
    await lookUp(extra, now);
    expect(await lookUp(extra, now)).toBe("Link not available");
    expect(spy).toHaveBeenCalledTimes(5001);
    expect(await lookUp(first[0], now)).toBe("Link not available");
    expect(spy).toHaveBeenCalledTimes(5002);

    // When some are past their 10 minutes, only those go.
    forgetShareMemory();
    spy.mockClear();
    const stale = tokens(4999);
    for (const token of stale) await lookUp(token, now);
    const later = after(now, 11 * MINUTE);
    const [fresh, last] = tokens(2);
    await lookUp(fresh, later);
    await lookUp(last, later);
    expect(spy).toHaveBeenCalledTimes(5001);
    await lookUp(fresh, later);
    await lookUp(last, later);
    expect(spy).toHaveBeenCalledTimes(5001);
  });

  it("does not remember an archived canvas, because a restore brings the link back [100]", async () => {
    const { ref } = await shop();
    const share = await svc.createShare(OWNER, ref);
    await svc.archiveCanvas(OWNER, ref);
    await expect(open(share)).rejects.toMatchObject(GONE);
    const spy = vi.spyOn(database, "getDb");
    await expect(open(share)).rejects.toMatchObject(GONE);
    expect(spy).toHaveBeenCalled();
  });

  it("writes last_used_at at most once in 5 minutes", async () => {
    const { ref } = await shop();
    const now = new Date();
    const share = await svc.createShare(OWNER, ref, {}, now);
    expect((await shareRow(share.id)).lastUsedAt).toBeNull();
    await open(share, now);
    expect((await shareRow(share.id)).lastUsedAt).toEqual(now);
    await open(share, after(now, 5 * MINUTE));
    expect((await shareRow(share.id)).lastUsedAt).toEqual(now);
    await open(share, after(now, 5 * MINUTE + SECOND));
    expect((await shareRow(share.id)).lastUsedAt).toEqual(after(now, 5 * MINUTE + SECOND));
    expect((await svc.listShares(OWNER, ref))[0].lastUsedAt).toEqual(after(now, 5 * MINUTE + SECOND));
  });
});

describe("createShare", () => {
  it("makes a permanent view link by default, with a token that carries only the id [115]", async () => {
    const { ref } = await shop();
    const seq = (await canvasRow(ref)).seq;
    const share = await svc.createShare(OWNER, ref);
    expect(share).toMatchObject({ mode: "view", label: "", expiresAt: null, revokedAt: null, status: "active", frozen: false, versionId: null, createdBy: "owner", lastUsedAt: null, lastWriteAt: null });
    expect(share.id).toMatch(/^[a-z2-7]{32}$/);
    expect(parseShareToken(share.token)).toBe(share.id);
    expect(share.path).toBe(`/share/${share.token}`);
    expect(share).not.toHaveProperty("url");
    expect(share).not.toHaveProperty("existing");
    // The token is rebuilt from the id and the secret, so a later copy is the same link.
    expect((await svc.listShares(OWNER, ref))[0]).toMatchObject({ id: share.id, token: share.token, path: share.path });
    expect((await summaries(ref))[0]).toBe(`Created a view link for ${ref} (permanent)`);
    // The row holds the id and never the token.
    expect(JSON.stringify(await shareRow(share.id))).not.toContain(share.token.split(".")[1]);
    expect((await canvasRow(ref)).seq).toBe(seq);
  });

  it("takes an expiry as seconds or as a time, and never both", async () => {
    const { ref } = await shop();
    const now = new Date();
    const week = await svc.createShare(OWNER, ref, { mode: "edit", label: "Design review", expiresIn: 7 * 86_400 }, now);
    expect(week).toMatchObject({ mode: "edit", label: "Design review", expiresAt: after(now, 7 * DAY), status: "active" });
    expect((await summaries(ref))[0]).toBe(`Created an edit link for ${ref} (expires in 7 days)`);

    const at = after(now, 3 * HOUR);
    expect((await svc.createShare(OWNER, ref, { expiresAt: at.toISOString() }, now)).expiresAt).toEqual(at);
    expect((await summaries(ref))[0]).toBe(`Created a view link for ${ref} (expires in 3 hours)`);

    const future = "expires_at must be a time in the future, at most 365 days ahead. Leave it out for a permanent link.";
    for (const bad of [now, after(now, -MINUTE), after(now, 366 * DAY)])
      await expect(svc.createShare(OWNER, ref, { expiresAt: bad.toISOString() }, now)).rejects.toMatchObject({ status: 400, code: "invalid", message: future });
    await expect(svc.createShare(OWNER, ref, { expiresIn: 60, expiresAt: at.toISOString() }, now)).rejects.toMatchObject({ status: 400, message: "Send expires_in or expires_at, not both." });
    for (const bad of [59, 31_536_001])
      await expect(svc.createShare(OWNER, ref, { expiresIn: bad }, now)).rejects.toMatchObject({
        status: 400,
        message: "expires_in must be between 60 and 31536000 seconds. Leave it out for a permanent link.",
      });
    expect(await svc.listShares(OWNER, ref)).toHaveLength(2);
  });

  it("stops the owner at 20 active links, and does not count a chat's links, revoked or expired ones [102]", async () => {
    const { ref, claude } = await shop();
    const now = new Date();
    const made = [];
    for (let i = 0; i < 20; i++) made.push(await svc.createShare(OWNER, ref, i === 0 ? { expiresIn: 3600 } : {}, now));
    const full = { status: 400, code: "invalid", message: `${ref} already has 20 active links. Revoke one first.` };
    await expect(svc.createShare(OWNER, ref, {}, now)).rejects.toMatchObject(full);
    // A chat still gets its link, and that link does not use up the owner's room.
    await svc.createShare(claude, ref, { expiresIn: 3600 }, now);
    await expect(svc.createShare(OWNER, ref, {}, now)).rejects.toMatchObject(full);

    await svc.revokeShare(OWNER, ref, made[1].id);
    await svc.createShare(OWNER, ref, {}, now);
    await expect(svc.createShare(OWNER, ref, {}, now)).rejects.toMatchObject(full);
    // The first link has expired two hours on.
    await svc.createShare(OWNER, ref, {}, after(now, 2 * HOUR));
    expect((await svc.getCanvas(OWNER, ref)).activeLinks).toBeGreaterThanOrEqual(20);
  });

  it("is refused on an archived canvas, like a change to a link, while listing and revoking still work [136]", async () => {
    const { ref } = await shop();
    const share = await svc.createShare(OWNER, ref);
    await svc.archiveCanvas(OWNER, ref);
    const archived = { status: 400, code: "invalid", message: `${ref} is archived. Restore it to edit.` };
    await expect(svc.createShare(OWNER, ref)).rejects.toMatchObject(archived);
    await expect(svc.updateShare(OWNER, ref, share.id, { label: "Old" })).rejects.toMatchObject(archived);
    await expect(svc.revokeShare(OWNER, ref, share.id, { removeImages: true })).rejects.toMatchObject(archived);
    expect((await svc.listShares(OWNER, ref)).map((s) => s.status)).toEqual(["active"]);
    expect(await svc.revokeShare(OWNER, ref, share.id)).toEqual({ id: share.id, revoked: true, removedElements: 0, removedAssets: 0, purgedRequests: 0 });
    expect((await svc.listShares(OWNER, ref))[0].status).toBe("revoked");
  });

  describe("frozen links", () => {
    it("cannot be edit links [103]", async () => {
      const { ref } = await shop();
      const v = await svc.saveVersion(OWNER, ref, { label: "Before" });
      for (const input of [{ mode: "edit" as const, freeze: true }, { mode: "edit" as const, versionId: v.id }])
        await expect(svc.createShare(OWNER, ref, input)).rejects.toMatchObject({ status: 400, code: "invalid", message: "a frozen link can only be view" });
      expect(await svc.listShares(OWNER, ref)).toEqual([]);
    });

    it("take a named share_freeze version of the canvas as it is", async () => {
      const { ref } = await shop();
      const now = new Date("2026-12-24T10:00:00Z");
      const seq = (await canvasRow(ref)).seq;
      const share = await svc.createShare(OWNER, ref, { freeze: true }, now);
      expect(share).toMatchObject({ mode: "view", frozen: true, status: "active" });
      const [v] = await versionRows(ref);
      expect(v).toMatchObject({ id: share.versionId, reason: "share_freeze", label: "Shared copy", actor: "owner", seq, elementCount: 2 });
      expect((await svc.listVersions(OWNER, ref))[0].pinned).toBe(true);
      expect((await summaries(ref))[0]).toBe(`Created a frozen view link for ${ref} (permanent)`);
      expect(await open(share)).toMatchObject({ version: { id: v.id, seq } });

      await ops(OWNER, ref, [note("later")]);
      const labelled = await svc.createShare(OWNER, ref, { freeze: true, label: "Design review" }, now);
      expect((await versionRows(ref)).map((r) => r.label)).toEqual(["Shared copy", "Shared: Design review"]);
      expect(labelled.versionId).not.toBe(share.versionId);
    });

    it("pin the newest version when the canvas has not changed since it, naming it if it was automatic [189]", async () => {
      const { ref } = await shop();
      await ops(OWNER, ref, Array.from({ length: 22 }, (_, i) => note(`n${i}`, { x: 0, y: i * 80 })));
      const removed = await ops(OWNER, ref, [{ op: "remove", ids: Array.from({ length: 21 }, (_, i) => `n${i}`) }]);
      expect(removed.version).toMatchObject({ reason: "bulk_remove" });
      await ops(OWNER, ref, [note("after")]);
      // A restore leaves an automatic backup at the current seq only when nothing changes after it; make one by hand.
      const db = await getDb();
      const c = await canvasRow(ref);
      const [auto] = await db
        .insert(canvasVersions)
        .values({ canvasId: c.id, seq: c.seq, label: null, reason: "layout", actor: "owner", elementCount: 0, bytes: 60, data: { format: 1, title: c.title, description: "", elements: [] } })
        .returning({ id: canvasVersions.id });

      const first = await svc.createShare(OWNER, ref, { freeze: true, label: "Design review" });
      expect(first.versionId).toBe(auto.id);
      const rows = await versionRows(ref);
      expect(rows).toHaveLength(2);
      expect(rows[1]).toMatchObject({ id: auto.id, label: "Shared: Design review", reason: "layout" });
      // Now the newest version is named and still current: a second freeze pins it too.
      const second = await svc.createShare(OWNER, ref, { freeze: true });
      expect(second.versionId).toBe(auto.id);
      expect(await versionRows(ref)).toHaveLength(2);
    });

    it("pin an existing version, and turn an automatic one into a named one", async () => {
      const { ref } = await shop();
      const other = await shop();
      const named = await svc.saveVersion(OWNER, ref, { label: "Before the redesign" });
      const pinnedNamed = await svc.createShare(OWNER, ref, { versionId: named.id });
      expect(pinnedNamed).toMatchObject({ frozen: true, versionId: named.id, mode: "view" });
      expect((await versionRows(ref))[0].label).toBe("Before the redesign");

      await ops(OWNER, ref, Array.from({ length: 21 }, (_, i) => note(`n${i}`, { x: 0, y: i * 80 })));
      const removed = await ops(OWNER, ref, [{ op: "remove", ids: Array.from({ length: 21 }, (_, i) => `n${i}`) }]);
      const auto = removed.version!.id;
      expect((await svc.createShare(OWNER, ref, { versionId: auto })).versionId).toBe(auto);
      expect((await versionRows(ref)).find((r) => r.id === auto)).toMatchObject({ label: "Pinned by a link", reason: "bulk_remove" });

      const foreign = await svc.saveVersion(OWNER, other.ref, { label: "Other canvas" });
      for (const id of [foreign.id, 999_999, 3_000_000_000])
        await expect(svc.createShare(OWNER, ref, { versionId: id })).rejects.toMatchObject({ status: 404, code: "not_found", message: `Version ${id} not found on ${ref}` });
      expect(await svc.listShares(OWNER, ref)).toHaveLength(2);
    });

    it("count toward the 30 named versions, and create no link at the cap [91]", async () => {
      const { ref } = await shop();
      const db = await getDb();
      const c = await canvasRow(ref);
      const data: VersionData = { format: 1, title: c.title, description: "", elements: [] };
      const row = (label: string | null) => ({ canvasId: c.id, seq: 0, label, reason: "manual" as const, actor: "owner", elementCount: 0, bytes: 60, data });
      const named = await db
        .insert(canvasVersions)
        .values(Array.from({ length: MAX_NAMED_VERSIONS }, (_, i) => row(`Named ${i}`)))
        .returning({ id: canvasVersions.id });
      const [auto] = await db.insert(canvasVersions).values({ ...row(null), reason: "layout" }).returning({ id: canvasVersions.id });

      const cap = { status: 400, code: "invalid", message: `${ref} already has 30 named versions. Delete one first.` };
      await expect(svc.createShare(OWNER, ref, { freeze: true })).rejects.toMatchObject(cap);
      await expect(svc.createShare(OWNER, ref, { versionId: auto.id })).rejects.toMatchObject(cap);
      expect(await svc.listShares(OWNER, ref)).toEqual([]);
      expect((await versionRows(ref)).find((r) => r.id === auto.id)!.label).toBeNull();
      // A version that is already named costs nothing.
      expect((await svc.createShare(OWNER, ref, { versionId: named[0].id })).versionId).toBe(named[0].id);
    });
  });

  describe("by a chat", () => {
    it("allows only a view link of at most 24 hours [101]", async () => {
      const { ref, claude } = await shop();
      const now = new Date();
      const v = await svc.saveVersion(OWNER, ref, { label: "Before" });
      const refused: Parameters<typeof svc.createShare>[2][] = [
        {},
        { mode: "edit", expiresIn: 3600 },
        { expiresIn: 7 * 86_400 },
        { expiresIn: 86_401 },
        { expiresAt: after(now, DAY + MINUTE).toISOString() },
        { expiresIn: 3600, freeze: true },
        { expiresIn: 3600, versionId: v.id },
      ];
      for (const input of refused) await expect(svc.createShare(claude, ref, input, now), JSON.stringify(input)).rejects.toMatchObject(CHAT_LINKS);
      expect(await svc.listShares(OWNER, ref)).toEqual([]);

      const day = await svc.createShare(claude, ref, { expiresIn: 86_400, label: "Chat check" }, now);
      expect(day).toMatchObject({ mode: "view", frozen: false, createdBy: "claude:shop", label: "Chat check", expiresAt: after(now, DAY), status: "active" });
      expect(parseShareToken(day.token)).toBe(day.id);
      expect((await svc.listActivity(OWNER, { entityRef: ref })).items[0]).toMatchObject({ actor: "claude:shop", summary: `Created a view link for ${ref} (expires in 1 day)` });
    });

    it("returns its link that is still usable instead of making a second one [194]", async () => {
      const { ref, claude, chat } = await shop();
      const now = new Date();
      // Neither of these is a chat's plain view link.
      await svc.createShare(OWNER, ref, { expiresIn: 3600 }, now);
      await svc.createShare(OWNER, ref, { freeze: true, expiresIn: 3600 }, now);

      const first = await svc.createShare(claude, ref, { expiresIn: 3600 }, now);
      expect(first).not.toHaveProperty("existing");
      const log = (await summaries(ref)).length;
      // A retry, and another chat of the same Space, within the hour.
      const again = await svc.createShare(claude, ref, { expiresIn: 86_400, label: "Again" }, after(now, 10 * MINUTE));
      expect(again).toMatchObject({ id: first.id, token: first.token, existing: true, expiresAt: first.expiresAt, label: "" });
      expect((await svc.createShare(chat, ref, { expiresIn: 600 }, after(now, 50 * MINUTE))).id).toBe(first.id);
      expect((await summaries(ref)).length).toBe(log);
      expect(await svc.listShares(OWNER, ref)).toHaveLength(3);

      // With under 10 minutes left it is not worth handing out again.
      const fresh = await svc.createShare(claude, ref, { expiresIn: 3600 }, after(now, 50 * MINUTE + SECOND));
      expect(fresh.id).not.toBe(first.id);
      expect(fresh).not.toHaveProperty("existing");
    });

    it("keeps at most 3 active links of chats: a 4th revokes the oldest [195]", async () => {
      const { ref, claude } = await shop();
      const now = new Date();
      const made = [];
      // Five-minute links are never reused, so each call makes a new one.
      for (let i = 0; i < 3; i++) made.push(await svc.createShare(claude, ref, { expiresIn: 300 }, after(now, i * SECOND)));
      const owners = await svc.createShare(OWNER, ref, {}, now);
      expect((await svc.listShares(OWNER, ref, after(now, 4 * SECOND))).filter((s) => s.status === "active")).toHaveLength(4);

      const fourth = await svc.createShare(claude, ref, { expiresIn: 300 }, after(now, 4 * SECOND));
      const links = new Map((await svc.listShares(OWNER, ref, after(now, 5 * SECOND))).map((s) => [s.id, s]));
      expect(links.get(made[0].id)).toMatchObject({ status: "revoked", revokedAt: after(now, 4 * SECOND) });
      for (const s of [made[1], made[2], fourth, owners]) expect(links.get(s.id)!.status).toBe("active");
      expect((await summaries(ref))[0]).toBe(`Created a view link for ${ref} (expires in 5 minutes) and revoked the oldest link made by a chat`);
      await expect(open(made[0], after(now, 5 * SECOND))).rejects.toMatchObject(GONE);

      // An expired link of a chat does not count: a new one revokes nothing.
      await svc.createShare(claude, ref, { expiresIn: 300 }, after(now, 6 * MINUTE));
      expect((await svc.listShares(OWNER, ref, after(now, 6 * MINUTE))).filter((s) => s.status === "revoked")).toHaveLength(1);
    });
  });
});

describe("listShares, updateShare and revokeShare", () => {
  it("lists every link with its status, and drops those that ended more than 30 days ago", async () => {
    const { ref } = await shop();
    const now = new Date();
    const live = await svc.createShare(OWNER, ref, { label: "Live" }, now);
    const short = await svc.createShare(OWNER, ref, { label: "Short", expiresIn: 3600 }, after(now, SECOND));
    const off = await svc.createShare(OWNER, ref, { label: "Off" }, after(now, 2 * SECOND));
    await svc.revokeShare(OWNER, ref, off.id, {}, after(now, HOUR));

    const soon = await svc.listShares(OWNER, ref, after(now, 2 * HOUR));
    expect(soon.map((s) => [s.label, s.status])).toEqual([["Off", "revoked"], ["Short", "expired"], ["Live", "active"]]);
    expect(soon.every((s) => parseShareToken(s.token) === s.id && s.path === `/share/${s.token}`)).toBe(true);
    expect(soon[0].revokedAt).toEqual(after(now, HOUR));

    // 30 days after they ended the two past links are still listed, a little later they are deleted.
    expect(await svc.listShares(OWNER, ref, after(now, 30 * DAY + 30 * MINUTE))).toHaveLength(3);
    expect((await svc.listShares(OWNER, ref, after(now, 30 * DAY + HOUR + 500))).map((s) => s.label)).toEqual(["Short", "Live"]);
    expect(await shareRow(off.id)).toBeUndefined();
    expect((await svc.listShares(OWNER, ref, after(now, 31 * DAY))).map((s) => s.id)).toEqual([live.id]);
    expect(await shareRow(short.id)).toBeUndefined();
  });

  it("changes the label and the expiry of a live link", async () => {
    const { ref } = await shop();
    const now = new Date();
    const share = await svc.createShare(OWNER, ref, { label: "Design review", expiresIn: 3600 }, now);
    const log = (await summaries(ref)).length;

    expect(await svc.updateShare(OWNER, ref, share.id, { label: "Design review" }, now)).toMatchObject({ label: "Design review" });
    expect(await svc.updateShare(OWNER, ref, share.id, {}, now)).toMatchObject({ id: share.id, expiresAt: share.expiresAt });
    expect((await summaries(ref)).length).toBe(log);

    const longer = await svc.updateShare(OWNER, ref, share.id, { label: "Review, round 2", expiresIn: 7 * 86_400 }, now);
    expect(longer).toMatchObject({ id: share.id, token: share.token, label: "Review, round 2", expiresAt: after(now, 7 * DAY), mode: "view", frozen: false });
    expect((await summaries(ref))[0]).toBe(`Changed the view link "Review, round 2" of ${ref} (label, expiry: expires in 7 days)`);

    const permanent = await svc.updateShare(OWNER, ref, share.id, { expiresAt: null }, now);
    expect(permanent).toMatchObject({ expiresAt: null, status: "active" });
    expect((await summaries(ref))[0]).toBe(`Changed the view link "Review, round 2" of ${ref} (expiry: permanent)`);
    expect((await open(share, after(now, 300 * DAY))).share.id).toBe(share.id);

    const at = after(now, 2 * DAY);
    expect((await svc.updateShare(OWNER, ref, share.id, { expiresAt: at.toISOString() }, now)).expiresAt).toEqual(at);
    await expect(svc.updateShare(OWNER, ref, share.id, { expiresAt: after(now, -HOUR).toISOString() }, now)).rejects.toMatchObject({ status: 400, code: "invalid" });
    await expect(svc.updateShare(OWNER, ref, share.id, { expiresIn: 30 }, now)).rejects.toMatchObject({ status: 400 });
    // `mode` and `frozen` cannot change. A request to change one is refused whole, never answered 200 and dropped.
    const fixed = { status: 400, code: "invalid", message: "The mode of a link and whether it is frozen cannot change. Revoke this link and create a new one." };
    await expect(svc.updateShare(OWNER, ref, share.id, { mode: "edit", label: "Now edit" }, now)).rejects.toMatchObject(fixed);
    await expect(svc.updateShare(OWNER, ref, share.id, { frozen: true }, now)).rejects.toMatchObject(fixed);
    // The stored values, as a client that sends the link back whole would.
    await svc.updateShare(OWNER, ref, share.id, { mode: "view", frozen: false, label: "Same link" }, now);
    expect(await shareRow(share.id)).toMatchObject({ mode: "view", frozen: false, label: "Same link" });
  });

  it("cannot bring back a revoked or an expired link [193]", async () => {
    const { ref } = await shop();
    const now = new Date();
    const off = await svc.createShare(OWNER, ref, { expiresIn: 3600 }, now);
    await svc.revokeShare(OWNER, ref, off.id, {}, now);
    for (const input of [{ label: "Back" }, { expiresIn: 3600 }, { expiresAt: null }])
      await expect(svc.updateShare(OWNER, ref, off.id, input, now)).rejects.toMatchObject({ status: 400, code: "invalid", message: "This link was revoked. Create a new one." });

    const short = await svc.createShare(OWNER, ref, { expiresIn: 60, label: "Short" }, now);
    const later = after(now, 2 * MINUTE);
    for (const input of [{ expiresIn: 3600 }, { expiresAt: null }, { expiresAt: after(later, DAY).toISOString() }, { label: "x", expiresIn: 3600 }])
      await expect(svc.updateShare(OWNER, ref, short.id, input, later)).rejects.toMatchObject({ status: 400, code: "invalid", message: "This link has expired. Create a new one." });
    // Only the label can change.
    expect(await svc.updateShare(OWNER, ref, short.id, { label: "Ended" }, later)).toMatchObject({ label: "Ended", status: "expired", expiresAt: short.expiresAt });
    forgetShareMemory();
    await expect(open(short, later)).rejects.toMatchObject(GONE);
  });

  it("never lets an expired frozen link fall back to the live canvas once its version is deleted [192]", async () => {
    const { ref } = await shop();
    const now = new Date();
    const share = await svc.createShare(OWNER, ref, { freeze: true, expiresIn: 60 }, now);
    await patchShare(share.id, { expiresAt: new Date(Date.now() - MINUTE) });
    await svc.deleteVersion(OWNER, ref, share.versionId!);
    const row = await shareRow(share.id);
    expect(row).toMatchObject({ frozen: true, versionId: null });
    expect(row.revokedAt).toBeInstanceOf(Date);
    await expect(svc.updateShare(OWNER, ref, share.id, { expiresIn: 3600 })).rejects.toMatchObject({ status: 400, message: "This link was revoked. Create a new one." });
    // Even with the expiry and the revoke taken off by hand, a frozen row without a version is dead.
    await patchShare(share.id, { expiresAt: null, revokedAt: null });
    await expect(open(share)).rejects.toMatchObject(GONE);
  });

  it("answers 404 for a share id that is not on the canvas", async () => {
    const { ref } = await shop();
    const other = await shop();
    const elsewhere = await svc.createShare(OWNER, other.ref);
    const missing = { status: 404, code: "not_found", message: `Link not found on ${ref}` };
    for (const id of [elsewhere.id, randomBase32(32), "nope", elsewhere.token]) {
      await expect(svc.updateShare(OWNER, ref, id, { label: "x" })).rejects.toMatchObject(missing);
      await expect(svc.revokeShare(OWNER, ref, id)).rejects.toMatchObject(missing);
    }
    expect((await shareRow(elsewhere.id)).revokedAt).toBeNull();
  });

  it("revokes for good: the link fails on its next request [98]", async () => {
    const { ref } = await shop();
    const now = new Date();
    const share = await editLink(ref);
    const resolved = await open(share, now);
    expect(await svc.revokeShare(OWNER, ref, share.id, {}, after(now, SECOND))).toEqual({ id: share.id, revoked: true, removedElements: 0, removedAssets: 0, purgedRequests: 0 });
    expect((await summaries(ref))[0]).toBe(`Revoked the edit link "Design review" of ${ref}`);
    await expect(open(share, after(now, 2 * SECOND))).rejects.toMatchObject(GONE);
    // A request that resolved just before the revoke cannot write after it.
    await expect(svc.shareApplyOps(resolved, "Reviewer", { ops: [guestNote()] }, after(now, 2 * SECOND))).rejects.toMatchObject(GONE);
    await expect(svc.shareUploadImage(resolved, "Reviewer", { data: png(), alt: "A screenshot" }, after(now, 2 * SECOND))).rejects.toMatchObject(GONE);

    // A second revoke changes nothing and logs nothing.
    const log = (await summaries(ref)).length;
    expect(await svc.revokeShare(OWNER, ref, share.id, {}, after(now, HOUR))).toMatchObject({ id: share.id, revoked: true });
    expect((await shareRow(share.id)).revokedAt).toEqual(after(now, SECOND));
    expect((await summaries(ref)).length).toBe(log);
    expect((await svc.getCanvas(OWNER, ref)).activeLinks).toBe(0);
  });

  it("end with their canvas: deleting it takes its links and pinned versions along", async () => {
    const { ref } = await shop();
    const plain = await editLink(ref);
    const frozen = await svc.createShare(OWNER, ref, { freeze: true });
    const resolved = await open(plain);
    await svc.archiveCanvas(OWNER, ref);
    expect(await svc.deleteCanvas(OWNER, ref)).toEqual({ ref, deleted: true });
    expect(await shareRow(plain.id)).toBeUndefined();
    expect(await shareRow(frozen.id)).toBeUndefined();
    for (const link of [plain, frozen]) await expect(open(link)).rejects.toMatchObject(GONE);
    // A request that resolved before the delete finds nothing to write to or read from.
    await expect(svc.shareApplyOps(resolved, null, { ops: [guestNote()] })).rejects.toMatchObject(GONE);
    await expect(svc.shareUploadImage(resolved, null, { data: png(), alt: "x" })).rejects.toMatchObject(GONE);
    expect((await svc.shareSnapshot(resolved)).elements).toEqual([]);
  });

  it("stop taking writes the moment they expire, also for a request that resolved in time", async () => {
    const { ref } = await shop();
    const now = new Date();
    const share = await editLink(ref, { expiresIn: 60 });
    await patchShare(share.id, { expiresAt: after(now, MINUTE) });
    const resolved = await open(share, after(now, 59 * SECOND));
    expect((await svc.shareApplyOps(resolved, null, { ops: [guestNote()] }, after(now, 59 * SECOND))).created).toHaveLength(1);
    const seq = (await canvasRow(ref)).seq;
    await expect(svc.shareApplyOps(resolved, null, { ops: [guestNote()] }, after(now, MINUTE))).rejects.toMatchObject(GONE);
    await expect(svc.shareUploadImage(resolved, null, { data: png(), alt: "x" }, after(now, MINUTE))).rejects.toMatchObject(GONE);
    expect((await canvasRow(ref)).seq).toBe(seq);
    // This instance now knows the link is dead and asks the database no more.
    const spy = vi.spyOn(database, "getDb");
    await expect(open(share, after(now, MINUTE + SECOND))).rejects.toMatchObject(GONE);
    expect(spy).not.toHaveBeenCalled();
  });

  it("with removeImages, removes what the link uploaded unless something else still needs it [184]", async () => {
    const { ref, space } = await shop();
    const second = await svc.createCanvas(OWNER, { spaceId: space.id, title: "Shop ideas" });
    const share = await editLink(ref);
    const other = await editLink(ref, { label: "Other link" });
    const up = async (link: { token: string }) => {
      const res = await svc.shareUploadImage(await open(link), "Reviewer", { data: png(), alt: "A screenshot", frame: "checkout-flow" });
      return res.elements!.find((e) => e.id === res.created[0]) as Extract<CanvasElement, { kind: "image" }>;
    };
    // One image is only in a named version by the time the link is revoked.
    const saved = await up(share);
    await svc.saveVersion(OWNER, ref, { label: "Kept" });
    await ops(OWNER, ref, [{ op: "remove", id: saved.id }]);
    // One stands alone with a connector on it, one is also on another canvas, one ends up in a comparison only.
    const [lone, shared, moved] = [await up(share), await up(share), await up(share)];
    const others = await up(other);
    const owners = await insertAsset(space.id);
    await ops(OWNER, ref, [image("own", owners), note("stays", { frame: "checkout-flow" }), { op: "set", id: "to-lone", kind: "connector", from: "stays", to: lone.id }]);
    await ops(OWNER, second.ref, [image("copy", shared.asset)]);
    await ops(OWNER, ref, [{ op: "set", id: "cmp", kind: "compare", before: { asset: owners, alt: "Before" }, after: { asset: moved.asset, alt: "After" } }]);
    await ops(OWNER, ref, [{ op: "remove", id: moved.id }]);

    // The list says which images a revoke can take along: those in store whose bytes came in through the link.
    const listed = new Map((await svc.listShares(OWNER, ref)).map((s) => [s.id, s.images]));
    expect(listed.get(share.id)).toMatchObject({ count: 4 });
    expect(listed.get(other.id)).toMatchObject({ count: 1 });
    // The same bytes again through the other link: they are stored already, so that link gains no image of its own.
    const again = await svc.shareUploadImage(await open(other), "Reviewer", { data: Buffer.from((await assetRow(lone.asset)).data), alt: "The same screenshot", frame: "checkout-flow" });
    expect((again.elements!.find((e) => e.id === again.created[0]) as Extract<CanvasElement, { kind: "image" }>).asset).toBe(lone.asset);
    const after2 = new Map((await svc.listShares(OWNER, ref)).map((s) => [s.id, s]));
    expect(after2.get(other.id)).toMatchObject({ images: { count: 1 }, uploadBytes: expect.any(Number) });
    expect(after2.get(other.id)!.uploadBytes).toBeGreaterThan(after2.get(other.id)!.images!.bytes);

    const res = await svc.revokeShare(OWNER, ref, share.id, { removeImages: true });
    // lone, shared and the comparison go, with the connector that ended on lone, and the other link's copy of lone.
    expect(res).toEqual({ id: share.id, revoked: true, removedElements: 5, removedAssets: 2, purgedRequests: 0 });
    expect([...(await liveById(ref)).keys()].sort()).toEqual(["checkout-flow", "co-why", others.id, "own", "stays"].sort());
    expect(await assetRow(lone.asset)).toBeUndefined();
    expect(await assetRow(moved.asset)).toBeUndefined();
    // Still on the other canvas, in the named version, or not this link's.
    for (const kept of [shared.asset, saved.asset, others.asset, owners]) expect(await assetRow(kept), String(kept)).toBeDefined();
    expect((await liveById(second.ref)).has("copy")).toBe(true);
    expect((await summaries(ref))[0]).toBe(`Revoked the edit link "Design review" of ${ref} and removed the images added through it`);
    await expect(open(share)).rejects.toMatchObject(GONE);

    // A view link has uploaded nothing, and a link without images removes nothing.
    const view = await svc.createShare(OWNER, ref);
    expect(await svc.revokeShare(OWNER, ref, view.id, { removeImages: true })).toEqual({ id: view.id, revoked: true, removedElements: 0, removedAssets: 0, purgedRequests: 0 });
    const empty = await editLink(ref);
    expect(await svc.revokeShare(OWNER, ref, empty.id, { removeImages: true })).toMatchObject({ removedElements: 0, removedAssets: 0 });
    // Without the flag the other link's image stays where it is.
    await svc.revokeShare(OWNER, ref, other.id);
    expect((await liveById(ref)).has(others.id)).toBe(true);
    expect((await assetRow(others.asset)).shareId).toBe(other.id);
  });

  it("is owner only, for a chat of the same Space too [136]", async () => {
    const { ref, claude } = await shop();
    const share = await svc.createShare(OWNER, ref);
    await expect(svc.listShares(claude, ref)).rejects.toMatchObject(OWNER_ONLY);
    await expect(svc.updateShare(claude, ref, share.id, { label: "Mine now" })).rejects.toMatchObject(OWNER_ONLY);
    await expect(svc.revokeShare(claude, ref, share.id)).rejects.toMatchObject(OWNER_ONLY);
    expect(await shareRow(share.id)).toMatchObject({ label: "", revokedAt: null });
  });
});

describe("what a share can do", () => {
  /** One canvas with an image, and a view, an edit and a frozen link to it. */
  async function linked() {
    const made = await shop();
    const asset = await insertAsset(made.space.id);
    await ops(made.claude, made.ref, [image("shot", asset, { frame: "checkout-flow" })]);
    const now = new Date();
    const view = await svc.createShare(OWNER, made.ref, { expiresIn: 3600 }, now);
    const edit = await svc.createShare(OWNER, made.ref, { mode: "edit", label: "Design review" }, now);
    const frozen = await svc.createShare(OWNER, made.ref, { freeze: true }, now);
    const seq = (await canvasRow(made.ref)).seq;
    return { ...made, asset, now, seq, links: { view, edit, frozen } };
  }
  const KINDS = ["view", "edit", "frozen"] as const;

  it("shareSnapshot: every link", async () => {
    const { links, now, seq } = await linked();
    for (const kind of KINDS) {
      const snap = await svc.shareSnapshot(await open(links[kind], now), now);
      expect(snap, kind).toMatchObject({ mode: kind === "edit" ? "edit" : "view", frozen: kind === "frozen", seq });
      expect(snap.elements.map((e) => e.id).sort(), kind).toEqual(["checkout-flow", "co-why", "shot"]);
    }
  });

  it("shareSeq: every link, and a frozen link always answers its version's seq", async () => {
    const { ref, links, now, seq } = await linked();
    for (const kind of KINDS) expect((await svc.shareSeq(await open(links[kind], now), now)).seq, kind).toBe(seq);
    await ops(OWNER, ref, [note("later")]);
    expect((await svc.shareSeq(await open(links.view, now), now)).seq).toBe(seq + 1);
    expect((await svc.shareSeq(await open(links.edit, now), now)).seq).toBe(seq + 1);
    expect(await svc.shareSeq(await open(links.frozen, now), now)).toEqual({ seq, mode: "view", expiresAt: null, expiresInSeconds: null });
  });

  it("shareChanges: view and edit links, never a frozen one", async () => {
    const { ref, links, now, seq } = await linked();
    await ops(OWNER, ref, [note("later")]);
    for (const kind of ["view", "edit"] as const) {
      const feed = await svc.shareChanges(await open(links[kind], now), seq);
      expect(feed, kind).toMatchObject({ seq: seq + 1, reset: false, removed: [] });
      expect(feed.elements.map((e) => e.id), kind).toEqual(["later"]);
    }
    await expect(svc.shareChanges(await open(links.frozen, now), 0)).rejects.toMatchObject(CANNOT);
  });

  it("shareAssetFile: every link", async () => {
    const { links, now, asset } = await linked();
    for (const kind of KINDS) {
      const file = await svc.shareAssetFile(await open(links[kind], now), asset, {}, now);
      expect(file, kind).toMatchObject({ notModified: false, contentType: "image/webp" });
      expect(file.notModified === false && file.data.length, kind).toBe(file.size);
    }
  });

  it("shareApplyOps: the edit link only [105]", async () => {
    const { ref, links, now } = await linked();
    const before = await storedRows(ref);
    for (const kind of ["view", "frozen"] as const) {
      await expect(svc.shareApplyOps(await open(links[kind], now), "Reviewer", { ops: [guestNote()] }, now), kind).rejects.toMatchObject(VIEW_ONLY);
      // Refused before the count: a view link has no write window.
      expect(await shareRow(links[kind].id), kind).toMatchObject({ writeCount: 0, writeDayCount: 0, writeWindowStart: null, lastWriteAt: null });
    }
    expect((await storedRows(ref)).size).toBe(before.size);
    const res = await svc.shareApplyOps(await open(links.edit, now), "Reviewer", { ops: [guestNote()] }, now);
    expect(res.created).toHaveLength(1);
    expect((await storedRows(ref)).size).toBe(before.size + 1);
  });

  it("shareUploadImage: the edit link only", async () => {
    const { ref, links, now } = await linked();
    const assets = async () => (await (await getDb()).select({ id: canvasAssets.id }).from(canvasAssets).where(isNotNull(canvasAssets.shareId))).length;
    const stored = await assets();
    for (const kind of ["view", "frozen"] as const) {
      await expect(svc.shareUploadImage(await open(links[kind], now), "Reviewer", { data: png(), alt: "A screenshot" }, now), kind).rejects.toMatchObject(VIEW_ONLY);
      expect(await shareRow(links[kind].id), kind).toMatchObject({ uploadCount: 0, uploadBytes: 0, uploadWindowStart: null });
    }
    expect(await assets()).toBe(stored);
    const res = await svc.shareUploadImage(await open(links.edit, now), "Reviewer", { data: png(), alt: "A screenshot" }, now);
    expect(res.created).toHaveLength(1);
    expect(await assets()).toBe(stored + 1);
    expect((await liveById(ref)).get(res.created[0])).toMatchObject({ kind: "image", alt: "A screenshot" });
  });

  it("an edit link that is frozen by a bad row still cannot write", async () => {
    const { links, now } = await linked();
    await patchShare(links.frozen.id, { mode: "edit" });
    const resolved = await open(links.frozen, now);
    await expect(svc.shareApplyOps(resolved, null, { ops: [guestNote()] }, now)).rejects.toMatchObject(VIEW_ONLY);
    await expect(svc.shareUploadImage(resolved, null, { data: png(), alt: "A screenshot" }, now)).rejects.toMatchObject(VIEW_ONLY);
    await expect(svc.shareChanges(resolved, 0)).rejects.toMatchObject(CANNOT);
  });
});

describe("what a share shows", () => {
  it("holds the canvas and nothing about where it lives or who the chats are", async () => {
    const { ref, space, claude } = await makeCanvas("Shop UI changes for the shop");
    await svc.updateCanvas(OWNER, ref, { description: "Before and after of each change." });
    const task = await svc.createTask(OWNER, { spaceId: space.id, title: "Checkout page" });
    await ops(claude, ref, [frame(task.ref, { x: 0, y: 0 }), note("co-why", { frame: task.ref })]);
    await ops(OWNER, ref, [note("mine", { frame: task.ref })]);
    const now = new Date();
    const share = await svc.createShare(OWNER, ref, { mode: "edit", label: "Private note about the client", expiresIn: 3600 }, now);
    const res = await svc.shareApplyOps(await open(share, now), "Reviewer", { ops: [guestNote({ frame: task.ref }), { op: "set", id: "co-why", text: "A guest changed this." }] }, now);

    const at = after(now, 10 * MINUTE);
    const snap = await svc.shareSnapshot(await open(share, at), at);
    expect(Object.keys(snap).sort()).toEqual(["description", "elements", "expiresAt", "expiresInSeconds", "frozen", "frozenAt", "mode", "seq", "title"]);
    expect(snap).toMatchObject({ title: "Shop UI changes for the shop", description: "Before and after of each change.", mode: "edit", frozen: false, expiresAt: share.expiresAt, expiresInSeconds: 3000 });
    expect(snap.seq).toBe((await canvasRow(ref)).seq);
    const byId = new Map(snap.elements.map((e) => [e.id, e]));
    // `task` is content and stays. Actors are owner, chat or the guest's full name.
    expect(byId.get(task.ref)).toMatchObject({ kind: "frame", task: task.ref, createdBy: "chat", updatedBy: "chat" });
    expect(byId.get("co-why")).toMatchObject({ text: "A guest changed this.", createdBy: "chat", updatedBy: "guest:Reviewer" });
    expect(byId.get("mine")).toMatchObject({ createdBy: "owner", updatedBy: "owner" });
    expect(byId.get(res.created[0])).toMatchObject({ createdBy: "guest:Reviewer", updatedBy: "guest:Reviewer" });

    await ops(claude, ref, [{ op: "remove", id: "mine" }]);
    const feed = await svc.shareChanges(await open(share, at), 0);
    // An edit link can ask, so its feed carries the marker of its own requests, a hash that names nothing. A view link's has none.
    expect(Object.keys(feed).sort()).toEqual(["canvas", "elements", "removed", "requests", "reset", "seq"]);
    expect(feed.requests).toEqual({ version: expect.stringMatching(/^[A-Za-z0-9_-]{16}$/) });
    expect(feed.requests).toEqual((await svc.shareSeq(await open(share, at), at)).requests);
    const viewOnly = await svc.createShare(OWNER, ref, { mode: "view", expiresIn: 3600 }, now);
    expect(Object.keys(await svc.shareChanges(await open(viewOnly, at), 0)).sort()).toEqual(["canvas", "elements", "removed", "reset", "seq"]);
    expect(feed.canvas).toEqual({ title: "Shop UI changes for the shop", description: "Before and after of each change." });
    expect(feed.removed).toEqual([{ id: "mine", seq: feed.seq, by: "chat" }]);

    const seq = await svc.shareSeq(await open(share, at), at);
    // An edit link can ask, so its seq also carries the marker of its requests (15.6): an opaque string.
    expect(seq).toEqual({ seq: feed.seq, mode: "edit", expiresAt: share.expiresAt, expiresInSeconds: 3000, requests: { version: expect.stringMatching(/^[A-Za-z0-9_-]{16}$/) } });
    for (const out of [snap, feed, seq, res]) {
      const text = JSON.stringify(out);
      for (const secret of [ref, space.id, space.key, space.name, "claude:shop", "Private note", share.id]) expect(text).not.toContain(secret);
    }
  });

  it("shareChanges follows the feed: since, reset, and one cheap answer when nothing changed", async () => {
    const { ref } = await shop();
    const share = await svc.createShare(OWNER, ref);
    const seq = (await canvasRow(ref)).seq;
    const resolved = await open(share);
    expect(await svc.shareChanges(resolved, seq)).toMatchObject({ seq, reset: false, elements: [], removed: [] });
    expect((await svc.shareChanges(resolved, seq + 5)).reset).toBe(true);
    expect((await svc.shareChanges(resolved, 0)).elements).toHaveLength(2);
    for (const bad of [-1, 1.5, "abc"])
      await expect(svc.shareChanges(resolved, bad as number)).rejects.toMatchObject({ status: 400, code: "invalid" });
    // A write that lands after the link was resolved is in the next poll, never skipped (5.10).
    await ops(OWNER, ref, [note("later")]);
    const stale = await svc.shareChanges(resolved, seq);
    expect(stale.seq).toBe(seq);
    expect((await svc.shareChanges(await open(share), stale.seq)).elements.map((e) => e.id)).toEqual(["later"]);
  });

  it("a frozen link keeps showing its version, with that version's images [104]", async () => {
    const { ref, space, claude } = await shop();
    const [old, newer] = [await insertAsset(space.id), await insertAsset(space.id)];
    await ops(claude, ref, [image("shot", old, { frame: "checkout-flow" })]);
    const now = new Date();
    const share = await svc.createShare(OWNER, ref, { freeze: true, expiresIn: 3600 }, now);
    const seq = (await canvasRow(ref)).seq;

    await svc.updateCanvas(OWNER, ref, { title: "Renamed since", description: "Changed since" });
    await ops(OWNER, ref, [{ op: "remove", id: "shot" }, { op: "set", id: "co-why", text: "Rewritten since" }, image("new-shot", newer)]);

    const resolved = await open(share, now);
    const snap = await svc.shareSnapshot(resolved, now);
    expect(snap).toMatchObject({ mode: "view", frozen: true, seq, expiresInSeconds: 3600 });
    expect(snap.title).not.toBe("Renamed since");
    expect(snap.description).toBe("");
    const byId = new Map(snap.elements.map((e) => [e.id, e]));
    expect([...byId.keys()].sort()).toEqual(["checkout-flow", "co-why", "shot"]);
    expect(byId.get("co-why")).toMatchObject({ text: "The old button was below the fold.", createdBy: "chat" });
    expect(await svc.shareSeq(resolved, now)).toMatchObject({ seq });

    // Its image check is the pinned version's, not the live canvas's.
    expect(await svc.shareAssetFile(resolved, old, {}, now)).toMatchObject({ notModified: false });
    await expect(svc.shareAssetFile(resolved, newer, {}, now)).rejects.toMatchObject(GONE);
    const live = await open(await svc.createShare(OWNER, ref), now);
    expect(await svc.shareAssetFile(live, newer, {}, now)).toMatchObject({ notModified: false });
    await expect(svc.shareAssetFile(live, old, {}, now)).rejects.toMatchObject(GONE);
  });

  it("reads a frozen snapshot through upgradeElement [191]", async () => {
    const { ref } = await shop();
    const db = await getDb();
    const c = await canvasRow(ref);
    const stored = { id: "old-note", kind: "note", frame: null, x: 0, y: 0, w: 280, h: 64, z: 1, locked: false, body: "Written before the rename", seq: 1, createdBy: "claude:shop", createdAt: "2026-12-24T09:40:00.000Z", updatedBy: "owner", updatedAt: "2026-12-24T10:15:00.000Z" };
    const data = { format: 1, title: "As it was", description: "", elements: [stored] } as unknown as VersionData;
    const [v] = await db
      .insert(canvasVersions)
      .values({ canvasId: c.id, seq: 1, label: "Old format", reason: "manual", actor: "owner", elementCount: 1, bytes: 300, data })
      .returning({ id: canvasVersions.id });
    const share = await svc.createShare(OWNER, ref, { versionId: v.id });
    const snap = await svc.shareSnapshot(await open(share));
    expect(snap).toMatchObject({ title: "As it was", seq: 1, frozen: true });
    expect(snap.elements).toEqual([expect.objectContaining({ id: "old-note", text: "Written before the rename", createdBy: "chat", updatedBy: "owner" })]);
    expect(snap.elements[0]).not.toHaveProperty("body");
  });

  it("shareSeq counts the expiry down from the server's clock and is held for 2 seconds", async () => {
    const { ref } = await shop();
    const now = new Date();
    const share = await svc.createShare(OWNER, ref, { expiresIn: 3600 }, now);
    const permanent = await svc.createShare(OWNER, ref, {}, now);
    expect(heldShareSeq(share.token, now)).toBeNull();
    expect(await svc.shareSeq(await open(permanent, now), now)).toMatchObject({ expiresAt: null, expiresInSeconds: null });

    const at = after(now, 59 * MINUTE + 30_500);
    const first = await svc.shareSeq(await open(share, at), at);
    expect(first).toEqual({ seq: (await canvasRow(ref)).seq, mode: "view", expiresAt: after(now, HOUR), expiresInSeconds: 30 });

    await ops(OWNER, ref, [note("later")]);
    const spy = vi.spyOn(database, "getDb");
    expect(heldShareSeq(share.token, after(at, 1999))).toEqual({ ...first, expiresInSeconds: 28 });
    expect(heldShareSeq(share.token, after(at, 2000))).toBeNull();
    expect(heldShareSeq(`${share.token}x`, at)).toBeNull();
    expect(heldShareSeq(shareToken(randomBase32(32)), at)).toBeNull();
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();

    // Nothing held outlives the link: not its expiry, not a revoke on this instance.
    await svc.shareSeq(await open(share, after(now, HOUR - 500)), after(now, HOUR - 500));
    expect(heldShareSeq(share.token, after(now, HOUR))).toBeNull();
    await svc.shareSeq(await open(permanent, now), now);
    expect(heldShareSeq(permanent.token, now)).not.toBeNull();
    await svc.revokeShare(OWNER, ref, permanent.id, {}, now);
    expect(heldShareSeq(permanent.token, now)).toBeNull();
  });
});

describe("shareAssetFile", () => {
  it("serves only an image that a live element of this canvas names [106]", async () => {
    const { ref, space, claude } = await shop();
    const second = await svc.createCanvas(OWNER, { spaceId: space.id, title: "Shop ideas" });
    const elsewhere = await makeCanvas();
    const [here, sibling, gone, foreign, unused] = [
      await insertAsset(space.id),
      await insertAsset(space.id),
      await insertAsset(space.id),
      await insertAsset(elsewhere.space.id),
      await insertAsset(space.id),
    ];
    await ops(claude, ref, [
      image("removed", gone),
      { op: "set", id: "cmp", kind: "compare", before: { asset: here, alt: "Before" }, after: { asset: here, alt: "After" } },
    ]);
    await ops(claude, ref, [{ op: "remove", id: "removed" }]);
    await ops(OWNER, second.ref, [image("other", sibling)]);
    await ops(OWNER, elsewhere.ref, [image("far", foreign)]);
    const resolved = await open(await svc.createShare(OWNER, ref));

    const file = await svc.shareAssetFile(resolved, here);
    expect(file).toMatchObject({ notModified: false, contentType: "image/webp", sha256: (await assetRow(here)).sha256 });
    // Another canvas of the Space, another Space, a tombstone, an unused upload, and ids that are no ids.
    for (const id of [sibling, foreign, gone, unused, 999_999, 0, -1, 1.5, Number.NaN, 3_000_000_000])
      await expect(svc.shareAssetFile(resolved, id), String(id)).rejects.toMatchObject(GONE);
  });

  it("answers 304 for a matching If-None-Match, after the same check and without counting bytes", async () => {
    const { ref, space, claude } = await shop();
    const [asset, unused] = [await insertAsset(space.id), await insertAsset(space.id)];
    await ops(claude, ref, [image("shot", asset)]);
    const share = await svc.createShare(OWNER, ref);
    const resolved = await open(share);
    const { sha256 } = await assetRow(asset);
    const cached = await svc.shareAssetFile(resolved, asset, { ifNoneMatch: `"${sha256}"` });
    expect(cached).toMatchObject({ notModified: true, sha256 });
    expect(cached).not.toHaveProperty("data");
    expect(await shareRow(share.id)).toMatchObject({ readBytes: 0, readWindowStart: null });
    expect(await svc.shareAssetFile(resolved, asset, { ifNoneMatch: '"something-else"' })).toMatchObject({ notModified: false });
    await expect(svc.shareAssetFile(resolved, unused, { ifNoneMatch: `"${(await assetRow(unused)).sha256}"` })).rejects.toMatchObject(GONE);
  });

  it("stops at 150 MB of image bytes an hour per link [202]", async () => {
    const { ref, space, claude } = await shop();
    const asset = await insertAsset(space.id);
    await ops(claude, ref, [image("shot", asset)]);
    const size = (await assetRow(asset)).size;
    const share = await svc.createShare(OWNER, ref);
    const now = new Date();

    // The first response is written at once, the next ones are added up in memory for 10 seconds.
    await svc.shareAssetFile(await open(share, now), asset, {}, now);
    expect(await shareRow(share.id)).toMatchObject({ readBytes: size, readWindowStart: now });
    await svc.shareAssetFile(await open(share, now), asset, {}, after(now, 3 * SECOND));
    await svc.shareAssetFile(await open(share, now), asset, {}, after(now, 9 * SECOND));
    expect((await shareRow(share.id)).readBytes).toBe(size);
    await svc.shareAssetFile(await open(share, now), asset, {}, after(now, 10 * SECOND));
    expect(await shareRow(share.id)).toMatchObject({ readBytes: 4 * size, readWindowStart: now });

    await patchShare(share.id, { readBytes: SHARE_ASSET_BYTES_PER_HOUR - size + 1 });
    const at = after(now, 20 * MINUTE);
    await expect(svc.shareAssetFile(await open(share, at), asset, {}, at)).rejects.toMatchObject({
      status: 429,
      code: "rate_limited",
      retryAfter: 40 * 60,
      message: "Too many images loaded through this link. Try again in 40 minutes.",
    });
    // Bytes that are only in memory count too: one more fits, the one after it does not.
    await patchShare(share.id, { readBytes: SHARE_ASSET_BYTES_PER_HOUR - 2 * size });
    await svc.shareAssetFile(await open(share, at), asset, {}, at);
    await svc.shareAssetFile(await open(share, at), asset, {}, after(at, SECOND));
    await expect(svc.shareAssetFile(await open(share, at), asset, {}, after(at, 2 * SECOND))).rejects.toMatchObject({ status: 429 });
    // A cached image costs nothing, and a new hour starts a new window.
    expect(await svc.shareAssetFile(await open(share, at), asset, { ifNoneMatch: "*" }, at)).toMatchObject({ notModified: true });
    const next = after(now, HOUR);
    expect(await svc.shareAssetFile(await open(share, next), asset, {}, next)).toMatchObject({ notModified: false });
    await svc.shareAssetFile(await open(share, next), asset, {}, after(next, 11 * SECOND));
    const row = await shareRow(share.id);
    expect(row.readWindowStart!.getTime()).toBeGreaterThanOrEqual(next.getTime());
    expect(row.readBytes).toBeLessThanOrEqual(3 * size);
  });
});

describe("guest ops", () => {
  it("applies set, remove and layout as guest:<name>, and answers with elements and without outline", async () => {
    const { ref, claude } = await shop();
    const share = await editLink(ref);
    const now = new Date();
    const added = guestNote({ frame: "checkout-flow" });
    const res = await svc.shareApplyOps(await open(share, now), "Reviewer", { ops: [added, { op: "set", id: "co-why", text: "Reworded" }, { op: "layout", frame: "checkout-flow" }] }, now);
    expect(Object.keys(res).sort()).toEqual(["created", "elements", "frames", "removed", "seq", "updated", "version", "warnings"]);
    expect(res).toMatchObject({ created: [added.id], removed: [], frames: ["checkout-flow"], version: null });
    expect(res.elements!.find((e) => e.id === added.id)).toMatchObject({ kind: "note", createdBy: "guest:Reviewer", updatedBy: "guest:Reviewer" });
    expect(res.elements!.find((e) => e.id === "co-why")).toMatchObject({ text: "Reworded", createdBy: "chat", updatedBy: "guest:Reviewer" });
    const rows = await storedRows(ref);
    expect(rows.get(added.id)).toMatchObject({ createdBy: "guest:Reviewer", frame: "checkout-flow" });
    expect(rows.get("co-why")).toMatchObject({ createdBy: "claude:shop", updatedBy: "guest:Reviewer" });
    expect((await canvasRow(ref)).updatedBy).toBe("guest:Reviewer");

    const removed = await svc.shareApplyOps(await open(share, now), "Reviewer", { ops: [{ op: "remove", id: added.id }] }, now);
    expect(removed).toMatchObject({ removed: [added.id], created: [], elements: [] });
    // A chat sees who removed it, a guest of the link sees it too.
    expect((await svc.getChanges(claude, ref, res.seq)).removed).toEqual([{ id: added.id, seq: removed.seq, by: "guest:Reviewer" }]);
  });

  it("takes a strict body: ops and nothing else", async () => {
    const { ref } = await shop();
    const resolved = await open(await editLink(ref));
    const seq = (await canvasRow(ref)).seq;
    for (const body of [{ ops: [guestNote()], if_seq: 1 }, { ops: [guestNote()], ifSeq: 1 }, { ops: [guestNote()], summary: "Hello" }, { ops: [guestNote()], force: true }])
      await expect(svc.shareApplyOps(resolved, null, body), JSON.stringify(Object.keys(body))).rejects.toMatchObject({ status: 400, code: "invalid", extra: { rule: "unknown_field" } });
    for (const body of [null, [], "ops", {}, { ops: [] }, { ops: "set" }]) await expect(svc.shareApplyOps(resolved, null, body)).rejects.toMatchObject({ status: 400, code: "invalid" });
    await expect(svc.shareApplyOps(resolved, null, { ops: Array.from({ length: 51 }, () => guestNote()) })).rejects.toMatchObject({ status: 400, message: "A batch can hold at most 50 ops; this one has 51." });
    await expect(
      svc.shareApplyOps(resolved, null, { ops: [frame(generateId("frame")), { op: "layout", frame: "checkout-flow" }, { op: "layout" }] }),
    ).rejects.toMatchObject({ status: 400, message: "A batch can hold at most 1 graph and layout ops." });
    expect((await canvasRow(ref)).seq).toBe(seq);
  });

  it("refuses graph, a flow layout, task and a changed lock with 403", async () => {
    const { ref, space } = await shop();
    const task = await svc.createTask(OWNER, { spaceId: space.id, title: "Checkout page" });
    await ops(OWNER, ref, [frame("linked", { task: task.ref }), note("locked-note", { locked: true }), frame("shut", { locked: true }), note("inside", { frame: "shut" })]);
    const resolved = await open(await editLink(ref));
    const seq = (await canvasRow(ref)).seq;
    const send = (list: unknown[]) => svc.shareApplyOps(resolved, "Reviewer", { ops: list });

    await expect(send([{ op: "graph", frame: "checkout-flow", nodes: [{ id: "a", label: "A" }], edges: [] }])).rejects.toMatchObject({ ...OP_CANNOT, extra: { rule: "not_allowed", op: 1 } });
    await expect(send([frame(generateId("frame"), { layout: "flow" })])).rejects.toMatchObject(OP_CANNOT);
    await expect(send([{ op: "set", id: "checkout-flow", layout: "flow" }])).rejects.toMatchObject(OP_CANNOT);

    // `task` with a ref that exists, one that does not, and null: all the same, before any lookup [197].
    for (const value of [task.ref, "T-99999", null, "not a ref"]) {
      await expect(send([frame(generateId("frame"), { task: value })]), String(value)).rejects.toMatchObject(OP_CANNOT);
      await expect(send([{ op: "set", id: "linked", task: value }]), String(value)).rejects.toMatchObject(OP_CANNOT);
      await expect(send([{ op: "set", id: generateId("compare"), kind: "compare", task: value, before: { asset: 1, alt: "a" }, after: { asset: 1, alt: "b" } }])).rejects.toMatchObject(OP_CANNOT);
    }
    // The stored task stays when a guest changes other fields, and no chip appears on other tasks.
    await send([{ op: "set", id: "linked", title: "Renamed by a guest" }]);
    expect((await liveById(ref)).get("linked")).toMatchObject({ title: "Renamed by a guest", task: task.ref });

    const lock = { status: 403, code: "forbidden" };
    await expect(send([guestNote({ locked: true })])).rejects.toMatchObject(lock);
    await expect(send([{ op: "set", id: "co-why", locked: true }])).rejects.toMatchObject(lock);
    await expect(send([{ op: "set", id: "locked-note", locked: false }])).rejects.toMatchObject(lock);
    // Locked things are protected as for a chat, cascades included.
    const locked = { status: 409, code: "conflict" };
    await expect(send([{ op: "set", id: "locked-note", text: "Mine" }])).rejects.toMatchObject(locked);
    await expect(send([{ op: "remove", id: "locked-note" }])).rejects.toMatchObject(locked);
    await expect(send([guestNote({ frame: "shut" })])).rejects.toMatchObject(locked);
    await expect(send([{ op: "set", id: "inside", text: "Mine" }])).rejects.toMatchObject(locked);
    await expect(send([{ op: "remove", id: "shut" }])).rejects.toMatchObject(locked);
    await expect(send([{ op: "layout", frame: "shut" }])).rejects.toMatchObject(locked);
    expect((await canvasRow(ref)).seq).toBe(seq + 1);
  });

  it("creates only generated ids of the right kind, or the id of a tombstone [198]", async () => {
    const { ref, claude } = await shop();
    await ops(claude, ref, [note("t12-why"), note("gone")]);
    await ops(claude, ref, [{ op: "remove", id: "gone" }]);
    const resolved = await open(await editLink(ref));
    const send = (list: unknown[]) => svc.shareApplyOps(resolved, "Reviewer", { ops: list });
    const refused = { status: 400, code: "invalid", message: expect.stringContaining("This link can only create elements with generated ids."), extra: { rule: "guest_id" } };
    for (const id of ["T-13", "cmp-T-13", "my-note", generateId("shape"), "note-ABCDEFGHIJ", "note-abc"])
      await expect(send([note(id)]), id).rejects.toMatchObject(refused);
    expect((await liveById(ref)).has("T-13")).toBe(false);

    // No id at all: the server draws one. "Put back" brings a removed element back under its own id.
    const drawn = await send([{ op: "set", kind: "note", text: "No id" }]);
    expect(drawn.created[0]).toMatch(/^note-[a-z2-7]{10}$/);
    const back = await send([note("gone", { text: "Put back" })]);
    expect(back.created).toEqual(["gone"]);
    expect((await storedRows(ref)).get("gone")).toMatchObject({ createdBy: "claude:shop", updatedBy: "guest:Reviewer", deletedAt: null });
    // An existing element can be changed under any id.
    expect((await send([{ op: "set", id: "t12-why", text: "Edited" }])).updated).toEqual(["t12-why"]);
  });

  it("names only images of this canvas, or one a guest removed since the link was made [107, 196]", async () => {
    const { ref, space, claude } = await shop();
    const second = await svc.createCanvas(OWNER, { spaceId: space.id, title: "Shop ideas" });
    const [here, sibling, deleted, unused, later, early] = [
      await insertAsset(space.id),
      await insertAsset(space.id),
      await insertAsset(space.id),
      await insertAsset(space.id),
      await insertAsset(space.id),
      await insertAsset(space.id),
    ];
    await ops(claude, ref, [image("shot", here), image("old", deleted), image("late", later), image("first", early)]);
    await ops(OWNER, second.ref, [image("other", sibling)]);
    const base = new Date(Date.now() + MINUTE);
    // The owner deleted one image before any link existed. A guest of an older link removed another.
    await ops(OWNER, ref, [{ op: "remove", id: "old" }]);
    const older = await editLink(ref, { label: "Older link" });
    await patchShare(older.id, { createdAt: base });
    await svc.shareApplyOps(await open(older, after(base, MINUTE)), "Earlier guest", { ops: [{ op: "remove", id: "first" }] }, after(base, MINUTE));

    const share = await editLink(ref);
    await patchShare(share.id, { createdAt: after(base, HOUR) });
    const now = after(base, 2 * HOUR);
    const send = async (list: unknown[], at = now, link = share) => svc.shareApplyOps(await open(link, at), "Reviewer", { ops: list }, at);
    const missing = (id: number) => ({ status: 400, code: "invalid", message: expect.stringContaining(`asset ${id} not found`), extra: { rule: "asset_missing" } });

    // Another canvas of the Space, the owner's deleted image, an upload nothing names, an id that was never used,
    // and what a guest removed before this link was made.
    for (const id of [sibling, deleted, unused, 999_999, early]) {
      await expect(send([image(generateId("image"), id)]), String(id)).rejects.toMatchObject(missing(id));
      await expect(send([{ op: "set", id: "shot", asset: id }]), String(id)).rejects.toMatchObject(missing(id));
      await expect(
        send([{ op: "set", id: generateId("compare"), kind: "compare", before: { asset: here, alt: "Before" }, after: { asset: id, alt: "After" } }]),
        String(id),
      ).rejects.toMatchObject(missing(id));
    }
    // The older link was there when its guest removed that image, so it can put it back.
    expect((await send([image("first", early)], now, older)).created).toEqual(["first"]);

    // An image that is on the canvas can be used again, and a guest can undo a guest's removal of it.
    expect((await send([image(generateId("image"), here)])).created).toHaveLength(1);
    await send([{ op: "remove", id: "late" }], after(now, MINUTE));
    expect((await send([image("late", later)], after(now, 2 * MINUTE))).created).toEqual(["late"]);
    // The same removal by the owner is final for a guest.
    await ops(OWNER, ref, [{ op: "remove", id: "late" }], {}, { now: after(now, 3 * MINUTE) });
    const rows = await storedRows(ref);
    expect(rows.get("late")).toMatchObject({ updatedBy: "owner", deletedAt: after(now, 3 * MINUTE) });
    await expect(send([image("late", later)], after(now, 4 * MINUTE))).rejects.toMatchObject(missing(later));
    await expect(send([image(generateId("image"), later)], after(now, 4 * MINUTE))).rejects.toMatchObject(missing(later));
  });

  it("counts every write request, failed ones included: the 61st in a minute is 429 [109, 199]", async () => {
    const { ref } = await shop();
    const share = await editLink(ref);
    const now = new Date();
    const resolved = await open(share, now);
    const seq = (await canvasRow(ref)).seq;
    // Sixty requests that all fail validation.
    for (let i = 0; i < 60; i++)
      await expect(svc.shareApplyOps(resolved, "Reviewer", { ops: [{ op: "set", id: "nope" }] }, after(now, i * 500))).rejects.toMatchObject({ status: 404 });
    expect(await shareRow(share.id)).toMatchObject({ writeCount: 60, writeDayCount: 60, writeWindowStart: now, writeDayStart: now, lastWriteAt: null });

    const limited = { status: 429, code: "rate_limited", message: "Too many changes through this link. Try again in 20 seconds.", retryAfter: 20 };
    await expect(svc.shareApplyOps(resolved, "Reviewer", { ops: [guestNote()] }, after(now, 40 * SECOND))).rejects.toMatchObject(limited);
    await expect(svc.shareApplyOps(resolved, "Reviewer", "not even a body", after(now, 59 * SECOND))).rejects.toMatchObject({ status: 429, retryAfter: 1 });
    expect((await canvasRow(ref)).seq).toBe(seq);
    expect((await shareRow(share.id)).writeCount).toBe(62);

    // A minute after the window began, a new one starts at 1.
    const res = await svc.shareApplyOps(resolved, "Reviewer", { ops: [guestNote()] }, after(now, MINUTE));
    expect(res.created).toHaveLength(1);
    expect(await shareRow(share.id)).toMatchObject({ writeCount: 1, writeWindowStart: after(now, MINUTE), writeDayCount: 63, writeDayStart: now });
  });

  it("stops at 3,000 write requests in 24 hours", async () => {
    const { ref } = await shop();
    const share = await editLink(ref);
    const now = new Date();
    const resolved = await open(share, now);
    await patchShare(share.id, { writeDayStart: now, writeDayCount: GUEST_WRITES_PER_DAY - 1, writeWindowStart: now, writeCount: 5 });
    expect((await svc.shareApplyOps(resolved, null, { ops: [guestNote()] }, after(now, 2 * HOUR))).created).toHaveLength(1);
    await expect(svc.shareApplyOps(resolved, null, { ops: [guestNote()] }, after(now, 6 * HOUR))).rejects.toMatchObject({
      status: 429,
      code: "rate_limited",
      message: "Too many changes through this link today. Try again in 18 hours.",
      retryAfter: 18 * 3600,
    });
    expect((await svc.shareApplyOps(resolved, null, { ops: [guestNote()] }, after(now, DAY))).created).toHaveLength(1);
    expect(await shareRow(share.id)).toMatchObject({ writeDayCount: 1, writeDayStart: after(now, DAY) });
  });

  it("takes one guest_edit version and writes one activity row per link and hour", async () => {
    const { ref } = await shop();
    const share = await editLink(ref);
    const now = new Date();
    const send = async (at: Date, list: unknown[] = [guestNote()]) => svc.shareApplyOps(await open(share, at), "Reviewer", { ops: list }, at);
    const log = (await summaries(ref)).length;

    // A write that changes nothing takes no version and leaves the last write alone.
    await send(now, [{ op: "remove", id: generateId("note") }]);
    expect(await versionRows(ref)).toEqual([]);
    expect((await shareRow(share.id)).lastWriteAt).toBeNull();

    await send(now);
    const [first] = await versionRows(ref);
    expect(first).toMatchObject({ reason: "guest_edit", label: null, actor: "guest:Reviewer", elementCount: 2 });
    expect((await shareRow(share.id)).lastWriteAt).toEqual(now);
    expect((await svc.listActivity(OWNER, { entityRef: ref })).items[0]).toMatchObject({ actor: "guest:Reviewer", summary: `guest:Reviewer edited ${ref} through the link "Design review"` });

    await send(after(now, 30 * MINUTE));
    await send(after(now, 90 * MINUTE));
    expect(await versionRows(ref)).toHaveLength(1);
    expect((await summaries(ref)).length).toBe(log + 1);
    // More than an hour of quiet, then a write: a second copy.
    await send(after(now, 151 * MINUTE));
    expect((await versionRows(ref)).map((v) => v.reason)).toEqual(["guest_edit", "guest_edit"]);
    expect((await summaries(ref)).length).toBe(log + 2);
    // Another link has its own hour.
    const other = await editLink(ref, { label: "Second link" });
    await svc.shareApplyOps(await open(other, after(now, 152 * MINUTE)), null, { ops: [guestNote()] }, after(now, 152 * MINUTE));
    expect(await versionRows(ref)).toHaveLength(3);
    expect((await summaries(ref))[0]).toBe(`guest:guest edited ${ref} through the link "Second link"`);
  });

  it("thirty guest batches that each remove 21 elements leave the first guest_edit version and every other automatic version in place [110]", async () => {
    const { ref } = await shop();
    const grid = (prefix: string, n: number) => Array.from({ length: n }, (_, i) => note(`${prefix}${i}`, { x: (i % 30) * 300, y: 600 + Math.floor(i / 30) * 100 }));
    for (let b = 0; b < 5; b++) await ops(OWNER, ref, grid(`b${b}-`, 199), {}, { outline: false });
    // Two automatic versions from the owner's own bulk removals.
    await ops(OWNER, ref, [{ op: "remove", ids: Array.from({ length: 21 }, (_, i) => `b0-${i}`) }], {}, { outline: false });
    await ops(OWNER, ref, [{ op: "remove", ids: Array.from({ length: 21 }, (_, i) => `b1-${i}`) }], {}, { outline: false });
    const before = await versionRows(ref);
    expect(before.map((v) => v.reason)).toEqual(["bulk_remove", "bulk_remove"]);

    const share = await editLink(ref);
    const now = new Date();
    const liveBefore = (await liveById(ref)).size;
    const doomed = [...(await liveById(ref)).keys()].filter((id) => /^b\d-/.test(id));
    for (let i = 0; i < 30; i++) {
      const at = after(now, i * 1500);
      const res = await svc.shareApplyOps(await open(share, at), "Reviewer", { ops: [{ op: "remove", ids: doomed.slice(i * 21, i * 21 + 21) }] }, at);
      expect(res.removed).toHaveLength(21);
      expect(res.version).toBeNull();
    }
    expect((await liveById(ref)).size).toBe(liveBefore - 630);
    const versions = await versionRows(ref);
    // No bulk_remove version for a guest: only the copy from before the link's first write.
    expect(versions.map((v) => [v.id, v.reason])).toEqual([...before.map((v) => [v.id, v.reason]), [versions[2].id, "guest_edit"]]);
    expect(versions[2]).toMatchObject({ elementCount: liveBefore, actor: "guest:Reviewer" });

    // The owner restores what the guest removed.
    const restored = await svc.restoreVersion(OWNER, ref, versions[2].id);
    expect(restored.restored).toHaveLength(630);
    expect((await liveById(ref)).size).toBe(liveBefore);
  });

  it("runs the asset cleanup after a guest's write pruned a version", async () => {
    const { ref, space } = await shop();
    const share = await editLink(ref);
    const now = new Date();
    const c = await canvasRow(ref);
    const db = await getDb();
    // Ten automatic versions from a month ago. The oldest is the only thing that still names `orphan`.
    const [orphan, kept] = [await insertAsset(space.id), await insertAsset(space.id)];
    await db.update(canvasAssets).set({ touchedAt: after(now, -25 * HOUR) }).where(eq(canvasAssets.spaceId, space.id));
    const at = (i: number) => after(now, -30 * DAY + i * MINUTE);
    const shot = (asset: number, when: Date) =>
      ({ id: "old-shot", kind: "image", frame: null, x: 0, y: 0, w: 320, h: 240, z: 1, locked: false, asset, alt: "Checkout page with the Pay button", seq: 0, createdBy: "owner", createdAt: when.toISOString(), updatedBy: "owner", updatedAt: when.toISOString() }) as CanvasElement;
    for (let i = 0; i < 10; i++) {
      const data: VersionData = { format: 1, title: c.title, description: "", elements: [shot(i === 0 ? orphan : kept, at(i))] };
      await db.insert(canvasVersions).values({ canvasId: c.id, seq: 0, label: null, reason: "layout", actor: "owner", elementCount: 1, bytes: JSON.stringify(data).length, data, createdAt: at(i) });
    }
    const oldest = (await versionRows(ref))[0].id;

    // The copy taken before the guest's first write is the 11th automatic version, so the oldest goes.
    const res = await svc.shareApplyOps(await open(share, now), "Reviewer", { ops: [guestNote()] }, now);
    expect(res.created).toHaveLength(1);
    const versions = await versionRows(ref);
    expect(versions).toHaveLength(10);
    expect(versions.map((v) => v.id)).not.toContain(oldest);
    expect(versions.at(-1)).toMatchObject({ reason: "guest_edit" });
    // After the commit, in its own transaction: the image nothing names any more is deleted, the other stays.
    expect(await assetRow(orphan)).toBeUndefined();
    expect(await assetRow(kept)).toBeDefined();
  });

  it("cleans the guest's name to one line of letters, digits, spaces and . _ ' - [111, 112]", () => {
    const enc = encodeURIComponent;
    expect(guestActor("Reviewer")).toBe("guest:Reviewer");
    expect(guestActor(enc("Café O'Clock-Team Jr. 2_b"))).toBe("guest:Café O'Clock-Team Jr. 2_b");
    expect(guestActor(enc("  many   spaces\tand\ttabs  "))).toBe("guest:many spaces and tabs");
    // Any script, with the marks its letters carry. A mark needs a letter to sit on, and at most 3 stack.
    for (const name of ["访客二", "मेहमान", "ผู้เยี่ยมชม", "ضَيْف", "Åtta"]) expect(guestActor(enc(name)), name).toBe(`guest:${name}`);
    expect(guestActor(enc("A\u030atta"))).toBe("guest:Åtta");
    expect(guestActor(enc("\u0301\u0301 a\u0300\u0301\u0302\u0303\u0304\u0305b .\u0301"))).toBe("guest:\u00e0\u0301\u0302\u0303b .");
    // 80 characters with a line break, a colon, a bidi override and a zero-width joiner.
    const long = guestActor(enc(`owner:\u202e admin\r\n${"x".repeat(40)}\u200d<script>${"y".repeat(30)}`));
    expect(long).toBe(`guest:owner admin ${"x".repeat(28)}`);
    expect([...long.slice("guest:".length)]).toHaveLength(40);
    expect(long).not.toMatch(/[\r\n\u202e\u200d<>]/u);
    expect(long.slice("guest:".length)).not.toContain(":");
    // Never the owner, never a chat, never empty, never the link's label.
    expect(guestActor("owner")).toBe("guest:owner");
    expect(guestActor("guest:claude:shop")).toBe("guest:guestclaudeshop");
    expect(guestActor(enc("\u0000\u0007\u001b[31m"))).toBe("guest:31m");
    for (const empty of [null, undefined, "", "   ", enc("\u200b\u202e"), enc(":::"), "%", "%E0%A4%A", "%FF", enc("😀😀")]) expect(guestActor(empty), String(empty)).toBe("guest:guest");
    expect(guestActor(enc("😀 Guest two"))).toBe("guest:Guest two");
    expect(guestActor(enc("a".repeat(39) + " b"))).toBe(`guest:${"a".repeat(39)}`);
  });

  it("records guest:owner and guest:guest as guests, never as the owner or under the link's label [112]", async () => {
    const { ref } = await shop();
    await ops(OWNER, ref, [note("locked-note", { locked: true })]);
    const share = await editLink(ref, { label: "Design review" });
    const resolved = await open(share);
    const asOwner = await svc.shareApplyOps(resolved, "owner", { ops: [guestNote()] });
    expect((await storedRows(ref)).get(asOwner.created[0])).toMatchObject({ createdBy: "guest:owner" });
    // The name buys nothing: locks still hold, and the lock itself cannot be changed.
    await expect(svc.shareApplyOps(resolved, "owner", { ops: [{ op: "set", id: "locked-note", text: "x" }] })).rejects.toMatchObject({ status: 409 });
    await expect(svc.shareApplyOps(resolved, "owner", { ops: [{ op: "set", id: "locked-note", locked: false }] })).rejects.toMatchObject({ status: 403 });
    const unnamed = await svc.shareApplyOps(resolved, null, { ops: [guestNote()] });
    expect((await storedRows(ref)).get(unnamed.created[0])).toMatchObject({ createdBy: "guest:guest" });
    expect(unnamed.elements![0].createdBy).toBe("guest:guest");
  });

  it("builds no message that holds the ref or the Space [200]", async () => {
    const { ref, space } = await shop();
    const grid = (prefix: string, n: number) => Array.from({ length: n }, (_, i) => note(`${prefix}${i}`, { x: (i % 30) * 300, y: 600 + Math.floor(i / 30) * 100 }));
    for (let b = 0; b < 5; b++) await ops(OWNER, ref, grid(`b${b}-`, 199), {}, { outline: false });
    await ops(OWNER, ref, [note("locked-note", { locked: true })], {}, { outline: false });
    expect((await liveById(ref)).size).toBe(998);
    const share = await editLink(ref);
    const resolved = await open(share);
    const messages: string[] = [];
    const failing = async (list: unknown[]) => {
      const err = await svc.shareApplyOps(resolved, "Reviewer", { ops: list }).then(
        () => null,
        (e: Error) => e,
      );
      expect(err, JSON.stringify(list).slice(0, 80)).toBeInstanceOf(Error);
      messages.push(err!.message);
      return err!.message;
    };

    expect(await failing(Array.from({ length: 14 }, () => guestNote({ x: 0, y: 0 })))).toBe(
      "This canvas would have 1,012 elements; the limit is 1,000. Remove some or start a new canvas.",
    );
    await failing([{ op: "set", id: "nope", text: "x" }]);
    await failing([guestNote({ frame: "no-such-frame" })]);
    await failing([{ op: "layout", frame: "no-such-frame" }]);
    await failing([image(generateId("image"), 424_242)]);
    await failing([{ op: "set", id: "locked-note", text: "x" }]);
    await failing([{ op: "set", id: "CO-WHY", text: "x" }]);
    await failing([note("T-13")]);
    await failing([{ op: "set", id: "co-why", colour: "red" }]);
    await failing([{ op: "set", id: "co-why", text: "x".repeat(10_001) }]);
    await failing([{ op: "graph", frame: "checkout-flow", nodes: [], edges: [] }]);
    const warned = await svc.shareApplyOps(resolved, "Reviewer", { ops: [{ op: "remove", id: "never-there" }, guestNote({ x: 0, y: 0 })] });
    expect(warned.warnings.map((w) => w.code)).toContain("already_removed");
    messages.push(JSON.stringify(warned));

    await svc.archiveCanvas(OWNER, ref);
    expect(await failing([guestNote()])).toBe("Link not available");
    await svc.restoreCanvas(OWNER, ref);
    const upload = await svc.shareUploadImage(resolved, "Reviewer", { data: png(), alt: "A screenshot", frame: "no-such-frame" }).catch((e: Error) => e.message);
    messages.push(String(upload));

    expect(messages).toHaveLength(14);
    for (const m of messages) {
      expect(m).not.toMatch(/CV-\d+/);
      expect(m).not.toContain(space.id);
      expect(m).not.toMatch(/sp_[a-z2-7]{10}/);
    }
    expect(messages.filter((m) => m.includes("this canvas") || m.includes("This canvas")).length).toBeGreaterThan(3);
  });
});

describe("guest uploads", () => {
  it("store the image and create its element in one step", async () => {
    const { ref, space } = await shop();
    const share = await editLink(ref);
    const now = new Date();
    const id = generateId("image");
    const data = png(800, 600, 5000);
    const res = await svc.shareUploadImage(await open(share, now), "Reviewer", { data, filename: "pay button.png", alt: "Pay button under the total", id, frame: "checkout-flow", x: "24", y: 80 }, now);

    expect(Object.keys(res).sort()).toEqual(["created", "elements", "frames", "removed", "seq", "updated", "version", "warnings"]);
    expect(res).toMatchObject({ created: [id], frames: ["checkout-flow"], version: null });
    const el = res.elements!.find((e) => e.id === id) as Extract<CanvasElement, { kind: "image" }>;
    expect(el).toMatchObject({ kind: "image", frame: "checkout-flow", x: 24, y: 80, w: 640, h: 480, alt: "Pay button under the total", createdBy: "guest:Reviewer" });
    expect(await assetRow(el.asset)).toMatchObject({ spaceId: space.id, shareId: share.id, createdBy: "guest:Reviewer", size: 5000, width: 800, height: 600, contentType: "image/png", createdAt: now });
    expect(await shareRow(share.id)).toMatchObject({ uploadBytes: 5000, uploadCount: 1, uploadWindowStart: now, lastWriteAt: now, writeCount: 0 });
    // The owner's list carries it, so the Share dialog knows when to offer "Also remove the images" (8.11).
    expect((await svc.listShares(OWNER, ref)).find((l) => l.id === share.id)).toMatchObject({ uploadBytes: 5000 });
    // The first write of the hour through the link: the copy from before it exists.
    expect((await versionRows(ref)).map((v) => v.reason)).toEqual(["guest_edit"]);
    // The guest can read what it uploaded, and use it again.
    expect(await svc.shareAssetFile(await open(share, now), el.asset, {}, now)).toMatchObject({ notModified: false, size: 5000 });
    expect((await svc.shareApplyOps(await open(share, now), "Reviewer", { ops: [image(generateId("image"), el.asset)] }, now)).created).toHaveLength(1);

    // Without an id the server draws one, and without a frame the image is loose.
    const loose = await svc.shareUploadImage(await open(share, now), null, { data: png(), alt: "Another one" }, now);
    expect(loose.created[0]).toMatch(/^image-[a-z2-7]{10}$/);
    expect(loose.elements![0]).toMatchObject({ frame: null, createdBy: "guest:guest" });
    expect((await shareRow(share.id)).uploadBytes).toBe(5000 + 64);
  });

  it("refuse what a link may not send, and store nothing then [108]", async () => {
    const { ref } = await shop();
    const share = await editLink(ref);
    const resolved = await open(share);
    const assets = async () => (await (await getDb()).select({ id: canvasAssets.id }).from(canvasAssets)).length;
    const stored = await assets();
    const up = (input: Record<string, unknown>) => svc.shareUploadImage(resolved, "Reviewer", { alt: "A screenshot", ...input } as never);
    const bad = (message: string | RegExp) => ({ status: 400, code: "invalid", message: typeof message === "string" ? message : expect.stringMatching(message) });

    await expect(up({ data: png(1440, 900, 1_677_722) })).rejects.toMatchObject(bad("The image is 1.6 MB; the limit on this link is 1 MB."));
    await expect(up({ data: png(1440, 900, 1_048_577) })).rejects.toMatchObject(bad(/limit on this link is 1 MB/));
    await expect(up({ data: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"/>') })).rejects.toMatchObject(bad("SVG cannot be uploaded through a share link"));
    await expect(up({ data: png(5000, 5000) })).rejects.toMatchObject(bad("The image is 5000 x 5000 px (25 MP); the limit is 16 MP."));
    await expect(up({ data: png(12_000, 100) })).rejects.toMatchObject(bad(/limit is 10000 px a side/));
    const noSize = Buffer.alloc(40);
    Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]).copy(noSize);
    await expect(up({ data: noSize })).rejects.toMatchObject(bad("The image size could not be read. Save it again as PNG, JPEG or WebP."));
    await expect(up({ data: png(0, 0) })).rejects.toMatchObject(bad("The image size could not be read. Save it again as PNG, JPEG or WebP."));
    await expect(up({ data: Buffer.from("plain text") })).rejects.toMatchObject(bad(/Only PNG, JPEG, GIF or WebP/));
    await expect(up({ data: Buffer.alloc(0) })).rejects.toMatchObject(bad("The file is empty"));
    // Fields beside the file.
    await expect(up({ data: png(), alt: "" })).rejects.toMatchObject({ status: 400 });
    await expect(up({ data: png(), alt: undefined })).rejects.toMatchObject({ status: 400 });
    await expect(up({ data: png(), x: 10 })).rejects.toMatchObject(bad(/send both x and y/));
    await expect(up({ data: png(), id: "not an id" })).rejects.toMatchObject({ status: 400 });
    // These fail inside the transaction, after the bytes were written: the image is rolled back with the element.
    await expect(up({ data: png(), id: "T-13" })).rejects.toMatchObject(bad(/This link can only create elements with generated ids/));
    await expect(up({ data: png(), id: generateId("note") })).rejects.toMatchObject(bad(/generated ids/));
    await expect(up({ data: png(), frame: "no-such-frame" })).rejects.toMatchObject({ status: 400 });
    await expect(up({ data: png(), id: "co-why" })).rejects.toMatchObject({ status: 409, code: "conflict" });

    expect(await assets()).toBe(stored);
    expect(await shareRow(share.id)).toMatchObject({ uploadBytes: 0, uploadCount: 17, lastWriteAt: null });
    expect(await versionRows(ref)).toEqual([]);
  });

  it("count upload requests, failed ones included: the 21st in ten minutes is 429", async () => {
    const { ref } = await shop();
    const share = await editLink(ref);
    const now = new Date();
    const resolved = await open(share, now);
    for (let i = 0; i < 19; i++)
      await expect(svc.shareUploadImage(resolved, null, { data: Buffer.from("nope"), alt: "x" }, after(now, i * SECOND))).rejects.toMatchObject({ status: 400 });
    expect((await svc.shareUploadImage(resolved, null, { data: png(), alt: "The 20th" }, after(now, 5 * MINUTE))).created).toHaveLength(1);
    await expect(svc.shareUploadImage(resolved, null, { data: png(), alt: "The 21st" }, after(now, 6 * MINUTE))).rejects.toMatchObject({
      status: 429,
      code: "rate_limited",
      message: "Too many uploads through this link. Try again in 4 minutes.",
      retryAfter: 240,
    });
    expect(await shareRow(share.id)).toMatchObject({ uploadCount: 21, uploadWindowStart: now });
    // Ten minutes after the window began, a new one starts. Uploads have their own count, apart from writes.
    expect((await svc.shareUploadImage(resolved, null, { data: png(), alt: "Next window" }, after(now, 10 * MINUTE))).created).toHaveLength(1);
    expect(await shareRow(share.id)).toMatchObject({ uploadCount: 1, uploadWindowStart: after(now, 10 * MINUTE), writeCount: 0 });
  });

  it("stop at 20 MB over the life of the link", async () => {
    const { ref } = await shop();
    const share = await editLink(ref);
    const resolved = await open(share);
    await patchShare(share.id, { uploadBytes: GUEST_UPLOAD_BYTES_PER_LINK - 1000 });
    await expect(svc.shareUploadImage(resolved, null, { data: png(100, 100, 1001), alt: "One byte too many" })).rejects.toMatchObject({
      status: 400,
      code: "invalid",
      message: "This link has used its 20 MB of uploads.",
    });
    expect((await svc.shareUploadImage(resolved, null, { data: png(100, 100, 1000), alt: "Just fits" })).created).toHaveLength(1);
    expect((await shareRow(share.id)).uploadBytes).toBe(GUEST_UPLOAD_BYTES_PER_LINK);
    await expect(svc.shareUploadImage(resolved, null, { data: png(), alt: "Full" })).rejects.toMatchObject({ message: "This link has used its 20 MB of uploads." });
  });

  it("are refused while the image store is above the guest ceiling", async () => {
    const { ref, space } = await shop();
    const share = await editLink(ref);
    const resolved = await open(share);
    const db = await getDb();
    const filler = Buffer.from(`filler ${++salt}`);
    const [row] = await db
      .insert(canvasAssets)
      .values({ spaceId: space.id, sha256: "f".repeat(64), contentType: "image/png", size: GUEST_STORAGE_CEILING - 100, filename: "filler.png", data: filler, createdBy: "owner" })
      .returning({ id: canvasAssets.id });
    try {
      await expect(svc.shareUploadImage(resolved, null, { data: png(100, 100, 4000), alt: "Too much" })).rejects.toMatchObject({
        status: 400,
        code: "invalid",
        message: "Image storage is nearly full. Ask the owner.",
      });
      expect((await shareRow(share.id)).uploadBytes).toBe(0);
      // The owner still has the last 60 MB.
      expect((await svc.addCanvasAsset(OWNER, ref, { data: png(100, 100, 4000) })).reused).toBe(false);
    } finally {
      await db.delete(canvasAssets).where(eq(canvasAssets.id, row.id));
    }
    expect((await svc.shareUploadImage(resolved, null, { data: png(100, 100, 4000), alt: "Room again" })).created).toHaveLength(1);
  });

  it("return the element that is there when a retry sends the same id and image [201]", async () => {
    const { ref } = await shop();
    const share = await editLink(ref);
    const now = new Date();
    const id = generateId("image");
    const data = png(800, 600, 3000);
    const first = await svc.shareUploadImage(await open(share, now), "Reviewer", { data, alt: "Pay button", id, frame: "checkout-flow" }, now);
    const seq = (await canvasRow(ref)).seq;

    const again = await svc.shareUploadImage(await open(share, now), "Reviewer", { data, alt: "Pay button", id, frame: "checkout-flow" }, after(now, SECOND));
    expect(again).toMatchObject({ seq, created: [], updated: [], removed: [], frames: ["checkout-flow"], version: null });
    expect(again.elements).toEqual([first.elements!.find((e) => e.id === id)]);
    expect((await canvasRow(ref)).seq).toBe(seq);
    expect([...(await liveById(ref)).values()].filter((e) => e.kind === "image")).toHaveLength(1);
    // The bytes count once, the request counts twice.
    expect(await shareRow(share.id)).toMatchObject({ uploadBytes: 3000, uploadCount: 2 });

    // The same id with another picture is not a retry, and replaces nothing.
    await expect(svc.shareUploadImage(await open(share, now), "Reviewer", { data: png(), alt: "Other", id }, now)).rejects.toMatchObject({
      status: 409,
      code: "conflict",
      message: "An element with this id is already on this canvas. Send a new generated id.",
    });
    expect((await liveById(ref)).get(id)).toMatchObject({ alt: "Pay button" });
    // The same picture under a new id is a second element on one stored image, and counts again.
    const second = await svc.shareUploadImage(await open(share, now), "Reviewer", { data, alt: "Pay button again" }, now);
    expect((second.elements![0] as { asset: number }).asset).toBe((first.elements!.find((e) => e.id === id) as unknown as { asset: number }).asset);
    expect((await shareRow(share.id)).uploadBytes).toBe(6000);
  });

  it("reuse an image the Space already holds, which keeps its owner", async () => {
    const { ref, claude } = await shop();
    const data = png(640, 480, 2000);
    const owned = await svc.addCanvasAsset(claude, ref, { data });
    const share = await editLink(ref);
    const res = await svc.shareUploadImage(await open(share), "Reviewer", { data, alt: "The same picture" });
    expect((res.elements![0] as { asset: number }).asset).toBe(owned.asset);
    expect(await assetRow(owned.asset)).toMatchObject({ shareId: null, createdBy: "claude:shop" });
    expect((await shareRow(share.id)).uploadBytes).toBe(2000);
    // The link has no image of its own, so revoking it with its images removes nothing.
    expect(await svc.revokeShare(OWNER, ref, share.id, { removeImages: true })).toMatchObject({ removedElements: 0, removedAssets: 0 });
    expect(await assetRow(owned.asset)).toBeDefined();
  });
});

describe("a share reaches one canvas", () => {
  it("has no function that takes a Space, an Access or a ref", async () => {
    const { ref, space } = await shop();
    const second = await svc.createCanvas(OWNER, { spaceId: space.id, title: "Shop ideas" });
    await ops(OWNER, second.ref, [note("secret", { text: "Other canvas" })]);
    const task = await svc.createTask(OWNER, { spaceId: space.id, title: "Checkout page" });
    const share = await editLink(ref);
    const resolved = await open(share);

    // Whatever a guest sends, the write lands on the link's canvas.
    const res = await svc.shareApplyOps(resolved, "Reviewer", { ops: [guestNote()] });
    expect((await liveById(ref)).has(res.created[0])).toBe(true);
    expect((await liveById(second.ref)).size).toBe(1);
    await expect(svc.shareApplyOps(resolved, "Reviewer", { ops: [{ op: "set", id: "secret", text: "Mine" }] })).rejects.toMatchObject({ status: 404 });
    // A resolved share with a swapped canvas row is caught: the share row must belong to that canvas.
    const other = await canvasRow(second.ref);
    await expect(svc.shareApplyOps({ ...resolved, canvas: other }, "Reviewer", { ops: [guestNote()] })).rejects.toMatchObject(GONE);
    await expect(svc.shareUploadImage({ ...resolved, canvas: other }, "Reviewer", { data: png(), alt: "x" })).rejects.toMatchObject(GONE);
    expect((await liveById(second.ref)).size).toBe(1);

    const everything = JSON.stringify([await svc.shareSnapshot(resolved), await svc.shareChanges(resolved, 0), await svc.shareSeq(resolved)]);
    for (const hidden of ["Other canvas", second.ref, task.ref, "Checkout page", space.id]) expect(everything).not.toContain(hidden);
    const assetsOfOthers = await (await getDb())
      .select({ id: canvasAssets.id })
      .from(canvasAssets)
      .where(and(eq(canvasAssets.spaceId, space.id), isNotNull(canvasAssets.shareId)));
    expect(assetsOfOthers).toEqual([]);
  });
});

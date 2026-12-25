import { eq } from "drizzle-orm";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as snapshotRoute from "@/app/api/share/[token]/route";
import * as assetRoute from "@/app/api/share/[token]/assets/[id]/route";
import * as uploadRoute from "@/app/api/share/[token]/assets/route";
import * as changesRoute from "@/app/api/share/[token]/changes/route";
import * as opsRoute from "@/app/api/share/[token]/ops/route";
import * as seqRoute from "@/app/api/share/[token]/seq/route";
import { forgetShareUnits, spendShareUnits } from "@/app/api/share/_lib/limit";
import { generateId } from "@/lib/canvas/ids";
import {
  GUEST_MAX_OPS_BODY_BYTES,
  GUEST_WRITES_PER_MINUTE,
  MAX_ELEMENTS_PER_CANVAS,
  MAX_FRAMES_PER_CANVAS,
  MAX_NOTE_TEXT,
  SHARE_UNIT_COST,
  SHARE_UNITS_PER_MINUTE,
} from "@/lib/canvas/limits";
import type { CanvasElement } from "@/lib/types";
import { getDb } from "@/server/db";
import { canvasAssets, canvasShares } from "@/server/db/schema";
import { Invalid } from "@/server/errors";
import * as svc from "@/server/service";
import * as shares from "@/server/service/canvas-shares";
import { insertAsset, liveById, makeCanvas, ops } from "@/server/service/canvas-test-helpers";
import { OWNER, setupTestDb } from "@/server/service/test-helpers";
import { callRaw } from "./helpers";

setupTestDb();

afterEach(() => {
  shares.forgetShareMemory();
  forgetShareUnits();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

const GONE = '{"error":{"code":"not_found","message":"Link not available"}}';
const LABEL = "Design review";
const CHAT = "claude:shop";
const TITLE = "Checkout page changes";

type Sent = { query?: Record<string, string>; headers?: Record<string, string>; json?: unknown; body?: BodyInit; id?: string | number };
type Handler = unknown;

/** A request to `/api/share/<token><path>`. A text body gets its `Content-Length`, as an HTTP client sends it. */
function request(method: string, token: string, path = "", o: Sent = {}): Request {
  const url = new URL(`http://localhost/api/share/${token}${path}`);
  for (const [k, v] of Object.entries(o.query ?? {})) url.searchParams.set(k, v);
  const headers = new Headers();
  let body = o.body;
  if (o.json !== undefined) {
    body = JSON.stringify(o.json);
    headers.set("content-type", "application/json");
  }
  if (typeof body === "string") headers.set("content-length", String(Buffer.byteLength(body)));
  for (const [k, v] of Object.entries(o.headers ?? {})) headers.set(k, v);
  return new Request(url, { method, headers, body });
}

type Answer = { res: Response; status: number; text: string; body: any }; // eslint-disable-line @typescript-eslint/no-explicit-any

async function send(handler: Handler, method: string, token: string, path = "", o: Sent = {}): Promise<Answer> {
  const res = await callRaw(handler, request(method, token, path, o), { token, ...(o.id === undefined ? {} : { id: String(o.id) }) });
  const text = await res.text();
  return { res, status: res.status, text, body: (res.headers.get("content-type") ?? "").includes("json") ? JSON.parse(text) : null };
}

const snapshot = (token: string, o: Sent = {}) => send(snapshotRoute.GET, "GET", token, "", o);
const seq = (token: string, o: Sent = {}) => send(seqRoute.GET, "GET", token, "/seq", o);
const changes = (token: string, since: string | number = 0, o: Sent = {}) =>
  send(changesRoute.GET, "GET", token, "/changes", { ...o, query: { since: String(since) } });
const asset = (token: string, id: number, o: Sent = {}) => send(assetRoute.GET, "GET", token, `/assets/${id}`, { ...o, id });
const write = (token: string, list: unknown[], o: Sent = {}) => send(opsRoute.POST, "POST", token, "/ops", { json: { ops: list }, ...o });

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

/** A multipart upload as a browser sends it, with the length of the encoded form. */
async function upload(token: string, fields: Record<string, string>, file?: { data: Uint8Array; name?: string }, headers: Record<string, string> = {}) {
  const form = new FormData();
  for (const [k, v] of Object.entries(fields)) form.set(k, v);
  if (file) form.set("file", new File([new Uint8Array(file.data)], file.name ?? "shot.png"));
  const encoded = new Response(form);
  const bytes = Buffer.from(await encoded.arrayBuffer());
  return send(uploadRoute.POST, "POST", token, "/assets", {
    body: bytes,
    headers: { "content-type": encoded.headers.get("content-type")!, "content-length": String(bytes.length), ...headers },
  });
}

const note = (id: string, extra: Record<string, unknown> = {}) => ({ op: "set", id, kind: "note", text: "Why the button moved", ...extra });
const guestNote = (extra: Record<string, unknown> = {}) => ({ op: "set", id: generateId("note"), kind: "note", text: "Looks right to me.", ...extra });

/**
 * A canvas in a "Shop" Space that a chat filled: a frame for a task, a note, and an image. `label`
 * is the owner's private note on the link.
 */
async function shared(input: Parameters<typeof svc.createShare>[2] = {}) {
  const made = await makeCanvas(TITLE);
  const image = await insertAsset(made.space.id);
  await ops(made.claude, made.ref, [
    { op: "set", id: "T-12", kind: "frame", title: "Checkout page" },
    note("why", { frame: "T-12" }),
    { op: "set", id: "after", kind: "image", frame: "T-12", asset: image, alt: "Checkout page with the Pay button" },
  ]);
  const share = await svc.createShare(OWNER, made.ref, { label: LABEL, ...input });
  return { ...made, image, share, token: share.token };
}

/** An image of the same Space that only another canvas shows. */
async function onAnotherCanvas(s: { space: { id: string }; claude: Parameters<typeof ops>[0] }): Promise<number> {
  const other = await svc.createCanvas(OWNER, { spaceId: s.space.id, title: "Returns page changes" });
  const id = await insertAsset(s.space.id);
  await ops(s.claude, other.ref, [{ op: "set", id: "theirs", kind: "image", asset: id, alt: "Returns page" }]);
  return id;
}

const patchShare = async (id: string, set: Partial<typeof canvasShares.$inferInsert>) => {
  await (await getDb()).update(canvasShares).set(set).where(eq(canvasShares.id, id));
};

/** Nothing of the owner's side: the ref, the Space, the link's label, a chat's name. */
function expectPublic(text: string, made: { ref: string; space: { id: string; name: string; key?: string } }) {
  expect(text).not.toMatch(/CV-\d+/);
  expect(text).not.toContain(made.ref);
  expect(text).not.toContain(made.space.id);
  expect(text).not.toContain(made.space.name);
  expect(text).not.toMatch(/sp_[a-z2-7]{10}/);
  expect(text).not.toMatch(/sk_[a-z2-7]+/);
  expect(text).not.toContain(LABEL);
  expect(text).not.toContain(CHAT);
}

function expectJsonHeaders(res: Response) {
  expect(res.headers.get("cache-control")).toBe("private, no-store");
  expect(res.headers.get("x-robots-tag")).toBe("noindex, nofollow");
  expect(res.headers.get("access-control-allow-origin")).toBeNull();
}

describe("a view link", () => {
  it("reads the canvas, its seq, its changes and its images", async () => {
    const s = await shared({ expiresIn: 3600 });

    const snap = await snapshot(s.token);
    expect(snap.status).toBe(200);
    expectJsonHeaders(snap.res);
    expect(Object.keys(snap.body)).toEqual(["title", "description", "mode", "frozen", "frozenAt", "expiresAt", "expiresInSeconds", "seq", "elements"]);
    expect(snap.body).toMatchObject({ title: TITLE, mode: "view", frozen: false, frozenAt: null, seq: 1 });
    expect(snap.body.elements.map((e: CanvasElement) => e.id).sort()).toEqual(["T-12", "after", "why"]);
    expect(new Set(snap.body.elements.map((e: CanvasElement) => e.createdBy))).toEqual(new Set(["chat"]));

    const cur = await seq(s.token);
    expect(cur.status).toBe(200);
    expectJsonHeaders(cur.res);
    expect(Object.keys(cur.body)).toEqual(["seq", "mode", "expiresAt", "expiresInSeconds"]);
    expect(cur.body).toMatchObject({ seq: 1, mode: "view" });

    await ops(s.claude, s.ref, [note("more", { frame: "T-12" }), { op: "remove", id: "why" }]);
    const feed = await changes(s.token, 1);
    expect(feed.status).toBe(200);
    expectJsonHeaders(feed.res);
    expect(feed.body.canvas).toEqual({ title: TITLE, description: "" });
    expect(feed.body.seq).toBe(2);
    expect(feed.body.elements.map((e: CanvasElement) => e.id)).toContain("more");
    expect(feed.body.removed).toEqual([{ id: "why", seq: 2, by: "chat" }]);

    for (const a of [snap, cur, feed]) expectPublic(a.text, s);
  });

  it("refuses every write with 403", async () => {
    const s = await shared();
    const w = await write(s.token, [guestNote()]);
    expect(w.status).toBe(403);
    expect(w.body.error).toMatchObject({ code: "forbidden", message: "This link is view only" });
    expectJsonHeaders(w.res);
    const u = await upload(s.token, { alt: "A screenshot", id: generateId("image") }, { data: png() });
    expect(u.status).toBe(403);
    expect(u.body.error.message).toBe("This link is view only");
    expect((await liveById(s.ref)).size).toBe(3);
  });

  it("answers 400 for a since that is not a whole number", async () => {
    const s = await shared();
    for (const since of ["", "abc", "1e3", "-1", "1.5"]) {
      const r = await changes(s.token, since);
      expect(r.status).toBe(400);
      expect(r.body.error.code).toBe("invalid");
      expectPublic(r.text, s);
    }
  });
});

describe("an edit link", () => {
  it("writes ops as guest:<name> and answers with the elements, without an outline or a version", async () => {
    const s = await shared({ mode: "edit" });
    const op = guestNote();
    const w = await write(s.token, [op], { headers: { "x-guest-name": encodeURIComponent("Zoë Reviewer") } });
    expect(w.status).toBe(200);
    expectJsonHeaders(w.res);
    expect(w.body).toMatchObject({ seq: 2, created: [op.id], version: null });
    expect(w.body).not.toHaveProperty("outline");
    expect(w.body.elements).toHaveLength(1);
    expect(w.body.elements[0]).toMatchObject({ id: op.id, text: "Looks right to me.", createdBy: "guest:Zoë Reviewer" });
    expectPublic(w.text, s);

    const snap = await snapshot(s.token);
    expect(snap.body).toMatchObject({ mode: "edit", seq: 2 });
    expect((await seq(s.token)).body).toMatchObject({ mode: "edit", seq: 2 });
    expect((await changes(s.token, 1)).body.elements.map((e: CanvasElement) => e.id)).toEqual([op.id]);
  });

  it("never takes the owner's name, a chat's name or the link's label for a guest [112]", async () => {
    const s = await shared({ mode: "edit" });
    const asOwner = guestNote();
    const unnamed = guestNote();
    const disguised = guestNote();
    await write(s.token, [asOwner], { headers: { "x-guest-name": "owner" } });
    await write(s.token, [unnamed]);
    await write(s.token, [disguised], { headers: { "x-guest-name": encodeURIComponent("chat:\u202Eowner\n") + "x".repeat(80) } });
    const live = await liveById(s.ref);
    expect(live.get(asOwner.id)?.createdBy).toBe("guest:owner");
    expect(live.get(unnamed.id)?.createdBy).toBe("guest:guest");
    const name = live.get(disguised.id)!.createdBy;
    expect(name).toMatch(/^guest:chatowner x*$/);
    expect([...name.slice("guest:".length)].length).toBeLessThanOrEqual(40);
  });

  it("stores an uploaded image with its element in one step, and a repeat adds nothing [201]", async () => {
    const s = await shared({ mode: "edit" });
    const id = generateId("image");
    const data = png(800, 600);
    const first = await upload(s.token, { alt: "The new footer", id, frame: "T-12", caption: "ignored" }, { data, name: "footer.png" }, { "x-guest-name": "Reviewer" });
    expect(first.status).toBe(201);
    expectJsonHeaders(first.res);
    expect(first.body).toMatchObject({ created: [id], version: null });
    const el = first.body.elements[0];
    expect(el).toMatchObject({ id, kind: "image", frame: "T-12", alt: "The new footer", createdBy: "guest:Reviewer" });
    expectPublic(first.text, s);

    const again = await upload(s.token, { alt: "The new footer", id, frame: "T-12" }, { data, name: "footer.png" }, { "x-guest-name": "Reviewer" });
    expect(again.status).toBe(201);
    expect(again.body.created).toEqual([]);
    expect(again.body.elements[0]).toMatchObject({ id, asset: el.asset });
    const [row] = await (await getDb()).select().from(canvasShares).where(eq(canvasShares.id, s.share.id));
    expect(Number(row.uploadBytes)).toBe(data.length);

    const file = await callRaw(assetRoute.GET, request("GET", s.token, `/assets/${el.asset}`), { token: s.token, id: String(el.asset) });
    expect(file.status).toBe(200);
    expect(Buffer.from(await file.arrayBuffer()).equals(data)).toBe(true);
  });

  it("refuses an image that is too large, an SVG, too many pixels and a size that cannot be read [108]", async () => {
    const s = await shared({ mode: "edit" });
    const fields = () => ({ alt: "A screenshot", id: generateId("image") });

    const big = await upload(s.token, fields(), { data: png(1440, 900, Math.round(1.6 * 1024 * 1024)) });
    expect(big.status).toBe(400);
    expect(big.body.error.message).toBe("The image is 1.6 MB; the limit on this link is 1 MB.");
    const justOver = await upload(s.token, fields(), { data: png(1440, 900, 1024 * 1024 + 1) });
    expect(justOver.status).toBe(400);
    expect(justOver.body.error.message).toMatch(/the limit on this link is 1 MB/);

    const svg = await upload(s.token, fields(), { data: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"/>'), name: "logo.svg" });
    expect(svg.status).toBe(400);
    expect(svg.body.error.message).toBe("SVG cannot be uploaded through a share link");

    const wide = await upload(s.token, fields(), { data: png(5000, 5000) });
    expect(wide.status).toBe(400);
    expect(wide.body.error.message).toMatch(/the limit is 16 MP/);

    const unreadable = await upload(s.token, fields(), { data: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]) });
    expect(unreadable.status).toBe(400);
    expect(unreadable.body.error.message).toBe("The image size could not be read. Save it again as PNG, JPEG or WebP.");

    const noFile = await upload(s.token, fields());
    expect(noFile.status).toBe(400);
    expect(noFile.body.error.message).toBe('Send the image in a form field named "file"');
    const notAForm = await send(uploadRoute.POST, "POST", s.token, "/assets", { json: { alt: "x" } });
    expect(notAForm.status).toBe(400);
    expect(notAForm.body.error.message).toBe("Content-Type must be multipart/form-data");

    for (const a of [big, justOver, svg, wide, unreadable, noFile, notAForm]) expectPublic(a.text, s);
    expect((await liveById(s.ref)).size).toBe(3);
  });

  it("takes a strict {ops} body as application/json only", async () => {
    const s = await shared({ mode: "edit" });
    for (const extra of [{ if_seq: 1 }, { summary: "Tidied" }, { ifSeq: 1 }, { space_id: s.space.id }]) {
      const r = await send(opsRoute.POST, "POST", s.token, "/ops", { json: { ops: [guestNote()], ...extra } });
      expect(r.status).toBe(400);
      expect(r.body.error).toMatchObject({ code: "invalid", rule: "unknown_field" });
      expectPublic(r.text, s);
    }
    const body = JSON.stringify({ ops: [guestNote()] });
    for (const type of ["text/plain", "application/x-www-form-urlencoded", "multipart/form-data; boundary=x"]) {
      const r = await send(opsRoute.POST, "POST", s.token, "/ops", { body, headers: { "content-type": type } });
      expect(r.status).toBe(400);
      expect(r.body.error.message).toBe("Content-Type must be application/json");
    }
    const noType = await callRaw(
      opsRoute.POST,
      new Request(`http://localhost/api/share/${s.token}/ops`, { method: "POST", body: new TextEncoder().encode(body), headers: { "content-length": String(body.length) } }),
      { token: s.token },
    );
    expect(noType.status).toBe(400);
    const badJson = await send(opsRoute.POST, "POST", s.token, "/ops", { body: '{"ops": [', headers: { "content-type": "application/json" } });
    expect(badJson.status).toBe(400);
    expect(badJson.body.error.message).toBe("Body must be valid JSON");
    const withCharset = await send(opsRoute.POST, "POST", s.token, "/ops", { body, headers: { "content-type": "application/json; charset=utf-8" } });
    expect(withCharset.status).toBe(200);
    expect((await liveById(s.ref)).size).toBe(4);
  });

  it("refuses a missing or oversized Content-Length before the body is read", async () => {
    const s = await shared({ mode: "edit" });
    const url = `http://localhost/api/share/${s.token}/ops`;
    const body = JSON.stringify({ ops: [guestNote()] });

    const missing = new Request(url, { method: "POST", body, headers: { "content-type": "application/json" } });
    expect(missing.headers.get("content-length")).toBeNull();
    const m = await callRaw(opsRoute.POST, missing, { token: s.token });
    expect(m.status).toBe(400);
    expect((await m.json()).error).toMatchObject({ code: "invalid", message: "Send a Content-Length header with the request body." });
    expect(missing.bodyUsed).toBe(false);

    for (const length of ["abc", "-5", "1.5", ""]) {
      const bad = new Request(url, { method: "POST", body, headers: { "content-type": "application/json", "content-length": length } });
      expect((await callRaw(opsRoute.POST, bad, { token: s.token })).status).toBe(400);
      expect(bad.bodyUsed).toBe(false);
    }

    const over = new Request(url, { method: "POST", body, headers: { "content-type": "application/json", "content-length": "307200" } });
    const o = await callRaw(opsRoute.POST, over, { token: s.token });
    expect(o.status).toBe(400);
    expect((await o.json()).error).toMatchObject({ code: "invalid", rule: "body_too_large", message: "The request body is 300 KB; the limit is 256 KB." });
    expect(over.bodyUsed).toBe(false);

    // A body longer than it declared is cut off at the limit as well.
    const lying = new Request(url, {
      method: "POST",
      body: JSON.stringify({ ops: [guestNote({ text: "x".repeat(GUEST_MAX_OPS_BODY_BYTES) })] }),
      headers: { "content-type": "application/json", "content-length": "100" },
    });
    const l = await callRaw(opsRoute.POST, lying, { token: s.token });
    expect(l.status).toBe(400);
    expect((await l.json()).error.rule).toBe("body_too_large");

    const upload = new Request(`http://localhost/api/share/${s.token}/assets`, { method: "POST", body: "x", headers: { "content-type": "multipart/form-data; boundary=x" } });
    expect((await callRaw(uploadRoute.POST, upload, { token: s.token })).status).toBe(400);
    expect(upload.bodyUsed).toBe(false);

    const exact = await write(s.token, [guestNote()]);
    expect(exact.status).toBe(200);
    expect((await liveById(s.ref)).size).toBe(4);
  });

  it("answers 400 for text the database cannot store [150]", async () => {
    const s = await shared({ mode: "edit" });
    for (const text of ["a\u0000b", "a\ud800b"]) {
      const r = await write(s.token, [guestNote({ text })]);
      expect(r.status).toBe(400);
      expect(r.body.error.code).toBe("invalid");
      expect(r.body.error.message).toMatch(/holds a character that cannot be stored/);
    }
  });

  it("answers 400, never 500, for a body nested deeper than any batch", async () => {
    const s = await shared({ mode: "edit" });
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const deep = [
      `{"ops":${"[".repeat(20_000)}${"]".repeat(20_000)}}`,
      `{"ops":[${'{"a":'.repeat(20_000)}1${"}".repeat(20_000)}]}`,
      `{"ops":${"[".repeat(33)}`,
    ];
    for (const body of deep) {
      const r = await send(opsRoute.POST, "POST", s.token, "/ops", { body, headers: { "content-type": "application/json" } });
      expect(r.status).toBe(400);
      expect(r.body.error).toEqual({ code: "invalid", message: "The body is nested too deeply." });
    }
    expect(logged).not.toHaveBeenCalled();
    // Brackets inside text are text.
    const text = `${"[{".repeat(200)} \\" ${"}]".repeat(10)}`;
    const ok = await write(s.token, [guestNote({ text })]);
    expect(ok.status).toBe(200);
    expect(ok.body.elements[0].text).toBe(text);
  });

  it("names no ref and no Space in any error of an op [200]", async () => {
    const s = await shared({ mode: "edit" });
    const elsewhere = await onAnotherCanvas(s);
    const task = await svc.createTask(OWNER, { title: "Move the Pay button", spaceId: s.space.id });
    await ops(OWNER, s.ref, [note("fixed", { locked: true }), { op: "set", id: "pinned", kind: "frame", title: "Pinned", locked: true }, note("inside", { frame: "pinned" })]);

    const cases: { name: string; ops: unknown[]; status: number; code: string; message?: string | RegExp }[] = [
      { name: "unknown op", ops: [{ op: "add", id: generateId("note") }], status: 400, code: "invalid", message: /unknown op "add"/ },
      { name: "unknown field", ops: [guestNote({ colour: "red" })], status: 400, code: "invalid", message: /unknown field "colour" for kind note/ },
      { name: "bad value", ops: [{ op: "set", id: generateId("shape"), kind: "shape", label: "Pay", color: "#ff0000" }], status: 400, code: "invalid", message: /color must be one of/ },
      { name: "x without y", ops: [guestNote({ x: 10 })], status: 400, code: "invalid", message: /send both x and y, or neither/ },
      { name: "text over the limit", ops: [guestNote({ text: "x".repeat(MAX_NOTE_TEXT + 1) })], status: 400, code: "invalid", message: /text must be at most 10,000 characters/ },
      { name: "an id that is not generated [198]", ops: [note("T-13")], status: 400, code: "invalid", message: /This link can only create elements with generated ids\./ },
      { name: "the reserved id", ops: [note("none")], status: 400, code: "invalid" },
      { name: "a frame that is missing", ops: [guestNote({ frame: "nowhere" })], status: 400, code: "invalid" },
      { name: "an asset this canvas does not name [107]", ops: [{ op: "set", id: generateId("image"), kind: "image", asset: elsewhere, alt: "Theirs" }], status: 400, code: "invalid", message: new RegExp(`asset ${elsewhere} not found`) },
      { name: "a kind change", ops: [{ op: "set", id: "why", kind: "shape", label: "Why" }], status: 400, code: "invalid", message: /cannot change kind from note to shape/ },
      { name: "51 ops", ops: Array.from({ length: 51 }, () => guestNote()), status: 400, code: "invalid", message: /A batch can hold at most 50 ops; this one has 51\./ },
      { name: "two layout ops", ops: [{ op: "layout", frame: "T-12" }, { op: "layout", frame: "pinned" }], status: 400, code: "invalid", message: /at most 1 graph and layout op/ },
      { name: "no ops", ops: [], status: 400, code: "invalid" },
      { name: "an unknown id without a kind", ops: [{ op: "set", id: "ghost", text: "Boo" }], status: 404, code: "not_found", message: /"ghost"/ },
      { name: "a locked element", ops: [{ op: "set", id: "fixed", text: "Changed" }], status: 409, code: "conflict", message: /locked by the owner/ },
      { name: "removing a locked element", ops: [{ op: "remove", id: "fixed" }], status: 409, code: "conflict" },
      { name: "an element in a locked frame", ops: [{ op: "set", id: "inside", text: "Changed" }], status: 409, code: "conflict" },
      { name: "removing a locked frame", ops: [{ op: "remove", id: "pinned" }], status: 409, code: "conflict" },
      { name: "an id that differs by case", ops: [{ op: "set", id: "WHY", kind: "note", text: "Again" }], status: 409, code: "conflict" },
      { name: "a changed lock", ops: [guestNote({ locked: true })], status: 403, code: "forbidden" },
      { name: "a task that exists [197]", ops: [{ op: "set", id: "T-12", task: task.ref }], status: 403, code: "forbidden", message: /This link cannot do that/ },
      { name: "a task that does not exist [197]", ops: [{ op: "set", id: "T-12", task: "T-99999" }], status: 403, code: "forbidden", message: /This link cannot do that/ },
      { name: "a task set to null", ops: [{ op: "set", id: "T-12", task: null }], status: 403, code: "forbidden", message: /This link cannot do that/ },
      { name: "a graph op", ops: [{ op: "graph", frame: "flow", nodes: [{ id: "a", label: "A" }], edges: [] }], status: 403, code: "forbidden", message: /This link cannot do that/ },
    ];
    const before = (await seq(s.token)).body.seq;
    for (const c of cases) {
      const r = await write(s.token, c.ops);
      expect([c.name, r.status, r.body.error.code]).toEqual([c.name, c.status, c.code]);
      if (c.message) expect(r.body.error.message).toMatch(c.message);
      expect(r.body.error).not.toHaveProperty("outline");
      expectPublic(r.text, s);
      expectJsonHeaders(r.res);
    }
    shares.forgetShareMemory();
    expect((await seq(s.token)).body.seq).toBe(before);
  });

  it("says this canvas where the owner routes name the ref: the element and frame limits [200]", async () => {
    const s = await shared({ mode: "edit" });
    const fill = MAX_ELEMENTS_PER_CANVAS - 5 - 3;
    for (let done = 0; done < fill; done += 200)
      await ops(OWNER, s.ref, Array.from({ length: Math.min(200, fill - done) }, (_, i) => ({ op: "set", id: `n${done + i}`, kind: "note", text: "Filler", x: 0, y: 0 })));
    const tooMany = await write(s.token, Array.from({ length: 17 }, () => guestNote({ x: 0, y: 0 })));
    expect(tooMany.status).toBe(400);
    expect(tooMany.body.error.message).toMatch(/^this canvas would have 1,012 elements; the limit is 1,000\./i);
    expect(tooMany.body.error.rule).toBe("element_limit");
    expectPublic(tooMany.text, s);

    const f = await shared({ mode: "edit" });
    await ops(OWNER, f.ref, Array.from({ length: MAX_FRAMES_PER_CANVAS - 1 }, (_, i) => ({ op: "set", id: `f${i}`, kind: "frame", title: `Frame ${i}` })));
    const oneMore = await write(f.token, [{ op: "set", id: generateId("frame"), kind: "frame", title: "One more" }]);
    expect(oneMore.status).toBe(400);
    expect(oneMore.body.error.message).toMatch(/^this canvas already has 100 frames \(the limit\)\./i);
    expectPublic(oneMore.text, f);
  });

  it("counts failed writes: the 61st request in a minute is 429 with Retry-After [109, 199]", async () => {
    const s = await shared({ mode: "edit" });
    for (let i = 0; i < GUEST_WRITES_PER_MINUTE; i++) {
      // The link's request budget on this instance would end first: this test is about the stored count.
      forgetShareUnits();
      expect((await write(s.token, [{ op: "add" }])).status).toBe(400);
    }
    forgetShareUnits();
    const r = await write(s.token, [guestNote()]);
    expect(r.status).toBe(429);
    expect(r.body.error.code).toBe("rate_limited");
    expect(r.body.error.message).toMatch(/^Too many changes through this link\. Try again in \d+ seconds?\.$/);
    expect(Number(r.res.headers.get("retry-after"))).toBeGreaterThan(0);
    expectJsonHeaders(r.res);
    expectPublic(r.text, s);
    expect((await liveById(s.ref)).size).toBe(3);
  });
});

describe("a frozen link", () => {
  it("keeps showing its version, with that version's images [104]", async () => {
    const s = await shared({ freeze: true });
    const later = await insertAsset(s.space.id);
    await ops(s.claude, s.ref, [
      { op: "remove", id: "after" },
      note("why", { text: "Rewritten after the freeze" }),
      { op: "set", id: "newer", kind: "image", frame: "T-12", asset: later, alt: "A later screenshot" },
    ]);

    const snap = await snapshot(s.token);
    expect(snap.status).toBe(200);
    expect(snap.body).toMatchObject({ mode: "view", frozen: true, seq: 1, title: TITLE });
    // The header prints the day the copy was taken.
    expect(Date.now() - Date.parse(snap.body.frozenAt)).toBeLessThan(60_000);
    expect(snap.body.elements.map((e: CanvasElement) => e.id).sort()).toEqual(["T-12", "after", "why"]);
    expect(snap.body.elements.find((e: CanvasElement) => e.id === "why").text).toBe("Why the button moved");
    expectPublic(snap.text, s);

    expect((await seq(s.token)).body).toMatchObject({ seq: 1, mode: "view" });
    expect((await asset(s.token, s.image)).status).toBe(200);
    const newer = await asset(s.token, later);
    expect(newer.status).toBe(404);
    expect(newer.text).toBe(GONE);
  });

  it("refuses the change feed and every write with 403", async () => {
    const s = await shared({ freeze: true });
    const feed = await changes(s.token, 0);
    expect(feed.status).toBe(403);
    expect(feed.body.error).toMatchObject({ code: "forbidden", message: "This link cannot do that" });
    const w = await write(s.token, [guestNote()]);
    expect(w.status).toBe(403);
    expect(w.body.error.message).toBe("This link is view only");
    const u = await upload(s.token, { alt: "A screenshot", id: generateId("image") }, { data: png() });
    expect(u.status).toBe(403);
    expect(u.body.error.message).toBe("This link is view only");
    for (const a of [feed, w, u]) expectPublic(a.text, s);
  });
});

describe("a link that cannot be opened", () => {
  /** Every route, with the body a real client would send. */
  async function everyRoute(token: string, image: number): Promise<Answer[]> {
    const out: Answer[] = [];
    for (const call of [
      () => snapshot(token),
      () => seq(token),
      () => changes(token, 0),
      () => asset(token, image),
      () => write(token, [guestNote()]),
      () => upload(token, { alt: "A screenshot", id: generateId("image") }, { data: png() }),
    ]) {
      // Each case is about the link, not about the budget of the requests made with it.
      forgetShareUnits();
      out.push(await call());
    }
    return out;
  }

  it("answers one byte-identical 404 for a forged token, a revoked link, an expired link and an archived canvas [97, 98, 100]", async () => {
    const forged = await shared({ mode: "edit" });
    const last = forged.token.slice(-1);
    const changed = forged.token.slice(0, -1) + (last === "A" ? "B" : "A");

    const revoked = await shared({ mode: "edit" });
    await svc.revokeShare(OWNER, revoked.ref, revoked.share.id);

    const expired = await shared({ mode: "edit", expiresIn: 60 });
    await patchShare(expired.share.id, { expiresAt: new Date(Date.now() - 1000) });

    const archived = await shared({ mode: "edit" });
    await svc.archiveCanvas(OWNER, archived.ref);

    const frozen = await shared({ freeze: true });
    await patchShare(frozen.share.id, { revokedAt: new Date() });

    const dead: [string, string, number][] = [
      ["forged", changed, forged.image],
      ["cut short", forged.token.slice(0, -4), forged.image],
      ["not a token", "abc", forged.image],
      ["revoked", revoked.token, revoked.image],
      ["expired", expired.token, expired.image],
      ["archived", archived.token, archived.image],
      ["frozen and revoked", frozen.token, frozen.image],
    ];
    const seen = new Set<string>();
    for (const [name, token, image] of dead) {
      for (const a of await everyRoute(token, image)) {
        expect([name, a.status]).toEqual([name, 404]);
        expect(a.text).toBe(GONE);
        expectJsonHeaders(a.res);
        seen.add(JSON.stringify([a.text, [...a.res.headers].sort()]));
      }
    }
    // Status, body and headers are the same bytes whatever the cause and whatever the route.
    expect(seen.size).toBe(1);

    await svc.restoreCanvas(OWNER, archived.ref);
    expect((await seq(archived.token)).status).toBe(200);
  });

  it("answers the same 404 for an asset id that is not a number", async () => {
    const s = await shared();
    for (const id of ["abc", "0", "-1", "1.5", "99999999999", "1e3"]) {
      forgetShareUnits();
      const r = await send(assetRoute.GET, "GET", s.token, `/assets/${id}`, { id });
      expect(r.status).toBe(404);
      expect(r.text).toBe(GONE);
    }
  });
});

describe("times", () => {
  it("gives expiresInSeconds from the server's clock [99]", async () => {
    const s = await shared({ expiresIn: 3600 });
    for (const read of [snapshot, seq]) {
      shares.forgetShareMemory();
      const { body } = await read(s.token);
      expect(body.expiresInSeconds).toBeGreaterThan(3590);
      expect(body.expiresInSeconds).toBeLessThanOrEqual(3600);
      expect(new Date(body.expiresAt).getTime()).toBeGreaterThan(Date.now());
    }
    await patchShare(s.share.id, { expiresAt: new Date(Date.now() + 90_000) });
    shares.forgetShareMemory();
    const soon = (await seq(s.token)).body.expiresInSeconds;
    expect(soon).toBeGreaterThan(80);
    expect(soon).toBeLessThanOrEqual(90);

    const permanent = await shared();
    expect((await snapshot(permanent.token)).body).toMatchObject({ expiresAt: null, expiresInSeconds: null });
    expect((await seq(permanent.token)).body).toMatchObject({ expiresAt: null, expiresInSeconds: null });
  });
});

describe("images", () => {
  it("serves an image with the headers of 11.2, and 304 for its ETag", async () => {
    const s = await shared();
    const [row] = await (await getDb()).select().from(canvasAssets).where(eq(canvasAssets.id, s.image));
    const r = await callRaw(assetRoute.GET, request("GET", s.token, `/assets/${s.image}`), { token: s.token, id: String(s.image) });
    expect(r.status).toBe(200);
    expect(Buffer.from(await r.arrayBuffer()).equals(row.data)).toBe(true);
    expect(Object.fromEntries(r.headers)).toMatchObject({
      "content-type": "image/webp",
      "content-length": String(row.size),
      "content-disposition": `inline; filename="${row.filename}"`,
      "x-content-type-options": "nosniff",
      "content-security-policy": "default-src 'none'; img-src data:; style-src 'unsafe-inline'; frame-ancestors 'none'; sandbox",
      "x-robots-tag": "noindex, nofollow",
      "cross-origin-resource-policy": "same-origin",
      etag: `"${row.sha256}"`,
      "cache-control": "private, max-age=86400, immutable",
    });
    expect(r.headers.get("access-control-allow-origin")).toBeNull();

    const cached = await asset(s.token, s.image, { headers: { "if-none-match": `"${row.sha256}"` } });
    expect(cached.status).toBe(304);
    expect(cached.text).toBe("");
    expect(cached.res.headers.get("etag")).toBe(`"${row.sha256}"`);
    expect(cached.res.headers.get("content-security-policy")).toContain("sandbox");
    expect((await asset(s.token, s.image, { headers: { "if-none-match": '"other"' } })).status).toBe(200);

    const saved = await asset(s.token, s.image, { query: { download: "1" } });
    expect(saved.res.headers.get("content-disposition")).toBe(`attachment; filename="${row.filename}"`);
  });

  it("makes an SVG download unless a browser asks for it as an image", async () => {
    const s = await shared();
    const svg = await insertAsset(s.space.id, { contentType: "image/svg+xml", filename: "logo.svg" });
    await ops(s.claude, s.ref, [{ op: "set", id: "logo", kind: "image", asset: svg, alt: "The Shop logo" }]);
    const disposition = async (dest?: string) =>
      (await asset(s.token, svg, dest === undefined ? {} : { headers: { "sec-fetch-dest": dest } })).res.headers.get("content-disposition");
    expect(await disposition("image")).toBe('inline; filename="logo.svg"');
    expect(await disposition()).toBe('inline; filename="logo.svg"');
    for (const dest of ["document", "iframe", "object", "embed", "empty"]) expect(await disposition(dest)).toBe('attachment; filename="logo.svg"');
    const r = await asset(s.token, svg, { headers: { "sec-fetch-dest": "document" } });
    expect(r.res.headers.get("content-type")).toBe("image/svg+xml; charset=utf-8");
    expect(r.res.headers.get("content-security-policy")).toContain("sandbox");
    expect(r.res.headers.get("x-content-type-options")).toBe("nosniff");
    // A raster image opened in a tab is shown, as before.
    expect((await asset(s.token, s.image, { headers: { "sec-fetch-dest": "document" } })).res.headers.get("content-disposition")).toMatch(/^inline/);
  });
});

describe("the request budget of a link", () => {
  it("answers 429 with Retry-After 10 once the link spent its units for the minute", async () => {
    const s = await shared();
    const most = SHARE_UNITS_PER_MINUTE / SHARE_UNIT_COST.seq;
    for (let i = 0; i < most; i++) expect((await seq(s.token)).status).toBe(200);
    const r = await seq(s.token);
    expect(r.status).toBe(429);
    expect(r.body.error).toEqual({ code: "rate_limited", message: "Too many requests through this link. Try again in 10 seconds." });
    expect(r.res.headers.get("retry-after")).toBe("10");
    expectJsonHeaders(r.res);
    // Every route draws on the same budget.
    for (const a of [await snapshot(s.token), await changes(s.token, 0), await asset(s.token, s.image), await write(s.token, [guestNote()])])
      expect(a.status).toBe(429);

    // Another link is not affected.
    const other = await shared();
    expect((await seq(other.token)).status).toBe(200);
  });

  it("weighs a snapshot 20, a POST 4, changes and an image 2", async () => {
    const s = await shared({ mode: "edit" });
    const spend = async (cost: number, call: () => Promise<Answer>) => {
      forgetShareUnits();
      const most = Math.floor(SHARE_UNITS_PER_MINUTE / cost);
      for (let i = 0; i < most; i++) expect((await call()).status).not.toBe(429);
      expect((await call()).status).toBe(429);
    };
    await spend(SHARE_UNIT_COST.snapshot, () => snapshot(s.token));
    await spend(SHARE_UNIT_COST.changes, () => changes(s.token, 0));
    await spend(SHARE_UNIT_COST.asset, () => asset(s.token, s.image, { headers: { "if-none-match": "*" } }));
    await spend(SHARE_UNIT_COST.post, () => write(s.token, [{ op: "add" }], { headers: { "content-type": "text/plain" } }));
  });

  it("starts again a minute after the first request of the window", () => {
    const at = (ms: number) => new Date(1_800_000_000_000 + ms);
    const id = "a".repeat(32);
    for (let i = 0; i < SHARE_UNITS_PER_MINUTE / SHARE_UNIT_COST.page; i++) spendShareUnits(id, "page", at(i));
    expect(() => spendShareUnits(id, "page", at(30_000))).toThrow("Too many requests through this link");
    expect(() => spendShareUnits(id, "seq", at(59_999))).toThrow();
    // Each link has its own budget.
    spendShareUnits("b".repeat(32), "page", at(30_000));
    spendShareUnits(id, "page", at(60_000));
    for (let i = 1; i < SHARE_UNITS_PER_MINUTE / SHARE_UNIT_COST.page; i++) spendShareUnits(id, "page", at(60_001));
    expect(() => spendShareUnits(id, "seq", at(119_999))).toThrow();
    spendShareUnits(id, "seq", at(120_000));
  });

  it("charges nothing for a token that does not parse", async () => {
    const s = await shared();
    for (let i = 0; i < SHARE_UNITS_PER_MINUTE + 10; i++) {
      const r = await seq(s.token.slice(0, -1));
      expect(r.status).toBe(404);
    }
    expect((await seq(s.token)).status).toBe(200);
  });
});

describe("what leaves through a link", () => {
  it("holds no ref, Space, label or chat name in any answer, and reduces actors", async () => {
    const s = await shared({ mode: "edit", expiresIn: 3600 });
    await ops(OWNER, s.ref, [note("from-owner", { frame: "T-12" })]);
    const mine = guestNote();
    const w = await write(s.token, [mine, { op: "set", id: "why", text: "Edited by a guest" }], { headers: { "x-guest-name": "Reviewer" } });
    await ops(s.claude, s.ref, [{ op: "remove", id: "from-owner" }]);

    const snap = await snapshot(s.token);
    const feed = await changes(s.token, 0);
    const all = [w, snap, await seq(s.token), feed, await changes(s.token, 2)];
    for (const a of all) {
      expect(a.status).toBe(200);
      expectPublic(a.text, s);
      expect(a.text).not.toContain("versionId");
      expect(a.text).not.toContain("spaceId");
      expect(a.text).not.toContain('"label"');
      expect(a.text).not.toContain('"ref"');
    }
    const actors = new Set(snap.body.elements.flatMap((e: CanvasElement) => [e.createdBy, e.updatedBy]));
    expect(actors).toEqual(new Set(["chat", "guest:Reviewer"]));
    expect(snap.body.elements.find((e: CanvasElement) => e.id === "why")).toMatchObject({ createdBy: "chat", updatedBy: "guest:Reviewer" });
    expect(feed.body.removed).toEqual([{ id: "from-owner", seq: 4, by: "chat" }]);
  });

  it("scrubs a ref or a Space id out of any error message, and drops an outline", async () => {
    const s = await shared();
    vi.spyOn(shares, "shareSnapshot").mockRejectedValue(
      new Invalid(`${s.ref} in ${s.space.id} holds too much text. See CV-12345.`, { rule: "canvas_bytes_limit", op: 2, id: "why", seq: 7, outline: `${s.ref} "${TITLE}"`, ref: s.ref }),
    );
    const r = await snapshot(s.token);
    expect(r.status).toBe(400);
    expect(r.body).toEqual({
      error: { rule: "canvas_bytes_limit", op: 2, id: "why", seq: 7, code: "invalid", message: "this canvas in this canvas holds too much text. See this canvas." },
    });
    expectPublic(r.text, s);
  });

  it("answers 500 without detail for an unexpected error", async () => {
    const s = await shared();
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.spyOn(shares, "shareSnapshot").mockRejectedValue(new Error(`select from canvases where ref = ${s.ref}`));
    const r = await snapshot(s.token);
    expect(r.status).toBe(500);
    expect(r.body).toEqual({ error: { code: "internal", message: "Internal error" } });
    expectJsonHeaders(r.res);
    expect(logged).toHaveBeenCalledTimes(1);
  });
});

import { createHash } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { setupTestDb } from "@/server/service/test-helpers";
import { Busy, RateLimited } from "@/server/errors";
import { api, ASSET_CSP } from "@/app/api/v1/_lib/http";
import * as canvasesRoute from "@/app/api/v1/canvases/route";
import * as storageRoute from "@/app/api/v1/canvases/storage/route";
import * as canvasRoute from "@/app/api/v1/canvases/[ref]/route";
import * as actionRoute from "@/app/api/v1/canvases/[ref]/[action]/route";
import * as seqRoute from "@/app/api/v1/canvases/[ref]/seq/route";
import * as outlineRoute from "@/app/api/v1/canvases/[ref]/outline/route";
import * as elementsRoute from "@/app/api/v1/canvases/[ref]/elements/route";
import * as changesRoute from "@/app/api/v1/canvases/[ref]/changes/route";
import * as opsRoute from "@/app/api/v1/canvases/[ref]/ops/route";
import * as compareRoute from "@/app/api/v1/canvases/[ref]/compare/route";
import * as frameRoute from "@/app/api/v1/canvases/[ref]/frames/[key]/route";
import * as assetsRoute from "@/app/api/v1/canvases/[ref]/assets/route";
import * as assetRoute from "@/app/api/v1/canvases/[ref]/assets/[id]/route";
import * as versionsRoute from "@/app/api/v1/canvases/[ref]/versions/route";
import * as versionRoute from "@/app/api/v1/canvases/[ref]/versions/[id]/route";
import * as restoreRoute from "@/app/api/v1/canvases/[ref]/versions/[id]/restore/route";
import * as sharesRoute from "@/app/api/v1/canvases/[ref]/shares/route";
import * as shareRoute from "@/app/api/v1/canvases/[ref]/shares/[id]/route";
import * as spacesRoute from "@/app/api/v1/spaces/route";
import * as tasksRoute from "@/app/api/v1/tasks/route";
import * as attachmentsRoute from "@/app/api/v1/tasks/[ref]/attachments/route";
import * as attachmentRoute from "@/app/api/v1/tasks/[ref]/attachments/[id]/route";
import { GET as guideRoute } from "@/app/api/v1/route";
import { MAX_UPLOAD_BODY_BYTES } from "@/lib/canvas/limits";
import { call, callRaw, makeRequest, type CallOpts } from "./helpers";

setupTestDb();

afterEach(() => {
  vi.unstubAllEnvs();
});

type Auth = Pick<CallOpts, "key" | "actor" | "owner" | "token">;
const OWNER: Auth = { owner: true, token: null };
const CALLERS = [
  ["the agent token", false],
  ["the owner cookie", true],
] as const;

const SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 40"><rect width="120" height="40" rx="8"/></svg>';
const sha = (data: Uint8Array) => createHash("sha256").update(data).digest("hex");

let n = 0;
/** A file that starts like a PNG of 1440 by 900. Every call gives other bytes. */
function png(): Buffer {
  const b = Buffer.alloc(64);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]).copy(b);
  b.writeUInt32BE(1440, 16);
  b.writeUInt32BE(900, 20);
  b.writeUInt32BE(++n, 32);
  return b;
}

/** A "Shop" Space with one canvas, made by the caller under test. */
async function setup(asOwner: boolean) {
  const space = (await call(spacesRoute.POST, "POST", "/spaces", { body: { name: `Shop ${++n}` } })).body as { id: string; key: string };
  const auth: Auth = asOwner ? OWNER : { key: space.key, actor: "claude:shop" };
  const title = `Shop UI changes ${n}`;
  const made = await call(canvasesRoute.POST, "POST", "/canvases", { ...auth, body: { title, space_id: space.id } });
  expect(made.status).toBe(201);
  const ref = made.body.ref as string;
  return { space, auth, ref, title, actor: asOwner ? "owner" : "claude:shop", at: { ...auth, params: { ref } } };
}

/** Calls a handler with a body that is not JSON: a form, bytes or a stream. Returns the Response itself. */
function send(handler: unknown, method: string, path: string, opts: CallOpts & { raw?: BodyInit | Uint8Array } = {}): Promise<Response> {
  const base = makeRequest(method, path, opts);
  const body = opts.raw instanceof Uint8Array ? new Uint8Array(opts.raw) : opts.raw;
  const req = body === undefined ? base : new Request(base, { body, duplex: "half" } as RequestInit);
  return callRaw(handler, req, opts.params);
}

const ops = (ref: string, auth: Auth, list: unknown[], extra: Record<string, unknown> = {}, query?: Record<string, string>) =>
  call(opsRoute.POST, "POST", `/canvases/${ref}/ops`, { ...auth, params: { ref }, body: { ops: list, ...extra }, query });

/** A task of the Space with one screenshot on it. Returns `T-12/45`. */
async function screenshot(space: { id: string; key: string }): Promise<{ task: string; attachment: string; data: Buffer }> {
  const task = (await call(tasksRoute.POST, "POST", "/tasks", { key: space.key, body: { title: "Checkout page" } })).body.ref as string;
  const data = png();
  const res = await send(attachmentsRoute.POST, "POST", `/tasks/${task}/attachments`, {
    key: space.key,
    params: { ref: task },
    headers: { "content-type": "image/png" },
    query: { filename: "checkout-before.png" },
    raw: data,
  });
  expect(res.status).toBe(201);
  return { task, attachment: `${task}/${(await res.json()).id}`, data };
}

describe.each(CALLERS)("every route of section 6 with %s", (_who, asOwner) => {
  it("canvases (6.1)", async () => {
    const { space, auth, ref, title, actor, at } = await setup(asOwner);

    // The owner may have two canvases with one title. A chat gets the one that is there.
    const again = await call(canvasesRoute.POST, "POST", "/canvases", { ...auth, body: { title: title.toLowerCase(), space_id: space.id } });
    if (asOwner) expect(again).toMatchObject({ status: 201, body: { ref: expect.not.stringMatching(new RegExp(`^${ref}$`)) } });
    else expect(again).toMatchObject({ status: 200, body: { ref, existing: true } });

    const list = await call(canvasesRoute.GET, "GET", "/canvases", { ...auth, query: { space: space.id, q: "ui changes" } });
    expect(list.status).toBe(200);
    expect(list.body.find((c: { ref: string }) => c.ref === ref)).toMatchObject({
      title,
      space: { id: space.id, name: expect.stringMatching(/^Shop /) },
      seq: 0,
      frameCount: 0,
      elementCount: 0,
      activeLinks: 0,
      createdBy: actor,
      archivedAt: null,
    });
    expect((await call(canvasesRoute.GET, "GET", "/canvases", { ...auth, query: { space: space.id, q: "no such words" } })).body).toEqual([]);

    const storage = await call(storageRoute.GET, "GET", "/canvases/storage", auth);
    expect(storage).toMatchObject({ status: 200, body: { attachmentBytes: expect.any(Number), canvasAssetBytes: expect.any(Number), limitBytes: 300 * 1024 * 1024 } });

    // A ref is accepted in lower case [3].
    const lower = ref.toLowerCase();
    const one = await call(canvasRoute.GET, "GET", `/canvases/${lower}`, { ...auth, params: { ref: lower } });
    expect(one).toMatchObject({ status: 200, body: { ref, frames: [], looseCount: 0 } });
    expect(one.body.elements).toBeUndefined();
    expect((await call(canvasRoute.GET, "GET", `/canvases/${ref}`, { ...at, query: { include: "elements" } })).body.elements).toEqual([]);
    expect((await call(canvasRoute.GET, "GET", `/canvases/${ref}`, { ...at, query: { include: "everything" } })).status).toBe(400);

    const renamed = await call(canvasRoute.PATCH, "PATCH", `/canvases/${ref}`, { ...at, body: { title: "Shop UI and flows", description: "Before and after of every UI change" } });
    expect(renamed).toMatchObject({ status: 200, body: { ref, title: "Shop UI and flows", description: "Before and after of every UI change", updatedBy: actor } });
    expect((await call(canvasRoute.PATCH, "PATCH", `/canvases/${ref}`, { ...at, body: { title: "" } })).status).toBe(400);

    // The owner also gets the marker of the canvas's requests (15.6). A chat gets `seq` and `archivedAt` alone.
    const noChat = { state: "none", connected: false, actor: null, seenAt: null };
    expect(await call(seqRoute.GET, "GET", `/canvases/${ref}/seq`, at)).toEqual(
      at.owner
        ? { status: 200, body: { seq: 1, archivedAt: null, requests: { version: "0.0.0", pendingApproval: 0, open: 0, presence: noChat } } }
        : { status: 200, body: { seq: 1, archivedAt: null } },
    );

    // Not archived yet: the owner is told to archive first [5], a chat is refused outright.
    const early = await call(canvasRoute.DELETE, "DELETE", `/canvases/${ref}`, at);
    if (asOwner) expect(early).toMatchObject({ status: 400, body: { error: { code: "invalid", message: `Archive ${ref} before deleting it` } } });
    else expect(early.status).toBe(403);

    const archived = await call(actionRoute.POST, "POST", `/canvases/${ref}/archive`, { ...auth, params: { ref, action: "archive" } });
    expect(archived).toMatchObject({ status: 200, body: { ref, archivedAt: expect.any(String) } });
    expect((await ops(ref, auth, [{ op: "set", id: "n1", kind: "note", text: "Too late" }])).body.error).toMatchObject({
      code: "invalid",
      rule: "archived",
      message: `${ref} is archived. Restore it to edit.`,
    });
    const restored = await call(actionRoute.POST, "POST", `/canvases/${ref}/restore`, { ...auth, params: { ref, action: "restore" } });
    expect(restored).toMatchObject({ status: 200, body: { ref, archivedAt: null } });
    expect((await call(actionRoute.POST, "POST", `/canvases/${ref}/publish`, { ...auth, params: { ref, action: "publish" } })).status).toBe(404);

    await call(actionRoute.POST, "POST", `/canvases/${ref}/archive`, { ...auth, params: { ref, action: "archive" } });
    const hidden = await call(canvasesRoute.GET, "GET", "/canvases", { ...auth, query: { space: space.id } });
    expect(hidden.body.map((c: { ref: string }) => c.ref)).not.toContain(ref);
    const shown = await call(canvasesRoute.GET, "GET", "/canvases", { ...auth, query: { space: space.id, archived_only: "true" } });
    expect(shown.body.map((c: { ref: string }) => c.ref)).toEqual([ref]);

    // A chat cannot delete a canvas for good [136].
    const gone = await call(canvasRoute.DELETE, "DELETE", `/canvases/${ref}`, at);
    if (asOwner) {
      expect(gone).toEqual({ status: 200, body: { ref, deleted: true } });
      expect((await call(canvasRoute.GET, "GET", `/canvases/${ref}`, at)).status).toBe(404);
    } else {
      expect(gone).toMatchObject({ status: 403, body: { error: { code: "forbidden", message: "Only the owner can delete a canvas for good. Archive it instead." } } });
      expect((await call(canvasRoute.GET, "GET", `/canvases/${ref}`, at)).status).toBe(200);
    }
  });

  it("reading and writing elements (6.2, 6.3)", async () => {
    const { space, auth, ref, actor, at } = await setup(asOwner);
    const shot = await screenshot(space);

    const first = await ops(ref, auth, [
      { op: "set", id: "notes", kind: "frame", title: "Notes" },
      { op: "set", id: "n1", kind: "note", frame: "notes", text: "Cards with a wrong postcode used to pass." },
    ], { if_seq: 0, summary: "Notes frame added" });
    expect(first).toMatchObject({ status: 200, body: { seq: 1, created: ["notes", "n1"], updated: [], removed: [], frames: ["notes"], version: null } });
    expect(first.body.outline).toContain("frame notes");
    expect(first.body.elements).toBeUndefined();

    const outline = await send(outlineRoute.GET, "GET", `/canvases/${ref}/outline`, at);
    expect(outline.status).toBe(200);
    expect(outline.headers.get("content-type")).toBe("text/plain; charset=utf-8");
    expect(outline.headers.get("cache-control")).toBe("no-store");
    const text = await outline.text();
    expect(text.split("\n")[0]).toMatch(new RegExp(`^${ref} "Shop UI changes \\d+" seq 1 · 1 frame · 2 elements$`));
    expect(text).toContain('n1 note "Cards with a wrong postcode used to pass."');
    // An asked frame that is not there gets a line that lists the frames that are.
    const partial = await call(outlineRoute.GET, "GET", `/canvases/${ref}/outline`, { ...at, query: { frame: "note,notes" } });
    expect(partial.body).toContain("frame note: not on this canvas. Frames: notes");
    expect(partial.body).toContain("n1 note");

    const inFrame = await call(elementsRoute.GET, "GET", `/canvases/${ref}/elements`, { ...at, query: { frame: "notes" } });
    expect(inFrame).toMatchObject({ status: 200, body: { seq: 1 } });
    expect(inFrame.body.elements.map((e: { id: string }) => e.id)).toEqual(["notes", "n1"]);
    expect(inFrame.body.elements[1]).toMatchObject({ kind: "note", frame: "notes", createdBy: actor, createdAt: expect.stringMatching(/^\d{4}-\d\d-\d\dT/) });
    expect(inFrame.body.missing).toBeUndefined();
    const byKind = await call(elementsRoute.GET, "GET", `/canvases/${ref}/elements`, { ...at, query: { kind: "note" } });
    expect(byKind.body.elements.map((e: { id: string }) => e.id)).toEqual(["n1"]);
    expect((await call(elementsRoute.GET, "GET", `/canvases/${ref}/elements`, { ...at, query: { kind: "sticker" } })).status).toBe(400);

    const changes = await call(changesRoute.GET, "GET", `/canvases/${ref}/changes`, { ...at, query: { since: "0" } });
    expect(changes).toMatchObject({ status: 200, body: { seq: 1, reset: false, canvas: { ref, archivedAt: null }, removed: [] } });
    expect(changes.body.elements).toHaveLength(2);
    expect((await call(changesRoute.GET, "GET", `/canvases/${ref}/changes`, { ...at, query: { since: "1" } })).body).toMatchObject({ elements: [], removed: [] });
    for (const since of [undefined, "", "abc", "1.5", "-1"]) {
      const bad = await call(changesRoute.GET, "GET", `/canvases/${ref}/changes`, { ...at, query: since === undefined ? {} : { since } });
      expect(bad).toMatchObject({ status: 400, body: { error: { code: "invalid", message: expect.stringContaining("since must be a whole number") } } });
    }

    const key = shot.task;
    const put = await call(frameRoute.PUT, "PUT", `/canvases/${ref}/frames/${key}`, {
      ...auth,
      params: { ref, key },
      body: { title: `${key} Address check`, task: key.toLowerCase(), if_seq: 1, elements: [{ id: "t-why", kind: "note", text: "Address check added." }] },
    });
    expect(put).toMatchObject({ status: 200, body: { seq: 2, created: [key, "t-why"], frames: [key] } });
    // The task filter takes the ref in any letter case [141].
    const forTask = await call(canvasesRoute.GET, "GET", "/canvases", { ...auth, query: { task: key.toLowerCase() } });
    expect(forTask.body).toMatchObject([{ ref, frames: [key] }]);

    const upload = await send(assetsRoute.POST, "POST", `/canvases/${ref}/assets`, { ...at, headers: { "content-type": "image/png" }, raw: png() });
    const after = (await upload.json()).asset as number;
    const compared = await call(compareRoute.POST, "POST", `/canvases/${ref}/compare`, {
      ...at,
      body: {
        task: key,
        title: "Pay button",
        before: { attachment: shot.attachment, alt: "Checkout page, Pay button below the fold" },
        after: { asset: after, alt: "Checkout page, Pay button under the order total" },
        note: "Button moved under the total.",
        if_seq: 2,
      },
    });
    expect(compared).toMatchObject({ status: 200, body: { seq: 3, created: [`cmp-${key}`], frame: key, id: `cmp-${key}`, assets: { after } } });
    expect(compared.body.assets.before).not.toBe(after);

    const removed = await call(frameRoute.DELETE, "DELETE", `/canvases/${ref}/frames/notes`, { ...auth, params: { ref, key: "notes" }, query: { if_seq: "3", force: "true" } });
    expect(removed).toMatchObject({ status: 200, body: { seq: 4, removed: expect.arrayContaining(["notes", "n1"]) } });
    const feed = await call(changesRoute.GET, "GET", `/canvases/${ref}/changes`, { ...at, query: { since: "3" } });
    expect(feed.body.removed).toEqual(expect.arrayContaining([{ id: "notes", seq: 4, by: actor }]));
    expect((await call(frameRoute.DELETE, "DELETE", `/canvases/${ref}/frames/ghost`, { ...auth, params: { ref, key: "ghost" } })).status).toBe(404);
    expect((await call(frameRoute.DELETE, "DELETE", `/canvases/${ref}/frames/${key}`, { ...auth, params: { ref, key }, query: { if_seq: "soon" } })).status).toBe(400);
  });

  it("assets (6.4)", async () => {
    const { space, auth, ref, at } = await setup(asOwner);
    const shot = await screenshot(space);
    const path = `/canvases/${ref}/assets`;
    const upload = async (opts: Parameters<typeof send>[3]) => {
      const res = await send(assetsRoute.POST, "POST", path, { ...at, ...opts });
      return { status: res.status, cache: res.headers.get("cache-control"), body: await res.json() };
    };

    // multipart, with fields the route does not know
    const file = png();
    const form = new FormData();
    form.set("file", new Blob([new Uint8Array(file)]), "local name.png");
    form.set("filename", "checkout-after.png");
    form.set("caption", "ignored");
    form.set("anything", "ignored too");
    const multipart = await upload({ raw: form });
    expect(multipart).toMatchObject({ status: 201, cache: "no-store" });
    expect(multipart.body).toEqual({
      asset: expect.any(Number),
      contentType: "image/png",
      size: 64,
      width: 1440,
      height: 900,
      filename: "checkout-after.png",
      sha256: sha(file),
      reused: false,
      url: `/api/v1/canvases/${ref}/assets/${multipart.body.asset}`,
    });
    // The same bytes again are the same asset.
    const twice = new FormData();
    twice.set("file", new Blob([new Uint8Array(file)]), "again.png");
    expect((await upload({ raw: twice })).body).toMatchObject({ asset: multipart.body.asset, reused: true, filename: "checkout-after.png" });

    // base64 in JSON, with or without a data: prefix
    const encoded = png();
    const base64 = await upload({ body: { data_base64: `data:image/png;base64,${encoded.toString("base64")}`, filename: "encoded.png" } });
    expect(base64).toMatchObject({ status: 201, body: { contentType: "image/png", filename: "encoded.png", sha256: sha(encoded), reused: false } });

    // a raw image body
    const bytes = png();
    const raw = await upload({ headers: { "content-type": "image/png" }, query: { filename: "raw.png" }, raw: bytes });
    expect(raw).toMatchObject({ status: 201, body: { contentType: "image/png", filename: "raw.png", sha256: sha(bytes) } });

    // SVG as text
    const svg = await upload({ body: { svg: SVG, filename: "badge" } });
    expect(svg).toMatchObject({ status: 201, body: { contentType: "image/svg+xml", filename: "badge.svg", width: 120, height: 40 } });
    expect((await upload({ body: { svg: SVG.replace("<rect", '<script>alert(1)</script><rect') } })).body.error).toMatchObject({
      code: "invalid",
      message: expect.stringMatching(/^SVG rejected: /),
    });

    // a screenshot that is already on a task
    const copied = await upload({ body: { attachment: shot.attachment } });
    expect(copied).toMatchObject({ status: 201, body: { contentType: "image/png", filename: "checkout-before.png", sha256: sha(shot.data), reused: false } });
    expect((await upload({ body: { attachment: `${shot.task}/999999` } })).status).toBe(404);

    // JSON that curl sent without a JSON Content-Type is still read as JSON.
    const plain = await upload({ headers: { "content-type": "application/x-www-form-urlencoded" }, raw: JSON.stringify({ attachment: shot.attachment }) });
    expect(plain).toMatchObject({ status: 201, body: { asset: copied.body.asset, reused: true } });

    for (const body of [{}, { filename: "nothing.png" }, { svg: SVG, attachment: shot.attachment }, { data_base64: 12 }])
      expect((await upload({ body })).status).toBe(400);
    expect((await upload({ raw: new FormData() })).body.error.message).toBe('Send the image in a form field named "file"');
    expect((await upload({ headers: { "content-type": "image/png" }, raw: new Uint8Array(0) })).body.error.message).toBe("The file is empty");
    expect((await upload({ headers: { "content-type": "application/pdf" }, raw: Buffer.from("%PDF-1.7") })).body.error.message).toBe(
      "Only PNG, JPEG, GIF, WebP or SVG images can be added to a canvas",
    );

    // The list holds only what a live element names.
    expect((await call(assetsRoute.GET, "GET", path, at)).body).toEqual([]);
    await ops(ref, auth, [{ op: "set", id: "shot", kind: "image", asset: raw.body.asset, alt: "Checkout form with the postcode field marked red" }]);
    const listed = await call(assetsRoute.GET, "GET", path, at);
    expect(listed).toMatchObject({ status: 200, body: [{ asset: raw.body.asset, filename: "raw.png", usedBy: ["shot"], url: raw.body.url }] });
    expect(listed.body[0].data).toBeUndefined();

    // The bytes, with the headers of 11.2.
    const one = (id: number, opts: CallOpts = {}) =>
      send(assetRoute.GET, "GET", `${path}/${id}`, { ...auth, ...opts, params: { ref, id: String(id) } });
    const got = await one(raw.body.asset);
    expect(got.status).toBe(200);
    expect(Buffer.from(await got.arrayBuffer()).equals(bytes)).toBe(true);
    expect(Object.fromEntries(got.headers)).toEqual({
      "content-type": "image/png",
      "content-length": "64",
      "content-disposition": 'inline; filename="raw.png"',
      "x-content-type-options": "nosniff",
      "content-security-policy": "default-src 'none'; img-src data:; style-src 'unsafe-inline'; frame-ancestors 'none'; sandbox",
      "x-robots-tag": "noindex, nofollow",
      "cross-origin-resource-policy": "same-origin",
      etag: `"${sha(bytes)}"`,
      "cache-control": "private, max-age=31536000, immutable",
    });
    expect((await one(raw.body.asset, { query: { download: "1" } })).headers.get("content-disposition")).toBe('attachment; filename="raw.png"');

    for (const tag of [`"${sha(bytes)}"`, `W/"${sha(bytes)}"`, `"other", "${sha(bytes)}"`]) {
      const fresh = await one(raw.body.asset, { headers: { "if-none-match": tag } });
      expect(fresh.status).toBe(304);
      expect(await fresh.text()).toBe("");
      expect(fresh.headers.get("etag")).toBe(`"${sha(bytes)}"`);
      expect(fresh.headers.get("cache-control")).toBe("private, max-age=31536000, immutable");
      expect(fresh.headers.get("content-security-policy")).toBe(ASSET_CSP);
    }
    expect((await one(raw.body.asset, { headers: { "if-none-match": '"stale"' } })).status).toBe(200);

    // An SVG shows only inside <img>. Opened as a document it downloads.
    const inImg = await one(svg.body.asset, { headers: { "sec-fetch-dest": "image" } });
    expect(inImg.headers.get("content-type")).toBe("image/svg+xml; charset=utf-8");
    expect(inImg.headers.get("content-disposition")).toBe('inline; filename="badge.svg"');
    expect(await inImg.text()).toBe(SVG);
    expect((await one(svg.body.asset)).headers.get("content-disposition")).toBe('inline; filename="badge.svg"');
    for (const dest of ["document", "iframe", "object", "empty"])
      expect((await one(svg.body.asset, { headers: { "sec-fetch-dest": dest } })).headers.get("content-disposition")).toBe('attachment; filename="badge.svg"');
    // A raster opened as a document stays inline.
    expect((await one(raw.body.asset, { headers: { "sec-fetch-dest": "document" } })).headers.get("content-disposition")).toBe('inline; filename="raw.png"');

    for (const id of ["999999", "0", "abc"]) {
      const missing = await send(assetRoute.GET, "GET", `${path}/${id}`, { ...auth, params: { ref, id } });
      expect(missing.status).toBe(id === "abc" ? 400 : 404);
      expect(missing.headers.get("content-type")).toContain("json");
    }
  });

  it("versions (6.5)", async () => {
    const { auth, ref, title, actor, at } = await setup(asOwner);
    await ops(ref, auth, [{ op: "set", id: "n1", kind: "note", text: "Before the checkout redesign" }]);
    const path = `/canvases/${ref}/versions`;

    const saved = await call(versionsRoute.POST, "POST", path, { ...at, body: { label: "Before the checkout redesign" } });
    expect(saved.status).toBe(201);
    expect(saved.body).toEqual({
      id: expect.any(Number),
      seq: 1,
      label: "Before the checkout redesign",
      reason: "manual",
      actor,
      elementCount: 1,
      bytes: expect.any(Number),
      pinned: false,
      createdAt: expect.stringMatching(/^\d{4}-\d\d-\d\dT/),
    });
    const id = saved.body.id as number;
    const item = { ...auth, params: { ref, id: String(id) } };
    expect((await call(versionsRoute.POST, "POST", path, { ...at, body: {} })).status).toBe(400);

    expect((await call(versionsRoute.GET, "GET", path, at)).body).toEqual([saved.body]);

    const full = await call(versionRoute.GET, "GET", `${path}/${id}`, item);
    expect(full).toMatchObject({ status: 200, body: { ...saved.body, title, description: "", elements: [{ id: "n1", kind: "note", text: "Before the checkout redesign" }] } });
    const asText = await send(versionRoute.GET, "GET", `${path}/${id}`, { ...item, query: { format: "outline" } });
    expect(asText.headers.get("content-type")).toBe("text/plain; charset=utf-8");
    const lines = (await asText.text()).split("\n");
    expect(lines[0]).toBe(`${ref} version ${id} "${title}" seq 1 · 0 frames · 1 element`);
    expect(lines).toContain("loose");
    expect((await call(versionRoute.GET, "GET", `${path}/999999`, { ...auth, params: { ref, id: "999999" } })).body.error).toMatchObject({
      code: "not_found",
      message: `Version 999999 not found on ${ref}`,
    });

    // The canvas moves on, so a restore has something to put back.
    await ops(ref, auth, [{ op: "remove", id: "n1" }, { op: "set", id: "n2", kind: "note", text: "After" }]);

    // Renaming, restoring and deleting a version are the owner's.
    const rename = await call(versionRoute.PATCH, "PATCH", `${path}/${id}`, { ...item, body: { label: "Before the redesign" } });
    const restore = await call(restoreRoute.POST, "POST", `${path}/${id}/restore`, item);
    const remove = await call(versionRoute.DELETE, "DELETE", `${path}/${id}`, item);
    if (!asOwner) {
      for (const refused of [rename, restore, remove]) expect(refused).toMatchObject({ status: 403, body: { error: { code: "forbidden" } } });
      expect((await call(versionsRoute.GET, "GET", path, at)).body).toHaveLength(1);
      return;
    }
    expect(rename).toMatchObject({ status: 200, body: { id, label: "Before the redesign" } });
    expect(restore).toMatchObject({ status: 200, body: { seq: 3, restored: ["n1"], removed: ["n2"], skipped: [], backup: { id: expect.any(Number) } } });
    expect(restore.body.backup.id).not.toBe(id);
    expect(remove).toEqual({ status: 200, body: { id, deleted: true } });
    expect((await call(versionRoute.GET, "GET", `${path}/${id}`, item)).status).toBe(404);
  });

  it("share links (6.6)", async () => {
    const { auth, ref, actor, at } = await setup(asOwner);
    const path = `/canvases/${ref}/shares`;

    const made = await call(sharesRoute.POST, "POST", path, { ...at, body: { expires_in: 3600, label: "Chat check" } });
    expect(made.status).toBe(201);
    const { id, token } = made.body as { id: string; token: string };
    expect(token).toMatch(new RegExp(`^${id}\\.[A-Za-z0-9_-]{43}$`));
    expect(made.body).toMatchObject({
      mode: "view",
      label: "Chat check",
      path: `/share/${token}`,
      url: `http://localhost/share/${token}`,
      revokedAt: null,
      status: "active",
      frozen: false,
      versionId: null,
      createdBy: actor,
      lastUsedAt: null,
      lastWriteAt: null,
    });
    const left = new Date(made.body.expiresAt).getTime() - Date.now();
    expect(left).toBeGreaterThan(3590_000);
    expect(left).toBeLessThanOrEqual(3600_000);
    const item = { ...auth, params: { ref, id } };

    const again = await call(sharesRoute.POST, "POST", path, { ...at, body: { expires_in: 3600 } });
    const edit = await call(sharesRoute.POST, "POST", path, { ...at, body: { mode: "edit", expires_at: new Date(Date.now() + 86_400_000).toISOString() } });
    const list = await call(sharesRoute.GET, "GET", path, at);
    const both = await call(shareRoute.PATCH, "PATCH", `${path}/${id}`, { ...item, body: { expires_in: 7200, expires_at: null } });
    const longer = await call(shareRoute.PATCH, "PATCH", `${path}/${id}`, { ...item, body: { expires_in: 7200, label: "Design review" } });
    const unknown = await call(shareRoute.DELETE, "DELETE", `${path}/${"a".repeat(32)}`, { ...auth, params: { ref, id: "a".repeat(32) } });
    const revoked = await call(shareRoute.DELETE, "DELETE", `${path}/${id}`, { ...item, query: { remove_images: "true" } });

    if (!asOwner) {
      // A retried call makes no second link, and a chat gets nothing but a short view link.
      expect(again).toMatchObject({ status: 200, body: { id, existing: true, url: `http://localhost/share/${token}` } });
      for (const refused of [edit, list, longer, unknown, revoked]) expect(refused).toMatchObject({ status: 403, body: { error: { code: "forbidden" } } });
      expect(edit.body.error.message).toBe("A chat can create view links that expire within 24 hours. Ask the owner for other links.");
      expect((await call(sharesRoute.POST, "POST", path, { ...at, body: {} })).status).toBe(403);
      expect((await call(sharesRoute.GET, "GET", path, { ...OWNER, params: { ref } })).body).toMatchObject([{ id, status: "active", createdBy: "claude:shop" }]);
      return;
    }
    expect(again).toMatchObject({ status: 201, body: { id: expect.not.stringMatching(new RegExp(`^${id}$`)) } });
    expect(edit).toMatchObject({ status: 201, body: { mode: "edit", status: "active" } });
    expect(list.status).toBe(200);
    expect(list.body).toHaveLength(3);
    for (const s of list.body) expect(s.url).toBe(`http://localhost${s.path}`);
    expect(both).toMatchObject({ status: 400, body: { error: { code: "invalid", message: "Send expires_in or expires_at, not both." } } });
    expect(longer).toMatchObject({ status: 200, body: { id, label: "Design review", url: `http://localhost/share/${token}` } });
    expect(new Date(longer.body.expiresAt).getTime() - Date.now()).toBeGreaterThan(7190_000);
    expect(unknown.status).toBe(404);
    expect(revoked).toEqual({ status: 200, body: { id, revoked: true, removedElements: 0, removedAssets: 0, purgedRequests: 0 } });
    const after = await call(sharesRoute.GET, "GET", path, at);
    expect(after.body.find((s: { id: string }) => s.id === id)).toMatchObject({ status: "revoked", revokedAt: expect.any(String) });
    // A frozen edit link, and a permanent link asked for in a way the stored one cannot follow.
    expect((await call(sharesRoute.POST, "POST", path, { ...at, body: { mode: "edit", freeze: true } })).status).toBe(400);
    expect((await call(shareRoute.PATCH, "PATCH", `${path}/${edit.body.id}`, { ...auth, params: { ref, id: edit.body.id }, body: { mode: "view" } })).status).toBe(400);
    const frozen = await call(sharesRoute.POST, "POST", path, { ...at, body: { freeze: true, expires_in: 600 } });
    expect(frozen).toMatchObject({ status: 201, body: { frozen: true, versionId: expect.any(Number) } });
    const pinned = await call(versionRoute.DELETE, "DELETE", `/canvases/${ref}/versions/${frozen.body.versionId}`, { ...auth, params: { ref, id: String(frozen.body.versionId) } });
    expect(pinned).toMatchObject({ status: 409, body: { error: { code: "conflict", message: "A share link shows this version. Revoke the link first." } } });
  });
});

describe("auth and scope", () => {
  it("needs the agent token or the owner cookie", async () => {
    const { ref } = await setup(true);
    for (const token of [null, "wrong"]) {
      expect((await call(canvasesRoute.GET, "GET", "/canvases", { token })).status).toBe(401);
      expect((await ops(ref, { token }, [{ op: "set", id: "n1", kind: "note", text: "x" }])).body.error.code).toBe("unauthorized");
    }
  });

  it("a canvas of another Space is a 404 on every kind of route [1]", async () => {
    const { ref } = await setup(false);
    const other = await setup(false);
    const at = { ...other.auth, params: { ref } };
    const missing = { status: 404, body: { error: { code: "not_found", message: `Canvas ${ref} not found` } } };
    expect(await call(canvasRoute.GET, "GET", `/canvases/${ref}`, at)).toEqual(missing);
    expect(await call(seqRoute.GET, "GET", `/canvases/${ref}/seq`, at)).toEqual(missing);
    expect(await call(outlineRoute.GET, "GET", `/canvases/${ref}/outline`, at)).toEqual(missing);
    expect(await call(changesRoute.GET, "GET", `/canvases/${ref}/changes`, { ...at, query: { since: "0" } })).toEqual(missing);
    expect(await ops(ref, other.auth, [{ op: "set", id: "n1", kind: "note", text: "x" }])).toEqual(missing);
    expect(await call(versionsRoute.GET, "GET", `/canvases/${ref}/versions`, at)).toEqual(missing);
    expect(await call(sharesRoute.POST, "POST", `/canvases/${ref}/shares`, { ...at, body: { expires_in: 600 } })).toEqual(missing);
    expect(await call(canvasRoute.GET, "GET", "/canvases/CV-999999", { ...other.auth, params: { ref: "CV-999999" } })).toMatchObject({ status: 404 });
    expect((await call(canvasesRoute.GET, "GET", "/canvases", other.auth)).body.map((c: { ref: string }) => c.ref)).toEqual([other.ref]);
  });

  it("a chat's DELETE is 403 and leaves the canvas [136]", async () => {
    const { auth, ref, at } = await setup(false);
    await call(actionRoute.POST, "POST", `/canvases/${ref}/archive`, { ...auth, params: { ref, action: "archive" } });
    const refused = await call(canvasRoute.DELETE, "DELETE", `/canvases/${ref}`, at);
    expect(refused).toEqual({ status: 403, body: { error: { code: "forbidden", message: "Only the owner can delete a canvas for good. Archive it instead." } } });
    expect((await call(canvasRoute.GET, "GET", `/canvases/${ref}`, at)).body.archivedAt).not.toBeNull();
  });
});

describe("request keys", () => {
  it("takes top-level keys in snake_case or camelCase", async () => {
    const { space, auth, ref, at } = await setup(false);
    await ops(ref, auth, [{ op: "set", id: "n1", kind: "note", text: "One" }]);

    // if_seq: read in both styles, so a stale one is refused in both.
    for (const key of ["if_seq", "ifSeq"]) {
      await ops(ref, OWNER, [{ op: "set", id: "n1", text: `Changed by the owner (${key})` }]);
      const seq = (await call(seqRoute.GET, "GET", `/canvases/${ref}/seq`, at)).body.seq as number;
      expect((await ops(ref, auth, [{ op: "set", id: "n1", text: "Mine" }], { [key]: seq - 1 })).status).toBe(409);
      expect((await ops(ref, auth, [{ op: "set", id: "n1", text: "Mine" }], { [key]: seq })).status).toBe(200);
    }

    // space_id: a chat with two keys must say which Space [2].
    const second = await setup(false);
    const keys = [space.key, second.space.key];
    expect((await call(canvasesRoute.POST, "POST", "/canvases", { key: keys, body: { title: "Flows" } })).status).toBe(404);
    for (const body of [{ title: "Flows", space_id: second.space.id }, { title: "More flows", spaceId: second.space.id }]) {
      const made = await call(canvasesRoute.POST, "POST", "/canvases", { key: keys, body });
      expect(made).toMatchObject({ status: 201, body: { space: { id: second.space.id } } });
    }

    // expires_in, expires_at, version_id
    const path = `/canvases/${ref}/shares`;
    const owner = { ...OWNER, params: { ref } };
    for (const body of [{ expires_in: 600 }, { expiresIn: 600 }, { expires_at: new Date(Date.now() + 600_000).toISOString() }]) {
      const made = await call(sharesRoute.POST, "POST", path, { ...owner, body });
      expect(made.status).toBe(201);
      expect(new Date(made.body.expiresAt).getTime() - Date.now()).toBeLessThanOrEqual(600_000);
    }
    expect((await call(sharesRoute.POST, "POST", path, { ...owner, body: { expires_in: 5 } })).body.error.message).toBe(
      "expires_in must be between 60 and 31536000 seconds. Leave it out for a permanent link.",
    );
    const version = (await call(versionsRoute.POST, "POST", `/canvases/${ref}/versions`, { ...owner, body: { label: "Shared copy" } })).body.id as number;
    expect((await call(sharesRoute.POST, "POST", path, { ...owner, body: { version_id: version } })).body).toMatchObject({ frozen: true, versionId: version });
  });

  it("keeps a top-level __proto__ key from standing in for the body", async () => {
    const { space } = await setup(false);
    const res = await send(canvasesRoute.POST, "POST", "/canvases", {
      key: space.key,
      headers: { "content-type": "application/json" },
      raw: '{"__proto__":{"title":"Smuggled"}}',
    });
    expect(res.status).toBe(400);
  });
});

describe("ops responses and errors", () => {
  it("?elements=1 adds the changed elements and ?outline=0 leaves the outline out", async () => {
    const { auth, ref } = await setup(false);
    const batch = [
      { op: "set", id: "checkout-flow", kind: "frame", title: "Checkout flow", layout: "flow" },
      { op: "set", id: "co-cart", kind: "shape", frame: "checkout-flow", label: "Cart" },
    ];
    const plain = await ops(ref, auth, batch);
    expect(plain.body.outline).toContain("frame checkout-flow");
    expect(plain.body.elements).toBeUndefined();

    const both = await ops(ref, auth, [{ op: "set", id: "co-cart", label: "Basket" }], {}, { elements: "1", outline: "0" });
    expect(both.status).toBe(200);
    expect(both.body.outline).toBeUndefined();
    expect(both.body.elements).toMatchObject([{ id: "co-cart", kind: "shape", label: "Basket", seq: 2 }]);

    const withBoth = await ops(ref, auth, [{ op: "set", id: "co-cart", label: "Cart" }], {}, { elements: "true" });
    expect(withBoth.body.outline).toContain('"Cart"');
    expect(withBoth.body.elements).toHaveLength(1);

    // The same two switches on the other two write routes.
    const put = await call(frameRoute.PUT, "PUT", `/canvases/${ref}/frames/notes`, {
      ...auth,
      params: { ref, key: "notes" },
      query: { outline: "0", elements: "1" },
      body: { title: "Notes", elements: [{ id: "n1", kind: "note", text: "One" }] },
    });
    expect(put.body.outline).toBeUndefined();
    expect(put.body.elements.map((e: { id: string }) => e.id).sort()).toEqual(["n1", "notes"]);
  });

  it("/elements lists what was asked for and is not there in `missing`", async () => {
    const { auth, ref, at } = await setup(false);
    await ops(ref, auth, [
      { op: "set", id: "checkout-flow", kind: "frame", title: "Checkout flow", layout: "flow" },
      { op: "set", id: "co-valid", kind: "shape", frame: "checkout-flow", label: "Card valid?" },
      { op: "set", id: "aside", kind: "note", text: "Loose" },
    ]);
    const get = (query: Record<string, string>) => call(elementsRoute.GET, "GET", `/canvases/${ref}/elements`, { ...at, query });

    const byId = await get({ ids: "co-valid,co-charge, CO-VALID" });
    expect(byId.body.elements.map((e: { id: string }) => e.id)).toEqual(["co-valid"]);
    expect(byId.body.missing).toEqual(["co-charge", "CO-VALID"]);

    const byFrame = await get({ frame: "checkout-flo" });
    expect(byFrame).toMatchObject({ status: 200, body: { elements: [], missing: ["checkout-flo"] } });
    // An id that is not a frame is missing as a frame.
    expect((await get({ frame: "co-valid" })).body.missing).toEqual(["co-valid"]);

    const loose = await get({ frame: "none" });
    expect(loose.body.elements.map((e: { id: string }) => e.id)).toEqual(["aside"]);
    expect(loose.body.missing).toBeUndefined();
  });

  it("a stale if_seq is a 409 with seq, outline and rule [31]", async () => {
    const { auth, ref } = await setup(false);
    await ops(ref, auth, [
      { op: "set", id: "checkout-flow", kind: "frame", title: "Checkout flow", layout: "flow" },
      { op: "set", id: "co-valid", kind: "shape", frame: "checkout-flow", label: "Card valid?" },
    ]);
    await ops(ref, OWNER, [{ op: "set", id: "co-valid", label: "Card and address valid?" }]);

    const stale = await ops(ref, auth, [{ op: "set", id: "co-valid", label: "Valid?" }], { if_seq: 1 });
    expect(stale.status).toBe(409);
    expect(stale.body.error).toEqual({
      code: "conflict",
      message: `${ref} changed since seq 1: co-valid (seq 2, by owner). Read the outline and retry.`,
      rule: "stale",
      seq: 2,
      outline: expect.stringContaining('"Card and address valid?"'),
    });

    const removal = await call(frameRoute.DELETE, "DELETE", `/canvases/${ref}/frames/checkout-flow`, { ...auth, params: { ref, key: "checkout-flow" }, query: { if_seq: "1" } });
    expect(removal).toMatchObject({ status: 409, body: { error: { rule: "stale", seq: 2 } } });
  });

  it("an op error carries op, id and rule, and nothing is written [15]", async () => {
    const { auth, ref, at } = await setup(false);
    const bad = await ops(ref, auth, [
      { op: "set", id: "co-cart", kind: "shape", label: "Cart" },
      { op: "set", id: "co-valid", kind: "shape", label: "Card valid?", colour: "blue" },
    ]);
    expect(bad.status).toBe(400);
    expect(bad.body.error).toMatchObject({ code: "invalid", rule: "unknown_field", op: 2, id: "co-valid" });
    expect(bad.body.error.message).toMatch(/^op 2 \(set "co-valid"\): unknown field "colour" for kind shape\. Fields: /);
    expect((await call(seqRoute.GET, "GET", `/canvases/${ref}/seq`, at)).body.seq).toBe(0);

    const unknown = await ops(ref, auth, [{ op: "add", id: "x" }]);
    expect(unknown.body.error).toMatchObject({ rule: "unknown_op", op: 1, message: 'op 1: unknown op "add". Use set, remove, graph or layout.' });

    // A chat chooses its ids. The owner may leave one out [142].
    const noId = [{ op: "set", kind: "note", text: "No id" }];
    expect((await ops(ref, auth, noId)).body.error).toMatchObject({ code: "invalid", rule: "id_required", op: 1 });
    expect((await ops(ref, OWNER, noId)).body.created).toEqual([expect.stringMatching(/^note-[a-z2-7]{10}$/)]);

    const locked = await ops(ref, auth, [{ op: "set", id: "n1", kind: "note", text: "Mine", locked: true }]);
    expect(locked).toMatchObject({ status: 403, body: { error: { code: "forbidden", op: 1, id: "n1" } } });

    const missing = await ops(ref, auth, [{ op: "set", id: "ghost", text: "Nobody home" }]);
    expect(missing).toMatchObject({ status: 404, body: { error: { code: "not_found", rule: "element_missing", op: 1, id: "ghost" } } });

    const nul = await ops(ref, auth, [{ op: "set", id: "n1", kind: "note", text: "a\u0000b" }]);
    expect(nul).toMatchObject({ status: 400, body: { error: { code: "invalid", rule: "bad_value" } } });

    for (const body of ["not json", "[]", '"ops"']) {
      const res = await send(opsRoute.POST, "POST", `/canvases/${ref}/ops`, { ...at, raw: body });
      expect(res.status).toBe(400);
    }
  });

  it("refuses a body over 1 MB from Content-Length, before reading it [27]", async () => {
    const { auth, ref, at } = await setup(false);
    const message = "The request body is 1.4 MB; the limit is 1 MB. Send fewer ops per call.";
    const routes = [
      [opsRoute.POST, "POST", `/canvases/${ref}/ops`, { ref }],
      [frameRoute.PUT, "PUT", `/canvases/${ref}/frames/notes`, { ref, key: "notes" }],
      [compareRoute.POST, "POST", `/canvases/${ref}/compare`, { ref }],
    ] as const;
    for (const [handler, method, path, params] of routes) {
      let read = false;
      const body = new ReadableStream<Uint8Array>(
        {
          pull(controller) {
            read = true;
            controller.close();
          },
        },
        { highWaterMark: 0 },
      );
      const res = await send(handler, method, path, { ...auth, params, headers: { "content-length": "1468007" }, raw: body });
      expect(res.status).toBe(400);
      expect((await res.json()).error).toEqual({ code: "invalid", message, rule: "body_too_large" });
      expect(read).toBe(false);
    }

    // Sent without a length, the body is measured once it is read.
    const big = await ops(ref, auth, [{ op: "set", id: "n1", kind: "note", text: "x".repeat(1_468_007 - 60) }]);
    expect(big).toMatchObject({ status: 400, body: { error: { rule: "body_too_large", message } } });
    expect((await call(seqRoute.GET, "GET", `/canvases/${ref}/seq`, at)).body.seq).toBe(0);

    // Exactly at the limit the body is read, and the note's own limit answers.
    const fits = await send(opsRoute.POST, "POST", `/canvases/${ref}/ops`, {
      ...at,
      headers: { "content-length": "1048576" },
      raw: JSON.stringify({ ops: [{ op: "set", id: "n1", kind: "note", text: "x".repeat(10_001) }] }),
    });
    expect((await fits.json()).error).toMatchObject({ rule: "text_too_long", op: 1, id: "n1" });
  });

  it("a 429 and a 503 carry Retry-After", async () => {
    const limited = await call(
      api(async () => {
        throw new RateLimited("Too many changes through this link. Try again in 20 seconds.", 19.2);
      }),
      "POST",
      "/canvases/CV-1/ops",
    );
    expect(limited).toEqual({ status: 429, body: { error: { code: "rate_limited", message: "Too many changes through this link. Try again in 20 seconds." } } });
    const busy = api(async () => {
      throw new Busy();
    });
    const res = await callRaw(busy, makeRequest("POST", "/canvases/CV-1/ops"));
    expect(res.status).toBe(503);
    expect(res.headers.get("retry-after")).toBe("1");
    expect((await res.json()).error.code).toBe("busy");
    const again = await callRaw(
      api(async () => {
        throw new RateLimited("Slow down", 19.2);
      }),
      makeRequest("GET", "/canvases"),
    );
    expect(again.headers.get("retry-after")).toBe("20");
  });
});

describe("the task screenshot route", () => {
  it("serves the bytes with the asset headers of 11.2, and 304 for a matching If-None-Match", async () => {
    const { space } = await setup(false);
    const shot = await screenshot(space);
    const id = shot.attachment.split("/")[1];
    const get = (opts: CallOpts = {}) =>
      send(attachmentRoute.GET, "GET", `/tasks/${shot.attachment.replace("/", "/attachments/")}`, { key: space.key, ...opts, params: { ref: shot.task, id } });

    const got = await get();
    expect(got.status).toBe(200);
    expect(Buffer.from(await got.arrayBuffer()).equals(shot.data)).toBe(true);
    expect(Object.fromEntries(got.headers)).toEqual({
      "content-type": "image/png",
      "content-length": "64",
      "content-disposition": 'inline; filename="checkout-before.png"',
      "x-content-type-options": "nosniff",
      "content-security-policy": ASSET_CSP,
      "x-robots-tag": "noindex, nofollow",
      "cross-origin-resource-policy": "same-origin",
      etag: `"${sha(shot.data)}"`,
      "cache-control": "private, max-age=31536000, immutable",
    });
    expect((await get({ query: { download: "1" } })).headers.get("content-disposition")).toBe('attachment; filename="checkout-before.png"');
    const fresh = await get({ headers: { "if-none-match": `"${sha(shot.data)}"` } });
    expect(fresh.status).toBe(304);
    expect(await fresh.text()).toBe("");
    expect((await get({ key: undefined })).status).toBe(404);
  });
});

describe("the cross-site check in api()", () => {
  const note = (id: string) => [{ op: "set", id, kind: "note", text: "Hello" }];
  const refused = { status: 403, body: { error: { code: "forbidden", message: "Cross-site request refused" } } };

  it("refuses a write with the owner cookie that comes from another site", async () => {
    const { ref } = await setup(true);
    const post = (headers: Record<string, string>, id = "n1") =>
      call(opsRoute.POST, "POST", `/canvases/${ref}/ops`, { ...OWNER, params: { ref }, body: { ops: note(id) }, headers });

    for (const site of ["cross-site", "same-site"]) expect(await post({ "sec-fetch-site": site })).toEqual(refused);
    expect(await post({ origin: "https://evil.example" })).toEqual(refused);
    expect(await post({ origin: "null" })).toEqual(refused);
    // A matching Origin does not excuse a cross-site fetch, and the reverse.
    expect(await post({ origin: "http://localhost", "sec-fetch-site": "cross-site" })).toEqual(refused);
    expect(await post({ origin: "https://evil.example", "sec-fetch-site": "same-origin" })).toEqual(refused);
    // Another port is another origin.
    expect(await post({ origin: "http://localhost:8080" })).toEqual(refused);
    expect((await call(seqRoute.GET, "GET", `/canvases/${ref}/seq`, { ...OWNER, params: { ref } })).body.seq).toBe(0);

    for (const method of ["PATCH", "DELETE"] as const)
      expect(await call(canvasRoute[method], method, `/canvases/${ref}`, { ...OWNER, params: { ref }, headers: { "sec-fetch-site": "cross-site" } })).toEqual(refused);
  });

  it("lets the app's own pages, typed URLs and plain clients through", async () => {
    const { ref } = await setup(true);
    const post = (headers: Record<string, string>, id: string) =>
      call(opsRoute.POST, "POST", `/canvases/${ref}/ops`, { ...OWNER, params: { ref }, body: { ops: note(id) }, headers });

    expect((await post({}, "n1")).status).toBe(200);
    expect((await post({ "sec-fetch-site": "same-origin", origin: "http://localhost" }, "n2")).status).toBe(200);
    expect((await post({ "sec-fetch-site": "none" }, "n3")).status).toBe(200);
    expect((await post({ origin: "HTTP://LOCALHOST" }, "n4")).status).toBe(200);
    // Behind a proxy the public host is the forwarded one.
    expect((await post({ origin: "https://tasks.example", "x-forwarded-host": "tasks.example", "sec-fetch-site": "same-origin" }, "n5")).status).toBe(200);
    expect(await post({ origin: "http://localhost", "x-forwarded-host": "tasks.example" }, "n6")).toEqual(refused);
  });

  it("does not check reads, or requests with the agent token", async () => {
    const { space, ref } = await setup(false);
    const foreign = { "sec-fetch-site": "cross-site", origin: "https://evil.example" };
    expect((await call(canvasRoute.GET, "GET", `/canvases/${ref}`, { ...OWNER, params: { ref }, headers: foreign })).status).toBe(200);
    const chat = await call(opsRoute.POST, "POST", `/canvases/${ref}/ops`, { key: space.key, params: { ref }, body: { ops: note("n1") }, headers: foreign });
    expect(chat.status).toBe(200);
  });

  it("covers every route that api() wraps, not only the canvas ones", async () => {
    const res = await call(spacesRoute.POST, "POST", "/spaces", { ...OWNER, body: { name: "Shop from elsewhere" }, headers: { "sec-fetch-site": "cross-site" } });
    expect(res).toEqual(refused);
  });
});

describe("the share hostname", () => {
  it("has no API: api() answers 404 there, whoever asks", async () => {
    const { space, ref } = await setup(false);
    vi.stubEnv("SHARE_ORIGIN", "https://shop-share.example");
    const onShareHost = { "x-forwarded-host": "shop-share.example" };
    const missing = { status: 404, body: { error: { code: "not_found", message: "Not found" } } };
    expect(await call(canvasRoute.GET, "GET", `/canvases/${ref}`, { key: space.key, params: { ref }, headers: onShareHost })).toEqual(missing);
    expect(await call(canvasesRoute.GET, "GET", "/canvases", { ...OWNER, headers: onShareHost })).toEqual(missing);
    expect(await call(canvasesRoute.GET, "GET", "/canvases", { token: null, headers: onShareHost })).toEqual(missing);

    // On the app's own host the API works, and a share URL is built on the share origin.
    const onAppHost = { "x-forwarded-host": "tasks.example" };
    expect((await call(canvasRoute.GET, "GET", `/canvases/${ref}`, { key: space.key, params: { ref }, headers: onAppHost })).status).toBe(200);
    const share = await call(sharesRoute.POST, "POST", `/canvases/${ref}/shares`, { key: space.key, params: { ref }, headers: onAppHost, body: { expires_in: 600 } });
    expect(share.body.url).toBe(`https://shop-share.example${share.body.path}`);

    // A share origin on the app's own site is a configuration error.
    vi.stubEnv("SHARE_ORIGIN", "https://share.tasks.example");
    const config = await call(canvasesRoute.GET, "GET", "/canvases", { key: space.key, headers: onAppHost });
    expect(config).toMatchObject({ status: 500, body: { error: { code: "config" } } });
  });
});

describe("bodies that are too deep, too long or sent without a length", () => {
  /** `depth` lists inside each other, as JSON text. */
  const nested = (depth: number) => `${"[".repeat(depth)}${"]".repeat(depth)}`;
  const tooDeep = { status: 400, body: { error: { code: "invalid", message: "The body is nested too deeply.", rule: "bad_value" } } };

  it("answers 400 for a body nested far past any real one, on every route that walks a body", async () => {
    const { ref, at, space } = await setup(false);
    const raw = (handler: unknown, method: string, path: string, json: string, params: Record<string, string> = { ref }) =>
      send(handler, method, path, { key: space.key, params, headers: { "content-type": "application/json" }, raw: json }).then(async (res) => ({
        status: res.status,
        body: await res.json(),
      }));
    const deep = nested(6000);
    expect(await raw(opsRoute.POST, "POST", `/canvases/${ref}/ops`, `{"ops":[{"op":"set","id":"deep-1","kind":"chart","chart":"bar","labels":${deep}}]}`)).toEqual(tooDeep);
    expect(await raw(opsRoute.POST, "POST", `/canvases/${ref}/ops`, `{"ops":${deep}}`)).toEqual(tooDeep);
    expect(await raw(frameRoute.PUT, "PUT", `/canvases/${ref}/frames/dd`, `{"title":"Deep","elements":${deep}}`, { ref, key: "dd" })).toEqual(tooDeep);
    expect(await raw(compareRoute.POST, "POST", `/canvases/${ref}/compare`, `{"frame":"dd","before":${deep},"after":${deep}}`)).toEqual(tooDeep);
    expect(await raw(canvasRoute.PATCH, "PATCH", `/canvases/${ref}`, `{"title":${deep}}`)).toEqual(tooDeep);
    expect(await raw(sharesRoute.POST, "POST", `/canvases/${ref}/shares`, `{"label":${deep},"expires_in":600}`)).toEqual(tooDeep);
    expect(await raw(versionsRoute.POST, "POST", `/canvases/${ref}/versions`, `{"label":${deep}}`)).toEqual(tooDeep);
    // Nothing was written, and a body as deep as the limit allows gets its own field's answer.
    expect((await call(seqRoute.GET, "GET", `/canvases/${ref}/seq`, at)).body.seq).toBe(0);
    const shallow = await raw(opsRoute.POST, "POST", `/canvases/${ref}/ops`, `{"ops":[{"op":"set","id":"n1","kind":"note","text":${nested(20)}}]}`);
    expect(shallow).toMatchObject({ status: 400, body: { error: { rule: "bad_value", op: 1, id: "n1" } } });
    expect(shallow.body.error.message).not.toMatch(/nested too deeply/);
  });

  it("stops reading a body without Content-Length at the first chunk past the limit", async () => {
    const { ref, at } = await setup(false);
    const chunk = new TextEncoder().encode(`{"ops":[{"op":"set","id":"n1","kind":"note","text":"${"x".repeat(600_000)}`);
    for (const [handler, method, path, params] of [
      [opsRoute.POST, "POST", `/canvases/${ref}/ops`, { ref }],
      [frameRoute.PUT, "PUT", `/canvases/${ref}/frames/T-12`, { ref, key: "T-12" }],
      [compareRoute.POST, "POST", `/canvases/${ref}/compare`, { ref }],
    ] as const) {
      let pulls = 0;
      let cancelled = false;
      const body = new ReadableStream<Uint8Array>(
        {
          pull(controller) {
            pulls++;
            controller.enqueue(chunk);
          },
          cancel() {
            cancelled = true;
          },
        },
        { highWaterMark: 0 },
      );
      const res = await send(handler, method, path, { ...at, params, raw: body });
      expect(res.status).toBe(400);
      expect((await res.json()).error).toMatchObject({ code: "invalid", rule: "body_too_large" });
      // 600 KB a chunk: the second one passes 1 MB, and the endless stream is never read further.
      expect(pulls).toBe(2);
      expect(cancelled).toBe(true);
    }
    expect((await call(seqRoute.GET, "GET", `/canvases/${ref}/seq`, at)).body.seq).toBe(0);
  });

  it("refuses an image upload larger than any image can be, before reading it or as soon as it runs past", async () => {
    const { ref, at } = await setup(false);
    const message = "The upload is 6.0 MB; the limit is 4.5 MB for the whole request. An image can be at most 3 MB.";
    let read = false;
    const unread = new ReadableStream<Uint8Array>(
      {
        pull(controller) {
          read = true;
          controller.close();
        },
      },
      { highWaterMark: 0 },
    );
    const declared = await send(assetsRoute.POST, "POST", `/canvases/${ref}/assets`, { ...at, headers: { "content-type": "image/png", "content-length": String(6 * 1024 * 1024) }, raw: unread });
    expect(declared.status).toBe(400);
    expect((await declared.json()).error).toEqual({ code: "invalid", message, rule: "body_too_large" });
    expect(read).toBe(false);

    let pulls = 0;
    const endless = new ReadableStream<Uint8Array>(
      {
        pull(controller) {
          pulls++;
          controller.enqueue(new Uint8Array(1024 * 1024));
        },
      },
      { highWaterMark: 0 },
    );
    const streamed = await send(assetsRoute.POST, "POST", `/canvases/${ref}/assets`, { ...at, headers: { "content-type": "image/png" }, raw: endless });
    expect(streamed.status).toBe(400);
    expect((await streamed.json()).error).toMatchObject({ rule: "body_too_large" });
    expect(pulls).toBe(Math.floor(MAX_UPLOAD_BODY_BYTES / (1024 * 1024)) + 1);

    // A multipart upload still works when it is read through the limit, with its boundary as sent.
    const form = new FormData();
    form.set("file", new File([new Uint8Array(png())], "Shot.png", { type: "image/png" }));
    const ok = await send(assetsRoute.POST, "POST", `/canvases/${ref}/assets`, { ...at, raw: form });
    expect(ok.status).toBe(201);
    expect(await ok.json()).toMatchObject({ filename: "Shot.png" });
  });
});

describe("error responses", () => {
  it("are never cached: a 404, a 400 and the 409 that carries the outline all send no-store", async () => {
    const { ref, at } = await setup(false);
    const note = [{ op: "set", id: "n1", kind: "note", text: "Hello" }];
    expect((await ops(ref, at, note)).status).toBe(200);
    const post = (body: unknown) => callRaw(opsRoute.POST, makeRequest("POST", `/canvases/${ref}/ops`, { ...at, body }), { ref });
    const stale = await post({ ops: [{ op: "set", id: "n1", text: "Again" }], if_seq: 0 });
    expect(stale.status).toBe(409);
    expect((await stale.json()).error.outline).toContain("n1");
    expect(stale.headers.get("cache-control")).toBe("no-store");
    const bad = await post({ ops: [{ op: "set", id: "n1", colour: "red" }] });
    expect([bad.status, bad.headers.get("cache-control")]).toEqual([400, "no-store"]);
    const missing = await callRaw(canvasRoute.GET, makeRequest("GET", "/canvases/CV-999999", at), { ref: "CV-999999" });
    expect([missing.status, missing.headers.get("cache-control")]).toEqual([404, "no-store"]);
    const noToken = await callRaw(canvasRoute.GET, makeRequest("GET", `/canvases/${ref}`, { token: null }), { ref });
    expect([noToken.status, noToken.headers.get("cache-control")]).toEqual([401, "no-store"]);
  });

  it("list attachment among the fields of a side of the compare call", async () => {
    const { ref, at } = await setup(false);
    const res = await call(compareRoute.POST, "POST", `/canvases/${ref}/compare`, {
      ...at,
      body: { frame: "pay", before: { data_base64: "AAAA", alt: "Checkout page before" }, after: { asset: 1, alt: "Checkout page after" } },
    });
    expect(res).toEqual({
      status: 400,
      body: { error: { code: "invalid", message: 'unknown field "data_base64" in before. Fields: asset, attachment, alt, label.', rule: "unknown_field" } },
    });
    // A stored compare element takes no attachment, and its message does not offer one.
    const set = await ops(ref, at, [{ op: "set", id: "cmp-1", kind: "compare", before: { asset: 1, attachment: "T-1/1", alt: "Before the change" }, after: { asset: 1, alt: "After the change" } }]);
    expect(set.body.error.message).toContain('unknown field "attachment" in before. Fields: asset, alt, label.');
  });
});

describe("the guide on the share hostname", () => {
  it("is not served there", async () => {
    vi.stubEnv("SHARE_ORIGIN", "https://shop-share.example");
    const onShareHost = await guideRoute(new Request("http://localhost/api/v1", { headers: { "x-forwarded-host": "shop-share.example" } }));
    expect(onShareHost.status).toBe(404);
    expect(await onShareHost.json()).toEqual({ error: { code: "not_found", message: "Not found" } });
    const onAppHost = await guideRoute(new Request("http://localhost/api/v1", { headers: { "x-forwarded-host": "tasks.example" } }));
    expect(onAppHost.status).toBe(200);
    expect(await onAppHost.text()).toContain("http://tasks.example/api/v1");
  });
});

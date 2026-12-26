/**
 * Canvas folders (docs/canvas/SPEC.md 5.17): the service rules, the REST routes and the Space focus.
 */
import { describe, expect, it } from "vitest";
import * as foldersRoute from "@/app/api/v1/canvases/folders/route";
import * as canvasRoute from "@/app/api/v1/canvases/[ref]/route";
import * as canvasesRoute from "@/app/api/v1/canvases/route";
import { LOCK_COOKIE } from "@/lib/focus";
import type { Access } from "@/lib/types";
import * as svc from ".";
import { focusedAccess } from "../focus";
import { canvasLine } from "../mcp/format";
import { createSessionToken, SESSION_COOKIE } from "../session";
import { makeSpace, OWNER, setupTestDb } from "./test-helpers";

setupTestDb();

let n = 0;
/** A Space, a chat with its key, and a helper that creates a canvas in it. */
async function shop() {
  const { space, chat } = await makeSpace(`Folders ${++n}`);
  const claude: Access = { actor: "claude:shop", spaces: chat.spaces };
  const add = (title: string, folder?: string | null) => svc.createCanvas(OWNER, { spaceId: space.id, title, folder });
  return { space, claude, add };
}

const names = (list: { name: string; canvases: number }[]) => list.map((f) => [f.name, f.canvases]);

describe("a canvas's folder", () => {
  it("is optional, trimmed, and returned on the canvas and in the list", async () => {
    const { space, add } = await shop();
    const plain = await add("Notes");
    expect(plain.folder).toBe("");
    const filed = await add("Checkout", "  User   flows ");
    expect(filed.folder).toBe("User flows");
    expect((await svc.getCanvas(OWNER, filed.ref)).folder).toBe("User flows");
    const list = await svc.listCanvases(OWNER, { spaces: [space.id] });
    expect(Object.fromEntries(list.map((c) => [c.title, c.folder]))).toEqual({ Notes: "", Checkout: "User flows" });
    // null and "" both mean no folder.
    expect((await add("Loose", null)).folder).toBe("");
    expect((await add("Loose too", " ")).folder).toBe("");
  });

  it("takes the spelling the Space already uses, so two cases never make two folders", async () => {
    const { space, add } = await shop();
    await add("Checkout", "Flows");
    expect((await add("Refund", "flows")).folder).toBe("Flows");
    const moved = await svc.updateCanvas(OWNER, (await add("Sign in")).ref, { folder: " FLOWS " });
    expect(moved.folder).toBe("Flows");
    expect(names(await svc.listCanvasFolders(OWNER, { spaces: [space.id] }))).toEqual([["Flows", 3]]);
    // Another Space is another set of folders.
    const other = await shop();
    expect((await other.add("Posts", "flows")).folder).toBe("flows");
  });

  it("lets the only canvas of a folder respell it", async () => {
    const { add } = await shop();
    const only = await add("Checkout", "flows");
    expect((await svc.updateCanvas(OWNER, only.ref, { folder: "Flows" })).folder).toBe("Flows");
  });

  it("refuses a name over 60 characters and the reserved word, on create and on update", async () => {
    const { add } = await shop();
    await expect(add("Too long", "x".repeat(61))).rejects.toMatchObject({ status: 400, message: "folder: A folder name can be at most 60 characters." });
    await expect(add("Reserved", "None")).rejects.toMatchObject({ status: 400 });
    const c = await add("Fine", "x".repeat(60));
    await expect(svc.updateCanvas(OWNER, c.ref, { folder: "none" })).rejects.toMatchObject({ status: 400 });
    await expect(svc.updateCanvas(OWNER, c.ref, { folder: "a\u0000b" })).rejects.toMatchObject({ status: 400 });
  });

  it("moves without counting as a change to the canvas, and writes one activity row", async () => {
    const { add } = await shop();
    const c = await add("Checkout");
    const before = await svc.getCanvas(OWNER, c.ref);
    const { claude } = await shop();
    // A chat of another Space cannot move it.
    await expect(svc.updateCanvas(claude, c.ref, { folder: "Flows" })).rejects.toMatchObject({ status: 404 });

    const moved = await svc.updateCanvas({ actor: "claude:shop", spaces: [c.space.id] }, c.ref, { folder: "Flows" });
    expect(moved).toMatchObject({ folder: "Flows", seq: before.seq, updatedBy: before.updatedBy });
    expect(moved.updatedAt).toEqual(before.updatedAt);
    // Moving to where it already is writes nothing: with a second canvas there, the folder's spelling is settled.
    await add("Refund", "Flows");
    await svc.updateCanvas(OWNER, c.ref, { folder: "flows" });
    const rows = (await svc.listActivity(OWNER, { entityRef: c.ref })).items;
    expect(rows.map((a) => a.action)).toEqual(["updated", "created"]);
    expect(rows[0]).toMatchObject({ summary: `Updated canvas ${c.ref} (folder)`, actor: "claude:shop", changes: { folder: { from: "", to: "Flows" } } });

    // A rename in the same call is a change: seq rises once.
    const both = await svc.updateCanvas(OWNER, c.ref, { title: "Checkout flow", folder: "" });
    expect(both).toMatchObject({ title: "Checkout flow", folder: "", seq: before.seq + 1, updatedBy: "owner" });
  });

  it("cannot be changed while the canvas is archived, and comes back with it", async () => {
    const { space, add } = await shop();
    const c = await add("Old flow", "Flows");
    await svc.archiveCanvas(OWNER, c.ref);
    await expect(svc.updateCanvas(OWNER, c.ref, { folder: "" })).rejects.toMatchObject({ status: 400, extra: { rule: "archived" } });
    // A folder with only archived canvases is not listed, and still keeps its spelling.
    expect(await svc.listCanvasFolders(OWNER, { spaces: [space.id] })).toEqual([]);
    expect((await add("New flow", "FLOWS")).folder).toBe("Flows");
    expect((await svc.restoreCanvas(OWNER, c.ref)).folder).toBe("Flows");
  });

  it("is kept when a chat's create finds the canvas by title", async () => {
    const { claude, add } = await shop();
    const first = await add("Shop UI changes", "Before and after");
    const again = await svc.createCanvas(claude, { title: "shop ui changes", folder: "Elsewhere" });
    expect(again).toMatchObject({ ref: first.ref, existing: true, folder: "Before and after" });
  });
});

describe("listing by folder", () => {
  it("filters by folder with case ignored, and `none` lists the canvases in no folder", async () => {
    const { space, add } = await shop();
    await add("Checkout", "Flows");
    await add("Refund", "Flows");
    await add("Pay button", "Before and after");
    await add("Notes");
    const titles = async (folder: string) => (await svc.listCanvases(OWNER, { spaces: [space.id], folder })).map((c) => c.title).sort();
    expect(await titles("flows")).toEqual(["Checkout", "Refund"]);
    expect(await titles(" Before  and after ")).toEqual(["Pay button"]);
    expect(await titles("none")).toEqual(["Notes"]);
    expect(await titles("NONE")).toEqual(["Notes"]);
    expect(await titles("Nobody uses this")).toEqual([]);
    await expect(svc.listCanvases(OWNER, { folder: " " })).rejects.toMatchObject({ status: 400 });
    // Together with the other filters.
    expect((await svc.listCanvases(OWNER, { spaces: [space.id], folder: "Flows", q: "refund" })).map((c) => c.title)).toEqual(["Refund"]);
  });

  it("lists the folders per Space with their counts, in name order, within the caller's Spaces only", async () => {
    const a = await shop();
    const b = await shop();
    await a.add("One", "Flows");
    await a.add("Two", "Flows");
    await a.add("Three", "Before and after");
    await a.add("Four");
    await b.add("Five", "Posts");

    const mine = await svc.listCanvasFolders(a.claude);
    expect(mine.map((f) => [f.space.id, f.name, f.canvases])).toEqual([
      [a.space.id, "Before and after", 1],
      [a.space.id, "Flows", 2],
    ]);
    expect(mine[0].space).toEqual({ id: a.space.id, name: a.space.name, color: a.space.color });
    // A chat that asks for another Space gets nothing of it.
    expect(await svc.listCanvasFolders(a.claude, { spaces: [b.space.id] })).toEqual([]);
    const all = await svc.listCanvasFolders(OWNER, { spaces: [a.space.id, b.space.id] });
    expect(all.map((f) => f.name)).toEqual(["Before and after", "Flows", "Posts"]);
  });

  it("shows nothing of a hidden Space under the Space focus", async () => {
    const shown = await shop();
    const hidden = await shop();
    await shown.add("Mine", "Flows");
    const secret = await hidden.add("Theirs", "Secret plans");
    const focus = focusedAccess([shown.space.id]);

    expect(names(await svc.listCanvasFolders(focus))).toEqual([["Flows", 1]]);
    expect(names(await svc.listCanvasFolders(focus, { spaces: [hidden.space.id] }))).toEqual([]);
    expect(await svc.listCanvases(focus, { folder: "Secret plans" })).toEqual([]);
    await expect(svc.updateCanvas(focus, secret.ref, { folder: "Flows" })).rejects.toMatchObject({ status: 404 });
    await expect(svc.renameCanvasFolder(focus, { spaceId: hidden.space.id, from: "Secret plans", to: "Open" })).rejects.toMatchObject({ status: 404 });
    expect((await svc.getCanvas(OWNER, secret.ref)).folder).toBe("Secret plans");
    // The switcher's list on a canvas page: the canvas's own Space and no other.
    expect((await svc.listCanvases(focus, { spaces: [shown.space.id] })).map((c) => c.title)).toEqual(["Mine"]);
  });
});

describe("a folder name with letters that JavaScript and Postgres lowercase differently", () => {
  it("is still found by the filter, by rename and by spelling reuse", async () => {
    const { space, add } = await shop();
    for (const name of ["ΟΔΟΣ", "İstanbul", "Études"]) {
      const first = await add(`${name} one`, name);
      expect(first.folder).toBe(name);
      expect((await svc.listCanvases(OWNER, { spaces: [space.id], folder: name })).map((c) => c.ref)).toEqual([first.ref]);
      // A second canvas filed under the same letters takes the spelling in use.
      const second = await add(`${name} two`, name);
      expect(second.folder).toBe(name);
      expect(names(await svc.listCanvasFolders(OWNER, { spaces: [space.id] })).find(([n]) => n === name)).toEqual([name, 2]);
      const renamed = await svc.renameCanvasFolder(OWNER, { spaceId: space.id, from: name, to: `${name} 2` });
      expect(renamed).toMatchObject({ from: name, to: `${name} 2`, canvases: 2 });
      await expect(svc.renameCanvasFolder(OWNER, { spaceId: space.id, from: `${name} 2`, to: "" })).resolves.toMatchObject({ canvases: 2 });
    }
  });

  it("can be respelled as a whole with a rename that changes only the case", async () => {
    const { space, add } = await shop();
    await add("One", "flows");
    await add("Two", "flows");
    await expect(svc.renameCanvasFolder(OWNER, { spaceId: space.id, from: "FLOWS", to: "Flows" })).resolves.toMatchObject({ from: "flows", to: "Flows" });
    expect(names(await svc.listCanvasFolders(OWNER, { spaces: [space.id] }))).toEqual([["Flows", 2]]);
  });
});

describe("renaming a folder", () => {
  it("renames it on every canvas of the Space, archived ones included, and on no other Space", async () => {
    const a = await shop();
    const b = await shop();
    const one = await a.add("One", "Flows");
    const two = await a.add("Two", "Flows");
    const kept = await a.add("Three", "Before and after");
    const far = await b.add("Far", "Flows");
    await svc.archiveCanvas(OWNER, two.ref);
    const seq = (await svc.getCanvas(OWNER, one.ref)).seq;

    const r = await svc.renameCanvasFolder(OWNER, { spaceId: a.space.id, from: "flows", to: " User flows " });
    expect(r).toEqual({ space: { id: a.space.id, name: a.space.name, color: a.space.color }, from: "Flows", to: "User flows", canvases: 2 });
    expect((await svc.getCanvas(OWNER, one.ref)).folder).toBe("User flows");
    expect((await svc.getCanvas(OWNER, two.ref)).folder).toBe("User flows");
    expect((await svc.getCanvas(OWNER, kept.ref)).folder).toBe("Before and after");
    expect((await svc.getCanvas(OWNER, far.ref)).folder).toBe("Flows");
    // Nothing on a canvas changed.
    expect((await svc.getCanvas(OWNER, one.ref)).seq).toBe(seq);
    const [row] = (await svc.listActivity(OWNER, { entityRef: a.space.id })).items;
    expect(row).toMatchObject({ entityType: "space", action: "updated", summary: 'Renamed canvas folder "Flows" to "User flows" (2 canvases)' });
  });

  it("merges into a folder the Space already has, and removes a folder with an empty name", async () => {
    const { space, add } = await shop();
    await add("One", "Flows");
    await add("Two", "Drafts");
    await add("Three", "Drafts");

    expect(await svc.renameCanvasFolder(OWNER, { spaceId: space.id, from: "Drafts", to: "FLOWS" })).toMatchObject({ from: "Drafts", to: "Flows", canvases: 2 });
    expect(names(await svc.listCanvasFolders(OWNER, { spaces: [space.id] }))).toEqual([["Flows", 3]]);
    // A new spelling of the same folder applies to all of it.
    expect(await svc.renameCanvasFolder(OWNER, { spaceId: space.id, from: "flows", to: "FLOWS" })).toMatchObject({ to: "FLOWS", canvases: 3 });
    expect(names(await svc.listCanvasFolders(OWNER, { spaces: [space.id] }))).toEqual([["FLOWS", 3]]);

    expect(await svc.renameCanvasFolder(OWNER, { spaceId: space.id, from: "FLOWS", to: "" })).toMatchObject({ to: "", canvases: 3 });
    expect(await svc.listCanvasFolders(OWNER, { spaces: [space.id] })).toEqual([]);
    expect((await svc.listCanvases(OWNER, { spaces: [space.id], folder: "none" })).length).toBe(3);
    const [row] = (await svc.listActivity(OWNER, { entityRef: space.id })).items;
    expect(row.summary).toBe('Removed canvas folder "FLOWS" (3 canvases kept)');
  });

  it("answers 404 for a folder the Space does not have, and 400 for a bad name", async () => {
    const { space, claude, add } = await shop();
    await add("One", "Flows");
    await expect(svc.renameCanvasFolder(OWNER, { spaceId: space.id, from: "Nope", to: "X" })).rejects.toMatchObject({ status: 404, message: 'Folder "Nope" not found' });
    await expect(svc.renameCanvasFolder(OWNER, { spaceId: space.id, from: "", to: "X" })).rejects.toMatchObject({ status: 400 });
    await expect(svc.renameCanvasFolder(OWNER, { spaceId: space.id, from: "Flows", to: "none" })).rejects.toMatchObject({ status: 400 });
    await expect(svc.renameCanvasFolder(OWNER, { spaceId: space.id, from: "Flows", to: "x".repeat(61) })).rejects.toMatchObject({ status: 400 });
    // The owner names the Space; a chat with one key need not.
    await expect(svc.renameCanvasFolder(OWNER, { from: "Flows", to: "X" })).rejects.toMatchObject({ status: 404 });
    expect(await svc.renameCanvasFolder(claude, { from: "Flows", to: "User flows" })).toMatchObject({ to: "User flows", canvases: 1 });
    // The same name again changes nothing and writes no second activity row.
    await svc.renameCanvasFolder(claude, { from: "User flows", to: "User flows" });
    expect((await svc.listActivity(OWNER, { entityRef: space.id })).items.filter((a) => a.summary.startsWith("Renamed canvas folder"))).toHaveLength(1);
  });
});

describe("the text a chat reads", () => {
  it("names the folder on a canvas_list line", async () => {
    const { space, add } = await shop();
    const filed = await add("Checkout", "Flows");
    const plain = await add("Notes");
    const [a, b] = await Promise.all([svc.getCanvas(OWNER, filed.ref), svc.getCanvas(OWNER, plain.ref)]);
    expect(canvasLine({ ...a, frames: undefined })).toContain(`${filed.ref} "Checkout" (${space.name}, folder "Flows") 0 frames`);
    expect(canvasLine({ ...b, frames: undefined })).toContain(`${plain.ref} "Notes" (${space.name}) 0 frames`);
  });
});

// ── REST ─────────────────────────────────────────────────────────────────────

const session = () => `${SESSION_COOKIE}=${createSessionToken()}`;
type Sent = { cookie?: string; key?: string; json?: unknown };

function request(method: string, pathname: string, o: Sent = {}): Request {
  const headers = new Headers();
  if (o.cookie) headers.set("cookie", o.cookie);
  if (o.key) {
    headers.set("authorization", "Bearer dev-token");
    headers.set("x-space-key", o.key);
  }
  const body = o.json === undefined ? undefined : JSON.stringify(o.json);
  if (body !== undefined) headers.set("content-type", "application/json");
  return new Request(`http://localhost/api/v1${pathname}`, { method, headers, body });
}

async function hit(handler: unknown, req: Request, params: Record<string, string> = {}) {
  const res = await (handler as (req: Request, ctx: { params: Promise<Record<string, string>> }) => Promise<Response>)(req, { params: Promise.resolve(params) });
  return { status: res.status, body: await res.json() };
}

describe("REST: /canvases and /canvases/folders", () => {
  it("creates in a folder, filters the list by it, moves with PATCH and lists the folders", async () => {
    const { space } = await makeSpace("Rest folders");
    const key = space.key;
    const made = await hit(canvasesRoute.POST, request("POST", "/canvases", { key, json: { title: "Checkout", folder: " Flows " } }));
    expect(made.status).toBe(201);
    expect(made.body).toMatchObject({ title: "Checkout", folder: "Flows" });
    const loose = await hit(canvasesRoute.POST, request("POST", "/canvases", { key, json: { title: "Notes" } }));
    expect(loose.body.folder).toBe("");

    const inFlows = await hit(canvasesRoute.GET, request("GET", "/canvases?folder=flows", { key }));
    expect(inFlows.body.map((c: { ref: string }) => c.ref)).toEqual([made.body.ref]);
    const inNone = await hit(canvasesRoute.GET, request("GET", "/canvases?folder=none", { key }));
    expect(inNone.body.map((c: { ref: string }) => c.ref)).toEqual([loose.body.ref]);
    const every = await hit(canvasesRoute.GET, request("GET", "/canvases", { key }));
    expect(every.body).toHaveLength(2);

    const moved = await hit(canvasRoute.PATCH, request("PATCH", `/canvases/${loose.body.ref}`, { key, json: { folder: "FLOWS" } }), { ref: loose.body.ref });
    expect(moved).toMatchObject({ status: 200, body: { folder: "Flows", seq: 0 } });
    const out = await hit(canvasRoute.PATCH, request("PATCH", `/canvases/${loose.body.ref}`, { key, json: { folder: null } }), { ref: loose.body.ref });
    expect(out.body.folder).toBe("");

    const folders = await hit(foldersRoute.GET, request("GET", "/canvases/folders", { key }));
    expect(folders).toEqual({ status: 200, body: [{ space: { id: space.id, name: "Rest folders", color: space.color }, name: "Flows", canvases: 1 }] });

    const bad = await hit(canvasesRoute.POST, request("POST", "/canvases", { key, json: { title: "Bad", folder: "x".repeat(61) } }));
    expect(bad).toMatchObject({ status: 400, body: { error: { code: "invalid" } } });
  });

  it("renames a folder with PATCH /canvases/folders, in snake_case, and answers 404 for an unknown one", async () => {
    const { space } = await makeSpace("Rest rename");
    await svc.createCanvas(OWNER, { spaceId: space.id, title: "One", folder: "Flows" });
    const cookie = session();
    const renamed = await hit(foldersRoute.PATCH, request("PATCH", "/canvases/folders", { cookie, json: { space_id: space.id, from: "flows", to: "User flows" } }));
    expect(renamed).toMatchObject({ status: 200, body: { from: "Flows", to: "User flows", canvases: 1 } });
    const missing = await hit(foldersRoute.PATCH, request("PATCH", "/canvases/folders", { key: space.key, json: { from: "Flows", to: "X" } }));
    expect(missing).toMatchObject({ status: 404, body: { error: { code: "not_found", message: 'Folder "Flows" not found' } } });
    expect((await hit(foldersRoute.GET, request("GET", "/canvases/folders"))).status).toBe(401);
  });

  it("gives a chat and a locked owner only their own Space's folders", async () => {
    const mine = await makeSpace("Rest mine");
    const theirs = await makeSpace("Rest theirs");
    await svc.createCanvas(OWNER, { spaceId: mine.space.id, title: "One", folder: "Flows" });
    await svc.createCanvas(OWNER, { spaceId: theirs.space.id, title: "Two", folder: "Secret plans" });

    const chat = await hit(foldersRoute.GET, request("GET", `/canvases/folders?space=${theirs.space.id}`, { key: mine.space.key }));
    expect(chat.body).toEqual([]);
    const locked = `${session()}; ${LOCK_COOKIE}=${mine.space.id}`;
    const seen = await hit(foldersRoute.GET, request("GET", "/canvases/folders", { cookie: locked }));
    expect(seen.body.map((f: { name: string }) => f.name)).toEqual(["Flows"]);
    expect((await hit(canvasesRoute.GET, request("GET", "/canvases?folder=Secret+plans", { cookie: locked }))).body).toEqual([]);
    const refused = await hit(foldersRoute.PATCH, request("PATCH", "/canvases/folders", { cookie: locked, json: { space_id: theirs.space.id, from: "Secret plans", to: "Open" } }));
    expect(refused.status).toBe(404);
    // Unlocked, the owner sees both.
    const open = await hit(foldersRoute.GET, request("GET", `/canvases/folders?space=${mine.space.id},${theirs.space.id}`, { cookie: session() }));
    expect(open.body.map((f: { name: string }) => f.name).sort()).toEqual(["Flows", "Secret plans"]);
  });
});

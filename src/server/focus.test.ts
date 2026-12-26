import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { FOCUS_COOKIE, LOCK_COOKIE } from "@/lib/focus";
import type { Access, SpaceRef } from "@/lib/types";
import { loadTaskDetail } from "./actions/task-detail-data";
import { getApiAccess } from "./auth";
import { buildFocus, findItemSpace, focusedAccess, isInAnotherSpace } from "./focus";
import * as svc from "./service";
import { makeSpace, OWNER, setupTestDb } from "./service/test-helpers";
import { createSessionToken, SESSION_COOKIE } from "./session";

setupTestDb();

const ref = (s: { id: string; name: string; color: string }): SpaceRef => ({ id: s.id, name: s.name, color: s.color as SpaceRef["color"] });

/** Two Spaces, each with one of everything a module lists. `B` is the Space that must never show. */
async function twoSpaces(tag: string) {
  const a = (await makeSpace(`${tag} Alpha`)).space;
  const b = (await makeSpace(`${tag} Hidden`)).space;
  const fill = async (spaceId: string, word: string) => {
    const milestone = await svc.createMilestone(OWNER, { spaceId, title: `${word} milestone` });
    const task = await svc.createTask(OWNER, { spaceId, title: `${word} task`, type: "feature", milestone: milestone.ref });
    const child = await svc.createTask(OWNER, { parent: task.ref, title: `${word} child` });
    const draft = await svc.createTask(OWNER, { spaceId, title: `${word} draft`, isDraft: true });
    const old = await svc.createTask(OWNER, { spaceId, title: `${word} archived task` });
    await svc.archiveTask(OWNER, old.ref);
    const document = await svc.createDocument(OWNER, { spaceId, title: `${word} document`, body: `${word} body` });
    const decision = await svc.createDecision(OWNER, { spaceId, title: `${word} decision` });
    const canvas = await svc.createCanvas(OWNER, { spaceId, title: `${word} canvas` });
    return { milestone, task, child, draft, old, document, decision, canvas };
  };
  const inA = await fill(a.id, `${tag}alpha`);
  const inB = await fill(b.id, `${tag}hidden`);
  const focus = buildFocus({ cookie: a.id }, [ref(a), ref(b)]);
  return { a, b, inA, inB, focus, access: focus.access, word: `${tag}hidden` };
}

/** Nothing of the hidden Space in a value that would be sent to the browser. */
function expectClean(value: unknown, s: Awaited<ReturnType<typeof twoSpaces>>) {
  const text = JSON.stringify(value);
  for (const needle of [s.b.id, s.b.name, s.b.key, s.word, ...Object.values(s.inB).map((x) => `"${x.ref}"`)]) {
    expect(text.includes(needle), `leaks ${needle}`).toBe(false);
  }
}

describe("buildFocus", () => {
  const A: SpaceRef = { id: "sp_aaaaaaaaaa", name: "A", color: "blue" };
  const B: SpaceRef = { id: "sp_bbbbbbbbbb", name: "B", color: "red" };

  it("is full owner access over every Space when nothing is focused", () => {
    const f = buildFocus({}, [A, B]);
    expect(f.access).toEqual({ actor: "owner", spaces: "all" });
    expect(f.id).toBeUndefined();
    expect(f.spaces).toBeUndefined();
    expect(f.visible).toEqual([A, B]);
    expect(f.switchable).toEqual([A, B]);
  });

  it("narrows access and the Spaces a page may name to the focused Space, and keeps the switcher's list", () => {
    const f = buildFocus({ param: B.id, cookie: A.id }, [A, B]);
    expect(f.access).toEqual({ actor: "owner", spaces: [B.id], owner: true });
    expect(f.space).toEqual(B);
    expect(f.spaces).toEqual([B.id]);
    expect(f.visible).toEqual([B]);
    expect(f.switchable).toEqual([A, B]);
    expect(f.locked).toBe(false);
  });

  it("while locked ignores the param and offers only the locked Space", () => {
    const f = buildFocus({ param: B.id, cookie: B.id, lock: A.id }, [A, B]);
    expect(f.locked).toBe(true);
    expect(f.access).toEqual(focusedAccess([A.id]));
    expect(f.visible).toEqual([A]);
    expect(f.switchable).toEqual([A]);
  });

  it("a stale cookie is All Spaces; an archived Space counts as stale", () => {
    // `active` never holds archived Spaces, so an archived Space is simply not in it.
    const f = buildFocus({ cookie: B.id }, [A]);
    expect(f.staleCookie).toBe(true);
    expect(f.access.spaces).toBe("all");
  });

  it("a lock on a Space that is gone reaches no Space at all", () => {
    const f = buildFocus({ param: A.id, lock: B.id }, [A]);
    expect(f.locked).toBe(true);
    expect(f.access).toEqual(focusedAccess([]));
    expect(f.visible).toEqual([]);
    expect(f.switchable).toEqual([]);
  });
});

describe("a focused Space hides every other Space's rows, module by module", () => {
  it("board, all tasks, blocked, drafts and archive (listTasks)", async () => {
    const s = await twoSpaces("list");
    for (const input of [
      { drafts: "exclude" as const, sort: "ordinal" as const, limit: 1000 },
      { drafts: "only" as const },
      { archivedOnly: true, drafts: "include" as const },
      { status: ["To Do"] },
      // A filter that asks for the hidden Space by id gets nothing, not that Space.
      { spaces: [s.b.id] },
    ]) {
      const list = await svc.listTasks(s.access, input);
      expectClean(list, s);
    }
    const board = await svc.listTasks(s.access, { drafts: "exclude" });
    expect(board.items.map((t) => t.ref).sort()).toEqual([s.inA.task.ref, s.inA.child.ref].sort());
    expect((await svc.listTasks(s.access, { spaces: [s.b.id] })).total).toBe(0);
    expectClean(await svc.exportBoardMarkdown(s.access, {}), s);
  });

  it("milestones, documents, decisions and canvases, live and archived", async () => {
    const s = await twoSpaces("content");
    for (const archivedOnly of [false, true]) {
      expectClean(await svc.listMilestones(s.access, { archivedOnly }), s);
      expectClean(await svc.listDocuments(s.access, { archivedOnly }), s);
      expectClean(await svc.listDecisions(s.access, { archivedOnly }), s);
      expectClean(await svc.listCanvases(s.access, { archivedOnly }), s);
    }
    expect((await svc.listMilestones(s.access, {})).map((m) => m.ref)).toEqual([s.inA.milestone.ref]);
    expect((await svc.listDocuments(s.access, {})).map((d) => d.ref)).toEqual([s.inA.document.ref]);
    expect((await svc.listDecisions(s.access, {})).map((d) => d.ref)).toEqual([s.inA.decision.ref]);
    expect((await svc.listCanvases(s.access, {})).map((c) => c.ref)).toEqual([s.inA.canvas.ref]);
  });

  it("statistics, activity, actors, sidebar counts and the board version", async () => {
    const s = await twoSpaces("stats");
    await svc.addComment({ actor: "hidden-chat", spaces: [s.b.id] }, s.inB.task.ref, { body: "from the hidden Space" });

    expectClean(await svc.statistics(s.access, {}), s);
    const page = await svc.listActivity(s.access, { limit: 200 });
    expect(page.items.length).toBeGreaterThan(0);
    expect(page.items.every((r) => r.spaceId === s.a.id)).toBe(true);
    expectClean(page, s);
    expect(await svc.listActors(s.access)).not.toContain("hidden-chat");
    await expect(svc.listActivity(s.access, { spaceId: s.b.id })).rejects.toMatchObject({ code: "not_found" });

    const counts = await svc.getNavCounts(s.access);
    expect(counts).toMatchObject({ board: 1, tasks: 2, drafts: 1, archive: 1, milestones: 1, documents: 1, decisions: 1, canvases: 1 });
    expect(await svc.getNavCounts(s.access, { spaces: [s.b.id] })).toMatchObject({ tasks: 0, documents: 0, canvases: 0 });

    // A write in the hidden Space does not move the focused board's change marker.
    const before = await svc.getVersion(s.access, {});
    await svc.createTask(OWNER, { spaceId: s.b.id, title: "stats later" });
    expect(await svc.getVersion(s.access, {})).toBe(before);
  });

  it("search (the command palette) and the Space lists for pickers", async () => {
    const s = await twoSpaces("find");
    expect(await svc.search(s.access, s.word)).toEqual([]);
    expect(await svc.search(s.access, s.word, { spaces: [s.b.id] })).toEqual([]);
    const own = await svc.search(s.access, "findalpha");
    expect(own.length).toBeGreaterThan(0);
    expectClean(own, s);

    expect((await svc.listSpaceRefs(s.access)).map((x) => x.id)).toEqual([s.a.id]);
    expect((await svc.listSpaces(s.access, { includeArchived: true })).map((x) => x.id)).toEqual([s.a.id]);
    expectClean(await svc.listDeployments(s.access, {}), s);
  });

  it("item pages and the task sheet: another Space's item is not found, and found to be elsewhere", async () => {
    const s = await twoSpaces("item");
    await expect(loadTaskDetail(s.access, s.inB.task.ref)).rejects.toMatchObject({ code: "not_found" });
    await expect(svc.getDocument(s.access, s.inB.document.ref)).rejects.toMatchObject({ code: "not_found" });
    await expect(svc.getDecision(s.access, s.inB.decision.ref)).rejects.toMatchObject({ code: "not_found" });
    await expect(svc.getCanvas(s.access, s.inB.canvas.ref)).rejects.toMatchObject({ code: "not_found" });

    expect(await isInAnotherSpace(s.focus, "task", s.inB.task.ref)).toBe(true);
    expect(await isInAnotherSpace(s.focus, "document", s.inB.document.ref)).toBe(true);
    expect(await isInAnotherSpace(s.focus, "decision", s.inB.decision.ref)).toBe(true);
    expect(await isInAnotherSpace(s.focus, "canvas", s.inB.canvas.ref)).toBe(true);
    expect(await isInAnotherSpace(s.focus, "task", s.inA.task.ref)).toBe(false);
    expect(await isInAnotherSpace(s.focus, "task", "T-999999")).toBe(false);
    expect(await findItemSpace("canvas", "CV-999999")).toBeNull();
    // Under All Spaces nothing is "elsewhere".
    expect(await isInAnotherSpace(buildFocus({}, [ref(s.a), ref(s.b)]), "task", s.inB.task.ref)).toBe(false);

    const detail = await loadTaskDetail(s.access, s.inA.task.ref);
    expect(detail.spaces.map((x) => x.id)).toEqual([s.a.id]);
    expect(detail.task.children.map((c) => c.ref)).toEqual([s.inA.child.ref]);
    expectClean(detail, s);
  });

  it("writes cannot reach the hidden Space, and the owner's own rights stay", async () => {
    const s = await twoSpaces("write");
    await expect(svc.updateTask(s.access, s.inB.task.ref, { title: "x" })).rejects.toMatchObject({ code: "not_found" });
    await expect(svc.archiveSpace(s.access, s.b.id)).rejects.toMatchObject({ code: "not_found" });
    await expect(svc.createTask(s.access, { spaceId: s.b.id, title: "x" })).rejects.toMatchObject({ code: "not_found" });
    // Owner-only operations still work while focused.
    const settings = await svc.getSettings(s.access);
    await expect(svc.updateSettings(s.access, { labels: settings.labels })).resolves.toBeTruthy();
    await svc.archiveCanvas(s.access, s.inA.canvas.ref);
    await expect(svc.deleteCanvas(s.access, s.inA.canvas.ref)).resolves.toMatchObject({ deleted: true });
    // A Space name must stay unique among every Space, hidden ones included.
    await expect(svc.updateSpace(s.access, s.a.id, { name: s.b.name })).rejects.toMatchObject({ code: "conflict" });
    // A chat's uniqueness check is unchanged: it cannot probe hidden names.
    const chat: Access = { actor: "chat", spaces: [s.a.id] };
    await expect(svc.updateSpace(chat, s.a.id, { name: s.b.name })).resolves.toMatchObject({ name: s.b.name });
  });

  it("a task moved in from another Space shows no id of that Space in its history", async () => {
    const s = await twoSpaces("move");
    const moved = await svc.createTask(OWNER, { spaceId: s.b.id, title: "move traveller" });
    await svc.updateTask(OWNER, moved.ref, { spaceId: s.a.id });
    const detail = await loadTaskDetail(s.access, moved.ref);
    expect(JSON.stringify(detail.task.activity).includes(s.b.id)).toBe(false);
    const page = await svc.listActivity(s.access, { entityRef: moved.ref });
    expect(JSON.stringify(page.items).includes(s.b.id)).toBe(false);
    expect(page.items.some((r) => r.changes.spaceId?.from === "another Space" && r.changes.spaceId?.to === s.a.id)).toBe(true);
    // Every other way a task comes back carries the same history: an edit, a move on the board.
    const edited = await svc.updateTask(s.access, moved.ref, { title: "move traveller, renamed" });
    expect(JSON.stringify(edited).includes(s.b.id)).toBe(false);
    // Under All Spaces, and for a chat, the history is left as recorded.
    const all = await svc.listActivity(OWNER, { entityRef: moved.ref });
    expect(all.items.some((r) => r.changes.spaceId?.from === s.b.id)).toBe(true);
    const chat = await svc.listActivity({ actor: "chat", spaces: [s.a.id] }, { entityRef: moved.ref });
    expect(chat.items.some((r) => r.changes.spaceId?.from === s.b.id)).toBe(true);
  });
});

describe("settings while a Space is focused", () => {
  it("leave out the labels that only other Spaces use", async () => {
    const s = await twoSpaces("labels");
    const mine = `label-mine-${s.a.id}`;
    const theirs = `label-theirs-${s.b.id}`;
    const before = await svc.getSettings(OWNER);
    await svc.updateSettings(OWNER, { labels: [...before.labels, mine, theirs] });
    await svc.createTask(OWNER, { spaceId: s.a.id, title: "labels mine", labels: [mine] });
    await svc.createTask(OWNER, { spaceId: s.b.id, title: "labels theirs", labels: [theirs] });
    const unused = `label-unused-${s.a.id}`;
    const shared = `label-shared-${s.a.id}`;
    await svc.updateSettings(OWNER, { labels: [...before.labels, mine, theirs, unused, shared] });
    await svc.createTask(OWNER, { spaceId: s.a.id, title: "labels shared a", labels: [shared] });
    await svc.createTask(OWNER, { spaceId: s.b.id, title: "labels shared b", labels: [shared] });
    const locked = await svc.getSettings(s.access);
    expect(locked.labels).toEqual(expect.arrayContaining([mine, unused, shared]));
    expect(locked.labels).not.toContain(theirs);
    // Under All Spaces, on the Settings page and for a chat, the list is the whole one.
    expect((await svc.getSettings(OWNER)).labels).toContain(theirs);
    expect((await svc.getAllSettings(s.access)).labels).toContain(theirs);
    expect((await svc.getSettings({ actor: "chat", spaces: [s.a.id] })).labels).toContain(theirs);
    await expect(svc.getAllSettings({ actor: "chat", spaces: [s.a.id] })).rejects.toMatchObject({ code: "forbidden" });
    // The statuses and the rest are unchanged.
    expect(locked.statuses).toEqual(before.statuses);
  });
});

describe("the owner cookie on /api/v1 while other Spaces are hidden", () => {
  const session = `${SESSION_COOKIE}=${encodeURIComponent(createSessionToken())}`;
  const request = (cookie: string) => new Request("http://x/api/v1/tasks", { headers: { cookie } });

  it("reaches only the locked Space", async () => {
    const { space } = await makeSpace("api locked");
    expect(await getApiAccess(request(`${session}; ${LOCK_COOKIE}=${space.id}`))).toEqual({
      actor: "owner",
      spaces: [space.id],
      owner: true,
    });
  });

  it("is not narrowed by the focus cookie alone, nor by a malformed lock", async () => {
    const { space } = await makeSpace("api focused");
    expect(await getApiAccess(request(`${session}; ${FOCUS_COOKIE}=${space.id}`))).toEqual({ actor: "owner", spaces: "all" });
    expect(await getApiAccess(request(`${session}; ${LOCK_COOKIE}=1`))).toEqual({ actor: "owner", spaces: "all" });
  });

  it("does not let a lock cookie stand in for the session", async () => {
    const { space } = await makeSpace("api no session");
    await expect(getApiAccess(request(`${LOCK_COOKIE}=${space.id}`))).rejects.toMatchObject({ status: 401 });
  });
});

/** New pages and actions cannot forget the focus: these fail when one reads the session on its own. */
describe("every signed-in page and action goes through the Space focus", () => {
  const root = path.resolve(import.meta.dirname, "..");
  const walk = (dir: string): string[] =>
    readdirSync(dir).flatMap((name) => {
      const p = path.join(dir, name);
      return statSync(p).isDirectory() ? walk(p) : [p];
    });
  const rel = (p: string) => path.relative(root, p);
  const appFiles = walk(path.join(root, "app", "(app)")).filter((p) => /\.tsx?$/.test(p) && !p.includes(".test."));

  it("pages and the layout call requireFocus, never requireOwner or getOwnerAccess", () => {
    const pages = appFiles.filter((p) => /(page|layout)\.tsx$/.test(p));
    expect(pages.length).toBeGreaterThan(15);
    for (const p of pages) {
      const text = readFileSync(p, "utf8");
      expect([rel(p), /\brequireFocus\(/.test(text)]).toEqual([rel(p), true]);
      expect([rel(p), /\b(requireOwner|getOwnerAccess)\(/.test(text)]).toEqual([rel(p), false]);
    }
  });

  it("only the Spaces page, Connect and the sidebar's switcher may use full owner access", () => {
    const allowed = ["app/(app)/spaces/page.tsx", "app/(app)/connect/page.tsx", "app/(app)/layout.tsx"];
    for (const p of appFiles) {
      if (allowed.includes(rel(p))) continue;
      expect([rel(p), /OWNER_ACCESS/.test(readFileSync(p, "utf8"))]).toEqual([rel(p), false]);
    }
  });

  it("no page or component reads the Space from the URL by itself on the server", () => {
    for (const p of appFiles) {
      const text = readFileSync(p, "utf8");
      expect([rel(p), /param\(\s*\w+\s*,\s*"space"\s*\)|searchParams\.space\b/.test(text)]).toEqual([rel(p), false]);
    }
  });

  it("Server Actions take their Access from runAction or runQuery", () => {
    const actions = [
      ...walk(path.join(root, "server", "actions")),
      ...appFiles,
      ...walk(path.join(root, "app", "actions")),
    ].filter((p) => /\.ts$/.test(p) && !p.includes(".test.") && /^["']use server["'];?$/m.test(readFileSync(p, "utf8")));
    expect(actions.length).toBeGreaterThanOrEqual(6);
    for (const p of actions) {
      const text = readFileSync(p, "utf8");
      expect([rel(p), /\b(requireOwner|getOwnerAccess)\(|OWNER_ACCESS/.test(text)]).toEqual([rel(p), false]);
      expect([rel(p), /\b(runAction|runQuery|actionFocus)\(/.test(text)]).toEqual([rel(p), true]);
    }
  });
});

/**
 * Each block pins one control of docs/canvas/SPEC.md 11.1, on the server side. The rendering side is
 * `src/components/canvas/canvas-render-security.test.ts`.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { eq } from "drizzle-orm";
import { NextRequest } from "next/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as shareSnapshotRoute from "@/app/api/share/[token]/route";
import * as shareAssetRoute from "@/app/api/share/[token]/assets/[id]/route";
import * as shareOpsRoute from "@/app/api/share/[token]/ops/route";
import * as shareSeqRoute from "@/app/api/share/[token]/seq/route";
import { ASSET_CSP } from "@/server/asset-response";
import { forgetShareUnits } from "@/app/api/share/_lib/limit";
import * as canvasAssetRoute from "@/app/api/v1/canvases/[ref]/assets/[id]/route";
import * as canvasOpsRoute from "@/app/api/v1/canvases/[ref]/ops/route";
import * as attachmentRoute from "@/app/api/v1/tasks/[ref]/attachments/[id]/route";
import * as tasksRoute from "@/app/api/v1/tasks/route";
import { DEAD_LINK_HEADING, DEAD_LINK_TEXT } from "@/app/share/dead-link";
import { generateId } from "@/lib/canvas/ids";
import { config as proxyConfig, proxy } from "@/proxy";
import * as database from "./db";
import { getDb } from "./db";
import { canvasShares } from "./db/schema";
import * as svc from "./service";
import * as shares from "./service/canvas-shares";
import { insertAsset, liveById, makeCanvas, ops } from "./service/canvas-test-helpers";
import { OWNER, setupTestDb } from "./service/test-helpers";
import { chatActor, createSessionToken, SESSION_COOKIE } from "./session";
import { shareOriginProblem } from "./share-origin";

setupTestDb();

afterEach(() => {
  shares.forgetShareMemory();
  forgetShareUnits();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

const ROOT = process.cwd();
const GONE = '{"error":{"code":"not_found","message":"Link not available"}}';
const OWNER_COOKIE = () => ({ cookie: `${SESSION_COOKIE}=${createSessionToken()}` });
const AGENT = { authorization: "Bearer dev-token" };

type Sent = { headers?: Record<string, string>; json?: unknown; host?: string };

function request(method: string, pathname: string, o: Sent = {}): Request {
  const headers = new Headers(o.headers);
  const body = o.json === undefined ? undefined : JSON.stringify(o.json);
  if (body !== undefined) {
    headers.set("content-type", "application/json");
    headers.set("content-length", String(Buffer.byteLength(body)));
  }
  return new Request(`http://${o.host ?? "localhost"}${pathname}`, { method, headers, body });
}

async function hit(handler: unknown, req: Request, params: Record<string, string>) {
  const res = await (handler as (req: Request, ctx: { params: Promise<Record<string, string>> }) => Promise<Response>)(req, { params: Promise.resolve(params) });
  const text = await res.text();
  return { res, status: res.status, text, body: (res.headers.get("content-type") ?? "").includes("json") ? JSON.parse(text) : null };
}

const shareSeq = (token: string, o: Sent = {}) => hit(shareSeqRoute.GET, request("GET", `/api/share/${token}/seq`, o), { token });
const shareSnapshot = (token: string, o: Sent = {}) => hit(shareSnapshotRoute.GET, request("GET", `/api/share/${token}`, o), { token });
const shareAsset = (token: string, id: number, o: Sent = {}) =>
  hit(shareAssetRoute.GET, request("GET", `/api/share/${token}/assets/${id}`, o), { token, id: String(id) });
const shareWrite = (token: string, list: unknown[], o: Sent = {}) =>
  hit(shareOpsRoute.POST, request("POST", `/api/share/${token}/ops`, { ...o, json: { ops: list } }), { token });
const ownerWrite = (ref: string, list: unknown[], o: Sent = {}) =>
  hit(canvasOpsRoute.POST, request("POST", `/api/v1/canvases/${ref}/ops`, { ...o, json: { ops: list } }), { ref });

const note = (id: string, extra: Record<string, unknown> = {}) => ({ op: "set", id, kind: "note", text: "Why the button moved", ...extra });
const guestNote = (extra: Record<string, unknown> = {}) => ({ op: "set", id: generateId("note"), kind: "note", text: "Looks right to me.", ...extra });

/** A canvas a chat filled, with one image, and a link to it. */
async function shared(input: Parameters<typeof svc.createShare>[2] = {}) {
  const made = await makeCanvas("Checkout page changes");
  const image = await insertAsset(made.space.id);
  await ops(made.claude, made.ref, [note("why"), { op: "set", id: "after", kind: "image", asset: image, alt: "Checkout page with the Pay button" }]);
  const share = await svc.createShare(OWNER, made.ref, { label: "Design review", ...input });
  return { ...made, image, share, token: share.token };
}

/** A database that throws on any use. `then` stays undefined so a promise can carry it. */
function noDatabase() {
  const touched: string[] = [];
  const db = new Proxy(
    {},
    {
      get(_target, prop) {
        if (prop === "then") return undefined;
        touched.push(String(prop));
        throw new Error(`the database was used: ${String(prop)}`);
      },
    },
  );
  const spy = vi.spyOn(database, "getDb").mockResolvedValue(db as never);
  return { spy, touched };
}

function filesUnder(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const file = path.join(dir, name);
    return statSync(file).isDirectory() ? filesUnder(file) : [file];
  });
}
const source = (file: string) => readFileSync(file, "utf8");
const SHARE_SOURCES = [...filesUnder(path.join(ROOT, "src/app/api/share")), ...filesUnder(path.join(ROOT, "src/app/share"))].filter((f) => /\.tsx?$/.test(f));

describe("a share link reaches one canvas and nothing else (rows 9 and 23)", () => {
  it("resolves to a share and a canvas, never to an Access", async () => {
    const s = await shared();
    const resolved = await shares.resolveShare(s.token);
    expect(Object.keys(resolved).sort()).toEqual(["canvas", "share", "version"]);
    for (const part of [resolved, resolved.share, resolved.canvas]) {
      expect(part).not.toHaveProperty("spaces");
      expect(part).not.toHaveProperty("actor");
    }
  });

  it("has no share function that takes an Access or a Space id", () => {
    const text = source(path.join(ROOT, "src/server/service/canvas-shares.ts"));
    const signatures = [...text.matchAll(/^export (?:async )?function (share[A-Z]\w*|resolveShare|heldShareSeq)\(([^)]*)\)/gm)];
    expect(signatures.map((m) => m[1]).sort()).toEqual(
      ["heldShareSeq", "resolveShare", "shareApplyOps", "shareAssetFile", "shareChanges", "shareSeq", "shareSnapshot", "shareUploadImage"].sort(),
    );
    for (const [, name, params] of signatures) {
      expect([name, /\baccess\b|Access|spaceId|spaces/.test(params)]).toEqual([name, false]);
      if (name.startsWith("share")) expect([name, params.trim().startsWith("resolved: ResolvedShare")]).toEqual([name, true]);
    }
  });

  it("has no request function for a link that takes an Access or a Space id", () => {
    const text = source(path.join(ROOT, "src/server/service/canvas-requests.ts")).replace(/\n\s*/g, " ");
    const signatures = [...text.matchAll(/export (?:async )?function (share[A-Z]\w*)\(([^)]*)\)/g)];
    expect(signatures.map((m) => m[1]).sort()).toEqual(["shareCancelRequest", "shareCreateRequest", "shareEditRequest", "shareListRequests", "shareRequestSnapshot"]);
    for (const [, name, params] of signatures) {
      expect([name, /\baccess\b|Access|spaceId|spaces/.test(params)]).toEqual([name, false]);
      expect([name, params.trim().startsWith("resolved: ResolvedShare")]).toEqual([name, true]);
    }
  });

  it("builds no Access, reads no cookie and calls only the share functions in the public routes and the page", () => {
    expect(SHARE_SOURCES.length).toBeGreaterThanOrEqual(10);
    for (const file of SHARE_SOURCES) {
      const text = source(file);
      const name = path.relative(ROOT, file);
      expect([name, /@\/server\/auth|next\/headers|cookies\(|getApiAccess|getOwnerAccess|requireOwner|OWNER_ACCESS|spaces:\s*\[|spaces:\s*"all"/.test(text)]).toEqual([name, false]);
      // The request routes of a link call the share functions of the request service (section 15), and nothing else of it.
      for (const m of text.matchAll(/from "(@\/server\/service[^"]*)"/g))
        expect([name, ["@/server/service/canvas-shares", "@/server/service/canvas-requests"].includes(m[1])]).toEqual([name, true]);
      for (const m of text.matchAll(/import \{([^}]*)\} from "@\/server\/service\/canvas-requests"/g))
        for (const imported of m[1].split(",").map((part) => part.trim()).filter(Boolean)) expect([name, imported.startsWith("share")]).toEqual([name, true]);
      expect([name, /access-control-allow/i.test(text)]).toEqual([name, false]);
    }
  });

  it("serves no asset of the same Space that only another canvas uses [106]", async () => {
    const s = await shared();
    const other = await svc.createCanvas(OWNER, { spaceId: s.space.id, title: "Returns page changes" });
    const theirs = await insertAsset(s.space.id);
    await ops(s.claude, other.ref, [{ op: "set", id: "theirs", kind: "image", asset: theirs, alt: "Returns page" }]);

    expect((await shareAsset(s.token, s.image)).status).toBe(200);
    const r = await shareAsset(s.token, theirs);
    expect(r.status).toBe(404);
    expect(r.text).toBe(GONE);
    // Nor with its ETag: the 304 comes after the check.
    const [row] = await (await getDb()).select().from(database.schema.canvasAssets).where(eq(database.schema.canvasAssets.id, theirs));
    expect((await shareAsset(s.token, theirs, { headers: { "if-none-match": `"${row.sha256}"` } })).status).toBe(404);
  });

  it("lets a guest name no asset of another canvas and no image the owner deleted [107, 196]", async () => {
    const s = await shared({ mode: "edit" });
    const other = await svc.createCanvas(OWNER, { spaceId: s.space.id, title: "Returns page changes" });
    const theirs = await insertAsset(s.space.id);
    await ops(s.claude, other.ref, [{ op: "set", id: "theirs", kind: "image", asset: theirs, alt: "Returns page" }]);
    await ops(OWNER, s.ref, [{ op: "remove", id: "after" }]);

    for (const id of [theirs, s.image]) {
      const r = await shareWrite(s.token, [{ op: "set", id: generateId("image"), kind: "image", asset: id, alt: "Taken" }]);
      expect(r.status).toBe(400);
      expect(r.body.error.message).toContain(`asset ${id} not found`);
      expect((await shareAsset(s.token, id)).status).toBe(404);
    }
    expect([...(await liveById(s.ref)).keys()]).toEqual(["why"]);
  });

  it("answers the same with and without the owner's cookie or an agent token [113]", async () => {
    const s = await shared();
    const agent = { ...AGENT, "x-space-key": s.space.key };
    for (const read of [(o: Sent) => shareSnapshot(s.token, o), (o: Sent) => shareAsset(s.token, s.image, o)]) {
      const plain = await read({});
      expect(plain.status).toBe(200);
      for (const headers of [OWNER_COOKIE(), agent]) {
        const withIt = await read({ headers });
        expect(withIt.status).toBe(plain.status);
        expect(withIt.text).toBe(plain.text);
      }
    }
    // A view link stays view only for the owner too, and a dead token stays dead.
    expect((await shareWrite(s.token, [note("owner-note")], { headers: OWNER_COOKIE() })).status).toBe(403);
    expect((await shareSeq(`${"a".repeat(32)}.${"A".repeat(43)}`, { headers: OWNER_COOKIE() })).text).toBe(GONE);
    expect((await liveById(s.ref)).has("owner-note")).toBe(false);
  });
});

describe("a forged or dead token costs no query (rows 5 and 13)", () => {
  it("refuses a forged token without touching the database [97]", async () => {
    const s = await shared({ mode: "edit" });
    const last = s.token.slice(-1);
    const forged = [s.token.slice(0, -1) + (last === "A" ? "B" : "A"), `${"b".repeat(32)}.${s.token.split(".")[1]}`, s.token.slice(0, 60), "abc"];
    const { spy, touched } = noDatabase();
    for (const token of forged) {
      for (const r of [await shareSeq(token), await shareSnapshot(token), await shareAsset(token, s.image), await shareWrite(token, [guestNote()])]) {
        expect(r.status).toBe(404);
        expect(r.text).toBe(GONE);
      }
      expect(proxy(new NextRequest(`http://localhost/share/${token}`)).status).toBe(404);
    }
    expect(spy).not.toHaveBeenCalled();
    expect(touched).toEqual([]);
    // The stand-in does throw for a token that parses.
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    expect((await shareSnapshot(s.token)).status).toBe(500);
    expect(spy).toHaveBeenCalled();
  });

  it("answers a link it found revoked from memory on the second request [203]", async () => {
    const s = await shared();
    await (await getDb()).update(canvasShares).set({ revokedAt: new Date() }).where(eq(canvasShares.id, s.share.id));
    const first = await shareSeq(s.token);
    expect(first.text).toBe(GONE);

    const { spy } = noDatabase();
    for (const r of [await shareSeq(s.token), await shareSnapshot(s.token), await shareAsset(s.token, s.image)]) {
      expect(r.status).toBe(404);
      expect(r.text).toBe(GONE);
    }
    expect(spy).not.toHaveBeenCalled();
  });

  it("answers a link the owner revoked on this instance without a query, on the next request [98]", async () => {
    const s = await shared();
    expect((await shareSeq(s.token)).status).toBe(200);
    await svc.revokeShare(OWNER, s.ref, s.share.id);
    const { spy } = noDatabase();
    expect((await shareSeq(s.token)).text).toBe(GONE);
    expect(spy).not.toHaveBeenCalled();
  });
});

describe("the proxy (11.3)", () => {
  const visit = (url: string, headers: Record<string, string> = {}) => proxy(new NextRequest(url, { headers }));
  const passes = (res: Response) => res.headers.get("x-middleware-next") === "1";

  it("answers 404 with the friendly page for a share path that cannot be a link [205]", async () => {
    const s = await shared();
    const { spy } = noDatabase();
    for (const p of ["/share", "/share/", "/share/a/b", `/share/${s.token}/x`, `/share/${s.token.slice(0, 70)}`, `/share/${s.token}x`, "/share/abc"]) {
      const res = visit(`http://localhost${p}`);
      expect([p, res.status]).toEqual([p, 404]);
      expect(res.headers.get("content-type")).toBe("text/html; charset=utf-8");
      expect(res.headers.get("cache-control")).toBe("no-store");
      expect(res.headers.get("x-robots-tag")).toBe("noindex, nofollow");
      const html = await res.text();
      expect(html).toContain(`<h1>${DEAD_LINK_HEADING}</h1>`);
      expect(html).toContain(DEAD_LINK_TEXT);
      expect(html).not.toMatch(/<script|src=|href=|url\(/i);
    }
    // A well-formed token passes without a session, whether its link is alive or not: the page decides.
    expect(passes(visit(`http://localhost/share/${s.token}`))).toBe(true);
    expect(spy).not.toHaveBeenCalled();
  });

  it("still sends every other page without a session to /login, and lets /login and /logout through", () => {
    const board = visit("http://localhost/board?type=feature");
    expect(board.status).toBe(307);
    expect(board.headers.get("location")).toBe("http://localhost/login?next=%2Fboard%3Ftype%3Dfeature");
    expect(visit("http://localhost/shared").status).toBe(307);
    // The root goes to the board, with or without a session. The proxy does it, so the share hostname never does.
    for (const headers of [{}, OWNER_COOKIE()]) {
      const root = visit("http://localhost/", headers);
      expect([root.status, root.headers.get("location")]).toEqual([307, "http://localhost/board?type=feature"]);
    }
    expect(source(path.join(ROOT, "next.config.ts"))).not.toMatch(/redirects\s*\(/);
    expect(passes(visit("http://localhost/login"))).toBe(true);
    expect(passes(visit("http://localhost/logout"))).toBe(true);
    expect(passes(visit("http://localhost/board", OWNER_COOKIE()))).toBe(true);

    const matcher = new RegExp(`^${proxyConfig.matcher[0]}$`);
    for (const p of ["/share/x", "/login", "/logout", "/board", "/canvases/CV-3"]) expect([p, matcher.test(p)]).toEqual([p, true]);
    for (const p of ["/api/share/x/seq", "/api/v1/tasks", "/_next/static/chunk.js", "/_next/image", "/favicon.ico"]) expect([p, matcher.test(p)]).toEqual([p, false]);
    // Only the static files of /public are left out. A deeper path that ends like a file is a page path.
    for (const p of ["/file.svg", "/robots.txt", "/font.woff2"]) expect([p, matcher.test(p)]).toEqual([p, false]);
    for (const p of ["/share/x.png", "/share/a/b.txt", "/canvases/CV-3.png", "/tasks/T-1.svg"]) expect([p, matcher.test(p)]).toEqual([p, true]);
  });

  it("answers 404 for a share path that ends like a file, a valid token with a suffix included [205]", async () => {
    const s = await shared();
    for (const p of ["/share/x.png", "/share/x.txt", `/share/${s.token}.png`, `/share/${s.token}.woff2`]) {
      const matcher = new RegExp(`^${proxyConfig.matcher[0]}$`);
      expect([p, matcher.test(p)]).toEqual([p, true]);
      expect([p, visit(`http://localhost${p}`).status]).toEqual([p, 404]);
    }
  });

  it("knows the share hostname with its default port, a trailing dot or other letter case", async () => {
    const s = await shared();
    vi.stubEnv("SHARE_ORIGIN", "https://links.example");
    for (const host of ["links.example:443", "links.example.", "LINKS.example", "links.example.:443"]) {
      const forwarded = { "x-forwarded-host": host };
      expect([host, visit("http://internal:3000/board", { ...forwarded, ...OWNER_COOKIE() }).status]).toEqual([host, 404]);
      expect([host, passes(visit(`http://internal:3000/share/${s.token}`, forwarded))]).toEqual([host, true]);
      expect([host, (await hit(tasksRoute.GET, request("GET", "/api/v1/tasks", { headers: { ...AGENT, ...forwarded } }), {})).status]).toEqual([host, 404]);
      expect([host, (await shareSeq(s.token, { headers: forwarded })).status]).toEqual([host, 200]);
    }
    // The same name on another port is the app on the share link's own site, which a cookie does not tell apart.
    expect(visit("http://internal:3000/board", { "x-forwarded-host": "links.example:8443" }).status).toBe(500);
    expect(shareOriginProblem("links.example.")).toMatch(/different site/);
    expect(shareOriginProblem("sub.links.example:443")).toMatch(/different site/);
  });

  it("keeps share pages on SHARE_ORIGIN when it is set", async () => {
    const s = await shared();
    vi.stubEnv("SHARE_ORIGIN", "https://links.example");

    const moved = visit(`http://app.example/share/${s.token}?x=1`);
    expect(moved.status).toBe(308);
    expect(moved.headers.get("location")).toBe(`https://links.example/share/${s.token}?x=1`);
    expect(visit("http://app.example/share/abc").status).toBe(308);
    expect(visit("http://app.example/board").status).toBe(307);
    expect(passes(visit("http://app.example/login"))).toBe(true);

    expect(passes(visit(`https://links.example/share/${s.token}`))).toBe(true);
    expect(visit("https://links.example/share/abc").status).toBe(404);
    for (const p of ["/board", "/login", "/logout", "/", "/canvases/CV-1"]) {
      const res = visit(`https://links.example${p}`, OWNER_COOKIE());
      expect([p, res.status]).toEqual([p, 404]);
      expect(res.headers.get("location")).toBeNull();
    }
    // The forwarded host is the one that counts, as for `baseUrlFrom`.
    expect(visit("http://internal:3000/board", { "x-forwarded-host": "links.example" }).status).toBe(404);
  });

  it("serves the API on the app's hostname only, and share routes on the share hostname only", async () => {
    const s = await shared();
    vi.stubEnv("SHARE_ORIGIN", "https://links.example");

    const onShareHost = await hit(tasksRoute.GET, request("GET", "/api/v1/tasks", { host: "links.example", headers: AGENT }), {});
    expect(onShareHost.status).toBe(404);
    expect(onShareHost.body.error.code).toBe("not_found");
    const withCookie = await hit(tasksRoute.GET, request("GET", "/api/v1/tasks", { host: "links.example", headers: OWNER_COOKIE() }), {});
    expect(withCookie.status).toBe(404);
    expect((await hit(tasksRoute.GET, request("GET", "/api/v1/tasks", { host: "app.example", headers: AGENT }), {})).status).toBe(200);

    expect((await shareSeq(s.token, { host: "links.example" })).status).toBe(200);
    const onAppHost = await shareSeq(s.token, { host: "app.example" });
    expect(onAppHost.status).toBe(404);
    expect(onAppHost.text).toBe(GONE);
  });

  it("calls a SHARE_ORIGIN on the app's own site a config error [206]", async () => {
    const s = await shared();
    vi.stubEnv("SHARE_ORIGIN", "https://links.app.example");
    expect(shareOriginProblem("links.app.example")).toMatch(/different site/);
    expect(shareOriginProblem("app.example")).toMatch(/different site/);
    expect(shareOriginProblem("deep.links.app.example")).toMatch(/different site/);
    expect(shareOriginProblem("other.example")).toBeNull();

    const page = visit("http://app.example/board", OWNER_COOKIE());
    expect(page.status).toBe(500);
    expect(await page.text()).toMatch(/^Taskhub is not configured: SHARE_ORIGIN must be a different site/);
    const api = await hit(tasksRoute.GET, request("GET", "/api/v1/tasks", { host: "app.example", headers: AGENT }), {});
    expect(api.status).toBe(500);
    expect(api.body.error.code).toBe("config");
    const share = await shareSeq(s.token, { host: "app.example" });
    expect(share.status).toBe(500);
    expect(share.body.error.code).toBe("config");

    vi.stubEnv("SHARE_ORIGIN", "not a url");
    expect(visit("http://app.example/board").status).toBe(500);
    expect((await shareSeq(s.token, { host: "app.example" })).body.error.code).toBe("config");
  });
});

describe("a cross-site write with the owner's cookie (row 11)", () => {
  it("is refused by Sec-Fetch-Site and by Origin, and the agent token is not affected [227]", async () => {
    const s = await shared();
    const refused: Record<string, string>[] = [
      { "sec-fetch-site": "cross-site" },
      { "sec-fetch-site": "same-site" },
      { origin: "https://evil.example" },
      { origin: "http://sub.localhost" },
      { origin: "null" },
      { "sec-fetch-site": "same-origin", origin: "https://evil.example" },
    ];
    for (const headers of refused) {
      const r = await ownerWrite(s.ref, [note("forged")], { headers: { ...OWNER_COOKIE(), ...headers } });
      expect([headers, r.status]).toEqual([headers, 403]);
      expect(r.body.error).toEqual({ code: "forbidden", message: "Cross-site request refused" });
    }
    expect((await liveById(s.ref)).has("forged")).toBe(false);

    const allowed: Record<string, string>[] = [{}, { "sec-fetch-site": "same-origin" }, { "sec-fetch-site": "none" }, { origin: "http://localhost" }];
    for (const [i, headers] of allowed.entries()) {
      const r = await ownerWrite(s.ref, [note(`own-${i}`)], { headers: { ...OWNER_COOKIE(), ...headers } });
      expect([headers, r.status]).toEqual([headers, 200]);
    }

    const chat = await ownerWrite(s.ref, [note("from-chat")], { headers: { ...AGENT, "x-space-key": s.space.key, "sec-fetch-site": "cross-site", origin: "https://evil.example" } });
    expect(chat.status).toBe(200);
  });

  it("gives a share write no way in from a plain form: the body must be application/json", async () => {
    const s = await shared({ mode: "edit" });
    const body = JSON.stringify({ ops: [guestNote()] });
    for (const type of ["text/plain", "application/x-www-form-urlencoded", "multipart/form-data; boundary=x"]) {
      const req = new Request(`http://localhost/api/share/${s.token}/ops`, {
        method: "POST",
        body,
        headers: { "content-type": type, "content-length": String(body.length), origin: "https://evil.example", "sec-fetch-site": "cross-site" },
      });
      const r = await hit(shareOpsRoute.POST, req, { token: s.token });
      expect(r.status).toBe(400);
      expect(r.res.headers.get("access-control-allow-origin")).toBeNull();
    }
    expect((await liveById(s.ref)).size).toBe(2);
  });
});

describe("images (row 3)", () => {
  const SVG = (inner: string, attrs = "") => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"${attrs}>${inner}</svg>`;

  it("rejects an SVG that could run script or load an outside file", async () => {
    const { ref } = await makeCanvas();
    const rejected = [
      SVG("<script>alert(1)</script>"),
      SVG('<rect width="10" height="10" onclick="alert(1)"/>'),
      SVG("", ' ONLOAD="alert(1)"'),
      SVG("", ' on&#x6c;oad="alert(1)"'),
      SVG('<foreignObject><iframe xmlns="http://www.w3.org/1999/xhtml" src="https://evil.example"/></foreignObject>'),
      SVG('<a href="https://evil.example"><rect width="10" height="10"/></a>'),
      SVG('<image href="https://evil.example/pixel.png" width="1" height="1"/>'),
      SVG('<use href="https://evil.example/sprite.svg#x"/>'),
      SVG('<use xmlns:xlink="http://www.w3.org/1999/xlink" xlink:href="//evil.example/x.svg#x"/>'),
      SVG('<rect width="10" height="10" fill="url(https://evil.example/paint)"/>'),
      SVG("<style>@import url(https://evil.example/x.css);</style>"),
      SVG("<style>rect { background: u\\72l(https://evil.example) }</style>"),
      SVG('<rect width="10" height="10" style="background:url(&#x6a;avascript:alert(1))"/>'),
      SVG('<animate attributeName="href" to="javascript:alert(1)"/>'),
      SVG("", ' xml:base="https://evil.example/"'),
      `<!DOCTYPE svg [<!ENTITY x "y">]>${SVG("<text>&x;</text>")}`,
      `<?xml-stylesheet href="https://evil.example/x.css"?>${SVG("")}`,
      '<svg viewBox="0 0 10 10"><rect width="10" height="10"/></svg>',
    ];
    for (const svg of rejected) {
      const outcome = await svc.addCanvasAsset(OWNER, ref, { svg }).then(
        () => "stored",
        (e: { status?: number; message?: string }) => `${e.status} ${e.message}`,
      );
      expect([svg, outcome]).toEqual([svg, expect.stringMatching(/^400 SVG rejected: /)]);
    }
    expect(await svc.addCanvasAsset(OWNER, ref, { svg: SVG('<rect width="10" height="10" fill="#0a0"/>') })).toMatchObject({ contentType: "image/svg+xml" });
  });

  it("sets sandbox and nosniff on every handler that serves stored image bytes", async () => {
    const s = await shared();
    const svg = (await svc.addCanvasAsset(OWNER, s.ref, { svg: SVG('<rect width="10" height="10"/>') })).asset;
    await ops(s.claude, s.ref, [{ op: "set", id: "logo", kind: "image", asset: svg, alt: "The Shop logo" }]);
    const task = await svc.createTask(OWNER, { title: "Move the Pay button", spaceId: s.space.id });
    const png = Buffer.alloc(64);
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 0, 10, 0, 0, 0, 10]).copy(png);
    const attachment = await svc.addAttachment(OWNER, task.ref, { data: png, filename: "before.png" });

    const answers = [
      ...(await Promise.all([s.image, svg].map((id) => shareAsset(s.token, id, { headers: { "sec-fetch-dest": "document" } })))),
      ...(await Promise.all(
        [s.image, svg].map((id) =>
          hit(canvasAssetRoute.GET, request("GET", `/api/v1/canvases/${s.ref}/assets/${id}`, { headers: { ...OWNER_COOKIE(), "sec-fetch-dest": "document" } }), { ref: s.ref, id: String(id) }),
        ),
      )),
      await hit(attachmentRoute.GET, request("GET", `/api/v1/tasks/${task.ref}/attachments/${attachment.id}`, { headers: OWNER_COOKIE() }), { ref: task.ref, id: String(attachment.id) }),
    ];
    for (const a of answers) {
      expect(a.status).toBe(200);
      expect(a.res.headers.get("content-security-policy")).toBe(ASSET_CSP);
      expect(a.res.headers.get("x-content-type-options")).toBe("nosniff");
      expect(a.res.headers.get("x-robots-tag")).toBe("noindex, nofollow");
    }
    expect(ASSET_CSP.split("; ")).toContain("sandbox");
    expect(ASSET_CSP).toContain("default-src 'none'");
    // An SVG opened as a document downloads, on the share route and on the owner's.
    expect(answers[1].res.headers.get("content-type")).toBe("image/svg+xml; charset=utf-8");
    expect(answers[1].res.headers.get("content-disposition")).toMatch(/^attachment;/);
    expect(answers[3].res.headers.get("content-disposition")).toMatch(/^attachment;/);
  });
});

describe("who a writer is and what it may set (rows 18 and 19)", () => {
  it("keeps a chat from recording itself as the owner or as a guest", () => {
    expect(chatActor("guest:x")).toBe("chat:guest:x");
    expect(chatActor("Guest:x")).toBe("chat:Guest:x");
    expect(chatActor("GUEST:reviewer")).toBe("chat:GUEST:reviewer");
    expect(chatActor("owner")).toBe("chat:owner");
    expect(chatActor("Owner")).toBe("chat:Owner");
    expect(chatActor("claude:shop")).toBe("claude:shop");
    expect(chatActor("guestbook")).toBe("guestbook");
  });

  it("lets neither a chat nor a guest lock, unlock or stamp an element [28, 29]", async () => {
    const s = await shared({ mode: "edit" });
    await ops(OWNER, s.ref, [note("fixed", { locked: true })]);
    const stamps = { seq: 999, createdBy: "owner", updatedBy: "owner", createdAt: "2020-01-01T00:00:00.000Z", updatedAt: "2020-01-01T00:00:00.000Z", deletedAt: "2020-01-01T00:00:00.000Z" };

    await expect(ops(s.claude, s.ref, [note("c-locked", { locked: true })])).rejects.toMatchObject({ status: 403 });
    await expect(ops(s.claude, s.ref, [{ op: "set", id: "fixed", locked: false }])).rejects.toMatchObject({ status: 403 });
    await ops(s.claude, s.ref, [note("c-stamped", stamps)]);

    expect((await shareWrite(s.token, [guestNote({ locked: true })])).status).toBe(403);
    expect((await shareWrite(s.token, [{ op: "set", id: "fixed", locked: false }])).status).toBe(403);
    const g = guestNote(stamps);
    const w = await shareWrite(s.token, [g], { headers: { "x-guest-name": "Reviewer" } });
    expect(w.status).toBe(200);

    const live = await liveById(s.ref);
    expect(live.get("fixed")?.locked).toBe(true);
    expect(live.has("c-locked")).toBe(false);
    for (const [id, actor] of [["c-stamped", "claude:shop"], [g.id, "guest:Reviewer"]] as const) {
      const el = live.get(id)!;
      expect(el).toMatchObject({ createdBy: actor, updatedBy: actor, locked: false });
      expect(el.seq).toBeLessThan(999);
      expect(new Date(el.createdAt).getFullYear()).toBeGreaterThan(2020);
    }
  });
});

describe("what reaches the log (row 27, 11.4)", () => {
  it("logs a database error by its code, without the statement, its values or the token", async () => {
    const s = await shared({ mode: "edit" });
    const real = await getDb();
    const failure = Object.assign(new Error(`Failed query: insert into "canvas_elements" ... params: SECRET NOTE TEXT,${s.token}`), { code: "22021" });
    const failing = new Proxy(real, {
      get(target, prop, receiver) {
        if (prop === "transaction") return () => Promise.reject(failure);
        const value = Reflect.get(target, prop, receiver);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    vi.spyOn(database, "getDb").mockResolvedValue(failing as never);
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);

    const r = await shareWrite(s.token, [guestNote({ text: "SECRET NOTE TEXT" })]);
    expect(r.status).toBe(500);
    expect(r.body).toEqual({ error: { code: "internal", message: "Internal error" } });
    const lines = logged.mock.calls.map((args) => args.map(String).join(" "));
    expect(lines).toEqual([`canvas ${s.ref}: database error 22021`]);
    expect(lines.join("\n")).not.toMatch(/SECRET NOTE TEXT|Failed query/);
    expect(lines.join("\n")).not.toContain(s.token);
  });
});

describe("configuration and sources (rows 3, 22 and 26, 11.2)", () => {
  type HeaderEntry = { source: string; headers: { key: string; value: string }[] };
  async function configFor(env: string) {
    vi.stubEnv("NODE_ENV", env);
    vi.resetModules();
    const { default: config } = await import("../../next.config");
    const entries = (await config.headers!()) as HeaderEntry[];
    const of = (src: string) => Object.fromEntries((entries.find((e) => e.source === src)?.headers ?? []).map((h) => [h.key, h.value]));
    return { config, entries, of };
  }

  it("sets the asset policy in next.config.ts for the three asset paths, after /:path*, and turns the image optimizer off", async () => {
    const { config, entries, of } = await configFor("production");
    expect(config.images).toEqual({ unoptimized: true });
    const sources = entries.map((e) => e.source);
    expect(sources[0]).toBe("/:path*");
    for (const src of ["/api/v1/canvases/:ref/assets/:id", "/api/share/:token/assets/:id", "/api/v1/tasks/:ref/attachments/:id"]) {
      expect(sources.indexOf(src)).toBeGreaterThan(0);
      // The same bytes the handlers send, so either merge order gives the same header.
      expect(of(src)).toEqual({ "Content-Security-Policy": ASSET_CSP, "X-Robots-Tag": "noindex, nofollow" });
    }
    expect(of("/:path*")).toMatchObject({ "X-Frame-Options": "DENY", "Content-Security-Policy": "frame-ancestors 'none'", "X-Content-Type-Options": "nosniff" });
  });

  it("sets the share page headers, with eval and a websocket in development only", async () => {
    const prod = await configFor("production");
    expect(prod.entries.map((e) => e.source).indexOf("/share/:path*")).toBeGreaterThan(0);
    expect(prod.of("/share/:path*")).toEqual({
      "Referrer-Policy": "no-referrer",
      "X-Robots-Tag": "noindex, nofollow",
      "Cache-Control": "private, no-store",
      "Content-Security-Policy":
        "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-src 'none'; frame-ancestors 'none'",
    });
    const dev = await configFor("development");
    const csp = dev.of("/share/:path*")["Content-Security-Policy"];
    expect(csp).toContain("script-src 'self' 'unsafe-inline' 'unsafe-eval';");
    expect(csp).toContain("connect-src 'self' ws:;");
    expect(csp).toContain("frame-ancestors 'none'");
  });

  it("holds the three asset header entries and images.unoptimized in the source of next.config.ts", () => {
    const text = source(path.join(ROOT, "next.config.ts"));
    for (const src of ["/api/v1/canvases/:ref/assets/:id", "/api/share/:token/assets/:id", "/api/v1/tasks/:ref/attachments/:id", "/share/:path*"])
      expect(text).toContain(`source: "${src}"`);
    expect(text).toMatch(/images:\s*\{\s*unoptimized:\s*true\s*\}/);
    expect(text).toContain("sandbox");
  });

  it("caches no canvas read: no file of the canvas service or the share routes holds use cache", () => {
    const service = filesUnder(path.join(ROOT, "src/server/service")).filter((f) => /\/canvas[^/]*\.ts$/.test(f) && !f.endsWith(".test.ts"));
    expect(service.length).toBeGreaterThanOrEqual(10);
    for (const file of [...service, ...SHARE_SOURCES]) {
      const text = source(file);
      const name = path.relative(ROOT, file);
      expect([name, /["']use cache/.test(text)]).toEqual([name, false]);
      expect([name, /unstable_cache|cacheLife|cacheTag/.test(text)]).toEqual([name, false]);
    }
    // The page may block and has no Suspense boundary above the canvas, so it reads without JavaScript.
    const layout = source(path.join(ROOT, "src/app/share/[token]/layout.tsx"));
    expect(layout).toMatch(/export const instant = false/);
    for (const file of SHARE_SOURCES.filter((f) => f.includes("/src/app/share/"))) expect([file, /import[^;]*\bSuspense\b/.test(source(file))]).toEqual([file, false]);
    expect(SHARE_SOURCES.some((f) => /\/loading\.tsx$/.test(f))).toBe(false);
    expect(source(path.join(ROOT, "src/app/share/[token]/page.tsx"))).toMatch(/await connection\(\)/);
  });
});

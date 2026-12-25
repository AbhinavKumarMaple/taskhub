#!/usr/bin/env node
/**
 * Canvas smoke test against a built Taskhub (`npm run build && npm start`). These are the checks of
 * docs/canvas/SPEC.md 13.3 that need a real server: headers from next.config.ts are merged with a
 * handler's outside the handler, the proxy answers before a page renders, and only real HTML shows
 * whether a share page reads without JavaScript.
 *
 *   npm run smoke:canvas                                   # http://localhost:3100, token dev-token
 *   TASKHUB_URL=https://host AGENT_TOKEN=... npm run smoke:canvas
 *   SHARE_URL=https://second-host ... npm run smoke:canvas # when the server runs with SHARE_ORIGIN
 *
 * Creates one Space named "Canvas smoke …" each run, with a canvas, a task and a one-hour view link;
 * archive the Space from the Spaces page afterwards.
 */
import http from "node:http";
import https from "node:https";

const BASE = new URL(process.env.TASKHUB_URL ?? "http://localhost:3100").origin;
const SHARE_BASE = new URL(process.env.SHARE_URL ?? BASE).origin;
const TOKEN = process.env.AGENT_TOKEN ?? "dev-token";

const DEAD_HEADING = "This link is not available";
const GONE = '{"error":{"code":"not_found","message":"Link not available"}}';
const SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 120 40"><rect width="120" height="40" rx="8" fill="#2563eb"/></svg>';
// A 1 by 1 PNG.
const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==";

let failures = 0;
function check(label, ok, detail = "") {
  console.log(`${ok ? "ok  " : "FAIL"} ${label}${detail ? ` - ${detail}` : ""}`);
  if (!ok) failures++;
}

/**
 * One request without following redirects. `headers` maps a lower-case name to every value the
 * server sent for it, so a header that arrives twice is seen as two.
 */
function request(method, url, { headers = {}, body } = {}) {
  const u = new URL(url);
  const payload = body === undefined ? undefined : Buffer.from(body);
  return new Promise((resolve, reject) => {
    const req = (u.protocol === "https:" ? https : http).request(
      u,
      { method, headers: { ...headers, ...(payload ? { "content-length": String(payload.length) } : {}) } },
      (res) => {
        const chunks = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => {
          const all = new Map();
          for (let i = 0; i < res.rawHeaders.length; i += 2) {
            const name = res.rawHeaders[i].toLowerCase();
            all.set(name, [...(all.get(name) ?? []), res.rawHeaders[i + 1]]);
          }
          const buffer = Buffer.concat(chunks);
          resolve({ status: res.statusCode, headers: all, buffer, text: buffer.toString("utf8") });
        });
      },
    );
    req.on("error", reject);
    req.setTimeout(60_000, () => req.destroy(new Error(`timeout: ${method} ${u.pathname}`)));
    if (payload) req.write(payload);
    req.end();
  });
}

const one = (res, name) => (res.headers.get(name) ?? []).join(" | ");
const count = (res, name) => (res.headers.get(name) ?? []).length;

async function api(method, path, { key, body } = {}) {
  const res = await request(method, `${BASE}/api/v1${path}`, {
    headers: {
      authorization: `Bearer ${TOKEN}`,
      "x-actor": "smoke-chat",
      ...(key ? { "x-space-key": key } : {}),
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  let data = null;
  try {
    data = JSON.parse(res.text);
  } catch {
    // Not JSON: the caller sees the status.
  }
  if (res.status >= 400) throw new Error(`${method} ${path} answered ${res.status}: ${res.text.slice(0, 200)}`);
  return data;
}

/** Exactly one Content-Security-Policy header, and it holds `sandbox`. */
function checkAssetHeaders(label, res) {
  check(`${label}: 200`, res.status === 200, `status ${res.status}`);
  const policies = res.headers.get("content-security-policy") ?? [];
  check(`${label}: exactly one Content-Security-Policy header`, policies.length === 1, `${policies.length} header(s): ${policies.join(" | ")}`);
  check(`${label}: the policy holds sandbox`, policies.length > 0 && policies.every((p) => p.split(";").some((d) => d.trim() === "sandbox")));
  check(`${label}: default-src 'none'`, policies.some((p) => p.includes("default-src 'none'")));
  check(`${label}: nosniff`, one(res, "x-content-type-options") === "nosniff", one(res, "x-content-type-options"));
}

/** The HTML with every script and every hidden streaming segment (`<div hidden id="S:…">`) cut out. */
function visibleHtml(html) {
  let out = html.replace(/<script\b[\s\S]*?<\/script>/gi, "").replace(/<template\b[\s\S]*?<\/template>/gi, "");
  for (;;) {
    const start = out.indexOf('<div hidden id="S:');
    if (start < 0) return out;
    let depth = 0;
    let at = start;
    const tag = /<div\b|<\/div>/g;
    tag.lastIndex = start;
    for (let m = tag.exec(out); m; m = tag.exec(out)) {
      depth += m[0] === "</div>" ? -1 : 1;
      at = m.index + m[0].length;
      if (depth === 0) break;
    }
    out = out.slice(0, start) + out.slice(depth === 0 ? at : out.length);
  }
}

async function checkDeadPage(label, path) {
  const res = await request("GET", `${SHARE_BASE}${path}`);
  check(`${label}: 404`, res.status === 404, `status ${res.status}`);
  check(`${label}: the friendly text`, res.text.includes(DEAD_HEADING) && res.text.includes("Ask the person who sent it for a new one."));
  check(`${label}: no script`, !/<script/i.test(res.text));
  check(`${label}: no-store and noindex`, /no-store/.test(one(res, "cache-control")) && /noindex/.test(one(res, "x-robots-tag")), `${one(res, "cache-control")} / ${one(res, "x-robots-tag")}`);
}

async function main() {
  const stamp = Date.now().toString(36);
  const marker = `Smoke note ${stamp}: the Pay button moved above the fold.`;
  const title = `Checkout page changes ${stamp}`;

  // 0. A Space with a canvas, an SVG image on it, a task screenshot and a one-hour view link.
  const space = await api("POST", "/spaces", { body: { name: `Canvas smoke ${stamp}` } });
  const key = space.key;
  const canvas = await api("POST", "/canvases", { key, body: { title } });
  const ref = canvas.ref;
  const svg = await api("POST", `/canvases/${ref}/assets`, { key, body: { svg: SVG } });
  await api("POST", `/canvases/${ref}/ops`, {
    key,
    body: {
      ops: [
        { op: "set", id: "smoke", kind: "frame", title: "Checkout page" },
        { op: "set", id: "smoke-why", kind: "note", frame: "smoke", text: marker },
        { op: "set", id: "smoke-logo", kind: "image", frame: "smoke", asset: svg.asset, alt: "A blue rounded rectangle" },
      ],
    },
  });
  const task = await api("POST", "/tasks", { key, body: { title: `Canvas smoke task ${stamp}` } });
  const shot = await api("POST", `/tasks/${task.ref}/attachments`, { key, body: { data_base64: PNG, filename: "before.png" } });
  const share = await api("POST", `/canvases/${ref}/shares`, { key, body: { expires_in: 3600 } });
  const token = share.token;
  check("setup: canvas, SVG asset, task screenshot and view link", !!ref && !!svg.asset && !!shot.id && /^[a-z2-7]{32}\.[\w-]{43}$/.test(token ?? ""), `${ref}, asset ${svg.asset}`);
  const agent = { authorization: `Bearer ${TOKEN}`, "x-space-key": key };

  // 1. Images: one Content-Security-Policy header with sandbox, whatever the merge order (11.2).
  const ownerSvg = await request("GET", `${BASE}/api/v1/canvases/${ref}/assets/${svg.asset}`, { headers: agent });
  checkAssetHeaders("SVG asset, owner route", ownerSvg);
  check("SVG asset, owner route: served as image/svg+xml", one(ownerSvg, "content-type").startsWith("image/svg+xml"), one(ownerSvg, "content-type"));
  const shareSvg = await request("GET", `${SHARE_BASE}/api/share/${token}/assets/${svg.asset}`);
  checkAssetHeaders("SVG asset, share route", shareSvg);
  check("SVG asset, share route: the bytes", shareSvg.text === SVG);
  const opened = await request("GET", `${SHARE_BASE}/api/share/${token}/assets/${svg.asset}`, { headers: { "sec-fetch-dest": "document" } });
  check("SVG asset opened as a document downloads", one(opened, "content-disposition").startsWith("attachment"), one(opened, "content-disposition"));
  const attachment = await request("GET", `${BASE}/api/v1/tasks/${task.ref}/attachments/${shot.id}`, { headers: agent });
  checkAssetHeaders("task attachment", attachment);

  // 2. The image optimizer is off [204].
  for (const url of [`/api/share/${token}/assets/${svg.asset}`, `/api/v1/canvases/${ref}/assets/${svg.asset}`]) {
    const res = await request("GET", `${SHARE_BASE}/_next/image?url=${encodeURIComponent(url)}&w=640&q=75`);
    check(`/_next/image for ${url.split("/").slice(0, 3).join("/")}/…: 404`, res.status === 404, `status ${res.status}`);
  }

  // 3. The share page: headers of 11.2, and the canvas in the HTML itself [127].
  const page = await request("GET", `${SHARE_BASE}/share/${token}`);
  check("share page: 200", page.status === 200, `status ${page.status}`);
  check("share page: Referrer-Policy no-referrer", one(page, "referrer-policy") === "no-referrer", one(page, "referrer-policy"));
  check("share page: X-Robots-Tag noindex, nofollow", one(page, "x-robots-tag") === "noindex, nofollow", one(page, "x-robots-tag"));
  check("share page: Cache-Control holds no-store", /no-store/.test(one(page, "cache-control")), one(page, "cache-control"));
  check("share page: X-Frame-Options DENY", one(page, "x-frame-options") === "DENY", one(page, "x-frame-options"));
  const csp = one(page, "content-security-policy");
  check("share page: exactly one Content-Security-Policy header", count(page, "content-security-policy") === 1, csp);
  for (const directive of ["default-src 'self'", "img-src 'self' data: blob:", "font-src 'self'", "connect-src 'self'", "object-src 'none'", "base-uri 'none'", "frame-src 'none'", "frame-ancestors 'none'"])
    check(`share page policy: ${directive}`, csp.split(";").some((d) => d.trim() === directive));
  check("share page policy: no eval and no websocket on a built server", !csp.includes("unsafe-eval") && !csp.includes("ws:"), csp);
  check("share page: no cookie is set", count(page, "set-cookie") === 0);

  const visible = visibleHtml(page.text);
  check("share page: the note text is in the HTML, outside any hidden streaming segment", visible.includes(marker));
  check("share page: no hidden streaming segment at all", !page.text.includes('<div hidden id="S:'));
  check("share page: the title is the canvas title alone", page.text.includes(`<title>${title}</title>`));
  check("share page: robots meta", /<meta name="robots" content="noindex, nofollow"/.test(page.text));
  check("share page: the noscript line", /<noscript>[\s\S]*Live updates and zoom need JavaScript\.[\s\S]*<\/noscript>/.test(page.text));
  check("share page: no ref, Space id, Space key or agent name in the HTML", ![ref, space.id, key, "smoke-chat"].some((s) => page.text.includes(s)));

  // 4. A path that cannot be a link: a real 404 from the proxy, with the same words [205].
  await checkDeadPage("a token cut short", `/share/${token.slice(0, -5)}`);
  await checkDeadPage("/share", "/share");
  await checkDeadPage("/share/a/b", "/share/a/b");

  // 5. The public API: JSON with no-store, nothing of the owner's side, one 404 for a wrong token.
  const seq = await request("GET", `${SHARE_BASE}/api/share/${token}/seq`);
  check("share API seq: 200, private no-store, noindex", seq.status === 200 && one(seq, "cache-control") === "private, no-store" && one(seq, "x-robots-tag") === "noindex, nofollow", `${seq.status} ${one(seq, "cache-control")}`);
  const snapshot = await request("GET", `${SHARE_BASE}/api/share/${token}`, { headers: { cookie: "taskhub_session=1.x" } });
  check("share API snapshot: holds the note", snapshot.status === 200 && snapshot.text.includes(marker));
  check("share API snapshot: no ref, Space id, Space key or agent name", ![ref, space.id, key, "smoke-chat"].some((s) => snapshot.text.includes(s)));
  check("share API: no CORS header", count(seq, "access-control-allow-origin") === 0 && count(snapshot, "access-control-allow-origin") === 0);
  const forged = await request("GET", `${SHARE_BASE}/api/share/${token.slice(0, -1)}${token.endsWith("A") ? "B" : "A"}/seq`);
  check("share API: a forged token is the one 404", forged.status === 404 && forged.text === GONE, `${forged.status} ${forged.text.slice(0, 80)}`);
  const write = await request("POST", `${SHARE_BASE}/api/share/${token}/ops`, { headers: { "content-type": "application/json" }, body: '{"ops":[{"op":"remove","id":"smoke-why"}]}' });
  check("share API: a view link cannot write", write.status === 403 && write.text.includes("This link is view only"), `${write.status} ${write.text.slice(0, 80)}`);

  console.log(failures ? `\n${failures} check(s) failed` : "\nAll canvas checks passed");
  process.exit(failures ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});

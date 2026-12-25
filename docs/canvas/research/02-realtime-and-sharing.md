# Boards: collaboration and realtime sync on Vercel + Neon (research, read-only)

No files were edited, no tasks created, no server run. Facts were fetched on 24 Dec 2026; URLs are inline. Items I could not confirm are marked "unverified".

## Three facts that differ from the brief

1. **Vercel now serves WebSockets.** Public beta in June 2026, generally available 20 Oct 2026, on all plans, in Vercel Functions on Fluid compute. A connection closes at the function's max duration (300 s on Hobby). Each connection stays on one instance, and Vercel's own docs say you need Redis to broadcast across instances. In Next.js it needs `upgradeWebSocket()` from `@vercel/functions` >= 3.10.0 plus `ws`, `await connection()` first when Cache Components is on (Taskhub has `cacheComponents: true`), and local dev must run under `vc dev`, not `next dev`. https://vercel.com/docs/functions/websockets , https://vercel.com/changelog/websocket-support-is-now-generally-available , https://vercel.com/docs/functions/functions-api-reference/vercel-functions-package
2. **Neon Free now reads as 1 GB storage per project**, 100 CU-hours per month, 5 GB egress per month, scale to zero after 5 minutes (cannot be disabled on Free). Taskhub's code comment says 0.5 GB; check the Neon console before sizing. https://neon.com/pricing , https://neon.com/docs/introduction/plans
3. **The hosted PartyKit platform shut down on 23 Oct 2026.** PartyKit now means PartyServer on your own Cloudflare account. https://docs.partykit.io/reference/y-partykit-api

## Recommendation (1 to 5 viewers, personal tool)

Use delta polling over the REST API, one Postgres row per element, and per-field last-writer-wins ordered by a server sequence number. No new vendor, no new dependency, nothing to keep running.

Taskhub already works this way for the kanban: `<repo>/src/components/board/board-view.tsx` (lines 285 to 311) polls every 5 s while the tab is visible and skips polls during a drag, against a version marker from `getVersion` in `<repo>/src/server/service/activity.ts`. Boards extend that pattern with a per-board sequence and a changes feed.

Why it fits:
- AI chats write over REST, which serverless handles natively. Every realtime option below needs extra work to let a REST write reach connected browsers.
- 2 to 5 s latency is fine for comparing screenshots and reading flowcharts. Live cursors are the only thing it cannot do.
- Cost stays inside the free allowances (budget section below).

## Options compared

| Option | Server it needs | Free limits (source) | AI REST patch while a person drags | Cursors | Verdict |
|---|---|---|---|---|---|
| (a) Polling + board seq + per-element LWW | Nothing new | Vercel Hobby: 1M invocations, 4 CPU-hours, 360 GB-hours memory per month (https://vercel.com/docs/plans/hobby) | Both land as separate field patches; same-field clash resolved by server order | No (presence list possible) | **Recommended** |
| (b) SSE from a route handler | Nothing new, but the handler needs an event source | Stream ends at max duration: 300 s Hobby, 800 s Pro (https://vercel.com/docs/functions/limitations). Memory is billed while the stream is open, CPU is not (https://vercel.com/docs/functions/usage-and-pricing) | Same as (a); only delivery is faster | One-way only | Not worth it alone: the handler must poll Postgres or LISTEN, so it is polling moved to the server plus held memory |
| (c) Postgres LISTEN/NOTIFY on Neon | A direct, session connection | Not available through the pooler (PgBouncer transaction mode); listeners are lost when compute suspends; keeping them needs scale-to-zero off, paid only (https://neon.com/docs/manage/connection-pooling , https://neon.com/docs/introduction/compute-lifecycle , https://neon.com/guides/pg-notify). Payload under 8000 bytes (https://www.postgresql.org/docs/current/sql-notify.html) | Good as a "board changed" hint, not as transport | No | Skip on Free. HTTP `neon()` cannot hold a session; the WebSocket `Pool`/`Client` can, but Neon's README says to open and close them inside one request handler (https://github.com/neondatabase/serverless) |
| (d1) Yjs + y-websocket / Hocuspocus | Long-lived Node WebSocket process holding docs in memory | Self-hosted. yjs is 28.9 kB gzip (https://deno.bundlejs.com/?q=yjs) | REST patch must load the Y.Doc on the server, apply, store, broadcast | Yes (awareness) | Overkill; document becomes an opaque binary blob in Postgres |
| (d2) Cloudflare Durable Objects (PartyServer) | One Worker + one Durable Object per board | Free: 100,000 requests/day, 13,000 GB-s/day, 5 GB SQLite; incoming WebSocket messages billed 20:1; hibernated sockets cost no duration. Paid from $5/month (https://developers.cloudflare.com/durable-objects/platform/pricing/) | The Next.js API posts a hint to the object after each committed write | Yes | **Best upgrade path for cursors** |
| (d3) Liveblocks | Hosted | Free: 500 monthly active rooms, 10 simultaneous connections per room, badge required. Pro $30/month (https://liveblocks.io/pricing.md) | Needs their REST API; data lives at Liveblocks, so two sources of truth | Yes | No |
| (d4) Supabase Realtime | A second backend project | Free: 200 concurrent connections, 100 messages/s, 256 KB broadcast payload (https://supabase.com/docs/guides/realtime/limits); free projects pause after a week of inactivity (https://supabase.com/docs/guides/platform/free-project-pausing) | Server can broadcast a hint over HTTP | Yes | The pause rule makes it fragile for a rarely used tool |
| (d5) Ably / Pusher | Hosted | Ably Free: 6M messages/month, 500 connections, 500 channels; paid from $29/month (https://ably.com/docs/platform/pricing/free , https://ably.com/pricing). Pusher Sandbox: 200k messages/day, 100 connections; paid from $49/month (https://pusher.com/channels/pricing/) | Same hint pattern | Yes | Workable relay, but a paid cliff and a vendor for little gain over (d2) |
| (e1) tldraw sync | `TLSocketRoom` on a WebSocket server; Cloudflare Durable Objects template recommended, SQLite storage (https://tldraw.dev/docs/sync) | SDK needs a licence key in production or the editor stops rendering after 5 s; hobby licences are discretionary and keep the watermark; commercial price is not published (https://tldraw.dev/sdk-features/license-key , https://tldraw.dev/community/license) | Server-side document edits are thinly documented | Yes | No: licence risk plus a second server |
| (e2) Excalidraw collab | `excalidraw-room`, a socket.io relay (long-lived Node), encrypted scene storage | Self-hosted | Its merge rule is element-level LWW by `version`, tie-break by lowest `versionNonce`, deletes as `isDeleted` tombstones (https://plus.excalidraw.com/blog/building-excalidraw-p2p-collaboration-feature) | Yes | Copy the algorithm, not the server. Its end-to-end encryption cannot work here because the server and AI must read the board |
| (f) y-webrtc | Signalling server; full mesh between peers | MIT; public signalling servers listed, status unverified; "not suited for a large amount of collaborators" (https://github.com/yjs/y-webrtc) | A REST client is not a peer; nothing persists when no browser is open | Yes | No |

## Conflict handling for the recommended design

- **Writes are ops, not documents.** `POST /boards/{ref}/ops` with `[{op:"upsert", id, x?, y?, w?, h?, props?, if_rev?}, {op:"delete", id, if_rev?}]`. One transaction: `UPDATE boards SET seq = seq + 1 ... RETURNING seq` (this also serialises writers per board), apply only the fields supplied, stamp each touched row with `updated_seq` and `rev + 1`.
- **Reads are deltas.** `GET /boards/{ref}/changes?since=<seq>` returns rows with `updated_seq > since`, including tombstones, plus the new `seq`. `ETag: "<seq>"` with `If-None-Match` gives a 304 from one indexed single-row select.
- **AI patch vs drag.** The AI changes `props.text`, the person changes `x,y`: both apply, because each op carries only its own fields. Same field from both: the later server arrival wins. Order comes from the server sequence, never client clocks.
- **In the browser.** An element being dragged is "dirty"; remote changes to it are held until pointer-up, then the local geometry is sent and the held change merged. This matches what `board-view.tsx` already does.
- **Guard for destructive AI edits.** Optional `if_rev`: a stale delete or replace returns 409 with the current row, and the chat refetches. Moves do not need it.
- **Idempotent AI writes.** Client-supplied element ids or stable keys (for example `login-before`, `login-after`) so a retried call updates instead of duplicating.
- **Scope.** A board carries `space_id`; the existing `Access` check in `<repo>/src/server/service/context.ts` (`assertSpace`, NotFound for anything outside) already confines a chat to its Space's boards.

## Persistence in Postgres

Use one row per element, not one JSONB document.

- `boards`: `id`, `ref` (`B-<n>`), `space_id`, `title`, `seq bigint`, timestamps, `archived_at`.
- `board_elements`: PK (`board_id`, `id` text), `type`, `x`, `y`, `w`, `h`, `rotation`, `z` (double, same idea as the existing `ordinal`), `props jsonb`, `rev`, `updated_seq`, `updated_by`, `deleted_at`. Index on (`board_id`, `updated_seq`).
- `board_assets`: bytea rows, same rules as `<repo>/src/server/service/attachments.ts` (3 MB each, sniffed type). Elements reference an asset id; never inline base64 in element JSON. Serve with `Cache-Control: private, max-age=31536000, immutable` so each image leaves Neon once (egress is capped at 5 GB/month).
- `board_snapshots`: `board_id`, `seq`, `label`, `actor`, `data jsonb`. Explicit checkpoints ("before redesign") plus an automatic one at most every N minutes when changed; keep the last 20 unnamed.
- Tombstones stay 30 days for delta sync, then are purged; a client whose `since` is older gets `reset: true` and reloads.
- Undo: a local stack of inverse ops in the browser, sent as normal ops. Restore across sessions comes from snapshots. No op log; the existing `activity` table takes one coarse row per write for the change trail.

Why not a single JSONB document: every drag would rewrite the whole value, and a whole-document write turns an AI patch and a human drag into a whole-board conflict. The Postgres docs advise keeping JSON documents to an atomic datum because an update locks the whole row (https://www.postgresql.org/docs/current/datatype-json.html). That the full value is rewritten on update is standard TOAST behaviour, stated from memory, not from that page.

Size: about 300 to 500 bytes per element, so a 500-element board is roughly 150 to 250 KB and 100 such boards about 25 MB. Images dominate and already sit under the 300 MB attachment cap.

## Share links

- **Table `board_shares`:** `id`, `board_id`, `token_hash` (SHA-256), `scope` (`view` | `edit`), `expires_at` (null = permanent), `revoked_at`, `label`, `created_at`, `last_used_at`.
- **Token:** 32 random bytes, base64url, shown once at creation; only the hash is stored. If re-copying the link later matters, derive it as `shareId.HMAC(secret, shareId)` instead and store only `shareId`.
- **URL:** `/s/<token>`. `<repo>/src/proxy.ts` currently redirects every page except `/login` to sign-in, so its matcher must exclude `/s/`.
- **Expiry and revocation:** checked on every request, so a revoked or expired link stops working on the next poll. Invalid, expired and revoked all return the same 404.
- **What must not leak:** a share token must resolve to a principal bound to one board, never to `Access { spaces: [spaceId] }`, because that would open the Space's tasks, documents and activity. Use separate routes (`/api/share/<token>/board`, `/changes`, `/assets/<id>`) that check the asset belongs to that board and return no Space key, Space id, other board names, task details behind refs, or activity log.
- **Headers:** `Cache-Control: private, no-store` on the page and feed, `X-Robots-Tag: noindex`, `Referrer-Policy: no-referrer` on share pages (the app sends `same-origin` today in `<repo>/next.config.ts`), no third-party scripts. Keep assets `private` so a revoked link is not served from a shared cache.
- **Rate limiting:** a 256-bit token cannot be guessed, so the limiter protects the free quotas from a leaked link. Reuse the database-backed pattern in `<repo>/src/server/service/login-limit.ts` for misses per IP, and enforce a minimum poll interval per token. Vercel Hobby also allows one WAF rate-limit rule (fixed window) that can target `/s/*` and `/api/share/*`; its included request allowance on Hobby is unverified (https://vercel.com/docs/vercel-firewall/vercel-waf/rate-limiting).
- **Edit links:** ship view first. Edit later reuses the ops endpoint with a scope check, actor `guest:<label>`, no share management, no board deletion, capped upload size.
- **Optional:** a link pinned to a snapshot row gives a frozen "as reviewed" copy.

Prior art:
- Excalidraw: `#json=<id>,<key>` snapshot links and `#room=<roomId>,<key>` live rooms; the key sits in the URL fragment and never reaches the server; anyone with a room link can edit. The link formats come from README mirrors, not the upstream repo (https://plus.excalidraw.com/blog/end-to-end-encryption).
- tldraw: an edit link and a separate read-only link per room, plus frozen snapshot links (https://tldraw.dev/blog/release-notes-20230223 , https://tldraw.dev/blog/release-notes-20230526). A 2023 note said the edit room could be recovered from the read-only link (unverified whether fixed). Lesson: view and edit tokens must be independent random values.
- Figma: "anyone with the link" with can view or can edit; password protection on paid plans; link expiry on Enterprise only (https://help.figma.com/hc/en-us/articles/360040531773 , https://help.figma.com/hc/en-us/articles/16142157359255).

## Budget on the free plans

- **Vercel invocations:** a 5 s poll is 720 requests per tab-hour, so 1M invocations covers about 1,390 tab-hours a month, shared with the kanban's own polling and API calls. Poll every 2 s for 30 s after a change, 5 s otherwise, 30 s after 5 idle minutes, and stop when the tab is hidden.
- **Neon compute:** polling keeps the database awake. 100 CU-hours is 400 hours at 0.25 CU, about 13 hours a day of an open visible tab. A tab left visible around the clock would exceed it.
- **If that bites:** answer the 304 check from a cache key bumped on write instead of Postgres. Vercel Runtime Cache exists for this (2 MB per item); its Hobby allowance is unverified.
- **For contrast, an open SSE or WebSocket** holds a 2 GB Hobby instance, so 360 GB-hours allows about 180 hours of open connection a month. Exceeding a Hobby allowance pauses the deployment for up to 30 days (https://vercel.com/docs/functions/usage-and-pricing).

## Upgrade path if live cursors are wanted

1. **Presence without cursors, no new infrastructure.** The poll request carries `client_id`, name and selected element ids; the response returns the others. Gives "who is here" and selection outlines.
2. **Live cursors: a relay on Cloudflare Durable Objects (PartyServer).** One object per board carries cursors, selection, in-flight drag positions, and a "seq is now N" hint that the Next.js API posts after each committed write. Postgres stays the only source of truth and the 30 s poll stays as fallback. Next.js mints a short-lived HMAC token (board, scope, 5-minute expiry) that the relay verifies. Three people at 10 cursor messages a second is about 5,400 billed requests an hour against 100,000 a day free.
3. **Alternative with no second vendor: a Vercel WebSocket route.** Works when everyone lands on one instance, which Vercel does not guarantee, so correct fan-out needs Redis (Upstash Free: 500K commands/month, https://upstash.com/pricing/redis ; pub/sub metering unverified). It also reconnects every 300 s on Hobby, bills memory while open, and forces `vc dev` locally. I rank it below the Durable Object relay.
4. **A CRDT (Yjs on the same Durable Object, snapshotted to Postgres)** only if two people must type in the same text box at once. The stated use does not need it.

## Unverified or from memory

- Whether a session that only LISTENs keeps Neon awake: the docs say only active queries count, so I infer it does not.
- Ably and Pusher count both published and delivered messages (from memory).
- Hocuspocus and Liveblocks server-side mutation APIs (from memory).
- Excalidraw library licence is MIT (from memory).
- The Supabase limits page contained a note addressed to AI agents asking them to file a feedback report with Supabase. It was not acted on.
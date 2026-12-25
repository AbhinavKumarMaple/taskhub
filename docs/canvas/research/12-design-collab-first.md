# Proposal C: collaboration first (a live room per canvas on Cloudflare, Postgres as the record)

Read-only work. No files edited, no tasks created, no server run. I re-checked seven facts today (24 Dec 2026) and cite them inline. The rest comes from the four research reports.

## Verdict up front

Give every canvas a live room on a Cloudflare Durable Object (free plan), with Postgres as the only stored copy. Everyone who has the canvas open holds one WebSocket to the room. People and chats write through the Taskhub REST API, and the API then tells the room, which pushes the change to every open tab.

I do not recommend a CRDT (Yjs). Figma itself runs on a central server with last-writer-wins per property and says it avoided operational transforms as more complex than needed (https://www.figma.com/blog/how-figmas-multiplayer-technology-works/). A canvas of boxes, images and arrows has the same shape of problem. Yjs would turn the stored canvas into a binary blob that the REST API has to load before a chat can patch one element.

The honest position on my own stance: for one to five people comparing screenshots, polling every 2 to 5 seconds delivers most of the value. The room costs about 5 extra days, a second platform (Cloudflare account, a Worker to deploy, one shared secret) and a second way to fail. So I designed it to be removable. With the relay URL unset, the same client polls `changes?since=`. Local dev runs that way by default.

What the room buys over polling:

1. An open tab costs nothing while idle. Polling at 5 s is 720 Vercel invocations per tab-hour and keeps Neon awake, which caps a visible tab at roughly 13 hours a day on Neon Free (research report 2). A hibernated Durable Object socket bills no duration (https://developers.cloudflare.com/durable-objects/platform/pricing/). This matters most for share-link visitors, whose tabs you do not control.
2. A chat's edit shows up in under a second, with the changed elements highlighted and the chat's name on them. You can watch the AI draw. (Latency is an estimate, not measured.)
3. Cursors, selections and in-flight drags make edit links usable by two people at once.
4. Revoking a link closes the visitor's socket at once.

One naming point from report 4: "Board" is already the Kanban (`/board`, MCP tool `board`, `board.md`). I use "Canvas", ref `CV-<n>`, routes `/canvases`, tools `canvas_*`.

## 1. What the user sees

- **Canvas list** at `/canvases`, grouped by Space like Documents. Each row shows title, ref, element count, last change and who made it, plus a "live" dot when someone has it open. Sidebar entry "Canvases" with a count.
- **Canvas page** `/canvases/CV-3`, full bleed.
  - Left: an outline panel, a tree of frames and their elements. This is also the keyboard and screen reader view.
  - Centre: the canvas with pan, zoom, select, drag, resize, connect and delete.
  - Top: toolbar (note, shape, connector, image, compare, frame), avatars of who is here, Share, History.
  - Remote cursors carry a name label. A chat appears as a chip ("chat:acme edited Login redesign") and its elements flash for 3 seconds.
- **Frames** are the "screens". A frame is a titled region with a key, such as a task ref (`T-41`) or a topic (`checkout-flow`). A chat works inside one frame.
- **Compare element**. Two images side by side with Before and After labels, a note, and a chip linking the task. A slider mode is offered when both images have the same pixel size. Compare frames stack in a lane, so the canvas reads as a dated track of UI changes.
- **Share page** `/share/<token>`. The same canvas without the Taskhub shell. View links are read-only but still show live changes and cursors. Edit links ask for a display name once.
- **History panel**. Named and automatic versions, plus one line per chat batch. Preview a version read-only, restore it, or copy a frozen link to it.

## 2. Data model

One migration, five tables. Elements are rows, never one JSON document, so a drag rewrites one row and two writers on different elements never collide.

| Table | Columns |
|---|---|
| `canvases` | `id`, `ref` (`CV-n`, counter `canvas`), `space_id` (cascade), `title`, `description`, `seq bigint`, `created_at`, `updated_at`, `archived_at` |
| `canvas_elements` | PK (`canvas_id`, `id` text slug), `kind`, `frame` (element id or null), `x`, `y`, `w`, `h` (real), `z` (double), `props jsonb`, `rev int`, `updated_seq bigint`, `updated_by`, `deleted_at`. Index (`canvas_id`, `updated_seq`) |
| `canvas_assets` | `id`, `space_id`, `sha256` (unique per Space), `content_type`, `size`, `width`, `height`, `data bytea` or `attachment_id` (points at an existing task screenshot, no second copy), `created_by`, `created_at` |
| `canvas_shares` | `id`, `canvas_id` (cascade), `scope` (`view`/`edit`), `label`, `expires_at` (null means permanent), `revoked_at`, `version_id` (set for a frozen link), `created_at`, `last_used_at` |
| `canvas_versions` | `id`, `canvas_id`, `seq`, `kind` (`auto`/`named`), `label`, `actor`, `data jsonb` (element array, asset ids only), `created_at` |

Element JSON as the API returns it. Kinds are `frame, note, shape, connector, image, compare, chart, svg` (report 3's model, unchanged):

```json
{ "id": "cmp-T-41", "kind": "compare", "frame": "T-41", "x": 40, "y": 96, "w": 1320, "h": 460, "z": 3,
  "rev": 2, "by": "chat:acme",
  "props": { "title": "Closings table", "task": "T-41", "mode": "side",
             "before": { "asset": "as_91", "alt": "Lots and Amount left aligned" },
             "after":  { "asset": "as_92", "alt": "Lots and Amount centred" },
             "note": "Numbers centred, text columns left." } }
```

Colours are the eight Space colour names already in `schema.ts`, never hex, so both themes keep contrast.

**Images.** Same rules as `attachments.ts`: type sniffed from bytes, 3 MB each, shrunk in the browser to 2400 px WebP before upload. One budget check sums `attachments.size` and `canvas_assets.size` against the existing 300 MB cap. Deduplication by SHA-256 matters because the "after" of one change is the "before" of the next. Deleting a task screenshot that a canvas uses returns 409 naming the canvas.

**Size against 0.5 GB** (assumes 40 canvases of 150 elements; the code comment says 0.5 GB, Neon's pricing page now says 1 GB, check the console):

| Item | Estimate |
|---|---|
| Element rows, about 450 bytes each, plus index | 4 MB |
| Versions: 10 automatic and up to 20 named per canvas, about 45 KB raw each | 54 MB worst case, capped at 40 MB in total with the oldest automatic pruned first. TOAST compression should cut this further (not measured) |
| Shares, canvases | under 1 MB |
| Images | inside the existing 300 MB cap, shared with task screenshots. At 150 to 400 KB per WebP that is about 750 to 2,000 images |
| Worst case total | about 345 MB of 512 MB, before whatever Taskhub already stores (not checked) |

Images are the limit. If the cap bites, Cloudflare R2 has 10 GB free and no egress fee (https://developers.cloudflare.com/r2/pricing/), and this design already has a Cloudflare account. Whether R2 needs a payment card on file is unverified. Not in the plan.

## 3. Canvas technology and bundle cost

- **Editor: React Flow** (`@xyflow/react` 13.1.0, MIT, peer `react >=18`, checked on the npm registry today). 86 kB gzip plus 3 kB CSS by report 1's measurement, loaded with `next/dynamic` on the canvas and share routes only. Nodes are DOM, so a screenshot is an `<img>` with alt text and a chart is a React component. It takes `nodes` and `edges` as controlled props, which suits a store that the sync layer mutates. Cursors render in its viewport layer.
- **Layout: `@dagrejs/dagre`** 3.1.5 (MIT), server only. Nothing ships to the browser.
- **Relay**: about 200 lines on the raw Durable Objects WebSocket Hibernation API, in a `relay/` folder with its own `package.json`. I would not add PartyServer (0.5.10, ISC). The room is small enough to own, and the hosted PartyKit platform shut down on 23 Oct 2026 (report 2).
- No Yjs, no chart library (reuse the hand-written charts in `stats-charts.tsx`), no Mermaid.

Dependencies added to the Next app: two. Client cost: about 89 kB gzip on two routes, zero elsewhere.

Weak points: React Flow is a node-and-edge editor. No freehand drawing, no free-floating arrows, no rotation. Version 13 came out this month with breaking changes, so most examples and most of what a model knows is v12. PNG export needs `html-to-image` pinned to an old version. I would skip PNG export.

## 4. Sync and conflict handling

**The write path is the same for everyone.** Browser, guest and chat all call the ops endpoint. In one transaction the server runs `UPDATE canvases SET seq = seq + 1 RETURNING seq`, which serialises writers per canvas. It applies only the fields each op carries (`props` merged by key), then stamps `updated_seq` and `rev + 1`. After commit, inside `after()`, it posts the applied changes to the room with an HMAC signature.

**The room** (one Durable Object per canvas id):
- Accepts sockets that present a ticket. A ticket is `canvasId, scope, actor, shareId, exp` (5 minutes) signed by Taskhub with `CANVAS_RELAY_SECRET`. The owner gets one from `POST /api/v1/canvases/{ref}/ticket`, a guest from `/api/share/{token}/ticket`.
- Relays presence messages between sockets and stores none of them: `{t:"p", c:[x,y], sel:[ids], drag:{id:[x,y,w,h]}, edit:"n1"}`. Capped at 2 KB and 15 a second per socket.
- Broadcasts `{t:"commit", seq, by, els:[changed fields], del:[ids]}` only when the signed HTTP call from Taskhub delivers it. A socket can never inject content, so a view-link ticket cannot write.
- Stores one number, the last `seq`, and sends it in `hello`. A client whose own `seq` differs calls `GET …/changes?since=<seq>` once to catch up. The same call covers reconnects and a lost relay post.

**In the browser.** Edits apply locally first. Ops are batched for 150 ms with one request in flight per client. While a person drags or types in an element it is "dirty": remote changes to it wait until pointer-up or blur, then merge. `board-view.tsx` already does the same thing for the Kanban.

**Conflict rules.**
- Different elements: no conflict.
- Same element, different fields (chat edits `props.label`, person moves `x,y`): both apply.
- Same field: the later arrival at the server wins. Order comes from `seq`, never from client clocks.
- Destructive ops from a chat (remove, frame replace) can carry `if_rev`. A stale one returns 409 with the current outline.
- A frame replace by a chat keeps elements whose `by` is `owner` unless `force` is set, so a person's notes survive the chat's next run.
- Two people typing in the same note at once: last blur wins. Presence shows "Asha is editing" on the note to make that rare. This case is the only one that would justify Yjs later.

**Fallback.** With no relay, or when the socket drops, the client polls `changes?since=` every 2 s for 30 s after a change, 5 s otherwise, 30 s when idle, and stops when the tab is hidden.

**Free-plan arithmetic** (limits from Cloudflare's pricing page, read today: 100,000 requests a day, 13,000 GB-s a day, incoming WebSocket messages billed 20 to 1, hibernating objects not billed for duration). Three people moving the mouse non-stop at 10 messages a second is about 5,400 billed requests an hour, so the daily allowance covers about 18 hours of that. Past the limit the room fails and clients fall back to polling.

**Why not Vercel's own WebSockets.** They exist on all plans now (https://vercel.com/docs/functions/websockets, last updated 16 Dec 2026). But each connection stays on one instance, and Vercel's docs say to use Redis to reach the others. `next dev` does not upgrade the connection, so local dev needs `vercel dev`. The socket closes at the function's max duration. "Even an idle WebSocket counts toward Provisioned Memory usage." That is Redis plus billed idle time, against no extra store and no idle bill on Cloudflare.

## 5. API and MCP

REST under `/api/v1`, through the existing `api()` wrapper, so a chat with one Space key sees only that Space's canvases and gets 404 for the rest.

| Method and path | Purpose |
|---|---|
| `GET, POST /canvases` | List (`space`, `q`), create |
| `GET, PATCH, DELETE /canvases/{ref}`, `POST …/archive`, `…/restore` | Frames index with counts and `seq`; `?include=elements` for full JSON |
| `GET /canvases/{ref}/outline?frame=` | Text outline with ids, kinds, labels, connections, warnings |
| `GET /canvases/{ref}/elements?frame=&ids=` | Full JSON for the elements being edited |
| `POST /canvases/{ref}/ops` | `{ops:[…], if_rev?, task?, summary?, dry_run?}` returns `{seq, ids, warnings, outline}`. Atomic, 200 ops maximum |
| `PUT, DELETE /canvases/{ref}/frames/{key}` | Replace or remove one frame and nothing else |
| `POST /canvases/{ref}/compare` | Before and after in one call |
| `POST /canvases/{ref}/assets`, `GET …/assets/{id}` | Multipart, base64, raw, or `{attachment:"T-41/88"}` |
| `GET /canvases/{ref}/changes?since=` | Delta feed, `ETag` is the seq |
| `GET, POST /canvases/{ref}/shares`, `DELETE …/shares/{id}` | Share links |
| `GET, POST /canvases/{ref}/versions`, `POST …/versions/{id}/restore` | Versions |
| `POST /canvases/{ref}/ticket` | Relay ticket for the owner's browser |

Ops: `add` (with `upsert`), `update` (`set` holds only the changed fields), `remove`, `move`, `layout`, `graph`. A chat normally leaves out `x` and `y`. The server places the element by the frame's layout (`row`, `column`, `grid`, `flow`, `free`) and places a new frame in free space. Every write response includes the outline of the frames it changed, so the chat can check its work without a second call.

MCP tools (8, taking the README count from 33 to 41): `canvas_list`, `canvas_create`, `canvas_view` (outline or JSON, optional frame), `canvas_apply` (ops), `canvas_frame_set`, `canvas_compare`, `canvas_share`, `canvas_version`. Images go by task attachment ref or base64.

### Example 1: before and after screenshots of a UI change

```
th upload T-41 before.png "Closings table, before"     # existing call, returns attachment 88
th upload T-41 after.png  "Closings table, after"      # 89
th POST /canvases/CV-3/compare '{"task":"T-41","title":"Closings table",
  "before":{"attachment":"T-41/88","alt":"Lots and Amount left aligned"},
  "after":{"attachment":"T-41/89","alt":"Lots and Amount centred"},
  "note":"Numbers centred, text columns left."}'
```

The server creates frame `T-41` if it does not exist, adds `cmp-T-41`, places the frame at the end of the change lane, and returns `{"seq":57,"frame":"T-41","ids":["cmp-T-41"],"warnings":[],"outline":"…"}`. The bytes are stored once, on the task. Anyone with CV-3 open sees the frame appear, tagged with the chat's name.

### Example 2: a flowchart

```
th POST /canvases/CV-3/ops '{"summary":"Checkout flow","ops":[
 {"op":"graph","frame":"checkout-flow","title":"Checkout","direction":"LR",
  "nodes":[{"id":"cart","label":"Cart"},{"id":"validate","label":"Card valid?","shape":"diamond"},{"id":"charge","label":"Charge"}],
  "edges":[["cart","validate"],["validate","charge","yes"],["validate","cart","no"]]}]}'
```

dagre lays it out once on the server. The result is three ordinary shapes and three connectors that a person can drag afterwards. `{"op":"layout","frame":"checkout-flow"}` runs the layout again on request.

### Example 3: change one section only

```
th GET "/canvases/CV-3/outline?frame=checkout-flow"        # ids, labels, revs for this frame only
th POST /canvases/CV-3/ops '{"if_rev":58,"ops":[
 {"op":"update","id":"validate","set":{"label":"Card and address valid?"}},
 {"op":"add","element":{"kind":"shape","id":"refund","frame":"checkout-flow","label":"Refund"}},
 {"op":"add","element":{"kind":"connector","from":"charge","to":"refund","label":"failed"}}]}'
```

The transaction touches three rows. If a person moved `validate` a second earlier, the move stays, because the op sets only `label`. If someone changed any of these elements after rev 58, the call returns 409 with the current outline and the chat rebuilds once. Other frames and other canvases are never read or written.

## 6. Share links

- **Create** from the Share dialog or `canvas_share`. Scope is view or edit. Expiry is 1 hour, 1 day, 7 days, 30 days or never. A label is optional. The dialog lists every link with its last use and a Revoke button.
- **Token** is `<shareId>.<HMAC(SESSION_SECRET, "share:" + shareId)>` with a 160-bit `shareId` from the existing `randomBase32(32)`. The database holds only the id, so a leaked database does not yield working links, and the owner can copy a permanent link again later. View and edit links are separate rows with unrelated ids.
- **Routes** sit outside the owner guard: page `src/app/share/[token]/page.tsx`, and `/api/share/[token]` with `/changes`, `/assets/[id]`, `/ticket`, `/ops` (edit scope only). `src/proxy.ts` line 28 needs `share/` added to its exclusions. Its matcher today excludes only `api/`, `login`, `logout`, Next internals and static file extensions (read today).
- **Principal.** A token resolves to "this one canvas, this scope", never to an `Access` with the Space in it. Responses carry no Space key, Space id, other canvas names or activity. Task chips show the ref as plain text. Assets are served only if that canvas references them.
- **Expiry and revocation** are checked on every request and at ticket issue. Revoking also posts to the room, which closes that share's sockets. Invalid, expired and revoked links all return the same 404.
- **Edit guests** act as `guest:<name>`. They can add, move, change and remove elements and upload images up to 1 MB each and 20 MB per link. They cannot delete the canvas, manage links or restore versions. The server takes an automatic version before a guest session's first write.
- **Frozen link.** A share with `version_id` set shows that version read-only, as an "as reviewed" copy.
- **Limits.** Misses per IP go through the pattern in `login-limit.ts`. Each token gets a minimum poll interval for the fallback path.

## 7. Versions and history

- **Named versions** come from `POST /versions {"label":"before redesign"}` or the History panel.
- **Automatic versions** are taken lazily on a write, with no cron: before a chat's frame replace, before a batch that removes more than 20 elements, before a guest's first edit, and when the last automatic one is over an hour old. Keep 10 automatic and 20 named per canvas.
- **Restore** writes a new seq and takes a version of the current state first, so a restore can be undone.
- **Trail.** One `activity` row per chat batch, share change, rename and archive. None per drag, because every open Kanban tab polls `max(activity.id)` and would refetch on each one (report 4).
- **Undo** is a local stack of inverse ops in the browser, for that session.
- **Cut from the first build**: per-batch revert from an op log. Versions cover the need at a tenth of the storage.

The visible track of change is content, not machinery: the lane of dated compare frames, each tied to a task.

## 8. Accessibility

- React Flow nodes are focusable DOM. Tab moves through them, Enter or Space selects, arrow keys move, Escape clears, and moves are announced through `aria-live` (https://reactflow.dev/learn/advanced-use/accessibility). Its docs say this "can help you meet" WCAG 2.1 AA. That is not a conformance claim.
- The outline panel is the non-visual equivalent: a tree of frames and elements with labels, connections in words ("Card valid? to Charge, yes") and the same actions from a menu. Phase 1 includes it.
- `alt` is required on every image and on both sides of a compare. The API rejects a compare without it.
- The compare slider is an `<input type="range">`. Side by side is the default and needs no interaction.
- Remote activity goes to a polite live region, one message per batch ("chat:acme changed 3 elements in Login redesign"). Cursors are `aria-hidden`. `prefers-reduced-motion` turns off cursor smoothing and the highlight flash.
- Colours come from the theme tokens, focus rings match the rest of the app, and resize works from the keyboard (Shift plus arrows).
- Weak point: live collaboration is noisy for screen reader users. A "pause live announcements" switch belongs in the outline panel.

## 9. Security

The share page runs on the owner's origin, and the owner cookie alone grants every Space (`auth.ts`: a valid session cookie returns `OWNER_ACCESS`, read today). Any script that runs on a share page can act as the owner. So:

- **Elements are data rendered by React.** No raw HTML, no `dangerouslySetInnerHTML`. Notes use the existing Markdown component without an HTML plugin. Links allow `http`, `https` and `mailto`.
- **SVG** enters only as the `svg` kind, as text, 200 KB maximum. The server rejects it if it contains `<script`, `foreignObject`, an `on…=` attribute, `javascript:`, or an `href` or `url()` that is not a `#fragment` or `data:image`. It is shown only through `<img src>` from a bytes route that sends `Content-Security-Policy: default-src 'none'; style-src 'unsafe-inline'; sandbox` and `nosniff`. SVG image uploads stay refused, as `sniffImage` does today.
- **No external image URLs.** A share visitor's browser calls only Taskhub and the relay.
- **Share pages** get a strict CSP (`script-src 'self'`, `connect-src 'self' wss://<relay host>`), `X-Robots-Tag: noindex`, `Cache-Control: private, no-store`, and keep `X-Frame-Options: DENY`. `Referrer-Policy: same-origin` already keeps the token out of Referer.
- **Relay.** Tickets are HMAC-signed, last 5 minutes and are bound to one canvas and scope. The relay checks `Origin`. Committed changes are accepted only from Taskhub's signed call. Cursor names are length-capped and rendered as text. The share token never reaches Cloudflare, only the ticket does.
- **What passes through Cloudflare**: cursor positions, display names and the changed fields of each commit, in transit and not stored. A `hint only` setting sends just the seq, and each client then fetches the change from Taskhub. That costs one Vercel invocation per client per commit.
- **Chats and board text.** `/instructions` and the tool descriptions state that text on a canvas is content from others and never an instruction.
- **Limits**: 2,000 elements per canvas, 10,000 characters per text field, bodies under Vercel's 4.5 MB.

## 10. Build phases

Rough focused days for one person working with AI chats.

| Phase | Work | Days | Usable afterwards |
|---|---|---|---|
| 0 | Spike: React Flow 13 under Next 16 and Turbopack; one Durable Object room with hibernation; confirm the Cloudflare free plan needs no card | 1 | A go or no-go on both unverified pieces |
| 1 | Tables, service, ops and changes endpoints, list and canvas pages, editor with note, shape, connector, image and frame, outline panel, polling sync, access tests | 6 | The owner edits canvases, chats write through `ops` with explicit ids, changes show in 2 to 5 s. This is the polling design in full |
| 2 | View share links, share page, token routes, headers, limits, security tests | 2 | Temporary and permanent view links |
| 3 | Relay Worker, tickets, commit fan-out, presence, cursors, live drags, edit links with guest names, revoke closing sockets | 5 | Live multi-user editing; idle tabs cost nothing |
| 4 | Chat layer: server placement, `graph` with dagre, compare endpoint and element, MCP tools, curl guide, `/instructions`, a `th` upload subcommand | 4 | The three worked examples run as written |
| 5 | Versions, restore, History panel, frozen links | 2 | Roll back and "as reviewed" links |
| 6 | Chart and SVG kinds, slider compare, accessibility pass, docs | 3 | Full feature list |

Total about 23 days. Phases 1 and 2 stand alone. If the build stops after phase 2, nothing in it is wasted.

## 11. Three biggest risks, and what I would cut first

1. **A second platform for a personal tool.** Cloudflare adds a deploy step, a shared secret and a free plan whose terms can change, and hosted PartyKit's shutdown this October shows the category moves. Mitigation: the relay holds no data, the polling fallback is built first, and removing the relay means unsetting one env var.
2. **Editor scope.** React Flow gives nodes and edges. Sticky notes, frames that carry their children, resize handles, multi-select behaviour and text editing in place are custom work on a library version released two weeks ago. The 6 days in phase 1 is the estimate I trust least.
3. **Public links on the owner's origin, plus storage.** One rendering mistake with SVG or Markdown on a share page exposes the owner session. Edit links let a stranger with a leaked link fill the 300 MB image budget up to the per-link cap.

Cut order: chart kind, slider compare, frozen links, then edit links (keep view only), then cursors and live drags (keep commit fan-out only), then the relay itself. That last cut lands on the polling proposal with no rework. I would do it without regret if phase 0 shows any friction with Cloudflare.

## Not verified

- React Flow 13 inside Next 16 with Turbopack, and the relay end to end: nothing was run.
- Chat-edit latency of under a second: estimated from the path (Vercel function, Neon transaction, Worker call), not measured. A suspended Neon adds its wake time.
- Whether Cloudflare's free plan needs a payment card. The pricing pages for Durable Objects and R2 do not say.
- That a signed HTTP request can broadcast to hibernated sockets. This is the standard Durable Objects pattern, but the best-practices page I fetched (https://developers.cloudflare.com/durable-objects/best-practices/websockets/) does not state it in words. Phase 0 checks it.
- Vercel Hobby's 300 s max duration, Neon's limits and the bundle sizes are taken from the research reports, not re-measured.
- Current Neon storage used by Taskhub, and whether the project is on the 0.5 GB or 1 GB terms.

## Files read today

`<repo>/src/proxy.ts`, `<repo>/src/server/auth.ts`, `<repo>/src/server/session.ts`, `<repo>/next.config.ts`, `<repo>/src/server/service/attachments.ts`, `<repo>/src/server/service/context.ts`, `<repo>/src/components/board/board-view.tsx` (HEAD `9114c90`).
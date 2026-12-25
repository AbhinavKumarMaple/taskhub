# Canvas for Taskhub: verdict on the three proposals (24 Dec 2026)

The lightest proposal wins. I would change three things in it: use React Flow for the editor (from library-first), keep geometry in columns and derive share tokens by HMAC (from library-first and collab-first), and leave the `attachments` table alone. The Cloudflare room is rejected for now.

Read-only work. Nothing edited, no tasks created, no server run. Repo read at `<repo>`, HEAD `9114c90`.

## 1. Claims checked

| Claim | Used by | Result | Source |
|---|---|---|---|
| Vercel Functions serve WebSockets on all plans. Each socket stays on one instance, cross-instance broadcast needs Redis, `next dev` cannot upgrade, an idle socket bills memory, the socket closes at max duration | all | Confirmed | https://vercel.com/docs/functions/websockets (updated 16 Dec 2026) |
| Vercel request and response bodies cap at 4.5 MB | all | Confirmed. A 20 MiB beta exists but needs Pro | https://vercel.com/docs/functions/limitations |
| Hobby includes 1M invocations, 4 CPU-hours, 360 GB-hours, 300 s max duration. Exceeding a limit pauses the feature for 30 days | all | Confirmed | https://vercel.com/docs/plans/hobby , https://vercel.com/docs/limits/fair-use-guidelines |
| Neon Free is 1 GB per project, 100 CU-hours (about 400 hours at 0.25 CU), 5 GB egress, suspend after 5 minutes | all | Confirmed. The 0.5 GB comment in `src/server/service/attachments.ts:13` is stale. The project's actual plan is unverified | https://neon.com/docs/introduction/plans |
| `@xyflow/react` 13.1.0 is MIT, peer `react >=18`, 13.0.0 shipped 16 Nov 2026 | library, collab | Confirmed | https://registry.npmjs.org/@xyflow/react |
| React Flow is 88 kB gzip JS plus 3 kB CSS, dagre 17 kB | library, collab | Confirmed. I re-gzipped the researchers' builds: 87,923 and 2,747 bytes, dagre 17,348 | `<scratchpad>` |
| React Flow ships Tab focus, Enter/Space select, arrow-key move, Escape, live announcements, `ariaLabelConfig` | library, collab | Confirmed. The docs say it "can help you meet" WCAG 2.1 AA | https://reactflow.dev/learn/advanced-use/accessibility |
| Undo, copy and paste, helper lines, freehand and server image creation are Pro examples | library | Confirmed. Two more are Pro and no proposal mentions them: Dynamic Grouping and Selection Grouping. Dragging an element into or out of a frame is therefore our own code | https://reactflow.dev/examples |
| Fallback is React Flow 12.12.0, React 19 peer unchecked | library | Wrong in a harmless way. npm has 12.12.1 (2 Nov 2026) with peer `react >=17` | https://registry.npmjs.org/@xyflow/react |
| Hiding the React Flow attribution is asked to be Pro only, $169 a month | library | Confirmed | https://reactflow.dev/learn/troubleshooting/remove-attribution |
| tldraw stops rendering after 5 s in production without a key. Hobby keys are non-commercial, discretionary, watermarked | all | Confirmed | https://tldraw.dev/sdk-features/license-key |
| dagre 3.1.5 is MIT with one dependency. Excalidraw 0.18.1 is MIT | all | Confirmed | https://registry.npmjs.org/@dagrejs/dagre , https://registry.npmjs.org/@excalidraw/excalidraw |
| Durable Objects Free: 100,000 requests a day, 13,000 GB-s a day, incoming socket messages billed 20 to 1, no duration charge while hibernating, SQLite only | collab | Confirmed | https://developers.cloudflare.com/durable-objects/platform/pricing/ |
| A signed HTTP call can push to hibernated sockets. The free plan needs no card | collab | Unverified. Neither Cloudflare page says so | https://developers.cloudflare.com/durable-objects/best-practices/websockets/ , https://developers.cloudflare.com/workers/platform/pricing/ |
| Hosted PartyKit shut down 23 Oct 2026 | collab | Confirmed | https://docs.partykit.io/reference/y-partykit-api |
| Share pages get CSP `script-src 'self'` | collab | Wrong for this app. Next's own guide says a page without nonces needs `'unsafe-inline'`, nonces need dynamic rendering, and nonces are incompatible with Partial Prerendering. Taskhub runs `cacheComponents: true` | `node_modules/next/dist/docs/01-app/02-guides/content-security-policy.md` lines 38, 397, 426 |
| "All keys are flat", so `data \|\| patch` gives last-writer-wins per field | lightest | Wrong by its own examples. `compare.before`, `compare.after` and `chart.series` are nested, and Postgres says `\|\|` "does not operate recursively: only the top-level array or object structure is merged" | https://www.postgresql.org/docs/current/functions-json.html |
| The 300 MB check sums the whole `attachments` table. `task_id` is NOT NULL. Seven places filter on `taskId` | lightest | Confirmed, except it is six lines (99, 109, 136, 151, 163, 175) | `src/server/service/attachments.ts`, `src/server/db/schema.ts` |
| `randomBase32(32)` is 160 bits. The session cookie has no `domain`. The owner cookie alone grants every Space | all | Confirmed | `src/server/service/context.ts`, `src/server/session.ts`, `src/server/auth.ts` |
| The attachment route sends `nosniff` and `default-src 'none'` | lightest | Confirmed. The full value is `default-src 'none'; img-src 'self'; style-src 'unsafe-inline'`, so inline styles in an SVG already pass. Only `sandbox` is missing | `src/app/api/v1/tasks/[ref]/attachments/[id]/route.ts` |
| SVG shown through `<img>` cannot run scripts or load external files | all | Confirmed with a hedge. MDN says these limits "may apply" in some browsers. Keep the write-time checks and the `sandbox` CSP | https://developer.mozilla.org/en-US/docs/Web/SVG/Guides/SVG_as_an_Image |
| The Kanban polls every 5 s, visible tabs only, skips while dragging. `getVersion` is `max(activity.id)` | all | Confirmed | `src/components/board/board-view.tsx:62,281-311`, `src/server/service/activity.ts` |
| No server PNG without a headless browser or a new dependency | lightest, library | Partly wrong. Next already bundles satori, `resvg.wasm` and a Geist font for `next/og` (3.1 MB). Whether it can draw a frame is unverified, nothing was run | `node_modules/next/dist/compiled/@vercel/og` |
| Links in notes are limited to safe protocols | all | Confirmed. `react-markdown` applies `defaultUrlTransform` | `node_modules/react-markdown/lib/index.js:421` |

Two facts no proposal used:

- Vercel Blob on Hobby includes 1 GB of storage and 10 GB of transfer, with private stores served through a function. Exceeding a limit removes Blob access for 30 days. https://vercel.com/docs/vercel-blob/usage-and-pricing
- Vercel's terms limit Hobby to "personal or non-commercial use". This comes from a search summary of https://vercel.com/legal/terms section 4. I did not open the terms page, and Vercel publishes no definition of commercial. Share links sent to colleagues about paid work sit in that grey area.

## Where each proposal breaks

**Lightest.**
- The merge rule fails on nested values, as shown above. A chat that patches `before.alt` replaces the whole `before` object.
- `set` is always an upsert, so a mistyped id creates a new element in silence.
- Share tokens sit in plain text in the database.
- `{"attachment":"T-12/45"}` copies the bytes, and the unique index covers one canvas only, so the common case stores each screenshot twice against a 300 MB cap.
- Making `attachments.task_id` nullable changes the one table that holds every image byte, to save a two-line sum.
- A frame replace by a chat deletes notes a person added.
- The day counts are low. Phase 1 packs the migration, service, six MCP tools, placement, compare, versions, pages and tests into 3.5 days.

**Library-first.**
- It stores and serves React Flow's own node format. Version 13 is five weeks old and already broke the change handlers. The allow-list it needs for `style`, `className`, `domAttributes` and `ariaRole` exists only because of that choice.
- A share visitor downloads about 110 kB and sees nothing without JavaScript.
- A chat can never get a picture from the server.
- `attachment_id` with "set null on delete" blanks a canvas image when its task is deleted, and `attachments` cascades from `tasks`. A record of change should not lose its pictures that way.
- Frames that adopt a dropped element are a Pro example, and the proposal budgets nothing for it.
- First usable version arrives after 6.5 days.

**Collab-first.**
- It adds a second platform, a Worker deploy and a shared secret to a personal tool, and its own text says polling gives most of the value.
- Before/after comparison, flowcharts and the MCP tools arrive in phase 4, after day 14. That is the user's main use case, delivered last.
- "An open tab costs nothing while idle" holds for the room only. Polling that stops after 10 idle minutes gets the same result.
- While the socket is up the client does not poll, so a lost relay post leaves every tab stale until it reconnects.
- The share page CSP as written would stop the page from hydrating.
- Changed fields pass through Cloudflare.

## 2. Scores

| Constraint | Lightest | Library-first | Collab-first |
|---|---|---|---|
| A chat edits only its own part, safely | 7 | 8 | 9 |
| Before/after image comparison | 9 | 8 | 7 |
| A canvas per project | 9 | 9 | 9 |
| Collaboration, temporary and permanent links | 7 | 7 | 9 |
| Light on bundle, database, hosting, paid services | 9 | 7 | 4 |
| Accessibility | 8 | 8 | 7 |
| Effort to a usable first version | 8 | 6 | 4 |
| Total of 70 | 57 | 53 | 49 |

Collab-first scores highest on scoped edits because it alone protects a person's elements during a frame replace and takes a version before a guest's first write. It scores highest on collaboration and lowest on everything the user called "light".

## 3. Recommended design

### Architecture

**Name.** Canvas. Routes `/canvases`, refs `CV-<n>`, tools `canvas_*`. "Board" is already the Kanban.

**Storage.** One migration, five tables. `attachments` stays untouched.

| Table | Columns |
|---|---|
| `canvases` | `id`, `ref`, `space_id` (cascade), `title`, `description`, `seq bigint`, timestamps, `archived_at` |
| `canvas_elements` | PK (`canvas_id`, `id` slug), `kind`, `frame`, `x`, `y`, `w`, `h`, `z`, `props jsonb`, `seq`, `created_by`, `updated_by`, `updated_at`, `deleted_at`. Index (`canvas_id`, `seq`) |
| `canvas_assets` | `id`, `space_id`, `sha256` (unique per Space), `content_type`, `size`, `width`, `height`, `data bytea`, `created_by`, `created_at` |
| `canvas_versions` | `id`, `canvas_id`, `seq`, `label` (null means automatic), `actor`, `data jsonb`, `created_at` |
| `canvas_shares` | `id` (random), `canvas_id`, `mode`, `label`, `version_id`, `expires_at` (null means permanent), `revoked_at`, `created_by`, `created_at`, `last_used_at` |

- Geometry lives in columns and everything else in `props`, merged one level deep. A nested value such as `before` is replaced whole, and the API guide says so.
- Coordinates are relative to the frame, so moving a frame writes one row.
- Kinds are `frame`, `note`, `shape`, `connector`, `image`, `compare`, `chart`. An SVG is an asset with type `image/svg+xml`, as in the lightest proposal. Putting 200 KB of SVG text in `props` would bloat the change feed and every version.
- `{"attachment":"T-12/45"}` copies the bytes once inside Postgres, and the per-Space hash stores any repeat for free. The 300 MB check sums both tables.
- Colours are the eight Space colour names. No hex, no external image URLs, no raw HTML.

**Writes.** `POST /canvases/{ref}/ops` in one transaction: bump `canvases.seq`, apply only the fields sent, stamp the rows. Ops are `set`, `remove`, `graph` and `layout`. Added by me: `set` on an unknown id without a `kind` returns 404 naming the id. Also `PUT /frames/{key}` to replace one frame, and `POST /compare`. A batch is atomic, takes an optional `if_seq`, and returns the outline of the frames it changed plus geometry warnings. A frame replace by a chat keeps elements whose `created_by` is the owner unless `force` is set. The server places anything sent without `x` and `y`, and lays out flowcharts once with dagre.

**Reads for chats.** Frames index, then text outline, then JSON for the elements being edited. Scope comes from the existing `assertSpace`, which answers 404 outside the caller's Space.

**Rendering.** One set of plain element components and one function for connector geometry, used in two places.
- The static view is server-rendered HTML with an SVG layer for connectors. It is the share page, and in version 1 it is the owner page too. Each frame is a `<section>` with a heading.
- The editor is React Flow 13, pinned, loaded by dynamic import on the owner page and on edit links. Its custom nodes wrap the same components. Rows are mapped to React Flow nodes in the browser, so its format never reaches the database or the API.

**Sync.** Delta polling on `changes?since=seq`, with the lightest proposal's schedule: 2 s after a change, 5 s active, 30 s idle, stop when hidden and after 10 idle minutes. An element being dragged holds remote changes until pointer-up. One `activity` row per chat batch, none per drag.

**Share links.** Token is `shareId.HMAC(key, "share:" + shareId)` with a 160-bit id, so the database holds no working link and the owner can copy a link again. Page at `/share/<token>` outside `(app)`, with `share/` added to the matcher in `src/proxy.ts:28`. Routes under `/api/share/<token>` never build an `Access` value and serve an asset only if that canvas or its pinned version references it. Invalid, expired and revoked all return the same 404. A per-token minimum poll interval and the `login-limit.ts` pattern protect the free quotas. Added by me: chats may create view links that expire within 24 hours and nothing else. Permanent and edit links come from the UI.

**Versions.** Full JSON copies. Named on request. Automatic before a frame replace, before a batch that removes more than 20 elements, before a restore, and before a guest's first write. Keep the newest 10 automatic ones.

### First usable version

By the proposals' own rates this is 8 to 9 working days. I trust the order more than the numbers.

In:
- The migration, service, ops, frames, placement, outline, elements, assets and compare.
- `graph` with dagre.
- Kinds `frame`, `note`, `shape`, `connector`, `image`, `compare`.
- Six MCP tools: `canvas_list`, `canvas_create`, `canvas_view`, `canvas_edit`, `canvas_frame_set`, `canvas_compare`.
- `/instructions`, the curl guide and docs.
- The list page and the server-rendered canvas page with an outline panel.
- Delete, rename and archive from that panel.
- View links, temporary and permanent, with revoke.
- Automatic versions, with restore through REST.
- Tests in `access.test.ts` and `security.test.ts`.

After it, a chat posts before/after pairs and flowcharts to its project's canvas, you read them, and you send a link. A chat that needs to see its work opens a one-hour view link in its browser tool.

Left out:
- Moving and adding things by hand.
- Charts and SVG.
- The compare slider.
- Edit links.
- The versions panel.
- PNG render.
- Presence.

The `th upload` helper at `~/.local/bin/th` needs a small change so a `CV-` ref posts to the canvas route. It lives outside the repo.

### Later steps

1. Editor. Half a day first to run React Flow 13 under Next 16.4.6 with Turbopack and `cacheComponents`. Then drag, resize, add note, shape and image by paste or drop, connect, delete, local undo, keyboard additions and the dirty hold. About 5 to 6 days. Moving an element between frames is a menu action, not a drag.
2. `chart` kind, SVG assets and the compare slider on `<input type="range">`.
3. Versions panel, restore and frozen links.
4. Edit links with actor `guest:<label>`, capped uploads, and no access to links, versions or deletion.
5. `render.png` for one frame through the bundled `next/og`, if a spike shows satori can draw it. A list of who is viewing, carried on the poll.
6. Live cursors through a Durable Object relay behind one env var, only if two people often edit at once. Keep a 30 s safety poll beside it.

### Open decisions

1. **Name.** Recommended: Canvas, because Board is the Kanban's route, component folder and MCP tool.
2. **Freehand drawing, loose arrows, rotation?** Recommended: no. A yes means Excalidraw, at 368 kB, drawn to a `<canvas>` with no documented screen reader access, and images stored inline.
3. **Serve share pages from a second hostname?** Recommended: yes, before the first link, and required before edit links. The session cookie has no `domain`, so it never reaches a second `*.vercel.app` host, and a script on a share page finds no session. Hobby allows 50 domains per project. Adding a second `vercel.app` name is unverified.
4. **Edit links at all?** Recommended: view links first, edit links only after decision 3 is done.
5. **Live cursors and a second vendor?** Recommended: no for now.

### Risks

1. **A public page on the owner's origin.** One rendering mistake with canvas content gives a stranger the owner's session, because the cookie alone grants every Space and there is no CSRF token. A strict script CSP is not cheaply available here, as the Next guide shows. The controls are data-only rendering, SVG only through `<img>` with `sandbox`, the second hostname, and tests before the first link exists.
2. **Free-plan budgets.** Polling keeps Neon awake against 100 CU-hours, and going over suspends the database until the next period. Going over a Vercel Hobby limit pauses the feature for 30 days. Nobody has checked which Neon and Vercel plans the project is on or how much storage it uses today. Check both consoles before building.
3. **Images.** 300 MB of `bytea` is the ceiling, and each uncached view counts against 5 GB of Neon egress. Dedupe, immutable caching and WebP capture are the controls. Vercel Blob is the way out if the cap bites, but local dev runs on PGlite, so it would need a second storage path.
4. **The editor.** React Flow 13 is new, most examples and most model knowledge are v12, and undo, copy and paste and frame adoption are ours to write. The spike decides. The fallback is 12.12.1, whose peer range accepts React 19.
5. **Layout without sight.** The server estimates text height from character counts, so labels can clip. Warnings and the view-link screenshot cover it until `render.png` exists.
6. **Vercel Hobby terms.** See section 1. The user should read section 4 of the terms before sending links about paid work.

### Not verified

- Nothing was run: React Flow 13 in this app, `next/og` drawing a frame, `router.refresh()` polling on a share page under `cacheComponents`.
- Row, version and own-code bundle sizes are the proposals' estimates.
- The Figma multiplayer claim in collab-first matches the cited post as I remember it. I did not fetch it again.
- Whether the React Flow image-export example still needs `html-to-image` 1.11.11. The latest is 2.3.3, published 23 Dec 2026. PNG export is cut from this design.
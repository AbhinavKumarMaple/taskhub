# Boards in Taskhub: integration map

Read-only research. Repo: `<repo>`, HEAD `9114c90` (20 Nov 2026), equal to `origin/main` (checked with `git ls-remote`). Every path below is under that root. Nothing was edited, no tasks created, no server started.

## Two findings that change the brief

1. **The name "Board" is taken.** The Kanban is already `/board` (`src/app/(app)/board/`), `src/components/board/`, nav key `board` (`src/lib/nav.ts:72`), MCP tool `board` (`src/server/mcp/tools.ts:411`), `GET /api/v1/board.md`, `boardVersionAction`. A second "Boards" at `/boards` with `board_*` tools will confuse chats and people. I recommend "Canvas": `/canvases`, ref `CV-<n>`, tools `canvas_*`. The rest of this report uses that name.
2. **Two facts in the brief are out of date.**
   - Vercel Functions now serve WebSockets on all plans, with Fluid compute (https://vercel.com/docs/functions/websockets, updated 16 Dec 2026). Limits: the socket closes at max duration (300 s on Hobby), each socket lives on one instance so cross-instance fan-out needs an external store such as Redis, `next dev` does not upgrade the connection (needs `vercel dev`), and an idle socket bills Provisioned Memory.
   - Neon Free is now 1 GB storage per project, 100 CU-hours per project per month, 5 GB egress per month, suspend after 5 idle minutes; writes are blocked at the storage limit (https://neon.com/pricing, https://neon.com/docs/introduction/plans). The code still assumes 0.5 GB (`src/server/service/attachments.ts:13-14`). Unverified: whether this project is on the current Free terms, and how much storage it uses today.

## How access works today

| Piece | Where | What it does |
|---|---|---|
| `Access` type | `src/lib/types.ts:29` | `{ actor, spaces: 'all' \| string[] }`. No scope narrower than a Space. |
| Owner session | `src/server/session.ts:54-77`, `src/server/auth.ts:14-28` | httpOnly, sameSite=lax cookie `taskhub_session`, HMAC of expiry + password hash, 30 days. `requireOwner()` in every `(app)` page and Server Action. |
| Page guard | `src/proxy.ts:9-30` | Redirects any path to `/login` without the cookie. Matcher (line 28) skips `api/`, `login`, `logout`, Next internals, and any path ending in `.svg/.png/.jpg/...`. |
| Agent token | `src/server/auth.ts:59-68` | `Authorization: Bearer AGENT_TOKEN`, one token for all chats. |
| Space keys | `src/server/service/spaces.ts:203-212` | `X-Space-Key` / `space_key` resolve to Space ids; archived Spaces drop out. Stored in plain text so the owner can copy them again. |
| REST wrapper | `src/app/api/v1/_lib/http.ts:94-111` | `api()` always calls `getApiAccess` (`auth.ts:74-81`): owner cookie gives `spaces:'all'`, else token + keys, else 401. |
| Scoping helpers | `src/server/service/context.ts:29-70` | `assertSpace` throws NotFound (never 403), `spaceScope` for lists, `resolveCreateSpace` picks the only Space a chat holds. |
| Global headers | `next.config.ts:13-24` | `X-Frame-Options: DENY`, CSP `frame-ancestors 'none'`, `nosniff`, `Referrer-Policy: same-origin` on every path. No script CSP. |

"A chat updates only its project's canvas" already falls out of this: a chat with one key gets `spaces:[thatSpace]`, `resolveCreateSpace` (`context.ts:63-70`) puts new items there, and a `load()` helper like `documents.ts:29-35` returns 404 for anything else.

### What a public share link needs

- **A page outside `(app)`**, e.g. `src/app/share/[token]/page.tsx`. `(app)/layout.tsx:10-12` calls `requireOwner()`, so it cannot live inside the group.
- **`src/proxy.ts:28`**: add `share/` to the matcher's exclusions, or every visitor lands on `/login`.
- **Routes outside the `api()` wrapper**, e.g. `/api/share/[token]`, `/api/share/[token]/changes`, `/api/share/[token]/assets/[id]`, and `/api/share/[token]/ops` for edit links. The proxy already skips `api/`.
- **A token-to-canvas resolver in the service layer that takes no `Access`**, modelled on `resolveKeys` (`spaces.ts:199-212`). Do not hand a visitor `spaces:[spaceId]`: that opens every task in the Space. Checks: token exists, not revoked, not expired, canvas not archived, Space not archived. Asset bytes are served only if that canvas references the asset.
- **Token format**: reuse `randomBase32(32)` (`context.ts:131-139`, 160 bits). A visitor on an edit link gets an actor such as `guest:<name>`; `chatActor` (`session.ts:127-131`) already reserves `owner`.
- **Headers**: `Referrer-Policy: same-origin` already keeps the token out of Referer. Add `X-Robots-Tag: noindex` for `/share/*`. `X-Frame-Options: DENY` means a shared canvas cannot be embedded in an iframe; keep that.
- **`cacheComponents: true`** (`next.config.ts:5`): the share page must read params and the database inside a Suspense boundary, as `(app)/layout.tsx:23-35` does.

**The main security risk.** The share page runs on the owner's origin. Any script that executes there can call `/api/v1/*` with the owner cookie, which alone grants `spaces:'all'` (`auth.ts:79-80`); there is no CSRF token, only sameSite=lax. This is why SVG uploads are refused today (`attachments.ts:17-25`). So: shapes, arrows and text must be data rendered by React, never raw markup; uploaded SVG must be sanitised and shown only through `<img>` from a bytes route that sends the strict CSP already used at `src/app/api/v1/tasks/[ref]/attachments/[id]/route.ts:19`; no `dangerouslySetInnerHTML` of canvas content.

## Attachments: storage, limits, serving

- Table `attachments` (`src/server/db/schema.ts:225-249`): bytes in a `bytea` column, `task_id NOT NULL`, list queries never select `data` (`tasks.ts:463-473`).
- Limits (`attachments.ts:12-15`): 3 MB per file, 300 MB in total, 20 per task. The total check sums only `attachments.size` (`attachments.ts:97-105`), so a second image table would escape the budget unless the check covers both.
- Type is sniffed from bytes (PNG, JPEG, GIF, WebP), size read from the header (`attachments.ts:18-60`).
- Upload route accepts multipart, JSON base64, or a raw body (`src/app/api/v1/tasks/[ref]/attachments/route.ts:16-55`). The web UI posts with `fetch` and the owner cookie (`src/components/task/attachments.tsx:86`), shrinking images first to 2400 px / WebP (`attachments.tsx:22-41`, reusable).
- Serving: `GET /api/v1/tasks/{ref}/attachments/{id}` with `cache-control: private, max-age=86400, immutable`, `nosniff`, CSP `default-src 'none'` (`attachments/[id]/route.ts:9-22`). Each uncached view pulls bytes from Neon through a function.
- There is no MCP tool for images; `instructions.ts:36` sends chats to REST. The `th upload` helper lives outside the repo at `~/.local/bin/th:51`.

## Conventions a new entity follows

| Step | Pattern to copy | Notes for Canvas |
|---|---|---|
| Schema | `schema.ts:251-266` (documents) | `spaceId` FK with cascade, `ref` unique, `archivedAt`, index on `space_id`. |
| Ref counter | `schema.ts:30-33`, `context.ts:122-129` | Add `"canvas"` to the `nextCounter` union. |
| Migration | `npm run db:generate` writes `drizzle/0004_*.sql` + snapshot | Applied before `next build` when `DATABASE_URL` is set (`package.json:7`, `scripts/build-migrate.ts`); PGlite migrates on connect (`db/index.ts:42`). |
| Validation | `src/server/validation.ts:24-27, 274-282, 299-308` | Add `canvasRef`, input schemas, a size cap per element and per batch. `longText` is 200,000 chars. |
| Service | `src/server/service/documents.ts` (177 lines) | `Access` first, `load()` + `assertSpace`, `withTx`, `logActivity`, delete only when archived. Export from `service/index.ts`. |
| REST | `src/app/api/v1/_lib/entities.ts:22-91` | Add a fourth kind for list/create/get/patch/delete/archive. Element ops, assets and shares need their own route files. `readBody` camelizes top-level keys only (`http.ts:28-33`). |
| MCP | `tool()` helper, `src/server/mcp/tools.ts:168-193` | Text + structured JSON. Tool-list assertions in `tests/api/mcp.test.ts:57-71`; README says 33 tools (`README.md:13`). |
| Curl guide | `src/server/curl-guide.ts:41-110` (rules), `:112-145` (endpoints) | `tests/api/guide.test.ts` covers it. |
| Rules text | `src/server/instructions.ts:5-55` | Also the user's `~/.claude/CLAUDE.md` and `th`, both outside the repo. |
| Docs | `docs/API.md`, `docs/SPEC.md:33-58`, `README.md` | SPEC already lags the code (no `attached`/`deployed` actions). |
| Activity | `ENTITY_TYPES` / `ACTIVITY_ACTIONS` in `schema.ts:290-304` and again in `src/lib/types.ts:13-26` | Plain text columns (`drizzle/0000_init.sql:5,7`), so new values need no SQL. Link switch at `src/components/lists/activity-timeline.tsx:33-37`. |
| Search | `src/server/service/search.ts:47-110`, `validation.ts:311`, `types.ts:240` | Palette icons at `src/components/shell/command-palette.tsx:26,100`. |
| Nav | `src/lib/nav.ts:71-85`; `src/components/shell/sidebar.tsx:38-63` | `ICONS` is typed by `NavKey`, so a missing icon fails the build. Group gaps are hard-coded indexes (`sidebar.tsx:232`); `listPathFor` regex at `:66-69`. Counts: `getNavCounts` (`activity.ts:77-105`), `NavCounts` (`types.ts:275`). |
| Pages | `src/app/(app)/documents/page.tsx`, `[ref]/page.tsx`, `loading.tsx` | `requireOwner()` then service then a client view. Full-bleed pages use `-m-6` (`app-shell.tsx:13`). |
| Web mutations | `runAction` (`src/server/actions.ts:19-32`) | Calls `refresh()` and is capped at 1 MB body (Next docs in `node_modules/next/dist/docs/01-app/03-api-reference/05-config/01-next-config-js/serverActions.md:59-63`). Canvas saves and uploads should use `fetch('/api/v1/...')` as `attachments.tsx:86` and `deployments.tsx:47` do. |
| Tests | `src/server/service/test-helpers.ts`, `tests/api/helpers.ts` | In-memory PGlite. Add canvas cases to `access.test.ts:12-139` and share-link cases to `src/server/security.test.ts`. |

## UI kit, bundle, dependencies

- `src/components/ui/`: Button, IconButton, Dialog, ConfirmDialog, `useNativeDialog`, Sheet, Tabs, TabLinks, DropdownMenu, Input, Textarea, Select, Checkbox, Field, Chip family, Tooltip, Kbd, EmptyState, PageHeader, Skeleton, ProgressRing/Bar, toast, CopyButton, Markdown and its editor. Missing: popover, colour picker, slider, context menu, anything for pan/zoom or free positioning. `@dnd-kit` is used for sortable lists only. Charts are hand-written (`src/components/lists/stats-charts.tsx`), no chart library.
- 16 runtime dependencies (`package.json:16-33`), 755 packages in the lock file.
- Client bundle, measured from the local `.next` build of 20 Nov 09:21 (older than the last commit, so approximate): 1.17 MB raw / 372 KB gzip for all routes; shared first load 446 KB raw / 132 KB gzip; markdown chunk 46 KB gzip; dnd chunk 34 KB gzip. Any canvas library must load only on the canvas route through a dynamic import.

## What a Canvas feature needs

**Tables** (one migration):
- `canvases`: id, ref `CV-n`, spaceId, title, description, `rev` integer, createdAt, updatedAt, archivedAt.
- `canvas_elements`: id (client-made random text), canvasId (cascade), type, x, y, w, h, rotation, z (double, like `tasks.ordinal`), `props` jsonb (text, style, points, assetId, connector ends), `rev`, updatedBy, updatedAt, deletedAt. Index `(canvas_id, rev)` for "changes since".
- `canvas_assets`: id, spaceId, sha256 (dedupe: the same screenshot stored once), contentType, size, width, height, filename, actor, `data` bytea. Shares the attachment byte budget.
- `canvas_shares`: id, canvasId (cascade), token unique, mode `view|edit`, label, expiresAt (null = permanent), revokedAt, createdBy, createdAt.
- Optional `canvas_snapshots` (named restore points, capped count).

**REST** under `/api/v1`: `GET|POST /canvases`; `GET|PATCH|DELETE /canvases/{ref}`; `POST /canvases/{ref}/archive|restore`; `POST /canvases/{ref}/ops` (batch add/update/remove by element id, returns the new rev); `GET /canvases/{ref}/changes?since=<rev>`; `GET|POST /canvases/{ref}/assets`, `GET /canvases/{ref}/assets/{id}`; `GET|POST /canvases/{ref}/shares`, `DELETE .../shares/{id}`; optional `GET /canvases/{ref}/export.svg` so a chat can read the layout without a rasteriser.

**Public**: page `/share/[token]`; `/api/share/[token]`, `/changes`, `/assets/[id]`, `/ops`.

**MCP tools**: `canvas_list`, `canvas_view`, `canvas_create`, `canvas_edit`, `canvas_apply` (ops), `canvas_share`. Image upload stays on REST, since base64 in tool arguments is too large.

**Pages and components**: `src/app/(app)/canvases/page.tsx` and `[ref]/page.tsx` with `loading.tsx`; `src/components/canvas/` with the list view (copy `documents-view.tsx`), the editor (client, lazily loaded), toolbar, element renderers, properties panel, share dialog (Dialog + CopyButton), asset upload (reuse `shrinkImage`), a before/after compare element, a read-only viewer shared by the owner page and the share page, and an outline (list) view of elements.

## Constraints the design must respect

1. **Request and response bodies cap at 4.5 MB** on Vercel (https://vercel.com/docs/functions/limitations); Server Actions at 1 MB. Keep images at 3 MB, send element changes as small batches, never the whole canvas with images inline.
2. **Store elements as rows and patch by id.** It gives "change only the part you mean", last-write-wins per element between a person and a chat without a CRDT, and avoids rewriting one large jsonb on every drag.
3. **Do not append an `activity` row per element change.** `getVersion` is `max(activity.id)` (`activity.ts:65-74`) and every open Kanban tab polls it every 5 s (`src/components/board/board-view.tsx:62, 281-311`), so each drag would make every tab refetch, and the table would fill. Use the canvas `rev` for live sync; log activity for create, rename, archive, share created/revoked, and one row per chat batch. This bends the SPEC rule "every write appends an activity row" (`docs/SPEC.md:74-76`) on purpose.
4. **Live sync should poll `changes?since=rev`, visible tabs only.** LISTEN/NOTIFY does not work on Neon pooled connections (https://neon.com/docs/connect/connection-pooling), and the README allows a pooled `DATABASE_URL` (`README.md:51`; the actual production URL was not checked). PGlite has `listen()` but only inside one process (https://pglite.dev/docs/api). WebSockets would add Redis and `vercel dev`. Whether an idle LISTEN connection survives Neon's suspend was not verified.
5. **Polling has a budget.** Neon: 100 CU-hours is 400 hours awake at 0.25 CU, about 16 days of a tab polling non-stop. Vercel Hobby: 1,000,000 invocations and 4 CPU-hours a month (https://vercel.com/docs/plans/hobby); a 5 s poll is 720 calls per tab-hour. Pause when hidden, back off when idle, and poll share viewers more slowly. Whether the project is on Hobby with Fluid compute was not checked (Vercel MCP needs sign-in).
6. **Image egress.** Neon Free includes 5 GB a month; bytes served from `bytea` count. Keep `private, immutable` browser caching, dedupe by hash, and keep shrinking on upload. Revoking a link stops the server at once, but a visitor's browser may keep cached images for up to a day.
7. **One storage budget** for task screenshots and canvas assets together, checked in one place.
8. **SVG and markup**: as in the security section above.
9. **Accessibility bar** (`docs/SPEC.md:179-180`): every control keyboard reachable with a visible focus ring. For a canvas that means arrow-key move and resize, tab order through elements, alt text on images (reuse the caption), and the outline view as the non-visual equivalent. Both themes use CSS variables (`src/app/globals.css:6-58`); element colours should come from those tokens.
10. **Keep exports under `/api`.** A page path ending in `.png` or `.svg` skips the proxy guard (`src/proxy.ts:28`).
11. **Tokens in URLs reach logs** (`README.md:93-95`), so share links need revoke and expiry from day one.
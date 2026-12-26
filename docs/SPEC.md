# Taskhub — specification

A hosted task tracker for one person and the AI chats working for them. It is a Next.js re-build of
Backlog.md (every feature it has, listed below), with a Postgres database instead of markdown files, so it
runs on Vercel. Private project. Never mention any company or client in code, seed data or copy.

## Concepts

- **Owner**: the human. Signs into the web app with `OWNER_PASSWORD`. Sees and edits every Space.
- **Space**: a board of work, e.g. "recipe site", "home server", or one chat's own work. Has
  - `id` `sp_` + 10 random base32 chars (shown in URLs and UI),
  - `key` `sk_` + 32 random base32 chars — the credential a chat holds. Stored in plain text so the owner can
    copy it from the Spaces page at any time; the owner can regenerate it (old key stops working at once).
- **Chat (agent)**: any AI client. Connects with the single `AGENT_TOKEN` (Bearer). A chat can create a Space
  (it gets the key back) and can read/write ONLY Spaces whose key it passes on that call. Giving a chat another
  Space's key is how the owner shares tasks between chats. There are no user accounts.
- **Actor**: free-text name recorded in the activity log: `owner` for the web app; for chats the `actor` argument
  (MCP) or `X-Actor` header (REST), default `chat`.
- **Canvas**: a sheet of elements (frames, notes, shapes, connectors, images, comparisons, charts) in one Space,
  with a ref `CV-<n>`. Chats post before and after screenshots and flowcharts to it, the owner edits it in the
  app, and a share link opens one canvas without signing in. Its whole contract is `docs/canvas/SPEC.md`; this
  file only lists where it touches the rest. A share link visitor writes as the actor `guest:<name>`, and a chat
  cannot record itself as `owner` or as `guest:…`.

## Item kinds (same rules the owner already uses)

| Type | Meaning | Where |
|---|---|---|
| `feature` | a feature or block of work | top level; shown on the main board |
| `sub-feature` | part of a feature | child of a feature |
| `fix` | something broken | child of a feature, or top level |
| `minor` | small tweak | created Done then archived |

Types, statuses, priorities and labels are configurable in Settings; defaults:
statuses `To Do`, `In Progress`, `Done` (the last one is the terminal status); types above; priorities
`High`, `Medium`, `Low`; labels `waiting`. The main view is `/board?type=feature`.

## Data model (Drizzle, Postgres; `src/server/db/schema.ts`)

- `settings` (single row id=1): `statuses text[]`, `defaultStatus`, `types text[]`, `priorities text[]`,
  `labels text[]`, `dodDefaults text[]` (Definition-of-Done items added to new tasks), `updatedAt`.
- `spaces`: `id`, `name` (unique, ignoring case, among the Spaces the caller can see: all of them for the owner,
  the held keys for a chat, so a chat cannot probe hidden names), `description`, `key` (unique), `color` (one of 8 named swatches),
  `createdAt`, `archivedAt`.
- `tasks`: `id serial`, `ref text unique` (`T-<n>` for top level from a global sequence; a child is
  `<parent ref>.<k>` using the parent's `childCounter`), `spaceId`, `parentId`, `isDraft bool`, `title`,
  `description`, `status`, `type`, `priority`, `labels text[]`, `assignees text[]`, `milestoneId`, `dueDate`,
  `plan`, `notes`, `finalSummary`, `references text[]`, `documentation text[]`, `modifiedFiles text[]`,
  `ordinal double` (manual order inside a column, kept per Space so one Space's moves never read or renumber
  another's), `childCounter int`, `createdAt`, `updatedAt`, `archivedAt`.
  A child always lives in its parent's Space. Changing the parent gives the task (and its subtasks) new refs.
- `checklist_items`: `id`, `taskId`, `list` (`ac` | `dod`), `text`, `checked`, `position`.
- `task_dependencies`: (`taskId`, `dependsOnId`) — same Space only; reject self and cycles.
- `comments`: `id`, `taskId`, `author`, `body`, `createdAt`.
- `milestones`: `id`, `ref` (`M-<n>`), `spaceId`, `title`, `description`, `dueDate`, `createdAt`, `archivedAt`.
- `documents`: `id`, `ref` (`DOC-<n>`), `spaceId`, `title`, `body` (markdown), `createdAt`, `updatedAt`, `archivedAt`.
- `decisions`: `id`, `ref` (`DEC-<n>`), `spaceId`, `title`, `status` (`proposed|accepted|rejected|superseded`),
  `context`, `decision`, `consequences`, `createdAt`, `updatedAt`, `archivedAt`.
- `login_failures`: `client` (IP), `count`, `windowStart` — the owner sign-in rate limit (10 per 15 min).
- `canvases`, `canvas_elements`, `canvas_assets`, `canvas_versions`, `canvas_shares`: see `docs/canvas/SPEC.md`
  section 3. Canvas refs are `CV-<n>` from a global counter.
- `activity`: `id`, `spaceId`, `entityType` (`task|milestone|document|decision|space|settings|canvas`), `entityRef`,
  `action` (`created|updated|status|archived|restored|deleted|commented|promoted|demoted|moved`), `actor`,
  `summary` (one human sentence), `changes jsonb` (field → {from,to}), `createdAt`. This replaces git history:
  every write records one row. Deleting a task keeps its activity rows. Canvas bends this on purpose: element
  writes by the owner record no row, a chat's batch records one, and a guest's edits record at most one per link
  per hour, because every open board tab polls the newest activity id (`docs/canvas/SPEC.md` 5.15).

Refs are unique across the whole database, so "T-12" means one task everywhere.

## Database drivers (`src/server/db/index.ts`)

- `DATABASE_URL` set → Neon (`drizzle-orm/neon-serverless` Pool, so transactions work) — production on Vercel.
- Not set → PGlite persisted at `.data/pglite` (gitignored) — local dev and tests (tests use in-memory PGlite).
- Migrations from `drizzle-kit generate` live in `drizzle/`. `npm run db:migrate` applies them to either driver;
  local PGlite also auto-migrates on first connection. `npm run db:seed` creates demo data (2 Spaces, features
  with sub-features, fixes, a minor archived item, a milestone, a doc, a decision) — neutral demo content only.

## Service layer (`src/server/service/*`) — the ONLY code that touches the database

Every function takes an `Access` first: `{ actor: string; spaces: 'all' | string[] /* allowed space ids */;
owner?: boolean /* the owner focused on those Spaces, see Space focus */ }`
and throws `NotFound` for anything outside its Spaces (never reveal existence). Inputs are validated with zod
schemas in `src/server/validation.ts`. Errors are typed (`NotFound`, `Invalid`, `Conflict`). Every write runs in a
transaction and appends an `activity` row. Web server actions, REST routes and MCP tools all call these same
functions — no duplicated logic.

Required operations (names are a guide; keep them consistent):
- spaces: `createSpace`, `listSpaces`, `getSpace`, `updateSpace`, `regenerateKey`, `archiveSpace`,
  `restoreSpace`, `resolveKeys(keys[]) → space ids`.
- tasks: `createTask` (incl. parent, draft, ACs, DoD defaults unless `noDodDefaults`, deps, all fields),
  `listTasks` (filters: spaces, status, excludeStatus, type, label (all of), priority, assignee, milestone,
  parent, topLevelOnly, search text, includeArchived/archivedOnly, drafts; sort; limit/offset; returns AC
  progress `acDone/acTotal`, child counts by status), `getTask` (full: checklists, children, deps both ways
  incl. transitive, comments, activity), `updateTask` (any field; ops `addAc`, `checkAc`, `uncheckAc`,
  `removeAc`, `editAc`, `setAc` (replace list keeping checks on identical text), same for DoD; `appendNotes`,
  `appendPlan`, `addLabels`, `removeLabels`, `addDeps`, `removeDeps`), `moveTask` (status + ordinal, for
  drag and drop), `reorderTasks`, `archiveTask`, `restoreTask`, `deleteTask` (only archived; children must be
  deleted first), `promoteDraft`, `demoteTask`, `cleanupDone(olderThanDays)` (archives Done tasks),
  `addComment`, `exportBoardMarkdown(filters)`.
- milestones, documents, decisions: create, list, get, update, archive, restore.
- canvases: `createCanvas`, `listCanvases`, `listCanvasFolders`, `renameCanvasFolder`, `getCanvas`, `updateCanvas`, `archiveCanvas`, `restoreCanvas`,
  `deleteCanvas` (owner only), `applyOps` (the one write path for elements), `replaceFrame`, `removeFrame`,
  `setCompare`, `getOutline`, `getElements`, `getChanges`, `addCanvasAsset`, `saveVersion`, `listVersions`,
  `restoreVersion`, `createShare`, `listShares`, `updateShare`, `revokeShare`, and the share functions that take
  a resolved link and never an `Access` (`docs/canvas/SPEC.md` section 5).
- `search(access, q, {types})` across tasks (ref, title, description, notes), documents, decisions and canvases
  (ref, title and description; not the text of elements) — Postgres
  `ILIKE` per word, every word must match in any order (word order must not matter), ranked title > body.
- `statistics(access, filters)`: counts by status/type/priority, completion %, created/completed per week
  (last 8 weeks), oldest open items, waiting items.
- `listActivity(access, {spaceId?, entityRef?, limit, before})`.
- settings: `getSettings`, `updateSettings` (renaming a status/type/label migrates existing tasks; removing one
  still in use is rejected with `Conflict`).

## Auth (`src/server/auth.ts`, `src/proxy.ts` — Next 16 renamed middleware to proxy; read the docs)

- Owner: `/login` posts the password; compare in constant time with `OWNER_PASSWORD`; set an httpOnly,
  sameSite=lax, secure-in-production cookie holding an HMAC-signed (with `SESSION_SECRET`) expiry. 30 days.
  `/logout`. All pages except `/login` require it.
- Agents: `Authorization: Bearer <AGENT_TOKEN>` on `/api/v1/*` and `/api/mcp`. Space keys come from the
  `X-Space-Key` header (comma-separated allowed) or a `space_key` argument. The owner cookie also works on
  `/api/v1/*` with `spaces: 'all'` (only the locked Space while "Hide other Spaces" is on, see Space focus). An archived Space's key stops working until it is restored. A chat may not
  record itself as `owner` (it becomes `chat:owner`). A task's activity is shown only from Spaces the caller holds.
- Hardening: the post-login `next` must be a same-origin path; 10 failed sign-ins per IP lock sign-in for 15
  minutes; the session HMAC includes a hash of `OWNER_PASSWORD` (changing it signs everyone out); `/logout` is
  POST-only and same-origin; pages send `X-Frame-Options: DENY` / `frame-ancestors 'none'`.
- Dev defaults when env vars are unset and `NODE_ENV !== 'production'`: `OWNER_PASSWORD=dev`,
  `AGENT_TOKEN=dev-token`, `SESSION_SECRET=dev-secret`. In production, missing vars (or `OWNER_PASSWORD` under
  12 characters, `AGENT_TOKEN`/`SESSION_SECRET` under 32) make the app refuse to start those routes with a clear
  error, and a missing `DATABASE_URL` is an error (set `PGLITE_DIR` to use local PGlite on purpose).

## HTTP API (`src/app/api/v1/**`) — JSON, documented in `docs/API.md`

`POST /spaces` (create; returns key) · `GET /spaces` (the key's Spaces) · `GET /tasks` (filters as query
params) · `POST /tasks` · `GET|PATCH|DELETE /tasks/{ref}` · `POST /tasks/{ref}/archive|restore|promote|demote|comments`
· `POST /tasks/move` · `GET /search?q=` · `GET|POST /milestones`, `/documents`, `/decisions` and `/{ref}` variants
· `GET /statistics` · `GET /activity` · `GET /board.md` (markdown export) · `/canvases` and everything under
`/canvases/{ref}` (outline, elements, ops, frames, compare, assets, versions, shares). Errors:
`{error:{code,message}}` with 401/404/400/409, plus 403, 429 and 503 for Canvas.

Public share routes sit under `/api/share/{token}`, outside `/api/v1`: no agent token, no owner cookie, one
canvas per token (`docs/canvas/SPEC.md` 6.7).

## MCP endpoint (`src/app/api/[transport]/route.ts` via `mcp-handler`, Streamable HTTP at `/api/mcp`)

Tools (snake_case, every tool except `space_create` and `instructions` takes `space_key`; optional `actor`):
`instructions` (returns the tracking rules text from `src/server/instructions.ts`), `space_create`,
`space_info`, `task_create`, `task_list`, `task_view`, `task_edit`, `task_move`, `task_archive`,
`task_restore`, `task_delete`, `draft_create`, `draft_promote`, `task_demote`, `task_comment`, `task_deploy`,
`task_rollback`, `deployments`, `search`, `board` (columns with cards, text), `milestone_create|list|edit`,
`doc_create|list|view|edit`, `decision_create|list|view|edit`, `activity`, `statistics`, and for Canvas
`canvas_list`, `canvas_create`, `canvas_view`, `canvas_edit`, `canvas_frame_set`, `canvas_compare`,
`canvas_asset`, `canvas_share`, `canvas_version`: 42 tools. Tool results are concise text plus structured
JSON; the canvas write tools keep the outline in the text only. Image files never go through tool arguments.
Claude Code connects with:
`claude mcp add --transport http taskhub https://<host>/api/mcp --header "Authorization: Bearer <AGENT_TOKEN>"`.

## Web app pages (App Router, `src/app/(app)/*`; read Next 16 docs for cacheComponents / dynamic rendering)

Shell: left sidebar (app name, Space switcher "All Spaces" + each Space with its colour dot, nav: Board, All
tasks, Drafts, Archive, Milestones, Documents, Decisions, Canvases, Statistics, Activity, Spaces, Settings, Connect),
counts beside nav items, ⌘K search palette, light/dark toggle (system default, remembered), sign out. The
Space chosen in the switcher is the Space focus (next section): every page shows that Space only.

### Space focus (`src/lib/focus.ts`, `src/server/focus.ts`)

The signed-in web app shows one Space at a time when one is chosen, and can hide every other Space while the
screen is shared. Only the web app: the agent API, MCP and share pages are scoped by Space keys as before.

- **Which Space.** A valid `?space=` (a Space that exists and is not archived), else the cookie `taskhub_space`
  (SameSite=Lax, one year, written by the browser), else All Spaces. Choosing a Space in the switcher sets the
  cookie and choosing All Spaces clears it. A `?space=` that differs from the cookie updates the cookie, so
  links keep working. A cookie for a Space that is gone or archived means All Spaces and is cleared. The
  sidebar keeps `?space=` in the address, so each tab keeps its own Space. It puts the param there with
  `router.replace`, never `history.replaceState`: the page is rendered for its search params, and an address
  changed behind the router's back left the old rows on screen after the next switch.
- **One cookie, many tabs.** The cookie is one value for the browser, so it follows the tab in front: a tab
  that is looked at again writes its own Space (or All Spaces) back, and a link or an action without `?space=`
  resolves as that tab shows. The proxy sends the cookie back on every page load (not on prefetches or Server
  Actions), good for a year, because Safari keeps a cookie written by a script for seven days only.
- **One helper.** Every `(app)` page calls `requireFocus(searchParams)` and every Server Action runs through
  `runAction` / `runQuery`, which call `actionFocus()` (the Space of the page the action came from, read from
  its Referer). Both return an `Access` narrowed to the focused Space: `{ actor: "owner", spaces: [id],
  owner: true }`. The service layer then cannot return or write another Space's rows, whether or not the caller
  passes a filter. `owner: true` keeps the owner's own rights (settings, deleting a canvas, share links).
  `src/server/focus.test.ts` fails when a page or an action reads the session by itself.
- **What a focused Space covers.** Board, All tasks, Blocked, Drafts, Archive, Milestones, Documents,
  Decisions, Canvases, Statistics, Activity, the sidebar counts, the palette and its search, the task sheet,
  the New task form, pickers for Spaces, milestones, parents and dependencies, and export. Pickers offer the
  focused Space only, so moving a task to another Space is done under All Spaces. The switcher, the Spaces page
  and Connect still list every Space, because that is where Spaces are chosen and managed.
- **Words that belong to no Space.** Settings are shared. `getSettings` leaves out, for a focused owner, every
  label that only tasks of other Spaces carry, so filters and pickers do not offer a label named after hidden
  work (labels no task uses yet stay). The Settings page reads the whole list (`getAllSettings`). The history
  of a task moved between Spaces says "another Space" for an id outside the focus: `listActivity` and
  `getTask` replace it (`hideOtherSpaceIds`), so no page, Server Action or route can send it.
- **Canvas folders.** A Space holds many canvases, sorted into folders (`docs/canvas/SPEC.md` 5.17). The folder
  names of a Space the focus hides are hidden with it: on the Canvases list, in the sidebar's folder links, in
  the pickers and in the switcher on a canvas page, which lists the canvases of that canvas's own Space only.
  The sidebar's folder links come from the Canvases pages (`sidebar-folders.tsx`), not from the layout, so
  only the focused Space's folder names are sent.
- **Another Space's item by URL** (task, document, decision, canvas, also in the task sheet): a neutral page,
  "This item is in another Space", with no title and no Space name, and one button: "Switch to its Space".
- **Hide other Spaces (the lock).** A second cookie, `taskhub_space_lock`, httpOnly, holding the locked Space's
  id; set by a Server Action from the switcher footer or the palette, and only when a Space is focused. While
  it is on: a `?space=` for another Space is ignored; the switcher shows a lock icon and lists the Space and one
  "Show all Spaces" action; the Spaces page and the Connect picker show that Space only and no Space can be
  created; the neutral page's button is "Show all Spaces"; the owner cookie on `/api/v1` reaches that Space
  only. Nothing about another Space (name, colour, key, count, ref, id) is in the HTML or the RSC payload:
  the server leaves it out. Turning it on loads the document again, so what the browser already held goes too,
  and every other open tab loads again as well: each tab writes what its server render said to `localStorage`
  and reloads when another tab's answer differs, at once or when it is next looked at. While it is on, the
  Settings page shows a notice in place of the shared lists and settings cannot be changed, and the Canvases
  page leaves out the image storage figure, which is a total over every Space.
  "Show all Spaces" turns the lock off and keeps the Space focused; choosing All Spaces is then one more click.
  A lock whose Space has been archived or deleted shows no Space at all until "Show all Spaces" is clicked.

- `/board` — Kanban, one column per status; filters in the URL (`space`, `type`, `label`, `priority`,
  `assignee`, `milestone`, `q`); default redirect from `/` is `/board?type=feature`. Card: ref, type chip, Space
  chip (colour), labels (`waiting` styled amber), AC progress `n/m` with a small ring, child progress for
  features, priority marker, assignees, updated date. Drag and drop between columns and within a column
  (@dnd-kit, optimistic, persisted via `moveTask`). Group-by-milestone toggle (swimlanes). Column menu: add
  task, clean up Done older than N days. "Export markdown" button. Auto-refresh: poll every 5 s while visible
  (cheap version endpoint), no flicker. Clicking a card opens the task in a right-hand sheet (`?task=T-12`).
- Task detail (sheet and `/tasks/[ref]` full page, one component): editable title; status, type, priority,
  Space (top-level only), parent, milestone, due date, assignees, labels; description, plan, notes, final
  summary as markdown with edit/preview; acceptance criteria and Definition of Done checklists (add, edit
  inline, check, reorder by drag, delete); subtasks list with status chips and "3 of 5 complete" and
  "add sub-feature/fix"; dependencies (depends on / blocks, add by ref search, transitive shown indented);
  references, documentation links, modified files (add/remove); comments; activity timeline with field diffs;
  actions: archive/restore, delete (archived only, confirm), demote to draft / promote, copy ref, copy link.
- `/tasks` — table with sortable columns (ref, title, status, type, priority, Space, labels, assignee,
  milestone, AC, updated), filters incl. status multi-select and exclude-status, text search, pagination 50.
- `/drafts` — list, create, promote, edit (opens task sheet).
- `/archive` — archived tasks (and docs/decisions/milestones tabs), restore, delete forever (confirm).
- `/milestones` — list with progress bars; create/edit/archive; board grouping uses them.
- `/documents`, `/documents/[ref]` — markdown docs per Space, create/edit/preview/archive.
- `/decisions`, `/decisions/[ref]` — ADR-style (status chip, context, decision, consequences), create/edit.
- `/canvases`, `/canvases/[ref]` — the list of canvases and one canvas: a static view to read, an editor to
  change it, versions and share links (`docs/canvas/SPEC.md` section 8).
- `/share/[token]` — one canvas for a visitor who is not signed in. The only page outside the session check.
- `/statistics` — totals, by status/type/priority (bars), completion %, weekly created vs completed (last 8
  weeks), waiting items, oldest open items.
- `/activity` — global timeline, filter by actor (and by Space under All Spaces, which focuses it), infinite "load more".
- `/spaces` — create Space (name, colour, description); each row shows id, key (masked, copy button, reveal),
  regenerate key (confirm), rename, archive/restore, task counts.
- `/settings` — edit statuses (order = board columns), types, priorities, labels, DoD defaults; rename safely.
- `/connect` — how to connect a chat: the `claude mcp add …` command with the host filled in (token masked
  with reveal/copy), REST `curl` examples, a Canvas paragraph for a chat's instructions, and the tracking rules
  text (from `instructions.ts`) with a copy button to paste into a global CLAUDE.md.

## Look and feel

Calm, dense, professional; Inter (next/font), neutral greys with one blue accent; status colours: To Do grey,
In Progress blue, Done green; `waiting` amber. 8 px radius, hairline borders, no heavy shadows. Both themes via
CSS variables on `:root` / `.dark`. Loading states are still blocks that breathe (`animate-pulse`), never a
moving shimmer. Empty states say what to do next. Every interactive element is keyboard reachable with a
visible focus ring. Works at 1440 px and down to 768 px (sidebar collapses).

## Quality bar

- `npx tsc --noEmit`, `npm run lint`, `npm test` (vitest; service + API + MCP tests on in-memory PGlite) and
  `npm run build` all pass.
- Access control is tested: a chat with key A can never read, list, search, count or modify Space B.
- README.md: what it is, local run (`npm i && npm run dev`, sign in with `dev`), deploy to Vercel + Neon
  step by step (env vars `DATABASE_URL`, `OWNER_PASSWORD`, `AGENT_TOKEN`, `SESSION_SECRET`, and the optional
  `SHARE_SECRET` and `SHARE_ORIGIN`), the firewall rule for share links, connect Claude.

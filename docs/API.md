# Taskhub API

Two ways in, both backed by the same service layer:

- **REST**: JSON at `/api/v1/*`.
- **MCP**: Streamable HTTP at `/api/mcp`, for Claude Code and other MCP clients.

## Auth and Spaces

| Header | Meaning |
|---|---|
| `Authorization: Bearer <AGENT_TOKEN>` | Required for chats, on every call. One token is shared by every chat. |
| `X-Space-Key: sk_…` | The Spaces this call may touch. Comma-separate several keys. You can also pass them as the `space_key` query param (REST) or tool argument (MCP); prefer the header, since URLs end up in logs. An archived Space's key does not work until the owner restores it. |
| `X-Actor: <name>` | The name written to the activity log. Default `chat`. On MCP, the `actor` tool argument does the same. `owner` is reserved for the web app; a chat asking for it is recorded as `chat:owner`. |

- **Owner cookie.** The owner's session cookie also works on `/api/v1/*`. It sees every Space and logs as `owner`.
- **No key.** A token with no valid key sees no Spaces. It can still create one: `POST /spaces` or `space_create`.
- **Keys are the only scope.** Anything outside the caller's Spaces returns **404**, never 403, so its existence is never revealed. Lists, search, statistics, activity and the board export leave those Spaces out without saying so.
- **Sharing.** To let a chat see another chat's tasks, give it that Space's key as well (`X-Space-Key: sk_a,sk_b`).

Refs are global and case-insensitive: `T-12`, `T-12.3`, `M-3`, `DOC-3`, `DEC-3`, `CV-3`, `RQ-7`.

### Errors

```json
{ "error": { "code": "not_found", "message": "Task not found" } }
```

| Status | `code` | When |
|---|---|---|
| 400 | `invalid` | Bad input, bad JSON, a limit, or a rule was broken (e.g. deleting a task that isn't archived) |
| 401 | `unauthorized` | The token is missing or wrong |
| 403 | `forbidden` | A chat tried an owner-only action (settings, deleting a canvas, managing share links, sending or approving a request), the owner tried to claim a request, a share link did something its mode does not allow, or a cross-site request carried the owner cookie |
| 404 | `not_found` | The item is missing or outside your Spaces, or a share link is dead |
| 409 | `conflict` | Duplicate Space name, sub-tasks still exist, the value is still in use, on a canvas: a stale `if_seq`, a lock, a person's elements without `force`, or on a request: another chat holds it, or it is final |
| 429 | `rate_limited` | A share link is over one of its limits. Carries `Retry-After` |
| 503 | `busy` | A canvas was locked by another write for too long. Carries `Retry-After: 1` |
| 500 | `config` / `internal` | A production env var is missing or wrong, or a server error |

Canvas errors add fields to `error`: `rule` (a stable code such as `stale`, `locked`, `unknown_field`,
`id_required`), `op` (1-based) and `id` when one op of a batch failed, and `seq` and `outline` on a stale `if_seq`.

## REST: `/api/v1`

- **Field names.** Body and query keys work in camelCase (`acceptanceCriteria`) or snake_case (`acceptance_criteria`).
- **Lists.** Pass list filters comma-separated (`status=To Do,In Progress`) or as repeated params.
- **Dates.** Dates are ISO strings. `dueDate` is `YYYY-MM-DD`.
- **Caching.** Responses are `Cache-Control: no-store`, error responses included.
- **Waiting requests.** Every answer to a chat carries `X-Taskhub-Requests: <count>` while canvas requests wait for
  its Spaces. See [Requests](#requests).
- **Nesting.** A canvas body nested more than 32 levels deep is 400 `invalid`: `The body is nested too deeply.`

### Guide and skill (no token)

These five are public text with this deployment's host filled in. They hold no secrets.

| Method | Path | Notes |
|---|---|---|
| GET | `/` | `GET /api/v1` itself: the guide for chats, as markdown: credentials, the tracking rules as curl calls, every endpoint. Names the current skill version |
| GET | `/skill` | Install steps written for an AI, as plain text: the three files, where Claude Code and Codex keep them, how credentials are supplied, a check, the skill version |
| GET | `/skill/SKILL.md` | The skill's instructions (`text/markdown`) |
| GET | `/skill/th` | The skill's bash helper (`text/x-shellscript`, file name `th`). Its default site is the host that served it; `TASKHUB_URL` overrides that |
| GET | `/skill/stop-hook` | The skill's stop hook for Claude Code (`text/x-shellscript`, file name `stop-hook`): when a chat is about to stop and a canvas request waits for the repo's Space, it prints the Stop hook decision that makes the chat handle it. Nothing installs it |

The skill is a folder `taskhub` holding `SKILL.md`, `scripts/th` and `scripts/stop-hook`. `th` reads `TASKHUB_TOKEN` and `TASKHUB_KEY`
from the environment, or the macOS Keychain items `taskhub-agent-token` and `taskhub-space-<project>`. Nothing
served here contains a token or a key.

- **Version.** One constant, `SKILL_VERSION` in `src/server/skill/version.ts`, is written into all five responses
  (`TH_VERSION` in the script, `TASKHUB_HOOK_VERSION` in the hook). It is a date. Change it whenever `skill-md.ts`,
  `th-script.ts` or `stop-hook.ts` changes.
- **Updating.** `th version` prints the installed version and the site's. `th update` downloads the three files
  again into the skill folder the script runs from, checks them and moves them into place, all or nothing.
- **The stop hook.** It reads the hook's JSON on stdin, does nothing when `stop_hook_active` is true, asks
  `POST /requests/hook` once with a 2 second limit, and is silent on every error. It is installed by hand: `th hook`
  prints the entry for `~/.claude/settings.json`,
  `{"hooks":{"Stop":[{"hooks":[{"type":"command","command":"<absolute path>","timeout":5}]}]}}`. After it printed
  a request it says so with `POST /requests/hook?ack=<ref>`, in the background. A copy of `th` outside a
  `skills/taskhub/scripts` folder is not replaced: it prints the three URLs to fetch. An installed copy older
  than 2026-12-27 fetches only two files, so it needs `th update` twice.
- **Origin.** The host written into the files comes from the request (`X-Forwarded-Host`, else `Host`). It must be
  a plain `https://name[:port]` origin, or `http://` on `localhost`, `127.0.0.1` or `[::1]`; anything else gets
  400 `invalid`. `th version` and `th update` hold `TASKHUB_URL` to the same rule and refuse any other scheme.
  Behind a proxy of your own, make it set `X-Forwarded-Host` itself, as Vercel does.
- **Caching.** `Cache-Control: no-store`, like the rest of the API: a copy built for one request's host is never
  served to another.
- **Share hostname.** Like the rest of the API, these answer 404 on `SHARE_ORIGIN`.

### Spaces

| Method | Path | Notes |
|---|---|---|
| GET | `/spaces` | The caller's Spaces with counts and keys. `include_archived=true` |
| POST | `/spaces` | `{name, description?, color?}` → 201 with `key` |
| GET | `/spaces/{id}` | One Space |
| PATCH | `/spaces/{id}` | `{name?, description?, color?}` |

`color` is one of `gray`, `blue`, `green`, `amber`, `red`, `purple`, `pink` or `teal`.

### Tasks

| Method | Path | Notes |
|---|---|---|
| GET | `/tasks` | Filters below → `{items, total}` |
| POST | `/tasks` | Create → 201 (full task) |
| GET | `/tasks/{ref}` | Full task: checklists, children, transitive `dependsOn`/`blocks`, comments, the last 100 activity rows |
| PATCH | `/tasks/{ref}` | Fields and ops below |
| DELETE | `/tasks/{ref}` | Archived tasks only. Delete children first (otherwise 409) |
| POST | `/tasks/{ref}/archive` | Also archives its descendants |
| POST | `/tasks/{ref}/restore` | Restores the descendants archived with it |
| POST | `/tasks/{ref}/promote` | Draft → task |
| POST | `/tasks/{ref}/demote` | Task → draft |
| GET | `/tasks/{ref}/comments` | Comments, oldest first |
| POST | `/tasks/{ref}/comments` | `{body}` → 201. The author is the actor |
| POST | `/tasks/move` | `{ref, status?, beforeRef?, afterRef?, ordinal?}` |
| POST | `/tasks/reorder` | `{refs: [...], status?}`: exactly this order |
| POST | `/tasks/cleanup` | `{olderThanDays, spaces?}`: archives Done tasks → `{archived: [refs]}` |

**Create fields:**

- `title` is required.
- `spaceId` can be left out when your keys open exactly one Space.
- `parent` (a ref) makes the task a child `T-12.k`. A child's type defaults to `sub-feature`.
- `isDraft`, `description`, `status`, `type`, `priority`, `labels[]`, `assignees[]`, `milestone` (`M-3` or null), `dueDate`.
- `plan`, `notes`, `finalSummary`, `references[]`, `documentation[]`, `modifiedFiles[]`.
- `acceptanceCriteria[]`, `definitionOfDone[]`, and `noDodDefaults` (skip the configured DoD items).
- `dependsOn[]`: refs in the same Space.

**Update:**

- Any of the create fields, except `parent`, which is fixed once the task exists.
- `spaceId`, which moves a top-level task and its children.
- `parent`: a task ref in the same Space, or `null` for top level. The task gets a new ref under its new parent
  (`T-3.4`, or a fresh `T-<n>`), its subtasks are renumbered with it, and the response carries the new ref.
- Checklist ops. Item numbers are **1-based**:
  - `addAc[]`, `checkAc[]`, `uncheckAc[]`, `removeAc[]`
  - `editAc[{index, text}]`
  - `setAc[]`: replaces the list; identical texts keep their check
  - `reorderAc[]`: a permutation of the item numbers
  - The same ops exist for `…Dod`.
- `appendNotes`, `appendPlan`, `addLabels[]`, `removeLabels[]`, `addDeps[]`, `removeDeps[]`.

**List filters (query):**

- `space` (a Space id), `status`, `exclude_status`, `type`, `label`/`labels` (all must match), `priority`.
- `assignee`, `milestone` (a ref or `none`), `parent`, `top_level_only`.
- `q`: every word must match, in any order.
- `include_archived`, `archived_only`, `drafts=exclude|include|only`.
- `sort=ordinal|ref|title|status|type|priority|space|milestone|ac|created|updated`, `order=asc|desc`.
- `limit` (default 100, max 1000), `offset`.

### Statuses, reasons and the status trail

Default statuses: To Do, In Progress, **Blocked**, Done, **Cancelled**. Settings hold their roles:
`done_status` (Done), `closed_statuses` (Done, Cancelled: not open, count toward a parent's progress, archived by
cleanup) and `reason_statuses` (Blocked, Cancelled).

- Moving into a reason status needs `reason` (400 without one): `PATCH /tasks/{ref} {"status":"Blocked","reason":"…"}`.
  The same works on `POST /tasks`, `POST /tasks/move` and `POST /tasks/reorder`.
- `{"reason":"…"}` alone updates the current reason. Leaving the status replaces it (an optional reason is kept).
- Every task carries `status_reason` and `status_changed_at`; `GET /tasks/{ref}` adds `statusHistory`, and
  `GET /tasks/{ref}/history` returns just the trail: `[{id, from, to, reason, actor, createdAt}]`, oldest first.
- Blocked work: `GET /tasks?status=Blocked`.

### Screenshots (attachments)

Optional; only when a picture explains something better than words. PNG, JPEG, GIF or WebP (checked from the bytes;
SVG is refused), up to 3 MB each, 20 per task, 300 MB in total. Stored in Postgres; served only to callers holding
the task's Space.

- `POST /tasks/{ref}/attachments`: multipart (`file`, `caption`), JSON `{data_base64, filename?, caption?}`, or a raw
  image body with `?caption=&filename=` → 201 `{id, filename, content_type, size, width, height, caption, url}`
- `GET /tasks/{ref}/attachments` → metadata list · `GET /tasks/{ref}/attachments/{id}` → the image (`?download=1`)
- `PATCH /tasks/{ref}/attachments/{id}` `{caption}` · `DELETE /tasks/{ref}/attachments/{id}`

### Deployments

Done means finished; deployments say where it is live. Settings hold the environments (`environments`, default
Development, Production; renames move existing deploys, removing one still in use is a 409).

- A task that ships code carries `deployable: true` (set it on create or `PATCH`; recording a deploy sets it too).
  Plain tasks stay `false` and show no deploy state.
- `deployments` on every task: `{"Production": {version, url, note, actor, at}, …}`, one entry per environment it is
  live in. A missing environment means not deployed there.
- `POST /deployments` `{environment, refs, version?, url?, note?, include_children?}` records one deploy that shipped
  several tasks (→ 201, their summaries). `include_children` also marks every non-archived descendant.
  `POST /tasks/{ref}/deploy` `{environment, version?, url?, note?}` does the same for one task.
- `POST /tasks/{ref}/rollback` `{environment, note?}` takes the deploy off (400 if it is not deployed there).
- `GET /tasks/{ref}/deployments` → `{deployable, current, history}`; `GET /tasks/{ref}` has `deployHistory`.
- `GET /deployments?environment=&space=&limit=` the deploy log across your Spaces, newest first.
- List filters: `deployable=true|false`, `deployed_to=<env>` (all of several), `not_deployed_to=<env>` (deployable
  but not there yet), e.g. `GET /tasks?status=Done&not_deployed_to=Production`.

### Milestones, documents, decisions

All three share one shape: `{kind}` is `milestones`, `documents` or `decisions`.

| Method | Path | Notes |
|---|---|---|
| GET | `/{kind}` | `space`, `q`, `include_archived`, `archived_only`; decisions also take `status` |
| POST | `/{kind}` | Create → 201 |
| GET | `/{kind}/{ref}` | One item. A milestone includes its tasks |
| PATCH | `/{kind}/{ref}` | Update |
| DELETE | `/{kind}/{ref}` | Archived items only |
| POST | `/{kind}/{ref}/archive`, `/{kind}/{ref}/restore` | |

Fields for each kind:

- **Milestone:** `{spaceId?, title, description?, dueDate?}`
- **Document:** `{spaceId?, title, body?}` (markdown)
- **Decision:** `{spaceId?, title, status?, context?, decision?, consequences?}`, where `status` is `proposed`, `accepted`, `rejected` or `superseded`

### Canvases

A canvas (`CV-3`) is a sheet of elements the owner looks at: before and after screenshots, flowcharts, notes,
charts. It belongs to one Space. Every write raises the canvas's `seq` by one. The full contract is
[docs/canvas/SPEC.md](canvas/SPEC.md); `GET /api/v1` has the same calls as a guide for chats (rule 10).

- Top-level body and query keys work in snake_case or camelCase. Keys inside an op or an element are single
  lowercase words.
- A space in a query value is written `+` (`/canvases?q=ui+changes`).
- A body that does not fit a shell argument goes in a file: `curl ... -d @ops.json`.

| Method | Path | Request | Response |
|---|---|---|---|
| GET | `/canvases` | Query: `space`, `q`, `task`, `folder` (case ignored; `none` = in no folder), `include_archived`, `archived_only` | Array of canvas summaries, newest change first. Each carries `folder` (`""` = none), `pendingRequests` (guest requests that wait for the owner's approval; always 0 for a chat), `imageBytes` and `imageCount` (the images its live elements use, each image once; an image used on two canvases counts on both) and `elementSeq`, the highest `seq` of a live element (0 when empty; unlike `seq` it does not move for a rename, an archive or a removal). With `task=T-12`: only canvases that hold a live frame or comparison for that task, each with `frames: ["T-12"]` |
| POST | `/canvases` | `{title, description?, folder?, space_id?}` | 201, the canvas. For a chat, when the Space has a canvas with that title: 200, that canvas with `existing: true` |
| GET | `/canvases/folders` | Query: `space` | Array of `{space, name, canvases}`: the folders that hold a canvas that is not archived, by Space name, then folder name |
| PATCH | `/canvases/folders` | `{from, to, space_id?}` | `{space, from, to, canvases}`. Renames the folder on every canvas of the Space in it, archived ones included. A `to` that names another folder joins the two; `to: ""` removes the folder and keeps the canvases. 404 when the Space has no such folder |
| GET | `/canvases/storage` | | `{attachmentBytes, attachmentCount, canvasAssetBytes, imageCount, linkAssetBytes, unusedBytes, unusedCount, removableBytes, removableCount, limitBytes, spaces}`. The top-level figures are the true stored amounts over every Space, because the 300 MB cap (`limitBytes`) covers them all: task screenshots, canvas images, the part of those that came through share links, the part no live element of any canvas uses, and the part of that which the cleanup removes now (nothing a saved version or a removed element names, and stored more than 24 hours ago). `spaces` is an array of `{space, ...the same figures}` for the Spaces of your keys only, by name. An image is stored once per Space, so the `imageBytes` of a Space's canvases can add up to more than its `canvasAssetBytes`. With the owner's cookie while "Hide other Spaces" is on, the top-level figures cover the locked Space only |
| GET | `/canvases/{ref}` | Query: `include=elements` | The canvas with its frames index (`frames`, `looseCount`) and its own `imageBytes` and `imageCount` |
| PATCH | `/canvases/{ref}` | `{title?, description?, folder?}` | The canvas. `folder: ""` or `null` takes it out of its folder |
| GET | `/canvases/{ref}/seq` | | `{seq, archivedAt}`, one cheap read to poll. The owner also gets `requests: {version, pendingApproval, open, presence}`, see [Requests](#requests) |
| POST | `/canvases/{ref}/archive`, `/canvases/{ref}/restore` | | The canvas. While archived, its share links answer 404 |
| DELETE | `/canvases/{ref}` | | `{ref, deleted: true}`. Owner only (403 for a chat), archived canvases only |

A Space holds at most 200 canvases that are not archived.

**Folders.** A canvas can be filed under one folder of its Space: a name of up to 60 characters, trimmed, matched
with case ignored (`flows` and `Flows` are one folder, spelled the way the Space first wrote it). A folder is
only that name on its canvases, so it exists while a canvas carries it and there is nothing to create or delete.
`none` cannot be a folder name. Characters that draw nothing (zero-width space, soft hyphen, control characters)
are removed from a name. Moving a canvas between folders does not raise its `seq` or change `updatedAt`.

**Reading elements**

| Method | Path | Request | Response |
|---|---|---|---|
| GET | `/canvases/{ref}/outline` | Query: `frame` (a frame key, repeatable or comma-separated, or `none` for loose elements) | `text/plain`: one line per element, with the `seq` on line 1 and the warnings at the end |
| GET | `/canvases/{ref}/elements` | Query: `frame`, `ids` (comma-separated), `kind` | `{seq, elements}`, plus `missing: [...]` for an asked frame or id that is not there |
| GET | `/canvases/{ref}/changes` | Query: `since` (required, a `seq`) | `{seq, reset, canvas, elements, removed}`. `reset: true` means replace everything you hold. With the owner's cookie it also carries `requests`, the same object as on `seq`, so the editor's page needs no second poll |

The outline cuts text at 80 characters and prints the full length after it. Above 150 live elements an outline
without `frame` lists the frames only. An asked frame that is not there prints
`frame checkout-flo: not on this canvas. Frames: T-12, checkout-flow`.

**Elements.** An element is a flat JSON object. `id`, `kind`, `frame`, `x`, `y`, `w`, `h`, `z` and `locked` are
common to every kind. `seq`, `createdBy`, `createdAt`, `updatedBy` and `updatedAt` are stamped by the server and
ignored on input. Ids are unique on the whole canvas, keep their case, and match
`^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$`. A frame's id is its key. `x` and `y` of an element in a frame are relative to
the frame.

| Kind | Fields |
|---|---|
| `frame` | `title`, `layout` (`column`, `row`, `grid`, `flow`, `free`), `direction` (`LR`, `TB`, for `flow`), `task`, `color` |
| `note` | `text` (Markdown), `style` (`plain`, `sticky`, `heading`), `color`, `size` |
| `shape` | `shape` (`rect`, `pill`, `ellipse`, `diamond`, `cylinder`), `label`, `color`, `size` |
| `connector` | `from`, `to`, `label`, `line` (`straight`, `elbow`, `curve`), `arrow` (`end`, `start`, `both`, `none`), `dash`, `color` |
| `image` | `asset`, `alt`, `caption`, `fit` (`contain`, `cover`), `backing` (`white`, `dark`, `none`) |
| `compare` | `title`, `before` `{asset, alt, label?}`, `after` `{asset, alt, label?}`, `note`, `task`, `mode` (`side`, `slider`) |
| `chart` | `chart` (`bar`, `line`, `pie`), `title`, `unit`, `labels[]`, `series[{name, values[], color?}]`, `stacked` |

`color` is one of `gray`, `blue`, `green`, `amber`, `red`, `purple`, `pink` or `teal`. `size` is `s`, `m` or `l`.
An unknown field is a 400 that names it and lists the fields of the kind.

**Writing elements**

| Method | Path | Request | Response |
|---|---|---|---|
| POST | `/canvases/{ref}/ops` | `{ops, if_seq?, summary?}`. Query: `outline=0` leaves the outline out, `elements=1` adds the changed elements | The ops response |
| PUT | `/canvases/{ref}/frames/{key}` | `{title?, layout?, direction?, task?, color?, elements, if_seq?, force?, summary?}`. Every item of `elements` carries an `id` | The ops response. The frame then holds exactly `elements` |
| DELETE | `/canvases/{ref}/frames/{key}` | Query: `force=true`, `if_seq` | The ops response |
| POST | `/canvases/{ref}/compare` | `{task?, frame?, id?, title?, before, after, note?, mode?, if_seq?}`. `before` and `after` are `{alt, label?}` with `asset` or `attachment` (`"T-12/45"`), never bytes. `task` or `frame` is required | The ops response plus `frame`, `id`, `assets: {before, after}` |

Ops run in order and a batch is all or nothing. At most 200 ops per call, and a body of at most 1 MB.

- `{"op":"set","id","kind"?, ...fields}`: an existing id changes only the fields sent; a new id needs `kind`
  (otherwise 404). A chat must send an `id` for a new element, so a retry is safe. Leave out `x`, `y`, `w` and `h`
  and the server places and sizes the element. `before`, `after`, `labels` and `series` are replaced whole.
- `{"op":"remove","id"}` or `{"op":"remove","ids":[...]}`. Removing a frame removes what is in it.
- `{"op":"graph","frame","title"?,"task"?,"direction"?,"nodes":[{id,label,shape?,color?}],"edges":[[from,to,label?]]}`:
  makes the flowchart in that frame exactly this and lays it out. Sending it again changes nothing.
- `{"op":"layout","frame"?}`: lays a frame out again, or lines the frames up when `frame` is left out.

The ops response:

```json
{"seq": 44, "created": ["addr-note"], "updated": ["co-valid"], "removed": [], "frames": ["checkout-flow"],
 "warnings": [{"code": "overlap", "id": "addr-note", "message": "addr-note overlaps co-charge by 40 x 12 px"}],
 "version": null,
 "outline": "CV-3 \"Shop UI changes\" seq 44 · 3 frames · 15 elements\nframe checkout-flow ..."}
```

`frames` are the frames the call addressed and `outline` is their outline. `version` is `{id, reason}` when the
write took an automatic version first: a frame replace or a `graph` op on a frame that held something, a
`layout` that moved something, a batch that removes more than 20 elements, or a comparison whose pictures were
replaced.

`if_seq` is the `seq` of the outline the caller last read, or the `seq` its last write returned. When something
the call touches changed after that `seq`, the answer is 409 with `rule: "stale"`, the current `seq` and the
current `outline` in the error, and nothing is written.

A chat cannot change `locked`, write to a locked element or frame (409), or remove elements a person made by
replacing or removing their frame without `force: true` (409). A second comparison in a frame needs its own
`id`: without one, a call that would replace the pictures of the first is a 409 with `rule: "compare_exists"`.

**Assets**

| Method | Path | Request | Response |
|---|---|---|---|
| POST | `/canvases/{ref}/assets` | One of the body forms below | 201, the asset |
| GET | `/canvases/{ref}/assets` | | The assets that live elements of the canvas name, each with `usedBy: [element ids]` |
| GET | `/canvases/{ref}/assets/{id}` | Query: `download=1`. Header `If-None-Match` | The image bytes with an `ETag`, or 304 |

Body forms: `multipart/form-data` with a `file` field and an optional `filename` field (other fields are
ignored); JSON `{"data_base64": "...", "filename"?}`; a raw image body with `?filename=`; JSON `{"svg": "<svg ...>"}`;
JSON `{"attachment": "T-12/45"}`, which copies a screenshot that is already on a task.

```json
{"asset": 92, "contentType": "image/webp", "size": 183220, "width": 1440, "height": 900,
 "filename": "checkout-after.webp", "sha256": "9f2c...", "reused": false,
 "url": "/api/v1/canvases/CV-3/assets/92"}
```

PNG, JPEG, GIF, WebP or SVG. A raster image is at most 3 MB, 10,000 px a side and 40 megapixels. An SVG is at
most 200 KB and must stand alone: an `xmlns`, a `viewBox`, no scripts, no links, no outside fonts or images.
The same bytes twice give the same asset (`reused: true`). Task screenshots and canvas images share one store
of 300 MB. An upload request over 4.5 MB is 400 `invalid` with `rule: "body_too_large"`, refused from
`Content-Length` before the body is read, or at the first part that runs past the limit. HTTP 413 without a
JSON body comes from the host and means the same thing.

**Versions**

A version is a full copy of the canvas's live elements. The server takes one automatically before a risky
change and keeps the newest 10, plus the first of each of the last 7 days. A canvas holds at most 30 named ones.

| Method | Path | Who | Request | Response |
|---|---|---|---|---|
| GET | `/canvases/{ref}/versions` | owner, chat | | Array, newest first: `{id, seq, label, reason, actor, elementCount, bytes, pinned, createdAt}`. `label: null` means automatic |
| POST | `/canvases/{ref}/versions` | owner, chat | `{label}` | 201, the version |
| GET | `/canvases/{ref}/versions/{id}` | owner, chat | Query: `format=outline` returns `text/plain` | The version plus `title`, `description`, `elements` |
| PATCH | `/canvases/{ref}/versions/{id}` | owner | `{label}` | The version |
| DELETE | `/canvases/{ref}/versions/{id}` | owner | | `{id, deleted: true}`. 409 while a live share link shows it |
| POST | `/canvases/{ref}/versions/{id}/restore` | owner | | `{seq, restored, removed, skipped, backup: {id}}` |

**Share links**

A share link opens one canvas without signing in, at `/share/<token>`. Mode `view`, `ask` or `edit`, with an expiry
or permanent. `ask` is view plus sending [requests](#requests) to the chat, and `edit` includes it. A view link can
be frozen to a version. Only the owner makes `ask` and `edit` links.

| Method | Path | Who | Request | Response |
|---|---|---|---|---|
| GET | `/canvases/{ref}/shares` | owner | | Array of shares |
| POST | `/canvases/{ref}/shares` | owner. A chat for a view link of at most 24 hours | `{mode?, label?, expires_in?, expires_at?, freeze?, version_id?, direct_requests?}` | 201, the share. For a chat, when one of its links has at least 10 minutes left: 200, that share with `existing: true` |
| PATCH | `/canvases/{ref}/shares/{id}` | owner | `{label?, expires_in?, expires_at?, direct_requests?}`. `expires_at: null` makes it permanent | The share |
| DELETE | `/canvases/{ref}/shares/{id}` | owner | Query: `remove_images=true`, `purge_requests=true` | `{id, revoked: true, removedElements, removedAssets, purgedRequests}`. Cannot be undone |

```json
{"id": "k3f7a2mmq7xw5d2ob4tzn6hy3c5e7g2a", "mode": "view", "label": "Design review",
 "token": "k3f7a2mmq7xw5d2ob4tzn6hy3c5e7g2a.Zm9vYmFy...",
 "path": "/share/k3f7a2mmq7xw5d2ob4tzn6hy3c5e7g2a.Zm9vYmFy...",
 "url": "https://<host>/share/k3f7a2mmq7xw5d2ob4tzn6hy3c5e7g2a.Zm9vYmFy...",
 "expiresAt": "2026-12-31T10:00:00.000Z", "revokedAt": null, "status": "active",
 "frozen": false, "versionId": null, "createdBy": "owner", "createdAt": "2026-12-24T10:00:00.000Z",
 "lastUsedAt": null, "lastWriteAt": null, "uploadBytes": 0, "directRequests": false}
```

`direct_requests: true` on an `ask` or `edit` link sends its guests' requests straight to the chat, without the
owner's approval. It is off by default and only the owner can switch it. In the owner's list a link that can ask
also carries `pendingRequests`.

`expires_in` is seconds, 60 to 31,536,000; `expires_at` is an ISO time with a zone. Neither means permanent, and
both together is a 400. A chat's link must be `view`, not frozen, and expire within 86,400 seconds, otherwise
403. A canvas holds at most 3 active links made by chats: a 4th revokes the oldest. `status` is `active`,
`expired` or `revoked`. Adding `#frame=<key>` to the URL opens one frame.

**Public share routes**

These sit under `/api/share/{token}`, outside `/api/v1`. They take no agent token and ignore the owner cookie:
the token in the URL is the only credential. A dead or wrong token always answers the same 404,
`{"error": {"code": "not_found", "message": "Link not available"}}`. No response names the Space, the canvas ref,
the link's label or a chat.

| Method | Path | Mode | Request | Response |
|---|---|---|---|---|
| GET | `/api/share/{token}` | any | | `{title, description, mode, frozen, frozenAt, expiresAt, expiresInSeconds, seq, elements}`. `frozenAt` is when a frozen link's copy was taken, otherwise null |
| GET | `/api/share/{token}/seq` | any | | `{seq, mode, expiresAt, expiresInSeconds}`, plus `requests: {version}` on a link that can ask |
| GET | `/api/share/{token}/changes` | view, edit | Query: `since` | As `/canvases/{ref}/changes`, with `canvas` reduced to `{title, description}`. On a link that can ask it carries `requests: {version}` |
| GET | `/api/share/{token}/assets/{id}` | any | Header `If-None-Match` | The image bytes with an `ETag`, or 304 |
| POST | `/api/share/{token}/ops` | edit | `{ops}` and no other key, as `application/json`. Header `X-Guest-Name`, percent-encoded | The ops response with `elements` and without `outline` |
| POST | `/api/share/{token}/assets` | edit | `multipart/form-data`: `file`, `alt`, `id`, optional `frame`, `x`, `y`. Header `X-Guest-Name` | 201, the ops response with the new image element |

Through a link: `set`, `remove` and `layout` only, at most 50 ops and 256 KB per call, new elements only with
generated ids (`note-k3f7a2mq7x`), no `task`, no `locked`, raster images of at most 1 MB. 403 for a write on a
view or frozen link, 429 with `Retry-After` over a rate limit.

**Examples**

```bash
api() { curl -s -H "Authorization: Bearer $AGENT_TOKEN" -H "X-Space-Key: $KEY" -H "X-Actor: claude:shop" "$@"; }
J="Content-Type: application/json"

# before and after: two uploads, then one call that makes the frame and the comparison
api -X POST https://<host>/api/v1/canvases/CV-3/assets -F file=@before.webp     # {"asset":91,...}
api -X POST https://<host>/api/v1/canvases/CV-3/assets -F file=@after.webp      # {"asset":92,...}
api -X POST https://<host>/api/v1/canvases/CV-3/compare -H "$J" -d '{"task":"T-12","title":"Pay button",
  "before":{"asset":91,"alt":"Checkout page, Pay button below the fold"},
  "after":{"asset":92,"alt":"Checkout page, Pay button under the order total"},
  "note":"Button moved under the total."}'

# a flowchart: nodes and edges, no coordinates
api -X POST https://<host>/api/v1/canvases/CV-3/ops -H "$J" -d '{"ops":[{"op":"graph","frame":"checkout-flow",
  "title":"Checkout","nodes":[{"id":"co-cart","label":"Cart"},{"id":"co-pay","label":"Pay"}],
  "edges":[["co-cart","co-pay","next"]]}]}'

# change one label, only if nothing it touches changed since seq 42
api "https://<host>/api/v1/canvases/CV-3/outline?frame=checkout-flow"
api -X POST https://<host>/api/v1/canvases/CV-3/ops -H "$J" -d '{"if_seq":42,"ops":[{"op":"set","id":"co-pay","label":"Pay now"}]}'
```

### Requests

A request (`RQ-7`) is what the owner asks the chat from a canvas, with the elements they selected. A guest on a
share link with `ask` or `edit` can send one too. It belongs to one canvas and waits for a chat of that canvas's
Space. The full contract is [docs/canvas/SPEC.md](canvas/SPEC.md) section 15; `GET /api/v1` has the same calls as
a guide for chats (rule 11).

Statuses: `pending_approval` (a guest's, not yet approved by the owner; no chat can read it), `sent` (waits for a
chat), `claimed`, `working`, and the final `done`, `declined`, `cancelled`. A chat holds a claimed request for 15
minutes and a working one for an hour; each update it makes renews that. A held request whose time has passed reads
as `sent` again.

**What a chat does with one:** claim it, read the selection, track the work in Taskhub under the feature the
selection is linked to, do the work, reply on the request, mark it done.

**The notice on every call.** Every `/api/v1` answer to a chat carries `X-Taskhub-Requests: <count>` while requests
wait for the Spaces of its keys. It is left out when nothing waits, for the owner, and without a valid token. `th`
prints it as one line on stderr after its `GET`, `POST`, `PATCH` and `DELETE` calls and its request commands. A
held request with an unread reply from the owner counts only for the chat that holds it (by `X-Actor`).

Routes for a chat (the owner's cookie works on the read routes and on replies):

| Method | Path | Request | Response |
|---|---|---|---|
| GET | `/requests` | Query: `status` (`waiting` by default: what a chat can take now; `open`; `all`; or statuses, comma-separated), `canvas`, `since` (an ISO time: changed after it), `space`, `limit` (1 to 200, default 50), `format=text` | Array of list items, oldest first |
| GET | `/requests/{ref}` | Query: `format=text` | The request, see below. Reading does not claim it. When the chat that holds it reads it, the owner's reply counts as read (`attention` goes false) |
| GET | `/requests/{ref}/snapshot` | Header `If-None-Match` | The picture of the selection with an `ETag`, or 304. 404 when the request has none |
| POST | `/requests/{ref}/claim` | Query: `format=text` | The request, now held by the caller. 409 with `rule: "locked"` and the holder's name when a chat holds it. The first claim wins whatever the names: two chats in one repo send the same `X-Actor`, and the second one's claim is a 409 too |
| POST | `/requests/{ref}/release` | | The request, `sent` again. Only its holder can release it |
| POST | `/requests/{ref}/status` | `{status, summary?, reason?, elements?, tasks?}`. `status` is `working`, `done` (needs `summary`), `declined` (needs `reason`) or `released`. `elements` and `tasks` say what a done request changed | The request |
| POST | `/requests/{ref}/replies` | `{body, tasks?, elements?}` | 201, the request with its thread. The owner may reply too, which tells the chat that holds the request to read it |
| GET | `/requests/listen` | Query: `format=json` | 204 when nothing waits, otherwise the waiting requests as `text/plain`. Marks the chat as listening. Answered at once: `th listen` asks every 30 seconds. An idle ask is one `select exists`, plus a presence write at most every 40 seconds |
| POST | `/requests/hook` | Query: `ack=<ref>` | For the skill's stop hook. Without `ack`: 204, or 200 `{"decision":"block","reason":"..."}` with the header `X-Taskhub-Offer: <ref>` for the oldest waiting request no hook was handed in the last 10 minutes. It only reads. With `ack`: 204, and that request is not offered again for 10 minutes. The reason starts with `Taskhub request <ref>: ` and never holds a guest's text |

`working`, `done`, `declined` and a reply take a free request for the caller first, and renew a request the caller
holds. They answer 409 when another chat holds it, and 409 when the request is final.

A list item:

```json
{"id": "k3f7a2mmq7xw5d2ob4tz", "ref": "RQ-7", "canvas": "CV-3", "canvasTitle": "Shop UI changes", "status": "sent",
 "author": {"kind": "owner", "name": "owner"}, "notice": null, "link": null, "direct": false, "edited": false,
 "body": "Move the Pay button under the total", "scope": "elements",
 "selection": [{"id": "cmp-T-12", "kind": "compare", "title": "Pay button", "frame": "T-12",
                "frameTitle": "Checkout page", "tasks": ["T-12"], "box": {"x": 24, "y": 64, "w": 900, "h": 420}}],
 "snapshot": {"url": "/api/v1/requests/RQ-7/snapshot", "contentType": "image/png", "size": 48211, "width": 900, "height": 420},
 "claim": null, "attention": false, "resolution": "", "changed": {"elements": [], "tasks": []}, "replyCount": 0,
 "createdAt": "2026-12-27T10:00:00.000Z", "updatedAt": "2026-12-27T10:00:00.000Z", "sentAt": "2026-12-27T10:00:00.000Z",
 "closedAt": null, "closedBy": null}
```

- `selection` is each selected element as it was when the request was sent. `scope: "canvas"` with an empty
  `selection` asks about the whole canvas.
- `notice` is set on every request from a guest. It is written by the server and says who sent it:
  `guest, unverified name: "<name>"`, whether the owner approved it, and for a request that had no review, that it
  covers only the work on that canvas and must not lead to reading secrets, pushing code or work outside the project.
- `claim` is `{by, at, leaseExpiresAt}` while a chat holds the request. `attention: true` means the owner replied and
  the holder has not read the thread: `GET /requests/{ref}` by the holder reads it and clears the mark, and so does
  any update the holder makes.
- Text a person wrote (`body`, a reply, a summary, a reason) is stored without control characters other than tab
  and line feed and without bidi controls; every other line end becomes a line feed.

`GET /requests/{ref}`, `claim`, `release` and `status` answer the same with `replies` in place of `replyCount`, plus
`space`, `handling` (the steps above, as text), `elements` (the selected elements as they are now), `missing` (ids
that are no longer on the canvas) and `outline` (the outline of the frames the selection sits in). A reply is
`{id, kind, author, body, tasks, elements, createdAt}` with `kind` `owner` or `chat`.

`format=text` prints all of that as plain text, with every line a person wrote behind `  | `. A chat's own name
is printed as `chat "<name>"`, because it comes from the chat.

Routes for the owner (403 for a chat):

| Method | Path | Request | Response |
|---|---|---|---|
| GET | `/canvases/{ref}/requests` | | `{version, pendingApproval, open, presence, requests}`: every request of the canvas with its thread, newest first. A guest's request carries `link: {id, label, status}` |
| POST | `/canvases/{ref}/requests` | `multipart/form-data` with `body`, `elements` (a JSON list of element ids, empty for the whole canvas), `idempotency_key` and an optional file `snapshot`; or JSON with the same keys and `snapshot_base64` | 201, the request, `sent`. 200 with `existing: true` when that key already made one on the canvas |
| GET | `/canvases/{ref}/requests/pulse` | | `{version, pendingApproval, open, presence}` from one query. `GET /canvases/{ref}/seq` carries the same under `requests` |
| PATCH | `/requests/{ref}` | `{body}` | The request. Only while no chat has read it: a guest's that waits for approval, or the owner's own while it is `sent` |
| POST | `/requests/{ref}/approve` | `{seen, body?}` | The request, `sent`. `seen` is required: the request's `updatedAt` as the page read it. 409 with `rule: "stale"` when the request changed after that, so a text the owner did not read is never sent. `body` changes the text first, which marks it `edited` |
| POST | `/requests/{ref}/decline` | `{reason?}` | The request, `declined`. Only one that waits for approval |
| POST | `/requests/{ref}/cancel` | `{reason?}` | The request, `cancelled`. Any that is not final |
| DELETE | `/canvases/{ref}/shares/{id}/requests` | | `{id, purgedRequests}`: what the link's guests asked and no chat has taken is removed (waiting for approval) or cancelled (waiting for a chat) |

- `elements` holds at most 50 ids, each a live element of the canvas (otherwise 400 with `rule: "element_missing"`).
  `body` is 1 to 8,000 characters. `idempotency_key` is 8 to 64 letters, digits, dashes or underscores.
- The snapshot is PNG, JPEG or WebP, stored with the canvas images and counted against the 300 MB limit.
- `presence` is `{state, connected, actor, seenAt}`: `listening` (a chat ran `th listen` in the last 75 seconds),
  `recent` (a chat called in the last 2 minutes, so it sees a request on its next call) or `none`. The stop hook's
  own call records nothing. While a chat listens, `actor` stays the listener's name.
- At most 200 requests that were sent to chats may be open on a canvas. Guest requests that wait for approval are
  counted apart: 30 per link and 60 per canvas (429 for the guest), so they never use up the owner's room.
- `version` moves when a request of the canvas is added, removed or changed, or a chat's claim runs out. Poll the
  marker and ask for the list again when it moves.

Routes for a guest, under `/api/share/{token}` on a link whose mode is `ask` or `edit` (403 `This link cannot send
requests` on any other link, the usual 404 on a dead one):

| Method | Path | Request | Response |
|---|---|---|---|
| GET | `/api/share/{token}/requests` | Header `X-Guest-Key` | `{version, approval, requests}`: the requests this browser sent through the link. `approval` is false when the link delivers straight to the chat |
| POST | `/api/share/{token}/requests` | The same two body forms as the owner's route. Headers `X-Guest-Name` (percent-encoded) and `X-Guest-Key` | 201, the request: `pending_approval`, or `sent` with `direct: true` on a link with direct delivery |
| POST | `/api/share/{token}/requests/{id}` | `{body}` | The request. Only while it waits for approval and the owner has not edited it, or, on a link that still has direct delivery on, while no chat has ever taken it. 409 otherwise |
| POST | `/api/share/{token}/requests/{id}/cancel` | | The request, `cancelled` |
| GET | `/api/share/{token}/requests/{id}/snapshot` | Header `X-Guest-Key` | The picture, or 404 |

- `X-Guest-Key` is a secret the browser makes and keeps: 22 to 64 letters, digits, dashes or underscores. A guest
  reads and changes only the requests sent with that key through that link. Anything else is 404 `Request not found`.
- A guest names a request by `id`. A guest's view has `ref: null`, `canvas: null` and `link: null`, names a chat only
  as `chat`, and lists only task refs the canvas already shows. A guest cannot reply: a follow-up is a new request.
- On a request that went straight to the chat (`direct: true`) the guest reads the status only: the chat's replies
  and its summary or reason are left out of the guest's view and stay with the owner.
- The picture of a request that waits for approval cannot be read by a chat by any route: `GET /requests/{ref}/snapshot`
  is 404, and so is `GET /canvases/{ref}/assets/{id}` for that image, which a chat cannot place on a canvas either.
- A link sends at most 20 requests in 24 hours (429 with `Retry-After`). A snapshot is at most 1 MB and 16 megapixels
  and counts against the link's 20 MB of uploads.
- `GET /api/share/{token}/seq` carries `requests: {version}` on a link that can ask.

**Examples**

```bash
api() { curl -s -H "Authorization: Bearer $AGENT_TOKEN" -H "X-Space-Key: $KEY" -H "X-Actor: claude:shop" "$@"; }
J="Content-Type: application/json"

api -i https://<host>/api/v1/tasks | grep -i x-taskhub-requests          # X-Taskhub-Requests: 1
api "https://<host>/api/v1/requests?format=text"                          # what waits
api -X POST "https://<host>/api/v1/requests/RQ-7/claim?format=text"       # take it and read it
api https://<host>/api/v1/requests/RQ-7/snapshot -o snapshot.png          # the picture of the selection
api -X POST https://<host>/api/v1/requests/RQ-7/replies -H "$J" -d '{"body":"Moved it. Should the label change too?"}'
api -X POST https://<host>/api/v1/requests/RQ-7/status -H "$J" \
  -d '{"status":"done","summary":"Pay button moved under the total.","elements":["cmp-T-12"],"tasks":["T-12.3"]}'
```

### Everything else

| Method | Path | Notes |
|---|---|---|
| GET | `/search?q=` | Searches tasks, documents, decisions and canvases (a canvas by ref, title and description, not by the text of its elements). `types=task,document,decision,canvas`, `space`, `include_archived`, `limit` (default 50). Ranked: exact ref, then title, then body |
| GET | `/statistics` | `space`. Counts by status, type and priority; completion; created vs completed for the last 8 weeks; oldest open; waiting |
| GET | `/activity` | `space`, `entity_ref`, `actor`, `limit`, `before` (the `nextBefore` of the previous page) → `{items, nextBefore}` |
| GET | `/board.md` | The board as markdown (`text/markdown`). Takes the same filters as `GET /tasks` |
| GET | `/version` | `space`. Returns `{version}`, a cheap marker that changes on every write the caller can see. Poll it every 5 s and refetch only when it changes |
| GET | `/settings` | Statuses (the last one counts as done), types, priorities, labels, DoD defaults |
| PATCH | `/settings` | Owner only. `{statuses?, defaultStatus?, doneStatus?, closedStatuses?, reasonStatuses?, types?, priorities?, labels?, dodDefaults?, environments?, renames?}` |
| GET | `/instructions` | The tracking rules (markdown) |

### Example

```bash
curl -X POST https://<host>/api/v1/tasks -H "Authorization: Bearer $AGENT_TOKEN" -H "X-Space-Key: $KEY" \
  -H "Content-Type: application/json" \
  -d '{"title":"Add login","type":"feature","acceptance_criteria":["Owner can sign in"]}'
```

## MCP: `/api/mcp`

```bash
claude mcp add --transport http taskhub https://<host>/api/mcp \
  --header "Authorization: Bearer <AGENT_TOKEN>"
# optional: pin one Space for this client
#   --header "X-Space-Key: sk_…"
```

How the endpoint behaves:

- **Transport.** It is stateless Streamable HTTP. It speaks the 2026-07-28 protocol and the 2025-era protocol.
- **Token.** Without the token, the endpoint answers 401 before any MCP traffic.
- **Instructions.** The server's `instructions` field carries the tracking rules.
- **Space access.** Every tool except `instructions` and `space_create` takes `space_key` (comma-separated for several). It is added to any `X-Space-Key` header.
- **Actor.** Every tool takes an optional `actor`.
- **Results.** Each result is short text plus `structuredContent` (the same JSON as REST; a list comes back as `{items}`).
  The canvas write tools (`canvas_edit`, `canvas_frame_set`, `canvas_compare`) put the outline in the text only:
  their `structuredContent` is `{seq, created, updated, removed, frames, warnings, version}`, plus `frame`, `id` and
  `assets` for a comparison.
- **Waiting requests.** While canvas requests wait for the caller's Spaces, the text of every tool but the
  `request_` ones ends with a line such as `2 canvas requests are waiting for this Space: call request_list.`
- **Errors.** Failures come back as `isError` results whose text is `<code>: <message>`, e.g. `not_found: Task not found`.
  A stale `if_seq` on a canvas adds a line `seq 47` and then the current outline.

| Tool | Does |
|---|---|
| `instructions` | The tracking rules |
| `space_create` | `name, description?, color?` → the Space and its key |
| `space_info` | Your Spaces (with counts) plus statuses, types, priorities and labels |
| `task_create` | `title`, `type`, `parent`, `status`, `priority`, `labels`, `assignees`, `milestone`, `due_date`, `description`, `plan`, `notes`, `final_summary`, `references`, `documentation`, `modified_files`, `acceptance_criteria`, `definition_of_done`, `no_dod_defaults`, `depends_on`, `deployable`, `space_id` |
| `draft_create` | Same as `task_create`, but makes a draft |
| `task_list` | The REST list filters, in snake_case. `space_id` filters by Space |
| `task_view` | `ref`: the task as text, with numbered checklists |
| `task_edit` | `ref` plus any field, and the ops `add_ac`, `check_ac`, `uncheck_ac`, `remove_ac`, `edit_ac`, `set_ac`, `reorder_ac` (and `…_dod`), `append_notes`, `append_plan`, `add_labels`, `remove_labels`, `add_deps`, `remove_deps`, `space_id`, `parent` |
| `task_move` | `ref, status?, before_ref?, after_ref?, ordinal?` |
| `task_archive` / `task_restore` / `task_delete` | `ref` |
| `draft_promote` / `task_demote` | `ref` |
| `task_comment` | `ref, body` |
| `task_deploy` | `refs, environment, version?, url?, note?, include_children?` |
| `task_rollback` | `ref, environment, note?` |
| `deployments` | The deploy log: `space_id?, environment?, limit?` |
| `search` | `q, types?` (`task`, `document`, `decision`, `canvas`), `space_id?, include_archived?, limit?` |
| `board` | Columns of cards. `type: "feature"` gives the main board. Also takes `space_id`, `labels`, `priority`, `assignee`, `milestone`, `q` |
| `milestone_create` / `milestone_list` / `milestone_edit` | Edit takes `archived: true/false` to archive or restore |
| `doc_create` / `doc_list` / `doc_view` / `doc_edit` | Same `archived` flag on edit |
| `decision_create` / `decision_list` / `decision_view` / `decision_edit` | Same `archived` flag on edit |
| `activity` | `space_id?, entity_ref?, by?` (actor filter), `limit?, before?` |
| `statistics` | `space_id?` |
| `canvas_list` | `space_id?, q?, task?, folder?, include_archived?`. Read only. `task` finds the canvases that hold a frame for that task. `folder` keeps one folder (`none` = in no folder). Each line names the canvas's folder |
| `canvas_create` | `title, description?, folder?, space_id?`. Returns the existing canvas when the Space already has one with that title |
| `canvas_view` | `ref, detail?` (`frames`, `outline` or `json`, default `outline`), `frame?` (string or list), `ids?` (list, for `json`). Read only. `detail: json` needs `frame` or `ids` when the canvas holds more than 50 elements |
| `canvas_edit` | `ref`, and one of: `ops` (list) with `if_seq?` and `summary?`; or `title?`, `description?` and `folder?` (`""` = no folder); or `archived?`. A call that mixes them is refused |
| `canvas_frame_set` | `ref, frame, title?, layout?, direction?, task?, color?, elements` (list, each with an `id`), `if_seq?, force?, summary?`. Frame replace. Marked destructive |
| `canvas_compare` | `ref, task?, frame?, id?, title?, before, after, note?, mode?, if_seq?`. `before` and `after` are `{alt, label?}` with `asset` or `attachment`. No image bytes |
| `canvas_asset` | `ref`, and one of `data_base64` (only for images under 50 KB), `svg`, `attachment`; `filename?`. Returns the asset id |
| `canvas_share` | `ref, expires_in?` (seconds, 60 to 86,400, default 3,600), `label?`. A view link that expires, or the chat link that is still usable |
| `canvas_version` | `ref, action` (`list` or `save`), `label?`. `save` needs `label` |
| `request_list` | `status?` (`waiting` by default, `open`, `all`, or statuses), `canvas?, since?, space_id?, limit?`. Read only. The canvas requests of your Spaces |
| `request_view` | `ref`. Read only. One request with the canvas as it is now. Does not claim it |
| `request_claim` | `ref`. Takes the request for 15 minutes and returns it in full. Fails with the holder's name when another chat holds it |
| `request_reply` | `ref, body, tasks?, elements?`. A reply in the thread. Renews the claim |
| `request_update` | `ref, status` (`working`, `done`, `declined`, `released`), `summary?` (needed for `done`), `reason?` (needed for `declined`), `elements?, tasks?` |

Image files do not go through tool arguments. A chat uploads each file over REST
(`POST /api/v1/canvases/{ref}/assets -F file=@after.webp`) and passes the asset id, or names a screenshot that is
already on a task.

### Testing over HTTP

```bash
curl -s https://<host>/api/mcp -H "Authorization: Bearer $AGENT_TOKEN" \
  -H "Content-Type: application/json" -H "Accept: application/json, text/event-stream" \
  -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"curl","version":"1"}}}'
```

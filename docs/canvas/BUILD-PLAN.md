# Canvas: build plan

This plan splits `docs/canvas/SPEC.md` into build units that can be handed to separate engineers. The spec is the contract. This file only says who builds what, in which order, and how each unit is checked. Section and edge case numbers refer to the spec.

## How to read this plan

- A unit owns the files listed under it. While two units run at the same time, neither edits a file the other owns.
- A file can pass from one unit to a later one. Where that happens the later unit says "takes over".
- Every unit is done only when `npx tsc --noEmit`, `npm run lint` and `npm test` pass on its branch, in addition to its own check.
- Nobody commits secrets, real names or real project names. Examples use a "Shop" Space and a "Checkout page".
- The tracker item is T-155. Its parts are listed in the last section, with the units that feed each part.

## Order

```
Unit 1  Foundation and spikes                 alone, first
Unit 2  Service logic                         2a, then 2b, then 2c
Units 3, 4, 5, 6                              in parallel, after unit 2
Units 7, 8                                    in parallel, after unit 5 (unit 7 also after unit 6)
Unit 9  Release checks                        last
```

| Unit | Name | Depends on | Runs beside |
|---|---|---|---|
| 1 | Foundation and spikes | nothing | nothing |
| 2a | Core service: canvases, ops, frames, layout, outline, change feed, versions | 1 | nothing |
| 2b | Assets and SVG | 2a | nothing (the SVG checker can be written during 2a) |
| 2c | Share links and access tests | 2a, 2b | nothing |
| 3 | REST routes and API tests | 2 | 4, 5, 6 |
| 4 | MCP tools, guides and docs | 2 | 3, 5, 6 |
| 5 | Static view, list page, page shell, navigation | 2 | 3, 4, 6 |
| 6 | Share page, public API, proxy, headers, security tests | 2 | 3, 4, 5 |
| 7 | Editor | 5, 6, and the React Flow spike of unit 1 | 8 |
| 8 | Versions panel and Share dialog | 5 | 7 |
| 9 | Release checks and steps outside the repo | all | nothing |

## Unit 1. Foundation and spikes

Goal. Everything the later units import exists and compiles: dependencies, schema, migration, shared types, limits, zod inputs, error classes, token and origin helpers, and a stub for every service function and shared component. Two spikes settle the open Next and React Flow questions before anyone builds on them.

Creates:

- `drizzle/0004_canvas.sql`, `drizzle/meta/0004_snapshot.json` (and the journal entry), generated with `npm run db:generate -- --name canvas`
- `src/lib/limits.ts`
- `src/lib/canvas/limits.ts`, `types.ts`, `ids.ts`, `colors.ts`, complete, with `ids.test.ts`
- `src/lib/canvas/geometry.ts`, `estimate.ts`, `chart.ts`, `links.ts`, as stubs with their exported signatures
- `src/server/share-token.ts` and `src/server/share-origin.ts`, complete, with `src/server/share-token.test.ts`
- `src/server/validation-canvas.ts`, complete, with `src/server/validation-canvas.test.ts`
- Service stubs with every exported signature of section 5: `src/server/service/canvases.ts`, `canvas-elements.ts`, `canvas-changes.ts`, `canvas-frames.ts`, `canvas-layout.ts`, `canvas-outline.ts`, `canvas-versions.ts`, `canvas-assets.ts`, `canvas-svg.ts`, `canvas-shares.ts`. A stub throws `not implemented`, except `cleanupOrphanAssets`, which does nothing, because unit 2a calls it before unit 2b fills it in.
- Component stubs with their prop types: `src/components/canvas/canvas-static.tsx`, `canvas-shell.tsx`, `transport.ts`. Units 5 and 6 build against these props at the same time.

Edits:

- `package.json`, `package-lock.json`: `@xyflow/react` at exactly `13.1.0`, `@dagrejs/dagre`, the script `smoke:canvas`
- `src/server/db/schema.ts`: the five tables of section 3, `ENTITY_TYPES`, row types
- `src/lib/types.ts`: `EntityType`, `NavCounts`, `SearchKind`, the canvas types re-exported
- `src/lib/nav.ts`: `canvasHref` only
- `src/server/errors.ts`: `rate_limited`, `RateLimited`, `busy`, `Busy`, `extra`, `Retry-After`
- `src/server/session.ts`: `chatActor`, `SHARE_SECRET` in `missingAuthEnv`
- `src/server/validation.ts`: `SEARCH_KINDS`, `listActivityInput.entityRef`, the re-export
- `src/server/service/context.ts`: `nextCounter`, the `logActivity` parameter type
- `src/server/service/index.ts`: one export line per new service file
- `src/server/service/attachments.ts`: the three limits re-exported from `src/lib/limits.ts`. Nothing else yet.
- `src/server/service/activity.ts`: `getNavCounts` counts canvases
- `src/server/service/search.ts` and `src/components/shell/command-palette.tsx`: the `canvas` kind, its icon and its link. These two must change with `SearchKind`, or the type check fails.
- `src/server/curl-guide.ts`: `baseUrlFromHeaders` only, with `baseUrlFrom` delegating to it
- `tests/api/helpers.ts`: `callRaw`, the `base` option

Spikes, each half a day, results written into appendix C of the spec:

1. React Flow 13.1.0 under Next 16.4.6, with every pass criterion of spec 8.1. If it fails, pin `12.12.1` and repeat.
2. A throwaway `/share/[token]` page with `export const instant = false` and no Suspense boundary. `curl` on a built server must show the page's text outside any `<div hidden id="S:` element, see spec 8.11. If it does not, apply the deletions the spec names there.

Tests to add: `ids.test.ts`, `share-token.test.ts`, `validation-canvas.test.ts` as listed in spec 13.1.

Done when:

- `npm run db:generate` reports no changes, and the migration applies on a fresh PGlite through the existing test setup.
- The generated SQL for `canvas_elements_task_idx` has been read and matches spec 3.2.
- The whole repo type-checks with the stubs in place, and every existing test still passes.
- Both spike results are recorded.

## Unit 2. Service logic and service tests

All of unit 2 lives under `src/server/service/` and `src/lib/canvas/`. It is split so three people can work one after the other without waiting for the whole.

### 2a. Core

Goal. Canvases, the ops path, frames, layout, the outline, the change feed and versions work end to end in the service layer, for the owner and for chats. This is spec 5.1 to 5.12 and 5.15.

Takes over and completes: `canvases.ts`, `canvas-elements.ts` (`applyOps`, `applyOpsTx`, `writerOf`), `canvas-changes.ts`, `canvas-frames.ts` (`replaceFrame`, `removeFrame`, `setCompare`), `canvas-layout.ts`, `canvas-outline.ts`, `canvas-versions.ts`, `src/lib/canvas/geometry.ts`, `src/lib/canvas/estimate.ts`.

Edits: `src/server/service/tasks.ts` (`canvases` on `getTask`).

Tests to add: `canvases.test.ts`, `canvas-elements.test.ts`, `canvas-changes.test.ts`, `canvas-layout.test.ts`, `canvas-frames.test.ts`, `canvas-outline.test.ts`, `canvas-versions.test.ts`, `src/lib/canvas/geometry.test.ts`, with the cases of spec 13.1. Asset ids in these tests come from rows inserted straight into `canvas_assets`, since uploads arrive in 2b.

Done when: the three walk-throughs of spec section 1 run as service calls in a test, the outline test prints exactly the text of spec 7.3, and a repeated `graph`, frame replace and `compare` each change nothing and take no version.

### 2b. Assets and SVG

Goal. Upload, dedupe, the storage cap, the SVG check, serving and the orphan cleanup. This is spec 5.13.

Takes over and completes: `canvas-assets.ts`, `canvas-svg.ts`, `src/server/service/attachments.ts` (`totalImageBytes`, the `image_store` lock in `addAttachment`, `cleanName` exported with SVG, the stale comment).

Tests to add: `canvas-assets.test.ts`, `canvas-svg.test.ts`.

Done when: one test per SVG rule passes, two uploads of the same bytes give one row, a task screenshot and a canvas asset both count against the 300 MB sum, and the cleanup keeps an asset that a tombstone or a version names.

### 2c. Share links and access

Goal. Tokens resolve, links are created, changed and revoked, and guests can read, write and upload inside their limits. This is spec 5.14.

Takes over and completes: `canvas-shares.ts`.

Tests to add: `canvas-shares.test.ts`, `canvas-access.test.ts`.

Done when: every row of the "What a share can do" table has a test for each link type, thirty guest batches that each remove 21 elements leave the first `guest_edit` version in place, and a chat with the key of Space A gets 404 on every canvas function for a canvas of Space B.

## Unit 3. REST routes and API tests

Goal. Every route of spec 6.1 to 6.6 exists as a thin call into the service, and `api()` refuses cross-site writes that carry the owner cookie.

Creates: everything under `src/app/api/v1/canvases/` (the routes listed in appendix A of the spec), `tests/api/canvas-rest.test.ts`.

Edits: `src/app/api/v1/_lib/http.ts` (the cross-site check, `assertAppHost`), `src/app/api/v1/tasks/[ref]/attachments/[id]/route.ts` (the asset headers of spec 11.2).

Depends on: unit 2.

Tests to add: `tests/api/canvas-rest.test.ts` as in spec 13.2.

Done when: each route answers once with the agent token and once with the owner cookie, the asset GET carries the headers of spec 11.2 and answers 304 for a matching `If-None-Match`, a chat's DELETE is 403, and the existing `tests/api/rest.test.ts` still passes with the cross-site check in place.

## Unit 4. MCP tools, guides and docs

Goal. The nine tools of spec 7.1 work, and a chat that reads the guide, the instructions or a tool description makes a correct first call.

Edits: `src/server/mcp/tools.ts`, `src/server/mcp/format.ts`, `src/server/mcp/handler.ts`, `src/server/curl-guide.ts` (takes over: rule 10 and the endpoints group), `src/server/instructions.ts`, `src/app/(app)/connect/connect-view.tsx`, `docs/API.md`, `docs/SPEC.md`, `README.md`, `tests/api/mcp.test.ts` (the tool list only).

Creates: `tests/api/canvas-mcp.test.ts`, `tests/api/canvas-guide.test.ts`.

Depends on: unit 2. It does not need unit 3, because tools call the service.

Done when: the tool list has 42 names, the `ops` description is the text of spec 7.1 word for word, the write tools return no `elements` and no `outline` in `structuredContent`, a stale `if_seq` comes back with the `seq` line and the outline, and the README lists `SHARE_SECRET`, `SHARE_ORIGIN` with its different-site rule, the firewall rule and the kill switch.

## Unit 5. Static view, list page, page shell and navigation

Goal. The owner can open `/canvases`, create a canvas, open it and read everything a chat posted, with zoom, the lightbox, the compare dialog, the outline panel and polling. Nothing can be edited on the canvas yet. This is spec 8.1 to 8.4, 8.8, 8.9 in its static form, 8.13 to 8.18, 9.1 for the static view, and 10.1 to 10.6.

Takes over and completes: `src/components/canvas/canvas-static.tsx`, `canvas-shell.tsx` (top bar, panels, Read and Edit control, slots for the editor, the Versions panel and the Share dialog), `transport.ts`, `src/lib/canvas/chart.ts`, `src/lib/canvas/links.ts`, `src/lib/nav.ts` (the nav entry).

Creates:

- `src/components/canvas/elements/*`, `canvas-view.tsx`, `canvases-view.tsx`, `side-panel.tsx`, `lightbox.tsx`, `compare-dialog.tsx`, `outline-panel.tsx`
- `src/components/canvas/versions-panel.tsx` and `share-dialog.tsx` as empty components that the shell loads, so unit 8 can fill them without touching the shell
- `src/app/(app)/canvases/page.tsx`, `loading.tsx`, `[ref]/page.tsx`, `[ref]/loading.tsx`, `actions.ts` (create, rename, archive, restore, delete)
- `src/lib/canvas/chart.test.ts`, `src/components/canvas/canvas-render-security.test.ts`

Edits: `src/components/shell/sidebar.tsx`, `src/components/lists/activity-timeline.tsx`, `src/components/task/task-detail.tsx`, `src/server/actions/lists-actions.ts`, `src/components/lists/archive-list.tsx`, `src/app/(app)/archive/page.tsx`, `src/components/ui/markdown.tsx`, `src/components/ui/toast.tsx`, `src/app/globals.css`.

Depends on: unit 2. The owner transport calls the routes of unit 3, so the page is checked in a browser after unit 3 merges.

Done when: the rendering security test passes, a canvas made by the walk-throughs of spec section 1 reads correctly at 1440 px and at 390 px in both themes, the page opens on the most recently changed frame, the "changes since your last visit" chip works, the Archive page restores and deletes a canvas, and no request for a React Flow chunk appears on any page.

## Unit 6. Share page, public API, proxy, headers and security tests

Goal. A view link opens the canvas for a stranger and shows nothing else. The public API enforces every limit. The headers reach the browser.

Creates: everything under `src/app/api/share/` and `src/app/share/`, `tests/api/share.test.ts`, `src/server/canvas-security.test.ts`, `scripts/canvas-smoke.mjs`.

Edits: `src/proxy.ts`, `next.config.ts`.

Depends on: unit 2, and the second spike of unit 1. The share page renders `CanvasStatic` and the shell through the props fixed in unit 1. How it looks is checked after unit 5 merges.

Done when: `tests/api/share.test.ts` and `canvas-security.test.ts` pass, the 404 body is byte-identical for a forged, revoked and expired token and an archived canvas, no share response or error holds a ref, a Space id, a link label or a chat's name, and `npm run smoke:canvas` passes against `npm run build && npm start`: one `Content-Security-Policy` header with `sandbox` on an SVG asset and on a task attachment, 404 on `/_next/image`, the share page headers, the no-JavaScript check, and the friendly 404 for a cut token.

## Unit 7. Editor

Goal. The owner and a guest on an edit link can move, resize, add, connect, edit and remove things by hand, with undo, keyboard routes and sync. This is spec 8.5 to 8.7, 8.9 in its editor form, 8.12, section 9 and 10.7.

Creates: everything under `src/components/canvas/editor/` with `sync-logic.test.ts`, `undo-logic.test.ts` and `mapping.test.ts`, `src/components/canvas/guest-name.tsx`, `src/lib/shrink-image.ts`.

Takes over: `src/components/canvas/canvas-shell.tsx` (loading the editor and the swap), `outline-panel.tsx` (multi-select, row menus, the "Put back" rows).

Edits: `src/components/task/attachments.tsx` (imports `shrinkImage` from its new file).

Depends on: unit 5 for the element components and the shell, unit 6 for edit links, unit 3 for the owner routes, and the first spike of unit 1.

Order inside the unit: the three pure logic files with their tests first, then the React Flow wiring, then tools and keys, then uploads, then the edit-link pass.

Done when: the three logic test files pass, manual checks 4 to 17 of spec 13.4 pass, the keyboard-only check (9) and the VoiceOver check (27) pass, and an edit link in a private window can add a note and an image that the owner's tab shows within 5 seconds.

## Unit 8. Versions panel and Share dialog

Goal. The owner can name, preview, restore and delete versions, and create, copy, change and revoke links, from the canvas page. This is spec 8.10 and 8.11 (the dialog).

Takes over and completes: `src/components/canvas/versions-panel.tsx`, `share-dialog.tsx`.

Edits: `src/app/(app)/canvases/actions.ts` (the version and share actions, each with `{ refresh: false }`), `src/app/(app)/canvases/[ref]/page.tsx` (the `?version=` preview).

Depends on: unit 5. It can run beside unit 7, because the shell already has the two slots.

Tests to add: none of its own. The rules are covered by `canvas-versions.test.ts` and `canvas-shares.test.ts`. If any rule ends up in the browser, such as the wording for an expiry, it goes in a pure file with a test beside it.

Done when: manual checks 18 to 21 and 33 pass, a restore can be undone from the "Before your restore" row, a freeze shows the Frozen chip and keeps showing the old state, revoking an edit link with "Also remove the images added through this link" removes them, and the Share button shows the number of active links.

## Unit 9. Release checks and steps outside the repo

Goal. The feature is live and chats know it exists.

Files: none in the repo, except the results recorded in appendix C of the spec.

Steps:

1. Run every manual check of spec 13.4 on a production build, and the build checks.
2. Run the concurrency check (manual check 40) against a real Postgres.
3. Deploy. Add the firewall rate rule on `/share/*`, `/api/share/*` and `/_next/image`. Repeat the header check (manual check 25) on the deployed host and record the result.
4. Change the `th` helper as appendix A of the spec describes.
5. Hand the owner the Canvas paragraph of appendix A for their instructions file. That file is the owner's.
6. Check the hosting and database plans and their current usage, which no earlier step verified.

Done when: a chat in a fresh session, given only the owner's instructions, finds the Space's canvas, posts a before and after pair with `th`, and the owner sees it on the canvas page and through a view link.

## Tracker mapping

T-155 has nine parts. They are named by capability, and the build units are cut by file ownership, so most parts are fed by more than one unit. A part is ticked when every unit in its row is done and the checks in the last column pass.

| Part | Title | Units | Checked by |
|---|---|---|---|
| T-155.1 | Canvas data model and scoped edits | 1, 2a, 2c (access tests) | `canvas-elements.test.ts`, `canvas-frames.test.ts`, `canvas-access.test.ts` |
| T-155.2 | Images and before/after comparison | 2a (`setCompare`), 2b, 5 (compare element, dialog, lightbox), 7 (compare tool, uploads) | `canvas-assets.test.ts`, manual checks 1, 3 and 7 |
| T-155.3 | Flowcharts, charts and SVG | 2a (`graph`, `layout`), 2b (SVG check), 5 (chart and connector drawing), 7 (chart dialog, connector tool) | `canvas-layout.test.ts`, `canvas-svg.test.ts`, `chart.test.ts`, manual checks 2 and 39 |
| T-155.4 | Canvas REST API, MCP tools and chat instructions | 3, 4, 9 (steps 4 and 5) | `canvas-rest.test.ts`, `canvas-mcp.test.ts`, `canvas-guide.test.ts`, the done check of unit 9 |
| T-155.5 | Canvas pages: list, viewer and outline | 5 | The done check of unit 5, manual checks 26, 28, 31 and 35 |
| T-155.6 | Canvas editor: move, resize, add, connect, delete | 7 | Manual checks 4 to 11, 27, 30, 32 and 36 |
| T-155.7 | Canvas share links: temporary and permanent | 2c, 6, 8 (Share dialog), 9 (step 3) | `canvas-shares.test.ts`, `share.test.ts`, `canvas-security.test.ts`, `npm run smoke:canvas`, manual checks 18 to 25 |
| T-155.8 | Canvas versions and restore | 2a (versions service), 8 (Versions panel) | `canvas-versions.test.ts`, the done check of unit 8 |
| T-155.9 | Canvas live sync between tabs and chats | 2a (change feed, locks), 5 (static polling), 7 (editor sync) | `canvas-changes.test.ts`, `sync-logic.test.ts`, manual checks 12 to 17 and 40 |

The same mapping by unit:

| Unit | Parts it feeds |
|---|---|
| 1 | T-155.1, and a precondition for all others |
| 2a | T-155.1, T-155.2, T-155.3, T-155.8, T-155.9 |
| 2b | T-155.2, T-155.3 |
| 2c | T-155.1, T-155.7 |
| 3 | T-155.4 |
| 4 | T-155.4 |
| 5 | T-155.2, T-155.3, T-155.5, T-155.9 |
| 6 | T-155.7 |
| 7 | T-155.2, T-155.3, T-155.6, T-155.9 |
| 8 | T-155.7, T-155.8 |
| 9 | T-155.4, T-155.7, and the final check of every part |

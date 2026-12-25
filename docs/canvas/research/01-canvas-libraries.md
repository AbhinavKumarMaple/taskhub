# Canvas libraries for Taskhub Boards (browser side), 24 Dec 2026

## How I got the numbers

- Versions, licences, peer ranges and release dates come from the npm registry (`https://registry.npmjs.org/<package>`), read today.
- Bundle sizes are my own measurement, because bundlephobia.com sits behind a bot check. I installed each package with `--ignore-scripts` into the scratchpad, bundled a one-line entry with esbuild (minified, ESM, React external, `NODE_ENV=production`) and gzipped at level 9. Next 16 with Turbopack will give slightly different figures. Script: `<scratchpad>`.
- The 50-item JSON sizes are estimates. I hand-built one board (25 labelled boxes, 15 attached connectors, 6 images referenced by URL, 4 text notes) in each library's documented schema, read from the installed type definitions. Nothing was exported from a running editor. Script: `<scratchpad>`.
- I did not run any library inside Next 16. React 19 and Next 16 support below means "the peer range accepts React 19.3", which is what Taskhub runs (`<repo>/package.json`: next 16.4.6, react 19.3.0).

## Comparison table

| | tldraw SDK 5.7.0 | Excalidraw 0.18.1 | React Flow (@xyflow/react 13.1.0) | Konva 10.14 + react-konva 19.3.2 | Fabric.js 7.4.0 | JointJS (@joint/core 4.3.5) | Hand-written SVG |
|---|---|---|---|---|---|---|---|
| Licence | tldraw licence, source available, not open source | MIT | MIT | MIT | MIT | MPL-2.0 core. JointJS+ is paid | none |
| Production key, watermark, cost | Key required in production. Without one the editor stops rendering after 5 s. Hobby key is free, discretionary, shows a "made with tldraw" watermark and sends a usage ping. Commercial price not published | None | None. A small attribution link shows by default. `proOptions.hideAttribution` exists; the maintainers ask you to subscribe before hiding it (Pro from $169/month) | None | None | Core free. Selection, pan and zoom, undo, clipboard, keyboard shortcuts, PNG/SVG export are all JointJS+ at $2,990 per developer | None |
| Initial JS, min+gzip (measured) | 626 kB, plus 15 kB CSS, plus fonts, icons and translations from tldraw's CDN unless self-hosted | 368 kB, plus 22 kB CSS, plus fonts from esm.sh unless `window.EXCALIDRAW_ASSET_PATH` is set. Another 2.1 MB gzip sits in 173 lazy chunks (locales, mermaid import) that load only on demand | 86 kB, plus 3 kB CSS | 105 kB (konva alone 59 kB) | 89 kB | 129 kB | 0 kB for the canvas itself. About 18 kB if you add d3-zoom |
| React 19 / Next 16 | peer `^18.2.0 \|\| ^19.2.1` | peer `^17 \|\| ^18 \|\| ^19` | peer `>=18` | react-konva peer `^19.3.0` | no React binding | `@joint/react` 4.3.7, peer `>=18` | n/a |
| Latest release and activity | 2 Dec 2026, monthly minors, repo pushed 23 Dec | Stable npm releases are slow: 0.18.0 on 10 Mar 2025, 0.18.1 on 20 Apr 2026. `next` builds publish weekly (last 17 Dec). 3,934 open issues and PRs | 10 Dec 2026, 25.8 M downloads a week, 135 open issues and PRs | konva 9 Dec 2026, react-konva 15 Oct 2026 | 18 May 2026, repo pushed 23 Dec | 2 Dec 2026 | you |
| Raster images | Yes, image shape plus asset record | Yes, image element. Bytes live in the scene's `files` map as base64 data URLs unless you split them out | Yes, a custom node is any React component, so `<img>` | Yes, but images are not saved by `toJSON` | Yes | Yes, `standard.Image` | Yes, `<image href>` |
| Inline SVG | As an image asset (`image/svg+xml` is in the supported types). Live inline SVG needs a custom shape | As an image only | Yes, inline `<svg>` inside a node | Rasterised as an image, or `Path` data | Yes, `loadSVGFromString` turns SVG into editable objects | Yes, it is SVG | Yes, nested `<svg>` |
| Connectors that stay attached | Yes, arrow bindings are separate records (`fromId`, `toId`, `normalizedAnchor`) | Yes, `startBinding` / `endBinding` on arrows | Yes, this is the library's core job (`source`, `target`, handles) | No. `Arrow` holds raw points. You write the attach logic | No, you write it | Yes, links with routers and anchors | You write it. Straight or elbow lines between box sides are about 100 lines |
| Charts | Custom shape rendering a React component, or the embed shape (iframe) | `renderEmbeddable` prop or an iframe embed. No custom element types | Any chart component inside a custom node | Draw on canvas, or float HTML above the stage | As an image | `foreignObject`. The chart plugin is JointJS+ | `foreignObject` or inline SVG charts |
| Driven from stored JSON | `loadSnapshot`, `createShapes`, `createBindings`, `updateShapes`. Imperative and verbose, records carry schema versions and migrations | `updateScene` plus `convertToExcalidrawElements`, a skeleton format built for programmatic input | Controlled props: `nodes` and `edges` arrays in, change events out. The cleanest fit for server-owned JSON | Keep your own model and render it. Konva's docs call `Node.create` from JSON an anti-pattern for React apps | `loadFromJSON` | `graph.fromJSON` | Your model is the document |
| Export | `toImage`, `getSvgString` built in | `exportToBlob`, `exportToSvg` built in | No built-in export. The official example uses html-to-image pinned to 1.11.11 (5 kB gzip) because later versions export wrongly. No true SVG export | PNG via `toDataURL`. No SVG | PNG and `toSVG()` | Paid tier. On the free core you serialise the paper's SVG yourself | SVG is free (serialise the DOM). PNG by drawing that SVG to a canvas |
| Keyboard and screen readers | Best of the group. Tab through shapes in reading order, Cmd+arrow to the nearest shape, live-region announcements, `getAriaDescriptor`, alt text on images, reduced motion. Marketing page claims WCAG 2.2 AA, no audit found | Canvas rendered. Tool shortcuts exist. I found no documentation of screen reader access to elements (unverified, searched and found nothing) | Good. Nodes and edges are DOM with `tabIndex`, Enter/Space select, arrow keys move, Escape clears, `aria-live` move announcements, `ariaLabelConfig` for all strings. Docs say it "can help you meet" WCAG 2.1 AA, not that it conforms | None. No `aria-` or `role` anywhere in the shipped source. You build a DOM mirror | None, same finding | DOM nodes exist, but keyboard handling is in the paid tier | Whatever you write. Real DOM, so `tabindex`, `role`, `<title>`, alt text all work |
| Lazy loading | `next/dynamic`, client only | `next/dynamic`, client only | `next/dynamic`. Also renders on the server | client only | client only | client only | A read-only board can be server-rendered SVG with no client JS at all |
| 50-item board JSON (estimate) | 37 kB raw, 4.1 kB gzip (751 bytes per item) | 50 kB raw, 6.5 kB gzip (about 1 kB per item, a labelled box is two elements) excluding image bytes | 8.7 kB raw, 1.1 kB gzip (178 bytes per item) | 11 kB raw, with images and attachments missing | 67 kB raw, 1.8 kB gzip (defaults are written out) | 11.5 kB raw, 2.4 kB gzip | 3.7 kB raw, 0.9 kB gzip (75 bytes per item) |

"Client only" for tldraw, Excalidraw, Konva, Fabric and JointJS is from prior knowledge of how they touch `window`; I did not re-verify it against Next 16 today.

### What the documents look like

React Flow, `toObject()`:
```json
{"nodes":[{"id":"n1","type":"box","position":{"x":0,"y":0},"data":{"label":"Login"},"width":200,"height":90}],
 "edges":[{"id":"e1","source":"n1","target":"n2","label":"yes"}],
 "viewport":{"x":0,"y":0,"zoom":1}}
```
Excalidraw: `{"type":"excalidraw","version":2,"elements":[...],"appState":{...},"files":{"<id>":{"mimeType":"image/png","dataURL":"data:..."}}}`. Each element carries about 25 fields including `seed`, `version`, `versionNonce`, `index`, `boundElements`. The skeleton input format is much smaller: `{"type":"rectangle","x":0,"y":0,"label":{"text":"Login"}}` and `{"type":"arrow","start":{"id":"a"},"end":{"id":"b"}}`.

tldraw: `{"store":{"shape:abc":{"typeName":"shape","type":"geo","x":0,"y":0,"parentId":"page:page","index":"a1","props":{...17 fields, text as a ProseMirror doc...}},"binding:xyz":{...},"asset:q":{...}},"schema":{"schemaVersion":2,"sequences":{...27 entries...}}}`. An AI can write it, but one labelled arrow between two boxes is five records.

Own format, modelled on JSON Canvas 1.0 (Obsidian's MIT spec, nodes plus edges with `fromNode`, `toNode`, `fromSide`, `toSide`): `{"nodes":[{"id":"n1","type":"box","x":0,"y":0,"w":200,"h":90,"text":"Login"}],"edges":[{"id":"e1","from":"n1","to":"n2"}]}`.

## Newcomers and others checked

- Quickdraw (`@quickdrawjs/react` 0.3.0, MIT). Repo created 31 Jul 2026, 666 stars, 5,140 downloads a week, last npm release 12 Oct 2026. README lists shapes, arrows, text, notes, images, PNG export and a diff-based store. It lists no SVG export, no frames, no rich text and no accessibility statement, and does not say arrows bind to shapes. Too young to build on. Bundle size not measured.
- Weave.js (`@inditextech/weave-sdk` 5.14.0, Apache-2.0, by Inditex). A whiteboard toolkit on Konva plus Yjs, 277 stars, releases almost daily. It pins exact peer versions (konva 10.0.2, yjs 13.6.27) and inherits Konva's missing accessibility. Not measured.
- Plait / Drawnix (MIT). `@plait/core` 0.94.3 published 23 Dec 2026; Drawnix, the app built on it, has 15.2k stars. Mind maps and flowcharts are first class. Docs are thin and still 0.x. Not measured.
- AntV X6 3.1.8 (MIT). 169 kB gzip measured, last release 11 Aug 2026. A JointJS-like SVG diagram library with HTML and React nodes. I did not check which plugins are free in v3 or its accessibility.
- JSON Canvas 1.0 (MIT, 4.1k stars). A file format with no renderer. Worth copying for the stored document shape.

## Ranked shortlist

### 1. React Flow (`@xyflow/react`), with Taskhub's own small JSON as the stored document

It is the lightest real library here at 86 kB gzip, loaded only on the board route. It is MIT with no key. Its nodes are DOM, so a screenshot is an `<img>` with alt text, an SVG is inline SVG and a chart is a component, with keyboard and screen reader support already built in. Attached connectors are native. The document is two flat arrays keyed by id, about 9 kB for 50 items, so an AI chat can add or patch one node by id without touching the rest. That matches "update only the part it means to change" better than any scene format above. Before and after screenshot pairs fit as two image nodes inside a group node (`parentId`).

Main risk: it is a node and edge editor, and a FigJam-style whiteboard needs more. It has no freehand drawing, no arrow that floats free of nodes, no rotation, and text or sticky notes are custom nodes you write. PNG export depends on html-to-image pinned to an old version, and true SVG export is missing. v13 shipped this month with breaking changes from v12, so most examples online and most of what an AI model knows is v12. Keeping the attribution link visible costs nothing; hiding it without subscribing is legal under MIT but against the maintainers' request.

### 2. Hand-written SVG canvas over the same JSON

Zero dependencies, the smallest bundle, and full control of accessibility. SVG export is the DOM itself. The strongest argument is share links: a view-only board can be rendered on the server as plain SVG with no editor code shipped to the visitor. Images, nested SVG and `foreignObject` charts all work natively.

Main risk: scope. Pan, zoom and drag are a day of work. Multi-select, resize handles, snapping, undo and redo, connector routing around boxes, touch and pinch, text editing in place and keyboard movement are the next several weeks, and every bug in them is yours. I would only pick this as the editor if the editing needs stay at "move, add, delete, connect".

A combination is possible because both options share one document: React Flow for the editor, a server-rendered SVG view for share links. That keeps public pages free of the 86 kB as well.

### 3. Excalidraw (`@excalidraw/excalidraw`)

The only MIT option that is a complete whiteboard out of the box: freehand, shapes, bound arrows, images including SVG, frames to act as "screens", built-in PNG and SVG export, and `viewModeEnabled` for read-only links. `convertToExcalidrawElements` accepts a short skeleton format that suits AI output, and models know the format well.

Main risk: weight and accessibility. It costs 368 kB gzip before fonts, about four times React Flow. It renders to canvas, and I found no evidence of screen reader access to board content. The saved scene is about 1 kB per element and puts image bytes inline as base64, which collides with Vercel's 4.5 MB body cap and the 0.5 GB Neon budget unless Taskhub strips `files` and stores images in its existing bytea table. Per-element patching from the API means maintaining `version`, `versionNonce` and `boundElements` on both ends of every arrow correctly. Charts only fit as iframes or pre-rendered images. Stable npm releases come about once a year, and everything has the hand-drawn look.

## Why the rest did not make the list

- tldraw is the best editor technically, with the best accessibility and React components as custom shapes. It fails the user's constraints: 626 kB gzip, and production needs a licence key. The free hobby key is granted at tldraw's discretion for non-commercial projects, shows a watermark, pings their servers and is tied to listed domains. Taskhub tracks the user's paid work, so eligibility is not certain. The licence forbids disabling the key check. If the user accepts those terms it becomes option 1 on features.
- Konva and Fabric draw to canvas. Neither has connectors or any accessibility, and with Konva you keep your own model anyway. For this feature they are a hand-written canvas with 90 to 105 kB added and the accessibility removed.
- JointJS has the right model (SVG, attached links, compact JSON), but the free core lacks selection, pan and zoom, undo, clipboard, keyboard shortcuts and export. Those are in JointJS+ at $2,990 per developer plus $1,490 a year for updates.

## Two points that affect the choice whichever library wins

- Inline SVG supplied by an AI or a user is a script-injection risk on a public share link. Taskhub refuses SVG uploads today (`sniffImage` returns null for SVG in `<repo>/src/server/service/status-and-attachments.test.ts`). Render stored SVG through `<img src>`, where scripts do not run, or sanitise it on the server before inlining. React Flow and a hand-written canvas render whatever markup you hand them.
- Keep image bytes out of the board document in every option and reference them by asset id, served from a route like the existing `/api/v1/tasks/[ref]/attachments/[id]`. With that, a 50-item board is 4 to 9 kB in the two light formats.

## Unverified or weak facts

- Behaviour under Next 16 and Turbopack for every library: not run.
- Excalidraw screen reader support: no documentation found either way.
- tldraw's "WCAG 2.2 AA" is a vendor claim on a marketing page.
- React Flow Pro prices ($169 and $289 a month) are from reactflow.dev today; yearly prices not shown.
- JointJS+ price: $2,990 on jointjs.com's FAQ; resellers list $3,420 to $3,490.
- Bundle sizes of Quickdraw, Weave.js and Plait: not measured.
- JSON sizes: estimates from schemas, as described above.

## Sources

- npm registry metadata, read 24 Dec 2026: https://registry.npmjs.org/tldraw , https://registry.npmjs.org/@excalidraw/excalidraw , https://registry.npmjs.org/@xyflow/react , https://registry.npmjs.org/konva , https://registry.npmjs.org/react-konva , https://registry.npmjs.org/fabric , https://registry.npmjs.org/@joint/core , https://registry.npmjs.org/@joint/react , https://registry.npmjs.org/@antv/x6 , https://registry.npmjs.org/@quickdrawjs/react , https://registry.npmjs.org/@inditextech/weave-sdk , https://registry.npmjs.org/@plait/core
- Weekly downloads: https://api.npmjs.org/downloads/point/last-week/@xyflow/react (same endpoint per package)
- Repo activity: https://api.github.com/repos/tldraw/tldraw , https://api.github.com/repos/excalidraw/excalidraw , https://api.github.com/repos/xyflow/xyflow , https://api.github.com/repos/konvajs/konva , https://api.github.com/repos/fabricjs/fabric.js , https://api.github.com/repos/clientIO/joint , https://api.github.com/repos/quickdrawjs/quickdraw , https://api.github.com/repos/InditexTech/weavejs , https://api.github.com/repos/plait-board/drawnix , https://api.github.com/repos/obsidianmd/jsoncanvas
- tldraw licence and keys: https://tldraw.dev/sdk-features/license-key , https://tldraw.dev/community/license , https://tldraw.dev/pricing , https://tldraw.dev/get-a-license/hobby , https://raw.githubusercontent.com/tldraw/tldraw/main/LICENSE.md
- tldraw assets and accessibility: https://tldraw.dev/installation , https://tldraw.dev/sdk-features/accessibility , https://tldraw.dev/features/composable-primitives/accessibility
- React Flow: https://reactflow.dev/learn/advanced-use/accessibility , https://reactflow.dev/learn/troubleshooting/remove-attribution , https://reactflow.dev/examples/misc/download-image , https://reactflow.dev/whats-new
- Excalidraw fonts and asset path: https://plus.excalidraw.com/docs/sdk/excalidraw/installation
- JointJS: https://www.jointjs.com/license , https://www.jointjs.com/comparison , https://www.jointjs.com/faq
- Konva serialisation: https://konvajs.org/docs/data_and_serialization/Complex_Load.html
- JSON Canvas: https://jsoncanvas.org/spec/1.0/
- Quickdraw: https://github.com/quickdrawjs/quickdraw
- Type-level facts (snapshot shape, bindings, `hideAttribution`, `toObject`, `renderEmbeddable`, supported image types, absence of `aria-` in Konva and Fabric, absence of export functions in `@joint/core`) come from the installed packages under `<scratchpad>`.
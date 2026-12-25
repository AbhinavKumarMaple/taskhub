import { outlineOf, readingOrder, type Box, type ConnectorEnd } from "@/lib/canvas/geometry";
import type { CanvasElement, ConnectorElement, FrameElement } from "@/lib/canvas/types";
import { canvasLayout, connectionLabel, ConnectorLabel, ConnectorPath, CONNECTOR_LABEL_Z, CONNECTOR_Z, ElementBox, elementLabel, layoutConnectors } from "./elements";

/** Who is looking: the signed-in owner, or a visitor on a view or an edit link. */
export type CanvasPageMode = "owner" | "view" | "edit";

/** What a page shows of the canvas row. A share page has no ref. */
export type CanvasHead = { ref: string | null; title: string; description: string; seq: number; archived: boolean };

export type CanvasStaticProps = {
  canvas: CanvasHead;
  /** Every live element, in any order. The view sorts them into reading and paint order itself. */
  elements: readonly CanvasElement[];
  /** URL prefix for images: an element's picture is `<assetBase>/<asset id>`. */
  assetBase: string;
  mode: CanvasPageMode;
  /** True on the owner page: a task chip is a link to the task. Elsewhere it is plain text. */
  taskLinks: boolean;
};

type Placed = Exclude<CanvasElement, ConnectorElement>;

const boxText = (b: Box) => `${b.x},${b.y},${b.w},${b.h}`;

/**
 * The whole canvas as HTML (docs/canvas/SPEC.md 8.1 and 10.1): a synchronous function of its props
 * that loads nothing and uses no hook, so it works in Server Components, in Client Components and in
 * `renderToStaticMarkup`.
 *
 * The HTML order is the reading order and `z-index` gives the paint order. A caller's string (an id,
 * a frame key, a label) is never written to an `id`, `name`, `for` or `class` attribute: DOM ids are
 * `cv-` and a counter, and the element id goes in `data-el`. The page's script reads the `data-`
 * attributes instead of a second copy of the elements.
 */
export function CanvasStatic({ canvas, elements, assetBase, mode, taskLinks }: CanvasStaticProps): React.ReactElement | null {
  const layout = canvasLayout(elements);
  const { byId, bounds } = layout;
  let counter = 0;
  const nextId = () => `cv-${++counter}`;

  const order = readingOrder(elements);
  const frames = order.filter((e): e is FrameElement => e.kind === "frame");
  const frameIds = new Set(frames.map((f) => f.id));
  /** The key of the frame an element belongs to: itself for a frame, null when it is loose. */
  const frameOf = (id: string): string | null => {
    const el = byId.get(id);
    if (!el) return null;
    if (el.kind === "frame") return el.id;
    return el.frame !== null && frameIds.has(el.frame) ? el.frame : null;
  };

  const children = new Map<string | null, Placed[]>();
  const connectors: ConnectorElement[] = [];
  for (const el of order) {
    if (el.kind === "frame") continue;
    if (el.kind === "connector") connectors.push(el);
    else {
      const key = frameOf(el.id);
      children.set(key, [...(children.get(key) ?? []), el]);
    }
  }

  const endOf = (id: string): ConnectorEnd | null => {
    const el = byId.get(id);
    return el && el.kind !== "connector" ? { ...layout.boxOf(el), id, outline: outlineOf(el) } : null;
  };
  const drawn = order.filter((el): el is Exclude<Placed, FrameElement> => el.kind !== "frame" && el.kind !== "connector");
  const geometry = layoutConnectors(
    connectors,
    endOf,
    drawn.map((el) => ({ id: el.id, ...layout.boxOf(el) })),
  );
  /** Connectors are listed with the frame that holds both ends, or in the last section. */
  const listed = new Map<string | null, ConnectorElement[]>();
  const between: ConnectorElement[] = [];
  for (const c of connectors) {
    const from = frameOf(c.from);
    if (from === frameOf(c.to)) listed.set(from, [...(listed.get(from) ?? []), c]);
    else between.push(c);
  }

  const data = (el: CanvasElement, box: Box) => ({
    "data-el": el.id,
    "data-kind": el.kind,
    "data-frame": el.kind === "frame" ? undefined : ((el.kind === "connector" ? frameOf(el.from) : frameOf(el.id)) ?? undefined),
    "data-seq": el.seq,
    "data-by": el.updatedBy,
    "data-label": elementLabel(el, byId),
    "data-locked": el.locked ? "" : undefined,
    "data-box": boxText(box),
  });

  const place = (el: Placed, offset: { x: number; y: number }) => {
    const box = layout.boxOf(el);
    return (
      <div
        key={el.id}
        {...data(el, box)}
        tabIndex={-1}
        className="absolute"
        style={{ left: box.x - offset.x, top: box.y - offset.y, width: box.w, height: box.h, zIndex: layout.stacking.get(el.id) }}
      >
        <ElementBox element={el} semantics="document" assetBase={assetBase} taskLinks={taskLinks} interactive />
      </div>
    );
  };

  const connections = (list: readonly ConnectorElement[] | undefined) => {
    if (!list?.length) return null;
    return (
      <ul aria-label="Connections" className="sr-only">
        {list.map((c) => {
          const a = endOf(c.from);
          const b = endOf(c.to);
          const left = Math.min(a?.x ?? 0, b?.x ?? 0);
          const top = Math.min(a?.y ?? 0, b?.y ?? 0);
          const box = {
            x: left,
            y: top,
            w: Math.max((a?.x ?? 0) + (a?.w ?? 0), (b?.x ?? 0) + (b?.w ?? 0)) - left,
            h: Math.max((a?.y ?? 0) + (a?.h ?? 0), (b?.y ?? 0) + (b?.h ?? 0)) - top,
          };
          return (
            <li key={c.id} {...data(c, box)}>
              {connectionLabel(c, byId)}
            </li>
          );
        })}
      </ul>
    );
  };

  const loose = children.get(null) ?? [];
  const looseId = nextId();
  const betweenId = nextId();

  return (
    <div data-cv-static="" data-seq={canvas.seq} className="flex min-h-0 min-w-0 flex-1 flex-col">
      {canvas.description && (
        <p className="shrink-0 truncate border-b border-border bg-surface px-4 py-1.5 text-xs text-fg-muted" title={canvas.description}>
          {canvas.description}
        </p>
      )}
      <div
        role="region"
        aria-label="Canvas"
        tabIndex={0}
        data-cv-scroll=""
        className="relative min-h-0 flex-1 overflow-auto overscroll-contain bg-bg focus-visible:-outline-offset-2"
      >
        {bounds ? (
          <div className="cv-sizer" style={{ "--cv-w": bounds.w, "--cv-h": bounds.h } as React.CSSProperties}>
            <div className="cv-layer" data-cv-layer="" data-origin={`${bounds.x},${bounds.y}`} data-size={`${bounds.w},${bounds.h}`}>
              {frames.map((frame) => {
                const box = layout.boxOf(frame);
                const headingId = nextId();
                return (
                  <section
                    key={frame.id}
                    aria-labelledby={headingId}
                    {...data(frame, box)}
                    tabIndex={-1}
                    className="absolute"
                    style={{ left: box.x, top: box.y, width: box.w, height: box.h }}
                  >
                    <div className="absolute inset-0" style={{ zIndex: layout.stacking.get(frame.id) }}>
                      <ElementBox element={frame} headingId={headingId} semantics="document" assetBase={assetBase} taskLinks={taskLinks} interactive />
                    </div>
                    {(children.get(frame.id) ?? []).map((el) => place(el, box))}
                    {connections(listed.get(frame.id))}
                  </section>
                );
              })}
              {(loose.length > 0 || listed.has(null)) && (
                <section aria-labelledby={looseId}>
                  <h2 id={looseId} className="sr-only">
                    Not in a frame
                  </h2>
                  {loose.map((el) => place(el, { x: 0, y: 0 }))}
                  {connections(listed.get(null))}
                </section>
              )}
              {between.length > 0 && (
                <section aria-labelledby={betweenId}>
                  <h2 id={betweenId} className="sr-only">
                    Connections between frames
                  </h2>
                  {connections(between)}
                </section>
              )}
              {connectors.length > 0 && (
                <div aria-hidden className="pointer-events-none absolute inset-0" style={{ zIndex: CONNECTOR_Z }}>
                  <svg className="absolute inset-0 overflow-visible" width={bounds.w} height={bounds.h} viewBox={`0 0 ${bounds.w} ${bounds.h}`}>
                    {connectors.map((c) => {
                      const g = geometry.get(c.id);
                      return g ? <ConnectorPath key={c.id} element={c} geometry={g} /> : null;
                    })}
                  </svg>
                </div>
              )}
              {connectors.some((c) => c.label) && (
                <div aria-hidden className="pointer-events-none absolute inset-0" style={{ zIndex: CONNECTOR_LABEL_Z }}>
                  {connectors.map((c) => {
                    const g = geometry.get(c.id);
                    return g?.path ? <ConnectorLabel key={c.id} element={c} geometry={g} /> : null;
                  })}
                </div>
              )}
            </div>
          </div>
        ) : (
          <div className="flex h-full items-center justify-center p-6">
            {/* The static view cannot add anything itself, so it names no key and no drop. Where the
                editor is on, it draws its own empty state with the "Add frame" and "Add image" buttons (8.13). */}
            <p className="max-w-sm text-center text-[13px] text-fg-muted" data-cv-empty="">
              {mode === "view" || canvas.archived ? "Nothing here yet." : mode === "edit" ? "This canvas is empty." : "This canvas is empty. Ask a chat to post here."}
            </p>
          </div>
        )}
      </div>
    </div>
  );
}

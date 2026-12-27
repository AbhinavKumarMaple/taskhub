"use client";

import { X } from "lucide-react";
import { useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { Chip, type ChipTone } from "@/components/ui/chip";
import { Textarea } from "@/components/ui/input";
import { RelTime, Skeleton } from "@/components/ui/misc";
import { cn } from "@/lib/cn";
import type { Box } from "@/lib/canvas/geometry";
import { canCancelRequest, canEditRequest, isFinalRequest, MAX_REQUEST_BODY, MAX_REQUEST_REPLY, MAX_REQUEST_RESOLUTION, requestStatusLine } from "@/lib/canvas/requests";
import { authorText, draftProblem, pinTone, type Reader } from "./request-logic";
import type { RequestTransport, WireRequest } from "./request-transport";
import type { CanvasViewport } from "./request-viewport";
import { TransportError } from "./transport";

/** What a failed call says to the person. */
export const problemText = (e: unknown, fallback: string) => (e instanceof TransportError && e.message ? e.message : fallback);

const TONE: Record<ReturnType<typeof pinTone>, ChipTone> = { waiting: "waiting", todo: "todo", progress: "progress", done: "done", danger: "neutral" };

/** The status of a request as a chip, in the colours the pins use. */
export function RequestStatusChip({ request, reader }: { request: WireRequest; reader: Reader }) {
  const tone = request.status === "declined" ? "danger" : TONE[pinTone(request.status)];
  return (
    <Chip tone={tone} size="xs" dot={!isFinalRequest(request.status)}>
      {requestStatusLine(request, reader)}
    </Chip>
  );
}

// ── A card anchored to something on the canvas ───────────────────────────────

const narrowQuery = "(max-width: 639px)";
function useNarrow(): boolean {
  return useSyncExternalStore(
    (listener) => {
      const mq = window.matchMedia(narrowQuery);
      mq.addEventListener("change", listener);
      return () => mq.removeEventListener("change", listener);
    },
    () => window.matchMedia(narrowQuery).matches,
    () => false,
  );
}

/** Room between a card and what it sits beside: a pin on that corner stays clear of the card. */
const GAP = 16;
const EDGE = 8;
const clamp = (n: number, min: number, max: number) => Math.min(Math.max(min, max), Math.max(min, n));

/**
 * A card beside what it is about (docs/canvas/SPEC.md 15.12): the composer beside the selection, a
 * thread beside its pin. It is not modal: the canvas stays usable. It follows its anchor as the canvas
 * scrolls and zooms, and stays inside the canvas area. Below 640 px it is a sheet at the bottom of the
 * screen. Escape closes it, and with `closeOnOutside` a press elsewhere does too.
 */
export function FloatingCard({
  title,
  anchor,
  viewport,
  onClose,
  closeOnOutside,
  children,
  footer,
}: {
  title: ReactNode;
  /** The box the card sits beside, in window coordinates, or null for the corner of the canvas. */
  anchor: () => Box | null;
  viewport: CanvasViewport;
  onClose: () => void;
  closeOnOutside?: boolean;
  children: ReactNode;
  footer?: ReactNode;
}) {
  const box = useRef<HTMLDivElement>(null);
  const titleId = useId();
  const sheet = useNarrow();
  const live = useRef({ anchor, onClose });
  useEffect(() => {
    live.current = { anchor, onClose };
  });

  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    if (sheet) {
      el.style.left = "";
      el.style.top = "";
      el.style.visibility = "visible";
      return;
    }
    const place = () => {
      const frame = viewport.frame() ?? { x: 0, y: 0, w: window.innerWidth, h: window.innerHeight };
      const a = live.current.anchor();
      const w = el.offsetWidth;
      const h = el.offsetHeight;
      const minX = frame.x + EDGE;
      const maxX = frame.x + frame.w - w - EDGE;
      const minY = Math.max(frame.y, 0) + EDGE;
      const maxY = Math.min(frame.y + frame.h, window.innerHeight) - EDGE - h;
      let x = maxX;
      let y = minY;
      if (a) {
        const right = a.x + a.w + GAP;
        const left = a.x - GAP - w;
        const below = a.y + a.h + GAP;
        const above = a.y - GAP - h;
        y = a.y;
        // Beside the anchor where there is room, else under it or over it. Only then on top of it, at
        // the edge of the canvas that leaves more of it in sight.
        if (right <= maxX) x = right;
        else if (left >= minX) x = left;
        else if (below <= maxY || above >= minY) {
          x = a.x;
          y = below <= maxY ? below : above;
        } else x = a.x + a.w / 2 < frame.x + frame.w / 2 ? maxX : minX;
      }
      el.style.left = `${clamp(x, minX, maxX)}px`;
      el.style.top = `${clamp(y, minY, maxY)}px`;
      el.style.visibility = "visible";
    };
    place();
    const off = viewport.subscribe(place);
    const ro = new ResizeObserver(place);
    ro.observe(el);
    return () => {
      off();
      ro.disconnect();
    };
  }, [sheet, viewport]);

  // As a sheet it stays above the on-screen keyboard. On iOS the keyboard covers the bottom of the
  // page without shrinking it, so a sheet at `bottom: 0` would have its buttons under the keys.
  useLayoutEffect(() => {
    const el = box.current;
    const vv = window.visualViewport;
    if (!el || !sheet || !vv) return;
    const fit = () => {
      const covered = Math.max(0, Math.round(window.innerHeight - vv.height - vv.offsetTop));
      el.style.bottom = `${covered}px`;
      // With the keyboard up there is little room left: the sheet may then take nearly all of it.
      el.style.maxHeight = `${Math.round(vv.height * (covered > 0 ? 0.9 : 0.6))}px`;
    };
    fit();
    vv.addEventListener("resize", fit);
    vv.addEventListener("scroll", fit);
    return () => {
      vv.removeEventListener("resize", fit);
      vv.removeEventListener("scroll", fit);
      el.style.bottom = "";
      el.style.maxHeight = "";
    };
  }, [sheet]);

  // Focus moves into the card once, when it opens.
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    (el.querySelector<HTMLElement>("[data-autofocus]") ?? el).focus({ preventScroll: true });
  }, []);

  useEffect(() => {
    if (!closeOnOutside) return;
    const onDown = (e: PointerEvent) => {
      const target = e.target as Node;
      // A press on a pin is the pin's: it opens its own thread or closes this one.
      if (box.current?.contains(target) || (target instanceof Element && target.closest("[data-rq-pin], dialog, [role='menu']"))) return;
      live.current.onClose();
    };
    document.addEventListener("pointerdown", onDown, true);
    return () => document.removeEventListener("pointerdown", onDown, true);
  }, [closeOnOutside]);

  return (
    <div
      ref={box}
      role="dialog"
      aria-labelledby={titleId}
      tabIndex={-1}
      // What floats over the canvas hides it: an unseen element under this card is not in view (8.18).
      data-cv-covers=""
      onKeyDown={(e) => {
        if (e.key !== "Escape" || e.defaultPrevented) return;
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }}
      style={{ visibility: "hidden" }}
      className={cn(
        "fixed z-40 flex flex-col bg-surface text-fg shadow-[var(--shadow-pop)] outline-none",
        sheet ? "inset-x-0 bottom-0 max-h-[60dvh] rounded-t-xl border-t border-border" : "max-h-[min(560px,calc(100dvh-7rem))] w-[340px] rounded-lg border border-border",
      )}
    >
      <div className="flex h-10 shrink-0 items-center gap-2 border-b border-border pr-1.5 pl-3">
        <h2 id={titleId} className="min-w-0 flex-1 truncate text-[13px] font-semibold">
          {title}
        </h2>
        <button
          type="button"
          onClick={onClose}
          aria-label="Close"
          title="Close"
          className="inline-flex size-7 items-center justify-center rounded-md text-fg-subtle hover:bg-surface-2 hover:text-fg pointer-coarse:size-10"
        >
          <X className="size-4" aria-hidden />
        </button>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto p-3">{children}</div>
      {footer && <div className="flex shrink-0 items-center gap-2 border-t border-border p-3">{footer}</div>}
    </div>
  );
}

// ── The snapshot ─────────────────────────────────────────────────────────────

/** The picture a request carries, read as bytes: on a share link it needs the guest's key, which an `<img>` cannot send. */
function Snapshot({ rt, request }: { rt: RequestTransport; request: WireRequest }) {
  const [state, setState] = useState<{ key: string; url: string | null } | null>(null);
  const key = request.snapshot ? `${request.id}:${request.snapshot.url}` : "";
  useEffect(() => {
    if (!key) return;
    let url: string | null = null;
    let cancelled = false;
    rt.snapshot(request).then(
      (blob) => {
        if (cancelled) return;
        url = blob ? URL.createObjectURL(blob) : null;
        setState({ key, url });
      },
      () => !cancelled && setState({ key, url: null }),
    );
    return () => {
      cancelled = true;
      if (url) URL.revokeObjectURL(url);
    };
    // The request object is new with every list: the picture is read once per request.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [rt, key]);
  if (!request.snapshot) return null;
  const ready = state?.key === key ? state : null;
  if (!ready) return <Skeleton className="h-24 w-full" />;
  if (!ready.url) return <p className="text-xs text-fg-subtle">The picture could not be loaded.</p>;
  return (
    // eslint-disable-next-line @next/next/no-img-element -- canvas pictures are plain images, see docs/canvas/SPEC.md 8.1
    <img src={ready.url} alt="The selection as it looked when the request was sent" className="max-h-40 max-w-full self-start rounded-md border border-border object-contain" />
  );
}

// ── One request with its thread ──────────────────────────────────────────────

const text = "text-[13px] leading-5 break-words whitespace-pre-wrap";

function Note({ children }: { children: ReactNode }) {
  return <p className="text-xs text-fg-muted">{children}</p>;
}

export type RequestThreadProps = {
  request: WireRequest;
  rt: RequestTransport;
  /** Called with the request as an action answered it. */
  onChanged: (r: WireRequest) => void;
  /** Brings elements into view. Given the ids that are still on the canvas. */
  onShow?: (ids: string[]) => void;
  /** The ids on the canvas now. */
  present: ReadonlySet<string>;
  say: (text: string) => void;
  /** Reads the list again. Called when the server says the request is not what this page shows any more. */
  onReload?: () => void;
};

type Mode = "read" | "edit" | "decline" | "cancel";

/**
 * A request as its reader sees it (docs/canvas/SPEC.md 15.12): who asked, about what, the text, the
 * picture, where it stands, the replies, and what this reader may do with it. Every text a person or
 * a chat wrote is drawn as plain text.
 */
export function RequestThread({ request: r, rt, onChanged, onShow, present, say, onReload }: RequestThreadProps) {
  const reader = rt.reader;
  const [mode, setMode] = useState<Mode>("read");
  const [draft, setDraft] = useState("");
  const [reply, setReply] = useState("");
  const [busy, setBusy] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const fieldId = useId();
  const root = useRef<HTMLDivElement>(null);

  const mine = reader === "guest" || r.author.kind === "owner";
  const pending = r.status === "pending_approval";
  const guests = r.author.kind === "guest";
  const canEdit = canEditRequest(r, reader) && (mine || (reader === "owner" && pending));
  const canCancel = canCancelRequest(r) && (reader === "owner" ? !(pending && guests) : true);
  const selection = r.selection.filter((item) => present.has(item.id)).map((item) => item.id);
  const changed = r.changed.elements.filter((id) => present.has(id));

  const act = async (name: string, call: () => Promise<WireRequest>, done: string) => {
    if (busy) return;
    setBusy(name);
    setProblem(null);
    try {
      const next = await call();
      onChanged(next);
      setMode("read");
      say(done);
      return next;
    } catch (e) {
      setProblem(problemText(e, "That did not go through. Try again."));
      // The request changed under this page, for one the guest edited while the owner read it: show it as it is now.
      if (e instanceof TransportError && e.status === 409) onReload?.();
    } finally {
      setBusy(null);
      // The button that was pressed is gone, or was disabled while the call ran, and the browser
      // dropped focus with it, after a refusal as much as after a success. Focus stays in the
      // thread, so Escape still closes its card and a screen reader is not sent back to the top of the page.
      requestAnimationFrame(() => {
        const el = root.current;
        if (el && !el.contains(document.activeElement)) el.focus({ preventScroll: true });
      });
    }
  };

  const startEdit = () => {
    setDraft(r.body);
    setProblem(null);
    setMode("edit");
  };
  const saveEdit = (approve: boolean) => {
    const invalid = draftProblem(draft);
    if (invalid) return setProblem(invalid);
    const body = draft.trim();
    if (approve && rt.approve) void act("approve", () => rt.approve!(r, body === r.body ? undefined : body), "Request approved and sent to the chat");
    else void act("save", () => rt.edit(r, body), "Request changed");
  };
  const sendReply = async () => {
    const body = reply.trim();
    if (!body || !rt.reply) return;
    if (await act("reply", () => rt.reply!(r, body), "Reply sent")) setReply("");
  };

  return (
    <div ref={root} tabIndex={-1} className="flex flex-col gap-2.5 outline-none">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-fg-muted">
        <span className="font-medium text-fg">{authorText(r, reader)}</span>
        <RelTime date={r.createdAt} />
        {reader === "owner" && r.ref && <span className="font-mono text-fg-subtle">{r.ref}</span>}
      </div>
      {reader === "owner" && guests && (
        <Note>
          {r.link ? `Through the link ${r.link.label || "without a label"}${r.link.status === "active" ? "" : ` (${r.link.status === "revoked" ? "turned off" : "expired"})`}.` : "Through a link that is gone."}
          {r.direct ? " Sent straight to the chat, without your approval." : ""}
        </Note>
      )}

      <div className="flex flex-wrap items-center gap-1.5">
        {r.selection.length === 0 ? (
          <Chip tone="outline" size="xs">
            Whole canvas
          </Chip>
        ) : (
          r.selection.map((item) => (
            <Chip key={item.id} tone="outline" size="xs" style={{ maxWidth: "12rem" }} className={cn(!present.has(item.id) && "text-fg-subtle line-through")} title={present.has(item.id) ? item.title || item.id : `${item.title || item.id} is no longer on the canvas`}>
              {item.title || item.id}
            </Chip>
          ))
        )}
        {onShow && selection.length > 0 && (
          <button type="button" onClick={() => onShow(selection)} className="text-xs font-medium text-accent underline underline-offset-2">
            Show on canvas
          </button>
        )}
      </div>

      {mode === "edit" ? (
        <div className="flex flex-col gap-2">
          <label htmlFor={fieldId} className="sr-only">
            Request text
          </label>
          <Textarea
            id={fieldId}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            // The caret starts after the text, where a correction is usually added.
            onFocus={(e) => e.currentTarget.setSelectionRange(e.currentTarget.value.length, e.currentTarget.value.length)}
            maxLength={MAX_REQUEST_BODY}
            rows={4}
            autoFocus
          />
          <div className="flex flex-wrap gap-2">
            {reader === "owner" && pending && guests ? (
              <Button size="sm" variant="primary" loading={busy === "approve"} onClick={() => saveEdit(true)}>
                Approve with this text
              </Button>
            ) : (
              <Button size="sm" variant="primary" loading={busy === "save"} onClick={() => saveEdit(false)}>
                Save
              </Button>
            )}
            <Button size="sm" variant="secondary" disabled={busy !== null} onClick={() => setMode("read")}>
              Cancel
            </Button>
          </div>
        </div>
      ) : (
        <p className={text}>{r.body}</p>
      )}
      {r.edited && mode !== "edit" && <Note>{reader === "owner" ? "You changed this text before approving it." : "The owner changed this text before approving it."}</Note>}

      <Snapshot rt={rt} request={r} />

      <div className="flex flex-col gap-1">
        <div role="status" className="flex flex-wrap items-center gap-1.5">
          <RequestStatusChip request={r} reader={reader} />
          {r.closedAt && <RelTime date={r.closedAt} className="text-xs text-fg-subtle" />}
        </div>
        {reader === "guest" && pending && <Note>The owner reads your request first. The chat sees it once the owner approves it.</Note>}
        {reader === "guest" && r.direct && !pending && <Note>You see where your request stands. What the chat writes about it goes to the owner.</Note>}
        {r.attention && reader === "owner" && <Note>The chat has not read your last reply yet.</Note>}
        {r.resolution && <p className={text}>{r.resolution}</p>}
        {onShow && changed.length > 0 && (
          <button type="button" onClick={() => onShow(changed)} className="self-start text-xs font-medium text-accent underline underline-offset-2">
            Show what changed ({changed.length})
          </button>
        )}
      </div>

      {r.replies.length > 0 && (
        <ul aria-label="Replies" className="flex flex-col gap-2 border-t border-border pt-2.5">
          {r.replies.map((item) => (
            <li key={item.id} className="flex flex-col gap-0.5">
              <p className="flex flex-wrap items-center gap-x-2 text-xs text-fg-muted">
                <span className="font-medium text-fg">{item.kind === "owner" ? (reader === "owner" ? "You" : "The owner") : reader === "guest" ? "The chat" : item.author}</span>
                <RelTime date={item.createdAt} />
              </p>
              <p className={text}>{item.body}</p>
              {item.tasks.length > 0 && <p className="font-mono text-xs text-fg-subtle">{item.tasks.join(", ")}</p>}
            </li>
          ))}
        </ul>
      )}

      {mode === "decline" || mode === "cancel" ? (
        <form
          className="flex flex-col gap-2 border-t border-border pt-2.5"
          onSubmit={(e) => {
            e.preventDefault();
            const reason = draft.trim() || undefined;
            if (mode === "decline" && rt.decline) void act("decline", () => rt.decline!(r, reason), "Request declined");
            else void act("cancel", () => rt.cancel(r, reason), "Request cancelled");
          }}
        >
          {reader === "owner" ? (
            <label htmlFor={fieldId} className="text-xs font-medium text-fg-muted">
              {mode === "decline" ? "Decline this request? You can say why." : "Cancel this request? You can say why."}
            </label>
          ) : (
            // A guest gives no reason, so there is no field for a label to name.
            <p className="text-xs font-medium text-fg-muted">Cancel this request?</p>
          )}
          {reader === "owner" && <Textarea id={fieldId} value={draft} onChange={(e) => setDraft(e.target.value)} maxLength={MAX_REQUEST_RESOLUTION} rows={2} autoFocus />}
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="danger" type="submit" loading={busy === "decline" || busy === "cancel"} autoFocus={reader !== "owner"}>
              {mode === "decline" ? "Decline" : "Cancel request"}
            </Button>
            <Button size="sm" variant="secondary" disabled={busy !== null} onClick={() => setMode("read")}>
              Keep it
            </Button>
          </div>
        </form>
      ) : mode === "read" ? (
        <>
          {reader === "owner" && pending && guests && (
            <div className="flex flex-wrap gap-2 border-t border-border pt-2.5">
              <Button size="sm" variant="primary" loading={busy === "approve"} onClick={() => rt.approve && void act("approve", () => rt.approve!(r), "Request approved and sent to the chat")}>
                Approve
              </Button>
              <Button size="sm" variant="secondary" disabled={busy !== null} onClick={startEdit}>
                Edit, then approve
              </Button>
              <Button
                size="sm"
                variant="ghost"
                disabled={busy !== null}
                onClick={() => {
                  setDraft("");
                  setProblem(null);
                  setMode("decline");
                }}
              >
                Decline
              </Button>
            </div>
          )}
          {rt.reply && !isFinalRequest(r.status) && !pending && (
            <form
              className="flex flex-col gap-2 border-t border-border pt-2.5"
              onSubmit={(e) => {
                e.preventDefault();
                void sendReply();
              }}
            >
              <label htmlFor={`${fieldId}-reply`} className="sr-only">
                Reply to the chat
              </label>
              <Textarea
                id={`${fieldId}-reply`}
                value={reply}
                onChange={(e) => setReply(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
                    e.preventDefault();
                    void sendReply();
                  }
                }}
                maxLength={MAX_REQUEST_REPLY}
                rows={2}
                placeholder="Reply to the chat"
                className="min-h-12"
              />
              <Button size="sm" type="submit" className="self-start" loading={busy === "reply"} disabled={!reply.trim()}>
                Reply
              </Button>
            </form>
          )}
          {((canEdit && !(reader === "owner" && pending && guests)) || canCancel) && (
            <div className="flex flex-wrap gap-2 border-t border-border pt-2.5">
              {canEdit && !(reader === "owner" && pending && guests) && (
                <Button size="sm" variant="secondary" disabled={busy !== null} onClick={startEdit}>
                  Edit
                </Button>
              )}
              {canCancel && (
                <Button
                  size="sm"
                  variant="ghost"
                  disabled={busy !== null}
                  onClick={() => {
                    setDraft("");
                    setProblem(null);
                    setMode("cancel");
                  }}
                >
                  Cancel request
                </Button>
              )}
            </div>
          )}
        </>
      ) : null}

      {problem && (
        <p role="alert" className="text-[13px] text-danger">
          {problem}
        </p>
      )}
    </div>
  );
}

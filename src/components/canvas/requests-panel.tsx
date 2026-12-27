"use client";

import { ChevronRight, MessageSquarePlus } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { RelTime, Skeleton } from "@/components/ui/misc";
import { Sheet } from "@/components/ui/sheet";
import { cn } from "@/lib/cn";
import { presenceLine } from "@/lib/canvas/requests";
import { pluralize } from "@/lib/format";
import { approvalQueue, authorText, filterRequests, requestFilters, requestTitle, sortRequests, targetText, type RequestFilter } from "./request-logic";
import { RequestStatusChip, RequestThread } from "./request-thread";
import type { RequestTransport, WireRequest } from "./request-transport";
import { Segmented } from "./segmented";
import type { RequestsState } from "./use-requests";

export type RequestsPanelProps = {
  open: boolean;
  onClose: () => void;
  rt: RequestTransport;
  state: RequestsState;
  /** The canvas ref on the owner page. A share page has none. */
  canvasRef: string | null;
  /** False where a new request cannot be sent: the canvas is archived or the link has ended. */
  canSend: boolean;
  onAsk: () => void;
  /** Closes the panel and shows these elements on the canvas. */
  onShow: (request: WireRequest, ids: string[]) => void;
  present: ReadonlySet<string>;
  say: (text: string) => void;
};

/** One request of the list: a row that opens its thread under itself. */
function RequestRow({ request, expanded, onToggle, ...thread }: { request: WireRequest; expanded: boolean; onToggle: () => void } & Pick<RequestsPanelProps, "rt" | "present" | "say"> & { onChanged: (r: WireRequest) => void; onShow: (ids: string[]) => void; onReload: () => void }) {
  const bodyId = useId();
  const reader = thread.rt.reader;
  return (
    <li className="py-1">
      <button
        type="button"
        data-rq-row={request.id}
        aria-expanded={expanded}
        aria-controls={expanded ? bodyId : undefined}
        onClick={onToggle}
        className="-mx-2 flex w-[calc(100%+1rem)] items-start gap-1.5 rounded-md px-2 py-1.5 text-left hover:bg-surface-2"
      >
        <ChevronRight className={cn("mt-0.5 size-4 shrink-0 text-fg-subtle transition-transform motion-reduce:transition-none", expanded && "rotate-90")} aria-hidden />
        <span className="flex min-w-0 flex-1 flex-col gap-1">
          <span className="truncate text-[13px] leading-5 font-medium">{requestTitle(request.body)}</span>
          <span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-fg-muted">
            <RequestStatusChip request={request} reader={reader} />
            <span className="truncate">{targetText(request)}</span>
            {reader === "owner" && request.author.kind === "guest" && <span className="truncate">{authorText(request, reader)}</span>}
            <RelTime date={request.updatedAt} className="text-fg-subtle" />
          </span>
        </span>
      </button>
      {expanded && (
        <div id={bodyId} className="mt-1 mb-2 ml-[22px] rounded-md border border-border p-3">
          <RequestThread request={request} {...thread} />
        </div>
      )}
    </li>
  );
}

/**
 * The Requests panel (docs/canvas/SPEC.md 15.12): every request of the canvas for the owner, and a
 * guest's own on a share link. On top, for the owner, what guests sent and what waits for approval.
 * Each row opens its thread in place.
 */
export function RequestsPanel({ open, onClose, rt, state, canvasRef, canSend, onAsk, onShow, present, say }: RequestsPanelProps) {
  const reader = rt.reader;
  const [filter, setFilter] = useState<RequestFilter>("open");
  const [expanded, setExpanded] = useState<string | null>(null);
  const filterId = useId();
  const queueId = useId();
  const listId = useId();
  const box = useRef<HTMLDivElement>(null);
  /** True while the keyboard's place is inside the panel, so that it can be given back when a row moves. */
  const within = useRef(false);

  // An approval moves a row from the queue to the list, and a decline takes it out of Open: the row
  // is drawn again elsewhere and the browser drops focus on the page. It goes back to the row where
  // that is now, or to the filter when the row is no longer listed.
  useEffect(() => {
    const el = box.current;
    if (!open) within.current = false;
    if (!open || !el || !within.current) return;
    const active = document.activeElement;
    if (active && active !== document.body && el.contains(active)) return;
    const row = expanded ? el.querySelector<HTMLElement>(`[data-rq-row="${CSS.escape(expanded)}"]`) : null;
    (row ?? el.querySelector<HTMLElement>('[role="radio"][tabindex="0"]'))?.focus();
  }, [open, expanded, state.requests]);

  const queue = reader === "owner" ? approvalQueue(state.requests) : [];
  const queued = new Set(queue.map((r) => r.id));
  // What waits for approval has its own block on top, so the Open list holds the rest.
  const listed = sortRequests(filterRequests(state.requests, filter)).filter((r) => !(filter === "open" && queued.has(r.id)));
  const filters = requestFilters(reader).map((f) => ({ ...f, label: `${f.label} (${filterRequests(state.requests, f.key).filter((r) => !(f.key === "open" && queued.has(r.id))).length})` }));
  const row = (request: WireRequest) => (
    <RequestRow
      key={request.id}
      request={request}
      expanded={expanded === request.id}
      onToggle={() => setExpanded((id) => (id === request.id ? null : request.id))}
      rt={rt}
      present={present}
      say={say}
      onChanged={state.put}
      onShow={(ids) => onShow(request, ids)}
      onReload={state.reload}
    />
  );

  return (
    <Sheet open={open} onClose={onClose} title="Requests" subtitle={canvasRef ?? undefined} width="min(420px, 100vw)">
      <div
        ref={box}
        className="flex flex-col gap-5"
        onFocus={() => {
          within.current = true;
        }}
        onBlur={(e) => {
          // Focus that goes to another control leaves by its own will. Focus that goes nowhere was dropped.
          if (e.relatedTarget instanceof Node && !e.currentTarget.contains(e.relatedTarget)) within.current = false;
        }}
      >
        <div className="flex flex-col gap-2">
          <Button variant="primary" className="self-start" disabled={!canSend} aria-keyshortcuts="Alt+A" icon={<MessageSquarePlus className="size-3.5" aria-hidden />} onClick={onAsk}>
            Ask the chat
          </Button>
          <p className="flex items-start gap-1.5 text-xs text-fg-muted">
            {reader === "owner" ? (
              <>
                <span aria-hidden className={cn("mt-1 size-2 shrink-0 rounded-full", state.presence?.state === "listening" ? "bg-done" : "bg-border-strong")} />
                <span>
                  {state.presence ? presenceLine(state.presence) : "Checking whether a chat is connected"}
                  {state.presence?.state === "none" ? ". A chat picks it up the next time it works in this Space." : ""}
                </span>
              </>
            ) : (
              <span>
                {state.list === null
                  ? "Select something on the canvas and ask for a change."
                  : state.approval
                    ? "Select something on the canvas and ask for a change. The owner reads each request first."
                    : "Select something on the canvas and ask for a change. It goes straight to the owner's chat."}{" "}
                Only you see the requests you sent from this browser.
              </span>
            )}
          </p>
          {state.failed && (
            <p role="alert" className="text-[13px] text-danger">
              The requests could not be loaded.{" "}
              <button type="button" onClick={state.reload} className="font-medium underline underline-offset-2">
                Try again
              </button>
            </p>
          )}
        </div>

        {queue.length > 0 && (
          <section aria-labelledby={queueId} className="rounded-md border border-waiting/50 px-3 pt-2 pb-1">
            <h3 id={queueId} className="text-[13px] font-semibold text-waiting-fg">
              Waiting for your approval ({queue.length})
            </h3>
            <p className="text-xs text-fg-muted">Guests of a share link wrote these. No chat sees one until you approve it.</p>
            <ul className="pt-1">{queue.map(row)}</ul>
          </section>
        )}

        <section aria-labelledby={listId}>
          <h3 id={listId} className="sr-only">
            {reader === "owner" ? "All requests" : "Your requests"}
          </h3>
          <span id={filterId} className="sr-only">
            Show
          </span>
          <Segmented labelledBy={filterId} value={filter} options={filters} onChange={setFilter} />
          {state.list === null ? (
            state.failed ? null : (
              <div className="flex flex-col gap-2 pt-3" aria-busy="true" aria-label="Loading the requests">
                <Skeleton className="h-12" />
                <Skeleton className="h-12" />
              </div>
            )
          ) : listed.length === 0 ? (
            <p className="pt-3 text-[13px] text-fg-muted">
              {filter === "open"
                ? queue.length
                  ? "Nothing else is open."
                  : "No open requests."
                : filter === "done"
                  ? "No closed requests. Done, declined and cancelled ones are listed here for 90 days."
                  : "You have not sent a request on this canvas."}
            </p>
          ) : (
            <>
              <ul className="divide-y divide-border pt-1.5">{listed.map(row)}</ul>
              <p className="pt-2 text-xs text-fg-subtle">{pluralize(listed.length, "request")}</p>
            </>
          )}
        </section>
      </div>
    </Sheet>
  );
}

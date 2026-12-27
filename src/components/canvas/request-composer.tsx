"use client";

import { Mic, SendHorizontal, Square, X } from "lucide-react";
import { useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { Button } from "@/components/ui/button";
import { Checkbox, Input, Textarea } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/misc";
import { cn } from "@/lib/cn";
import type { Box } from "@/lib/canvas/geometry";
import { GUEST_MAX_ASSET_BYTES, GUEST_NAME_MAX } from "@/lib/canvas/limits";
import { MAX_REQUEST_BODY, presenceLine } from "@/lib/canvas/requests";
import type { ExportScope } from "@/lib/canvas/export/scope";
import type { CanvasElement } from "@/lib/canvas/types";
import type { GuestName } from "./guest-name";
import { askBox, askItems, dictationResult, dictationTyped, draftProblem, startDictation, type Dictation, type RequestRow } from "./request-logic";
import { FloatingCard, problemText } from "./request-thread";
import { newIdempotencyKey, type RequestTransport, type WirePresence, type WireRequest } from "./request-transport";
import type { CanvasViewport } from "./request-viewport";

/** The longer side of the picture a request carries. */
const SNAPSHOT_SIDE = 1200;
/** Under the 1 MB a guest's picture may have, with room for the form around it. The owner's is kept as small. */
const SNAPSHOT_BYTES = GUEST_MAX_ASSET_BYTES - 64 * 1024;
/** How long Send waits for a picture that is still being drawn. */
const SNAPSHOT_WAIT_MS = 4000;
/** The picture is drawn this long after the chips last changed, so taking five chips out draws it once. */
const SNAPSHOT_DELAY_MS = 300;
/** The count of characters shows once this few are left. */
const COUNT_FROM = 500;

// ── Dictation ────────────────────────────────────────────────────────────────

type SpeechAlternative = { transcript: string };
type SpeechResult = { isFinal: boolean; 0: SpeechAlternative };
type SpeechEvent = { resultIndex: number; results: { length: number; [index: number]: SpeechResult } };
type Recognition = {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onresult: ((e: SpeechEvent) => void) | null;
  onerror: ((e: { error: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
};
type RecognitionCtor = new () => Recognition;

/** The browser's speech recognition, or null where it has none. */
function recognitionCtor(): RecognitionCtor | null {
  const w = window as unknown as { SpeechRecognition?: RecognitionCtor; webkitSpeechRecognition?: RecognitionCtor };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
}
const never = () => () => {};
const onMac = () => /mac|iphone|ipad/i.test(navigator.platform);

/**
 * Dictation into the text box (docs/canvas/SPEC.md 15.12). The browser turns speech into text, and
 * the text goes into the box, where it can be corrected before Send. This page records nothing and
 * sends nothing until Send. `get` reads the box and `set` writes it.
 */
function useDictation(get: () => string, set: (text: string) => void) {
  const Ctor = useSyncExternalStore(never, recognitionCtor, () => null);
  const [listening, setListening] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const session = useRef<{ rec: Recognition; state: Dictation } | null>(null);
  const io = useRef({ get, set });
  useEffect(() => {
    io.current = { get, set };
  });
  useEffect(() => () => session.current?.rec.abort(), []);

  const stop = () => session.current?.rec.stop();
  /** Ends it and discards what the browser has not delivered yet, so nothing is written into the box after this. */
  const abort = () => session.current?.rec.abort();
  const start = () => {
    if (!Ctor || session.current) return;
    const rec = new Ctor();
    rec.continuous = true;
    rec.interimResults = true;
    rec.lang = navigator.language || "en-US";
    const s = { rec, state: startDictation(io.current.get()) };
    rec.onresult = (e) => {
      if (session.current !== s) return;
      const next = dictationResult(s.state, e.resultIndex, e.results);
      s.state = next.state;
      io.current.set(next.text);
    };
    rec.onerror = (e) => {
      if (e.error === "not-allowed" || e.error === "service-not-allowed") setProblem("The browser did not allow the microphone. Allow it for this site, or type instead.");
      else if (e.error !== "aborted" && e.error !== "no-speech") setProblem("Dictation stopped. Press the microphone to try again.");
    };
    rec.onend = () => {
      if (session.current?.rec === rec) session.current = null;
      setListening(false);
    };
    setProblem(null);
    try {
      rec.start();
      session.current = s;
      setListening(true);
    } catch {
      setProblem("Dictation could not start.");
    }
  };
  /** The person typed while the browser listens: what follows is added after what they typed. */
  const typed = (value: string) => {
    const s = session.current;
    if (s) s.state = dictationTyped(s.state, value);
  };
  return { available: Ctor !== null, listening, problem, start, stop, abort, typed };
}

/**
 * What the picture of a request about the whole canvas shows. A canvas that is wholly in view is
 * drawn whole. Otherwise only the part in view is drawn: the person asks about what they see, and a
 * large canvas with many images is then not fetched and drawn just for opening the composer.
 */
function wholeScope(rows: readonly RequestRow[], viewport: CanvasViewport): ExportScope {
  const frame = viewport.frame();
  const unit = viewport.toScreen({ x: 0, y: 0, w: 1, h: 1 });
  if (!frame || !(unit.w > 0)) return { kind: "all" };
  const view: Box = { x: (frame.x - unit.x) / unit.w, y: (frame.y - unit.y) / unit.h, w: frame.w / unit.w, h: frame.h / unit.h };
  const inView = (b: Box) => b.x >= view.x && b.y >= view.y && b.x + b.w <= view.x + view.w && b.y + b.h <= view.y + view.h;
  return rows.every((row) => row.kind === "connector" || inView(row.box)) ? { kind: "all" } : { kind: "area", box: view };
}

// ── The composer ─────────────────────────────────────────────────────────────

export type RequestComposerProps = {
  rt: RequestTransport;
  viewport: CanvasViewport;
  /** The rows of the canvas, in canvas coordinates. */
  rows: readonly RequestRow[];
  /** What was selected when the composer opened: the ids of its chips. Empty asks about the whole canvas. */
  initial: readonly string[];
  /** The text, kept by the page so a composer that was closed opens again with it. */
  draft: string;
  onDraft: (text: string) => void;
  /** Owner only: whether a chat is connected. Null while that is not known. */
  presence: WirePresence | null;
  /** Share link only: true when the owner approves first, false when requests go straight to the chat, null while not known. */
  approval: boolean | null;
  /** Share link only: the visitor's name. */
  guest?: GuestName;
  /** The elements of the canvas as they are now, for the picture. */
  loadElements: () => Promise<readonly CanvasElement[]>;
  assetUrl: (id: number) => string;
  credentials: RequestCredentials;
  canvasTitle: string;
  /** Waits for what the editor still has to save. False: the request is not sent, and the page has said why. */
  beforeSend?: () => Promise<boolean>;
  /** `withoutPicture`: the person asked for a picture and it could not be made in time, so the request went without. */
  onSent: (r: WireRequest, info: { withoutPicture: boolean }) => void;
  onClose: () => void;
};

type Picture = { key: string; blob: Blob | null; url: string | null };

/**
 * "Ask the chat" (docs/canvas/SPEC.md 15.12): what the request is about as chips, the text, a
 * microphone where the browser can turn speech into text, a picture of the selection and who will
 * get it. Nothing leaves the page before Send.
 */
export function RequestComposer({ rt, viewport, rows, initial, draft, onDraft, presence, approval, guest, loadElements, assetUrl, credentials, canvasTitle, beforeSend, onSent, onClose }: RequestComposerProps) {
  const [ids, setIds] = useState<readonly string[]>(initial);
  const items = useMemo(() => askItems(ids, rows), [ids, rows]);
  const [idempotencyKey] = useState(newIdempotencyKey);
  const [withPicture, setWithPicture] = useState(true);
  const [picture, setPicture] = useState<Picture | null>(null);
  const [sending, setSending] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [name, setName] = useState(guest?.name ?? "");
  const mac = useSyncExternalStore(never, onMac, () => false);
  const textId = useId();
  const nameId = useId();
  const noteId = useId();
  const body = useRef(draft);
  useEffect(() => {
    body.current = draft;
  });
  const dictation = useDictation(() => body.current, onDraft);

  // The picture is drawn again when the chips change, a moment after the last change, and not at all
  // while the box is unchecked. It is this tab's own: nothing is sent until Send.
  const pictureKey = items.map((item) => item.id).join("\n");
  const drawing = useRef<{ key: string; done: Promise<Blob | null> } | null>(null);
  /** The elements of the canvas, read once for this composer: every redraw uses the same answer. */
  const elementsOnce = useRef<Promise<readonly CanvasElement[]> | null>(null);
  const live = useRef({ loadElements, assetUrl, credentials, canvasTitle, rows, viewport });
  useEffect(() => {
    live.current = { loadElements, assetUrl, credentials, canvasTitle, rows, viewport };
  });
  useEffect(() => {
    if (!withPicture) return;
    const stopped = new AbortController();
    let url: string | null = null;
    let settle: (blob: Blob | null) => void = () => {};
    const done = new Promise<Blob | null>((resolve) => (settle = resolve));
    drawing.current = { key: pictureKey, done };
    const draw = async () => {
      try {
        const { loadElements, assetUrl, credentials, canvasTitle, rows, viewport } = live.current;
        const elements = await (elementsOnce.current ??= loadElements());
        if (stopped.signal.aborted) return null;
        const wanted = pictureKey ? pictureKey.split("\n") : [];
        const { renderSnapshot } = await import("./export/run-export");
        const made = await renderSnapshot({
          elements,
          // With nothing selected the picture is what is in view, not a drawing of a canvas of any size.
          scope: wanted.length ? { kind: "selection", ids: wanted } : wholeScope(rows, viewport),
          theme: document.documentElement.classList.contains("dark") ? "dark" : "light",
          assetUrl,
          credentials,
          title: canvasTitle,
          maxSide: SNAPSHOT_SIDE,
          maxBytes: SNAPSHOT_BYTES,
          signal: stopped.signal,
        });
        return made?.blob ?? null;
      } catch {
        // A failed read of the elements is tried again with the next drawing.
        elementsOnce.current = null;
        return null;
      }
    };
    const timer = setTimeout(() => {
      void draw().then((blob) => {
        settle(blob);
        if (stopped.signal.aborted) return;
        url = blob ? URL.createObjectURL(blob) : null;
        setPicture({ key: pictureKey, blob, url });
      });
    }, SNAPSHOT_DELAY_MS);
    return () => {
      stopped.abort();
      clearTimeout(timer);
      settle(null);
      if (url) URL.revokeObjectURL(url);
    };
  }, [pictureKey, withPicture]);
  const ready = picture?.key === pictureKey ? picture : null;

  const send = async () => {
    if (sending) return;
    const invalid = draftProblem(draft);
    if (invalid) return setProblem(invalid);
    // Abort, not stop: a stop still delivers the last phrase, which would change the text while it is being sent.
    dictation.abort();
    setSending(true);
    setProblem(null);
    try {
      if (beforeSend && !(await beforeSend())) return;
      if (guest && name.trim() !== (guest.name ?? "")) guest.save(name);
      let snapshot: Blob | undefined;
      // The box is checked and a picture was not already known to be impossible: the person expects one to go.
      const wanted = withPicture && !(ready !== null && ready.url === null);
      if (wanted) {
        const job = drawing.current;
        const blob = job?.key === pictureKey ? await Promise.race([job.done, new Promise<null>((resolve) => setTimeout(() => resolve(null), SNAPSHOT_WAIT_MS))]) : null;
        snapshot = blob ?? undefined;
      }
      onSent(await rt.create({ body: draft.trim(), elements: items.map((item) => item.id), idempotencyKey, snapshot }), { withoutPicture: wanted && !snapshot });
    } catch (e) {
      setProblem(problemText(e, "The request was not sent. Try again."));
    } finally {
      setSending(false);
    }
  };

  const anchor = (): Box | null => {
    const box = askBox(items.map((item) => item.id), rows);
    return box ? viewport.toScreen(box) : null;
  };
  const left = MAX_REQUEST_BODY - [...draft].length;
  const receiver =
    rt.reader === "owner"
      ? presence
        ? presenceLine(presence)
        : "Checking whether a chat is connected"
      : approval === null
        ? "Your request goes to the owner of this canvas."
        : approval
          ? "The owner reads your request first, then sends it to the chat."
          : "Your request goes straight to the owner's chat.";

  return (
    <FloatingCard
      title="Ask the chat"
      anchor={anchor}
      viewport={viewport}
      onClose={onClose}
      footer={
        <>
          <Button variant="primary" loading={sending} icon={<SendHorizontal className="size-3.5" aria-hidden />} onClick={() => void send()} className="pointer-coarse:h-10">
            Send
          </Button>
          <Button variant="secondary" disabled={sending} onClick={onClose} className="pointer-coarse:h-10">
            Cancel
          </Button>
          <span className="min-w-0 flex-1 truncate text-right text-xs text-fg-subtle pointer-coarse:hidden">{mac ? "Cmd" : "Ctrl"}+Enter sends</span>
        </>
      }
    >
      <div className="flex flex-col gap-3">
        <ul aria-label="About" className="flex max-h-24 flex-wrap gap-1.5 overflow-y-auto">
          {items.length === 0 ? (
            <li className="inline-flex h-6 items-center rounded-full border border-border px-2 text-xs font-medium text-fg-muted">Whole canvas</li>
          ) : (
            items.map((item) => (
              <li key={item.id} className="inline-flex h-6 max-w-full items-center rounded-full bg-accent-soft pl-2 text-xs font-medium text-accent-soft-fg pointer-coarse:h-9">
                <span className="max-w-44 truncate" title={item.label}>
                  {item.label}
                </span>
                <button
                  type="button"
                  aria-label={`Remove ${item.label}`}
                  title="Remove"
                  onClick={() => setIds((list) => list.filter((id) => id !== item.id))}
                  className="inline-flex h-full w-6 items-center justify-center rounded-r-full hover:text-fg pointer-coarse:w-9"
                >
                  <X className="size-3" aria-hidden />
                </button>
              </li>
            ))
          )}
        </ul>

        {guest && (
          <div className="flex flex-col gap-1.5">
            <label htmlFor={nameId} className="text-xs font-medium text-fg-muted">
              Your name
            </label>
            <Input id={nameId} value={name} onChange={(e) => setName(e.target.value)} maxLength={GUEST_NAME_MAX} autoComplete="nickname" placeholder="Guest" />
          </div>
        )}

        <div className="flex flex-col gap-1.5">
          <label htmlFor={textId} className="sr-only">
            What should change
          </label>
          <Textarea
            id={textId}
            value={draft}
            onChange={(e) => {
              dictation.typed(e.target.value);
              onDraft(e.target.value);
              if (problem) setProblem(null);
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
                e.preventDefault();
                void send();
              }
            }}
            maxLength={MAX_REQUEST_BODY}
            rows={4}
            placeholder="What should change?"
            aria-describedby={dictation.available ? noteId : undefined}
            autoFocus
          />
          <div className="flex min-h-8 items-center gap-2">
            {dictation.available && (
              <Button
                size="md"
                variant="secondary"
                aria-pressed={dictation.listening}
                icon={dictation.listening ? <Square className="size-3 fill-current text-danger" aria-hidden /> : <Mic className="size-3.5" aria-hidden />}
                onClick={dictation.listening ? dictation.stop : dictation.start}
                className="pointer-coarse:h-10"
              >
                {dictation.listening ? "Stop" : "Dictate"}
              </Button>
            )}
            <span role="status" className="min-w-0 flex-1 text-xs text-fg-muted">
              {dictation.listening ? "Listening. Your words appear in the box." : ""}
            </span>
            {left <= COUNT_FROM && <span className={cn("shrink-0 text-xs tabular-nums", left <= 0 ? "text-danger" : "text-fg-subtle")}>{left.toLocaleString("en-US")} left</span>}
          </div>
          {dictation.available && (
            <p id={noteId} className="text-xs text-fg-subtle">
              Dictation sends your voice to your browser&apos;s speech service to turn it into text. No recording is kept, and nothing is sent to the chat until you press Send.
            </p>
          )}
          {dictation.problem && (
            <p role="alert" className="text-xs text-danger">
              {dictation.problem}
            </p>
          )}
        </div>

        <div className="flex items-start gap-3">
          <div className="flex h-16 w-24 shrink-0 items-center justify-center overflow-hidden rounded-md border border-border bg-surface-2">
            {!withPicture && !ready ? (
              <span className="px-1 text-center text-[11px] text-fg-subtle">No picture</span>
            ) : !ready ? (
              <Skeleton className="size-full rounded-none" />
            ) : ready.url ? (
              // eslint-disable-next-line @next/next/no-img-element -- a picture this tab drew itself, from a blob URL
              <img src={ready.url} alt="The selection as it will be sent" className={cn("size-full object-contain", !withPicture && "opacity-40")} />
            ) : (
              <span className="px-1 text-center text-[11px] text-fg-subtle">No picture</span>
            )}
          </div>
          <div className="flex min-w-0 flex-1 flex-col gap-1">
            <Checkbox checked={withPicture && ready?.url !== null} disabled={ready !== null && ready.url === null} onChange={(e) => setWithPicture(e.target.checked)} label="Send a picture of this" />
            <p className="text-xs text-fg-subtle">{ready && !ready.url ? "A picture could not be made. The chat still gets the elements." : withPicture ? "The chat sees what you see." : "No picture is sent. The chat still gets the elements."}</p>
          </div>
        </div>

        <p className="flex items-start gap-1.5 text-xs text-fg-muted">
          {rt.reader === "owner" && <span aria-hidden className={cn("mt-1 size-2 shrink-0 rounded-full", presence?.state === "listening" ? "bg-done" : "bg-border-strong")} />}
          <span>{receiver}</span>
        </p>

        {problem && (
          <p role="alert" className="text-[13px] text-danger">
            {problem}
          </p>
        )}
      </div>
    </FloatingCard>
  );
}

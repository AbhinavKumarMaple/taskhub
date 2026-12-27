"use client";

import {
  Archive,
  ArrowLeft,
  BarChart3,
  CheckCheck,
  ChevronLeft,
  ChevronRight,
  Columns2,
  Download,
  Frame,
  Hand,
  History,
  Image as ImageIcon,
  Keyboard,
  LayoutGrid,
  Link2,
  ListTree,
  MessageSquare,
  MessageSquarePlus,
  Monitor,
  Moon,
  MoreHorizontal,
  MousePointer2,
  PanelRight,
  Pencil,
  Redo2,
  RotateCcw,
  Share2,
  Spline,
  Square,
  StickyNote,
  Sun,
  Undo2,
  X,
} from "lucide-react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { startTransition, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import type { archiveCanvasAction, createCanvasAction, renameCanvasAction, restoreCanvasAction } from "@/app/(app)/canvases/actions";
import { EditableTitle, useUnsavedWarning } from "@/components/content/editable";
import { useActionRunner } from "@/components/content/use-action";
import { ThemeToggle, useTheme, type ThemePref } from "@/components/theme";
import { Button, buttonClass } from "@/components/ui/button";
import { Chip, SpaceChip } from "@/components/ui/chip";
import { Dialog } from "@/components/ui/dialog";
import { DropdownMenu, type MenuItem } from "@/components/ui/dropdown-menu";
import { Kbd, Tooltip } from "@/components/ui/misc";
import { useToast } from "@/components/ui/toast";
import { cn } from "@/lib/cn";
import { contentBounds, type Box, type Point } from "@/lib/canvas/geometry";
import { isFinalRequest } from "@/lib/canvas/requests";
import { stepUnseen } from "@/lib/canvas/seen";
import { canvasHref, href } from "@/lib/nav";
import type { SpaceRef } from "@/lib/types";
import type { CanvasHead, CanvasPageMode } from "./canvas-static";
import { CanvasSwitcher, type SwitcherCanvas } from "./canvas-switcher";
import { arrivalText, byChat, CanvasView, hashTarget, useCanvasView, useSeqPolling, type Arrival, type ViewApi } from "./canvas-view";
import { AreaPicker } from "./export/area-picker";
import { DEFAULT_EXPORT_PREFS, ExportDialog, type ExportPreset, type ExportPrefs } from "./export/export-dialog";
import { FloatingMenu } from "./floating-menu";
import { GuestNameButton, GuestNameDialog, useGuestName } from "./guest-name";
import { useCanvasImages, type CanvasImages } from "./image-usage";
import { OutlinePanel, type OutlineEditing } from "./outline-panel";
import { INSPECTOR_PREF_KEY, inspectorIsCollapsed, inspectorShows, OUTLINE_PREF_KEY, outlineIsOpen, outlineToggled, panelShortcut, readPanelPref, unseenShortcut } from "./panel-logic";
import { useReadSelection } from "./read-selection";
import { RequestComposer } from "./request-composer";
import { ReadSelectionBar, RequestLayer } from "./request-layer";
import { canAsk, clickSelection, defaultAskTarget, pinsOf, requestShortcut, requestTitle, shareModeText, type RequestRow } from "./request-logic";
import { FloatingCard, RequestThread } from "./request-thread";
import { requestTransportFor, type WireRequest } from "./request-transport";
import { useCanvasViewport } from "./request-viewport";
import { RequestsPanel } from "./requests-panel";
import { ShareDialog, type LinkCounts } from "./share-dialog";
import { SidePanel } from "./side-panel";
import { transportFor, type CanvasTransport, type RequestsMarker, type ShareState, type TransportSpec } from "./transport";
import { useReadRequests, useRequests } from "./use-requests";
import { VersionsPanel } from "./versions-panel";
import { ZoomControl } from "./zoom-control";

export { ZoomControl };

export type CanvasShellProps = {
  canvas: CanvasHead;
  mode: CanvasPageMode;
  /** How this page reaches the server. The shell builds the transport from it. */
  transport: TransportSpec;
  /** The canvas id on the owner page, the share id on a share page: the suffix of this page's localStorage keys. */
  viewKey: string;
  /** URL prefix for images, the same one the static view got. */
  assetBase: string;
  /** Owner page only. */
  space?: SpaceRef;
  /**
   * Owner page only: the Server Actions of the canvas itself. The owner page passes them in, so the
   * share page's bundle holds no reference to an owner action.
   */
  actions?: CanvasActions;
  /** Owner page only: the folder of this canvas ("" for none) and the canvases of its Space that are not archived, for the switcher beside the title. */
  switcher?: { folder: string; canvases: SwitcherCanvas[] };
  /** Owner page only: what the Share button shows. */
  links?: { active: number; edit: number };
  /** Owner page only: the size and the number of the images this canvas uses, for the outline's footer. */
  images?: CanvasImages;
  /** Share page only: the link's mode and expiry, as the server computed them. */
  share?: ShareState;
  /** The static view, rendered on the server for the same canvas. */
  children: React.ReactNode;
};

export type CanvasActions = {
  rename: typeof renameCanvasAction;
  archive: typeof archiveCanvasAction;
  restore: typeof restoreCanvasAction;
  create: typeof createCanvasAction;
};

/** The editor chunk. Only its type is named here: the code arrives through `loadEditor`. */
type EditorModule = typeof import("./editor/canvas-editor");
type EditorController = import("./editor/canvas-editor").EditorController;
type EditorSnapshot = import("./editor/canvas-editor").EditorSnapshot;

/**
 * The shell calls this inside an effect, never through `next/dynamic`, so React Flow is downloaded
 * only where the editor is wanted: not in Read mode, not on a view link, not on any other page (8.1).
 */
const loadEditor = (): Promise<EditorModule> => import("./editor/canvas-editor");

const READ_MODE_KEY = "canvas.mode";
const ANNOUNCE_KEY = "canvas.announce";
const TEN_MINUTES = 600;
/** The width of a panel beside the canvas, as `SidePanel` sets it. */
const PANEL_WIDTH = 280;
/** How long the inspector waits for the second click of a double click on what it would cover. */
const DOUBLE_CLICK_MS = 500;
const outlineId = "cv-outline";
const inspectorId = "cv-inspector";
/** How long leaving the editor waits for a save that is on its way. */
const SAVE_WAIT_MS = 2500;
/** The requests marker the editor's feed brought counts as current for this long: a little over one poll of the page. */
const FEED_MARKER_FRESH_MS = 15_000;

// ── Small hooks ──────────────────────────────────────────────────────────────

const storeListeners = new Set<() => void>();
function subscribeStored(listener: () => void) {
  storeListeners.add(listener);
  window.addEventListener("storage", listener);
  return () => {
    storeListeners.delete(listener);
    window.removeEventListener("storage", listener);
  };
}

/** A string kept on this device. The server and the first client render see `fallback`. */
function useStored(key: string, fallback: string): [string, (value: string) => void] {
  const value = useSyncExternalStore(
    subscribeStored,
    () => {
      try {
        return localStorage.getItem(key) ?? fallback;
      } catch {
        return fallback;
      }
    },
    () => fallback,
  );
  const set = (next: string) => {
    try {
      localStorage.setItem(key, next);
    } catch {
      // Not remembered, and that is all.
    }
    for (const l of storeListeners) l();
  };
  return [value, set];
}

/** The panel choices as this page read them, by key: one read per page load, then only this page's own writes. */
const panelPrefs = new Map<string, string>();
const panelPrefListeners = new Set<() => void>();
function subscribePanelPref(listener: () => void) {
  panelPrefListeners.add(listener);
  return () => void panelPrefListeners.delete(listener);
}

/**
 * A remembered panel choice. Unlike `useStored` it does not follow other tabs: a panel collapsed in
 * one window must not move the canvas under the pointer in another. A new page load reads it afresh.
 */
function usePanelPref(key: string): [string, (value: string) => void] {
  const value = useSyncExternalStore(
    subscribePanelPref,
    () => {
      let v = panelPrefs.get(key);
      if (v === undefined) {
        try {
          v = localStorage.getItem(key) ?? "";
        } catch {
          v = "";
        }
        panelPrefs.set(key, v);
      }
      return v;
    },
    () => "",
  );
  const set = (next: string) => {
    panelPrefs.set(key, next);
    try {
      localStorage.setItem(key, next);
    } catch {
      // Not remembered, and that is all.
    }
    for (const l of panelPrefListeners) l();
  };
  return [value, set];
}

function useMediaQuery(query: string): boolean {
  return useSyncExternalStore(
    (listener) => {
      const mq = window.matchMedia(query);
      mq.addEventListener("change", listener);
      return () => mq.removeEventListener("change", listener);
    },
    () => window.matchMedia(query).matches,
    () => false,
  );
}

const noop = () => () => {};
const noEditor = () => null;

/** The editor's snapshot, or null while there is no editor. */
function useEditorSnapshot(controller: EditorController | null): EditorSnapshot | null {
  return useSyncExternalStore(controller ? controller.subscribe : noop, controller ? controller.getSnapshot : noEditor, noEditor);
}

/** What the static view had in focus, for the editor to take over (8.3 step 5). */
function focusOf(root: HTMLElement | null): { id: string } | "canvas" | null {
  const active = document.activeElement;
  if (!root || !(active instanceof HTMLElement) || !root.contains(active)) return null;
  const id = active.closest<HTMLElement>("[data-el]")?.dataset.el;
  return id !== undefined ? { id } : "canvas";
}

/** The tools before the editor has taken over: the same column, with nothing to press yet (8.3 step 5). */
function ToolRailPlaceholder() {
  const icons = [MousePointer2, Hand, Frame, StickyNote, Square, Spline, ImageIcon, Columns2, BarChart3];
  const button = "inline-flex size-8 shrink-0 items-center justify-center rounded-md text-fg-muted opacity-40 pointer-coarse:size-10";
  return (
    <div role="toolbar" aria-label="Tools" aria-orientation="vertical" aria-busy className="relative z-30 flex w-11 shrink-0 flex-col items-center gap-1 overflow-y-auto border-r border-border bg-surface py-1.5 pointer-coarse:w-12">
      {icons.map((Icon, i) => (
        <button key={i} type="button" disabled aria-label="Loading the tools" className={button}>
          <Icon className="size-4" aria-hidden />
        </button>
      ))}
      <div className="min-h-2 flex-1" />
      {[Undo2, Redo2].map((Icon, i) => (
        <button key={i} type="button" disabled aria-label="Loading the tools" className={button}>
          <Icon className="size-4" aria-hidden />
        </button>
      ))}
    </div>
  );
}
/** False on the server and during hydration, true after: for text that depends on the visitor's clock. */
const useMounted = () => useSyncExternalStore(noop, () => true, () => false);

type LinkEnd = { phase: "ok" } | { phase: "ending"; at: number } | { phase: "ended" };

/**
 * Counts a share link down from the seconds the server gave (8.11), never from the visitor's clock:
 * ten minutes before the end the page warns, and at the end the canvas is replaced.
 */
function useLinkEnd(seconds: number | null | undefined, since: number): LinkEnd {
  const [end, setEnd] = useState<LinkEnd>({ phase: "ok" });
  useEffect(() => {
    if (seconds === null || seconds === undefined) return;
    const left = () => seconds - (performance.now() - since) / 1000;
    const timers: ReturnType<typeof setTimeout>[] = [];
    const update = () => {
      const s = left();
      setEnd(s <= 0 ? { phase: "ended" } : s <= TEN_MINUTES ? { phase: "ending", at: Date.now() + s * 1000 } : { phase: "ok" });
    };
    timers.push(setTimeout(update, 0));
    // setTimeout holds at most about 24 days.
    const max = 2 ** 31 - 1;
    if (left() > TEN_MINUTES) timers.push(setTimeout(update, Math.min(max, (left() - TEN_MINUTES) * 1000 + 50)));
    if (left() > 0) timers.push(setTimeout(update, Math.min(max, left() * 1000 + 50)));
    return () => timers.forEach(clearTimeout);
  }, [seconds, since]);
  return end;
}

// ── Top bar parts ────────────────────────────────────────────────────────────

const barButton = (pressed = false, className?: string) =>
  cn(buttonClass(pressed ? "secondary" : "ghost", "md", cn("pointer-coarse:h-10 pointer-coarse:min-w-10", pressed && "bg-surface-2 text-fg", className)));

/**
 * "3 unseen changes" (8.18): what this browser has not looked at on this canvas. The count goes to
 * the next one, the arrow before it to the previous one, and the double tick marks them all as seen,
 * which the page lets the person undo.
 */
function UnseenChip({ count, onStep, onMarkAll }: { count: number; onStep: (dir: 1 | -1) => void; onMarkAll: () => void }) {
  const side = "inline-flex h-full items-center hover:text-fg pointer-coarse:min-w-8 pointer-coarse:justify-center";
  return (
    <span role="group" aria-label="Unseen changes" className="inline-flex h-6 shrink-0 items-center rounded-full bg-accent-soft text-xs font-medium text-accent-soft-fg pointer-coarse:h-10">
      <button
        type="button"
        onClick={() => onStep(-1)}
        aria-label="Previous unseen change"
        aria-keyshortcuts="Alt+Shift+N"
        title="Previous unseen change (Alt+Shift+N)"
        className={cn(side, "rounded-l-full pr-0.5 pl-1.5")}
      >
        <ChevronLeft className="size-3.5" aria-hidden />
      </button>
      <button
        type="button"
        onClick={() => onStep(1)}
        aria-keyshortcuts="Alt+N"
        title="Next unseen change (Alt+N)"
        className="inline-flex h-full items-center gap-0.5 px-0.5 hover:underline"
      >
        <span>
          {count} unseen
          <span className="@max-7xl:sr-only"> {count === 1 ? "change" : "changes"}</span>
          <span className="sr-only">. Go to the next one</span>
        </span>
        {/* In a narrow bar the count alone is the way forward: the save status beside the chip needs the room. */}
        <ChevronRight className="size-3.5 @max-7xl:hidden" aria-hidden />
      </button>
      <span aria-hidden className="mx-0.5 h-3 w-px bg-current opacity-25 @max-7xl:hidden" />
      <button type="button" onClick={onMarkAll} aria-label="Mark all as seen" title="Mark all as seen" className={cn(side, "rounded-r-full pr-2 pl-1")}>
        <CheckCheck className="size-3.5" aria-hidden />
      </button>
    </span>
  );
}

const THEME_ORDER: ThemePref[] = ["light", "dark", "system"];
const THEME_NAMES: Record<ThemePref, string> = { light: "Light", dark: "Dark", system: "System" };
const THEME_ICONS = { light: Sun, dark: Moon, system: Monitor };

/** The theme switch as one button, for a bar too narrow for the three-part control. Each press takes the next theme. */
function ThemeButton({ className }: { className?: string }) {
  const { pref, setPref } = useTheme();
  const next = THEME_ORDER[(THEME_ORDER.indexOf(pref) + 1) % THEME_ORDER.length];
  const Icon = THEME_ICONS[pref];
  const name = `Theme: ${THEME_NAMES[pref]}. Switch to ${THEME_NAMES[next]}`;
  return (
    <button type="button" aria-label={name} title={name} onClick={() => setPref(next)} className={buttonClass("ghost", "md", cn("pointer-coarse:size-10", className), true)}>
      <Icon className="size-4" aria-hidden />
    </button>
  );
}

const SHORTCUTS: [string, string][] = [
  ["Tab", "Move through links, images, comparisons and charts"],
  ["Arrow keys, Page Up, Page Down, Home, End", "Scroll, with the canvas focused"],
  ["Ctrl or Cmd with the wheel, or a pinch", "Zoom around the pointer"],
  ["Enter", "Open the focused image or comparison"],
  ["Plus, Minus", "Zoom an open image"],
  ["Escape", "Close an image, a dialog or a panel"],
  ["F6, Shift+F6", "Move between the top bar, the outline and the canvas"],
  ["Alt+O", "Show or hide the outline"],
  ["Alt+N, Alt+Shift+N", "Go to the next or the previous unseen change"],
  ["Click, Shift+click, drag", "Select elements to ask the chat about. Escape clears the selection."],
  ["Shift+Enter", "Add the focused element to the selection, or take it out"],
  ["Alt+A, Alt+R", "Ask the chat about the selection, and open the list of requests"],
  ["Outline: arrow keys, Home, End, letters", "Move through the tree. Enter goes to the element."],
  ["Outline: Shift+F10 on a frame", "Export that frame"],
  ["Cmd+Shift+E, Ctrl+Shift+E", "Export the whole canvas, a frame or an area"],
  ["Alt+T", "Go to the newest notification"],
];

function ShortcutsDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  return (
    <Dialog open={open} onClose={onClose} title="Shortcuts" size="md">
      <dl className="grid grid-cols-[minmax(0,2fr)_minmax(0,3fr)] gap-x-4 gap-y-2 pb-3 text-[13px]">
        {SHORTCUTS.map(([keys, what]) => (
          <div key={keys} className="contents">
            <dt className="flex flex-wrap items-start gap-1">
              {keys.split(", ").map((k) => (
                <Kbd key={k} className="h-auto min-h-[18px] py-px">
                  {k}
                </Kbd>
              ))}
            </dt>
            <dd className="text-fg-muted">{what}</dd>
          </div>
        ))}
      </dl>
    </Dialog>
  );
}

function expiryText(iso: string, local: boolean): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  const text = d.toLocaleString("en-GB", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit", ...(local ? {} : { timeZone: "UTC" }) });
  return local ? text : `${text} UTC`;
}

const EDGE_CLASS: Record<NonNullable<Arrival["offscreen"]>, string> = {
  top: "top-3 left-1/2 -translate-x-1/2",
  bottom: "bottom-3 left-1/2 -translate-x-1/2",
  left: "top-1/2 left-3 -translate-y-1/2",
  right: "top-1/2 right-3 -translate-y-1/2",
};

// ── The shell ────────────────────────────────────────────────────────────────

/**
 * The client shell around a canvas (docs/canvas/SPEC.md 8.3): top bar, panels, zoom, polling and the
 * chip for what this browser has not seen yet. The owner page and the share page both use it. It shows the static view the
 * server rendered. The editor's parts are slots: the Read and Edit choice, the load state and the
 * places for the tool rail, the inspector and the save status are here for build unit 7.
 */
export function CanvasShell({ canvas, mode, transport: spec, viewKey, assetBase, space, actions, switcher, links, images, share, children }: CanvasShellProps) {
  const owner = mode === "owner";
  const ref = canvas.ref ?? "";
  const router = useRouter();
  const toast = useToast();
  const { run } = useActionRunner();
  // Keyed on the values: the server sends a new `spec` object with every refresh.
  const specKey = spec.kind === "owner" ? spec.ref : spec.token;
  /** The marker of the requests as the editor's change feed last brought it, when, and for which canvas or link. */
  const feedMarker = useRef<{ key: string; at: number; marker: RequestsMarker } | null>(null);
  const transport = useMemo(() => {
    const base = transportFor(spec.kind === "owner" ? { kind: "owner", ref: specKey } : { kind: "share", token: specKey });
    const changes: CanvasTransport["changes"] = async (since) => {
      const feed = await base.changes(since);
      if (feed.requests) feedMarker.current = { key: specKey, at: Date.now(), marker: feed.requests };
      return feed;
    };
    return { ...base, changes };
  }, [spec.kind, specKey]);

  const requestTransport = useMemo(() => requestTransportFor(spec.kind === "owner" ? { kind: "owner", ref: specKey } : { kind: "share", token: specKey }), [spec.kind, specKey]);
  /** Whether this page has requests at all (section 15): the owner's page, and a link that can ask or edit. */
  const hasRequests = owner || (share !== undefined && share.frozen !== true && (share.mode === "ask" || share.mode === "edit"));

  // What an action on this page changed, shown until the server's own props catch up.
  const [local, setLocal] = useState<{ title?: string; archived?: boolean; from: CanvasHead } | null>(null);
  const override = local && local.from.title === canvas.title && local.from.archived === canvas.archived ? local : null;
  const title = override?.title ?? canvas.title;
  const archived = override?.archived ?? canvas.archived;
  const [linkCounts, setLinkCounts] = useState<LinkCounts | null>(null);
  const counts = linkCounts ?? links ?? { active: 0, edit: 0 };

  // The lists of canvases show what is unseen here, for the owner's canvases only: a share page has no list.
  const view = useCanvasView(viewKey, canvas.seq, { indexed: owner });
  const mounted = useMounted();
  const guest = useGuestName();

  // ── Panels ──
  const wide = useMediaQuery("(min-width: 1280px)");
  const beside = useMediaQuery("(min-width: 1024px)");
  const narrow = useMediaQuery("(max-width: 767px)");
  // Both panels are remembered per browser, for every canvas. The server and the first client render
  // know neither the width nor what is stored, so both panels start closed and nothing flashes open.
  const [outlineStored, setOutlineStored] = usePanelPref(OUTLINE_PREF_KEY);
  const [inspectorStored, setInspectorStored] = usePanelPref(INSPECTOR_PREF_KEY);
  /** What this page chose for the outline by itself, or by hand below 1024 px: not remembered. */
  const [outlineSession, setOutlineSession] = useState<boolean | null>(null);
  const outlineOpen = outlineIsOpen({ session: outlineSession, pref: readPanelPref(outlineStored), wide, beside });
  const inspectorCollapsed = inspectorIsCollapsed(readPanelPref(inspectorStored), wide);
  const [onlyChanged, setOnlyChanged] = useState(false);
  const [versionsOpen, setVersionsOpen] = useState(false);
  const [shareOpen, setShareOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [announceStored, setAnnounceStored] = useStored(ANNOUNCE_KEY, "on");
  const announce = announceStored !== "off";
  const [said, setSaid] = useState<{ text: string; at: number } | null>(null);
  const say = (text: string) => setSaid({ text, at: Date.now() });

  // ── The editor's slot (8.3 and 8.14) ──
  const [readMode, setReadMode] = useStored(READ_MODE_KEY, "edit");
  const area = useRef<HTMLDivElement>(null);
  /** Whether this screen can hold the editor. Measured once, when the page loads. */
  const [roomy, setRoomy] = useState<boolean | null>(null);
  useEffect(() => {
    const el = area.current;
    if (!el) return;
    const ro = new ResizeObserver(() => {
      const w = el.clientWidth;
      setRoomy((known) => known ?? (w >= 768 || (window.matchMedia("(pointer: fine)").matches && w >= 480)));
      ro.disconnect();
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const mayEdit = mode !== "view" && !archived;
  const [linkDead, setLinkDead] = useState(false);
  const [editor, setEditor] = useState<{ module: EditorModule | null; controller: EditorController | null; failed: boolean; attempt: number }>({
    module: null,
    controller: null,
    failed: false,
    attempt: 0,
  });
  // A link that ended is not loaded into an editor any more. An editor that is open stays, to say what was lost with the link.
  const wantsEditor = mayEdit && roomy === true && readMode !== "read" && (!linkDead || editor.controller !== null);
  /** What the editor calls back into, as the page has it now. */
  const host = useRef<{ toast: typeof toast.toast; say: (text: string) => void; showInspector: () => void; exportRequest: (preset: ExportPreset) => void; askRequest: () => void }>({
    toast: () => {},
    say: () => {},
    showInspector: () => {},
    exportRequest: () => {},
    askRequest: () => {},
  });
  const viewStore = view.store;
  useEffect(() => {
    if (!wantsEditor || editor.controller || editor.failed) return;
    let cancelled = false;
    (editor.module ? Promise.resolve(editor.module) : loadEditor()).then(
      (module) => {
        if (cancelled) return;
        const controller = module.createEditor({
          transport,
          mode,
          viewKey,
          source: canvas.ref ?? viewKey,
          host: {
            toast: (t) => host.current.toast(t),
            say: (t) => host.current.say(t),
            showInspector: () => host.current.showInspector(),
            exportRequest: (ask) => host.current.exportRequest(ask),
            askRequest: () => host.current.askRequest(),
          },
          seen: viewStore.seen,
        });
        setEditor((e) => ({ ...e, module, controller }));
      },
      () => !cancelled && setEditor((e) => ({ ...e, failed: true })),
    );
    return () => {
      cancelled = true;
    };
  }, [wantsEditor, editor.module, editor.controller, editor.failed, editor.attempt, transport, mode, viewKey, canvas.ref, viewStore]);
  const controller = wantsEditor ? editor.controller : null;
  useEffect(() => {
    if (!controller) return;
    controller.start();
    return () => controller.stop();
  }, [controller]);
  useEffect(() => controller?.setGuest(mode === "edit" ? guest : undefined));
  const es = useEditorSnapshot(controller);
  useUnsavedWarning(es?.unsaved === true);

  // The editor takes the place of the static view once its first state is there, and not while a
  // lightbox or a dialog is open (8.3 step 5). It starts from the view and the focus the static view has then.
  const [swap, setSwap] = useState<{ controller: EditorController; viewport: { x: number; y: number; zoom: number }; focus: { id: string; select?: boolean } | "canvas" | null } | null>(null);
  /** The hash of the URL opens its element once, with the first editor of this page. */
  const hashOpened = useRef(false);
  const ready = es?.ready === true;
  useEffect(() => {
    if (!controller || !ready || swap?.controller === controller) return;
    const attempt = () => {
      if (document.querySelector("dialog[open]")) return;
      clearInterval(timer);
      const named = hashOpened.current ? null : hashTarget(window.location.hash);
      hashOpened.current = true;
      setSwap({ controller, viewport: viewStore.viewport(), focus: named?.kind === "el" ? { id: named.id, select: true } : focusOf(view.root.current) });
    };
    const timer = setInterval(attempt, 100);
    const first = requestAnimationFrame(attempt);
    return () => {
      clearInterval(timer);
      cancelAnimationFrame(first);
    };
  }, [controller, ready, swap, viewStore, view.root]);
  const live = controller && es && swap?.controller === controller ? { controller, es, swap } : null;
  const editing = live !== null;

  // With the editor on, the change feed does the polling and nothing renders the static view again.
  // The marker of the requests comes with that feed. Only when the feed has gone quiet (an idle tab
  // polls it less and less) does this poll read the marker itself: one cheap read, and none where the page has no requests.
  const pollTransport = useMemo<CanvasTransport>(() => {
    if (!editing) return transport;
    const seq = async () => {
      const shown = { seq: canvas.seq, archived: canvas.archived };
      if (!hasRequests) return shown;
      // The editor's own feed carries the marker. While that feed is polling, this poll asks the server nothing.
      const fed = feedMarker.current;
      if (fed && fed.key === specKey && Date.now() - fed.at < FEED_MARKER_FRESH_MS) return { ...shown, requests: fed.marker };
      if (requestTransport.pulse) return { ...shown, requests: await requestTransport.pulse() };
      const now = await transport.seq();
      return { ...shown, share: now.share, requests: now.requests };
    };
    return { ...transport, seq };
  }, [editing, transport, requestTransport, hasRequests, canvas.seq, canvas.archived, specKey]);
  const poll = useSeqPolling(pollTransport, canvas, share ?? null);
  const linkEnd = useLinkEnd(poll.share?.expiresInSeconds, poll.shareAt);
  const gone = poll.gone || linkEnd.phase === "ended" || (es?.gone ?? null) !== null;
  if (linkEnd.phase === "ended" && !linkDead) setLinkDead(true);
  // The editor learns that the link ended as it would from the server: what was typed and not saved is offered for copying (8.11).
  useEffect(() => {
    if (linkEnd.phase === "ended") controller?.linkEnded();
  }, [linkEnd.phase, controller]);

  const { zoom, rows, changed, arrival } = live ? live.es : view.snapshot;
  const api: ViewApi = live ? live.controller : view.api;
  const imageUsage = useCanvasImages(ref, owner ? images : undefined, rows);
  const selectedKey = live ? live.es.selected.join("\n") : "";
  /** Which selection the inspector was opened for, or closed for, by hand. */
  const [inspector, setInspector] = useState<{ opened: string | null; closed: string | null }>({ opened: null, closed: null });
  /**
   * True while the inspector waits to open. Beside the canvas it takes the right 280 px of the canvas
   * area. A click on an element there would put the panel under the pointer, and the second click of a
   * double click would land on the panel and never open the element's text (8.6).
   */
  const [inspectorHeld, setInspectorHeld] = useState(false);
  const holdTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(holdTimer.current), []);
  const wouldOpen = live !== null && !gone && inspectorShows({ selectedKey, beside, collapsed: inspectorCollapsed, ...inspector });
  const inspectorOpen = wouldOpen && !inspectorHeld;
  const holdInspector = (e: React.PointerEvent) => {
    const box = area.current?.getBoundingClientRect();
    if (!live || !beside || inspectorCollapsed || inspectorOpen || !box || e.button !== 0 || e.clientX < box.right - PANEL_WIDTH) return;
    if (!(e.target instanceof Element) || e.target.closest(".react-flow__node, .react-flow__edge") === null) return;
    const { controller: held } = live;
    setInspectorHeld(true);
    const release = () => {
      // A text that the second click opened is typed first, and a drag is finished first.
      const now = held.getSnapshot();
      if (now.editing || now.nodes.some((n) => n.dragging)) holdTimer.current = setTimeout(release, 200);
      else setInspectorHeld(false);
    };
    clearTimeout(holdTimer.current);
    holdTimer.current = setTimeout(release, DOUBLE_CLICK_MS);
  };

  // ── Export (8.19) ──
  /** The Export dialog, with what it opened on. `n` makes each opening a new dialog. */
  const [exporting, setExporting] = useState<{ preset: ExportPreset; view: Box | null; n: number } | null>(null);
  const [exportPrefs, setExportPrefs] = useState<ExportPrefs>(DEFAULT_EXPORT_PREFS);
  /** True while the pointer drags the area to export over the canvas. */
  const [pickingArea, setPickingArea] = useState(false);
  /** What had the focus when the dialog was asked for: where focus goes back to after the area was dragged. */
  const exportOpener = useRef<HTMLElement | null>(null);
  /** A point of the window in canvas coordinates, in the editor and on the static view alike. */
  const toCanvas = (client: Point): Point => {
    // Not on the grid: the exported area is the rectangle that was dragged, to the pixel.
    if (live) return live.controller.canvasPoint(client, true);
    const rect = view.root.current?.querySelector<HTMLElement>("[data-cv-scroll]")?.getBoundingClientRect();
    const v = viewStore.viewport();
    return rect && v.zoom > 0 ? { x: (client.x - rect.left - v.x) / v.zoom, y: (client.y - rect.top - v.y) / v.zoom } : client;
  };
  /** The part of the canvas on screen. */
  const viewBox = (): Box | null => {
    const rect = (live ? area.current?.querySelector<HTMLElement>("[data-cv-editor]") : view.root.current?.querySelector<HTMLElement>("[data-cv-scroll]"))?.getBoundingClientRect();
    if (!rect || rect.width <= 0 || rect.height <= 0) return null;
    const a = toCanvas({ x: rect.left, y: rect.top });
    const b = toCanvas({ x: rect.right, y: rect.bottom });
    return { x: a.x, y: a.y, w: b.x - a.x, h: b.y - a.y };
  };
  const openExport = (preset: ExportPreset = {}) => {
    if (gone || pickingArea || document.querySelector("dialog[open]")) return;
    const active = document.activeElement;
    exportOpener.current = active instanceof HTMLElement && active !== document.body ? active : null;
    const shown = viewBox();
    setExporting((e) => ({ preset, view: shown, n: (e?.n ?? 0) + 1 }));
  };
  /** After the drag, or its cancel: back to the dialog, with focus first returned to where the dialog came from. */
  const endAreaPick = (box: Box | null) => {
    setPickingArea(false);
    if (exportOpener.current?.isConnected) exportOpener.current.focus({ preventScroll: true });
    else api.focusCanvas();
    if (!box) say("Export area cancelled");
    const shown = viewBox();
    setExporting((e) => ({ preset: { scope: "area", area: box }, view: shown, n: (e?.n ?? 0) + 1 }));
  };

  // ── Requests (section 15) ──
  /** Whether a new request can be sent from this page now. */
  const asks = !gone && canAsk({ owner, archived, share: poll.share ?? share ?? null });
  const requests = useRequests(hasRequests ? requestTransport : null, poll.requests, say);
  const { read: readRequests, markRead } = useReadRequests(viewKey);
  const [requestsOpen, setRequestsOpen] = useState(false);
  /** The request whose thread is open beside its pin. */
  const [thread, setThread] = useState<string | null>(null);
  /** The composer, with what it opened on. `n` makes each opening a new composer. */
  const [composer, setComposer] = useState<{ ids: string[]; n: number } | null>(null);
  /** The text of a request that is being written: it stays when the composer is closed and opened again. */
  const [draft, setDraft] = useState("");
  /** The static view's own menu, at a point of the screen. */
  const [readMenu, setReadMenu] = useState<Point | null>(null);
  /** When the page opened: a closed request shows its pin for a week from when it closed. */
  const [openedAt] = useState(() => Date.now());
  const viewport = useCanvasViewport(area, editing, viewStore);
  const liveElements = live?.es.elements;
  /** The rows with their boxes in canvas coordinates, in the editor and on the static view alike. */
  const requestRows = useMemo<RequestRow[]>(() => {
    const origin = liveElements ? (contentBounds([...liveElements.values()]) ?? { x: 0, y: 0 }) : viewStore.contentOrigin();
    return rows.map((row) => ({ id: row.id, kind: row.kind, frame: row.frame, label: row.label, box: { x: row.box.x + origin.x, y: row.box.y + origin.y, w: row.box.w, h: row.box.h } }));
  }, [rows, liveElements, viewStore]);
  const present = useMemo(() => new Set(requestRows.map((row) => row.id)), [requestRows]);
  const pins = useMemo(() => (gone ? [] : pinsOf(requests.requests, requestRows, readRequests, openedAt)), [gone, requests.requests, requestRows, readRequests, openedAt]);
  // Selection without editing: in Read mode and on a link that can ask. The editor has its own.
  const readSel = useReadSelection({ enabled: asks && !editing && !pickingArea, root: view.root, rows: () => requestRows, toCanvas, onMenu: setReadMenu });
  const readSelected = readSel.selected.filter((id) => present.has(id));
  const openRequest = thread === null ? null : (requests.requests.find((r) => r.id === thread) ?? null);

  /** Opens the composer on the selection, or on the frame in view when nothing is selected, or on the whole canvas. */
  const openAsk = (ids?: readonly string[]) => {
    if (!asks || pickingArea) return;
    const picked = ids ?? (live ? live.es.selected : readSelected);
    const about = picked.length ? picked : defaultAskTarget(requestRows, viewBox());
    setRequestsOpen(false);
    setThread(null);
    setReadMenu(null);
    setComposer((c) => ({ ids: [...about], n: (c?.n ?? 0) + 1 }));
  };
  const closeComposer = () => {
    setComposer(null);
    api.focusCanvas();
  };
  const requestSent = (r: WireRequest, info: { withoutPicture: boolean } = { withoutPicture: false }) => {
    requests.put(r);
    setComposer(null);
    setDraft("");
    readSel.set([]);
    const text =
      r.status === "pending_approval"
        ? "Request sent. It waits for the owner's approval."
        : requests.presence?.state === "none"
          ? "Request sent. It waits until a chat is connected."
          : requests.presence?.state === "recent"
            ? "Request sent. A chat sees it on its next call."
            : "Request sent to the chat";
    // The box was checked and the picture was not ready in time: the person is told it did not go.
    const full = info.withoutPicture ? `${text.replace(/\.$/, "")}. Sent without the picture.` : text;
    toast.success(full);
    say(full);
    api.focusCanvas();
  };
  /** Closes the open thread. A closed request that was read loses its pin, so focus then goes to the canvas. */
  const closeThread = (refocus = true) => {
    if (thread === null) return;
    const closed = openRequest !== null && isFinalRequest(openRequest.status);
    const pin = document.querySelector<HTMLElement>(`[data-rq-pin="${thread}"]`);
    if (closed) markRead(thread);
    setThread(null);
    if (!refocus) return;
    if (pin && !closed) pin.focus({ preventScroll: true });
    else api.focusCanvas();
  };
  const togglePin = (id: string) => {
    if (thread === id) return closeThread();
    closeThread(false);
    setComposer(null);
    setThread(id);
  };
  /** From the panel: the panel closes, the elements come into view and the request's thread opens beside its pin. */
  const showRequest = (r: WireRequest, ids: string[]) => {
    setRequestsOpen(false);
    setComposer(null);
    api.reveal(ids);
    setThread(r.id);
  };
  const toggleRequests = () => {
    if (!hasRequests || gone) return;
    setRequestsOpen((open) => !open);
  };

  useEffect(() => {
    host.current = {
      toast: toast.toast,
      say,
      showInspector: () => {
        const key = controller?.getSnapshot().selected.join("\n") ?? "";
        setInspector({ opened: key, closed: null });
        // Below 1024 px one panel is open at a time.
        if (!beside) setOutlineSession(false);
      },
      exportRequest: openExport,
      askRequest: () => openAsk(),
    };
  });
  /**
   * Before the page lets the editor go: waits for a save that is on its way. False, with a toast, when
   * changes are still not saved: the editor then stays, with its status line and its retries (9.5).
   */
  const editorSaved = async () => {
    if (!controller || (await controller.settled(SAVE_WAIT_MS))) return true;
    toast.toast({ title: "Your changes are not saved yet", description: "Stay in Edit until the status says Saved." });
    return false;
  };
  const chooseMode = async (next: "read" | "edit") => {
    if (next === readMode) return;
    if (next === "read" && !(await editorSaved())) return;
    setReadMode(next);
    // A new visit to Edit starts from the server's state, and Read shows what the editor saved.
    setEditor((e) => ({ ...e, controller: null }));
    if (next === "read") startTransition(() => router.refresh());
  };

  // ── Actions ──
  const rename = async (next: string) => {
    if (!actions) return null;
    const r = await run(() => actions.rename(ref, { title: next }, { refresh: false }), { errorTitle: "Could not rename" });
    if (r) setLocal({ title: r.title, archived, from: canvas });
    return r;
  };
  const setArchived = async (next: boolean) => {
    if (!actions || (next && !(await editorSaved()))) return;
    const r = await run(() => (next ? actions.archive(ref, { refresh: false }) : actions.restore(ref, { refresh: false })), {
      success: `${ref} ${next ? "archived" : "restored"}`,
      errorTitle: next ? "Could not archive" : "Could not restore",
    });
    if (r) setLocal({ title, archived: next, from: canvas });
    if (r) setEditor((e) => ({ ...e, controller: null }));
    if (r && next) startTransition(() => router.refresh());
  };
  const copyLink = async () => {
    const url = `${window.location.origin}${canvasHref(ref)}`;
    try {
      await navigator.clipboard.writeText(url);
      toast.success("Link copied");
      say("Link copied");
    } catch {
      toast.toast({ title: "Copy this link", description: url, durationMs: 15000 });
    }
  };
  const tidy = async () => {
    if (live) return live.controller.layout();
    try {
      view.store.ownWrite((await transport.ops([{ op: "layout" }])).seq);
      router.refresh();
      say("Frames tidied");
    } catch {
      toast.error("The frames could not be tidied");
    }
  };
  /** A link was turned off together with the images added through it: the canvas changed by this tab's own hand. */
  const imagesRemoved = async () => {
    if (live) return live.controller.ownChange();
    try {
      view.store.ownWrite((await transport.seq()).seq);
    } catch {
      // The refresh below still shows the canvas without them.
    }
    router.refresh();
  };
  const titleBox = useRef<HTMLDivElement>(null);
  /** The unseen element the chip or the keys went to last: the next step starts after it. */
  const unseenAt = useRef<string | null>(null);
  /** Goes to the next unseen element in reading order, or the previous one, and says which it is. */
  const stepToUnseen = (dir: 1 | -1) => {
    if (gone) return;
    const id = stepUnseen(rows.map((row) => row.id), changed, unseenAt.current, dir);
    const row = id === null ? undefined : rows.find((r) => r.id === id);
    if (!row || !api.showUnseen(row.id)) return say("No unseen changes");
    unseenAt.current = row.id;
    say(`Unseen change: ${row.label}${row.by ? `, by ${row.by}` : ""}. ${changed.size} unseen in all.`);
  };
  const markAllSeen = () => {
    const n = changed.size;
    const undo = api.markAllSeen();
    unseenAt.current = null;
    say("All changes marked as seen");
    // One press cleared every mark: it can be taken back while the toast shows.
    if (undo && n > 0) {
      toast.toast({
        title: `${n} ${n === 1 ? "change" : "changes"} marked as seen`,
        action: { label: "Undo", onAction: () => say(undo() ? "Marked as unseen again" : "The canvas has changed since. Nothing was undone.") },
      });
    }
  };
  /** The outline shown or hidden by hand: remembered while it sits beside the canvas. */
  const setOutline = (open: boolean) => {
    const next = outlineToggled(open, beside);
    if (next.pref) setOutlineStored(next.pref);
    setOutlineSession(next.session);
  };
  const closeOutline = () => {
    setOutline(false);
    api.focusCanvas();
  };
  const inPanel = (id: string) => document.getElementById(id)?.contains(document.activeElement) === true;
  /** The toggle and Alt+O. Focus goes to the canvas only when it would be lost with the panel. */
  const toggleOutline = () => {
    if (!outlineOpen) setOutline(true);
    else if (inPanel(outlineId)) closeOutline();
    else setOutline(false);
  };
  /** The inspector's toggle, its Collapse button and Alt+I. Collapsed, it does not open on selection. */
  const setInspectorCollapsed = (collapsed: boolean) => {
    setInspectorStored(collapsed ? "closed" : "open");
    if (collapsed && inPanel(inspectorId)) live?.controller.focusCanvas();
    setInspector({ opened: null, closed: null });
    say(collapsed ? "Inspector collapsed" : selectedKey === "" ? "Inspector on. It opens when you select something." : "Inspector on");
  };
  const activate = (id: string) => {
    // In the editor Enter selects the element and shows it, and focus stays in the tree (8.9).
    if (!(live ? live.controller.showElement(id) : api.focusElement(id))) toast.toast("That element is no longer on this canvas.");
    else if (narrow) setOutlineSession(false);
  };
  const outlineEditing: OutlineEditing | undefined = live
    ? {
        selected: new Set(live.es.selected),
        onSelect: (ids, how) => live.controller.select(ids, how === "only" ? {} : how === "toggle" ? { toggle: true } : { add: true }),
        onMenu: (id, at) => {
          if (!live.controller.getSnapshot().selected.includes(id)) live.controller.select([id]);
          live.controller.openMenu(at);
        },
        onDelete: live.controller.removeSelection,
        onEdit: (id) => {
          live.controller.showElement(id);
          live.controller.activate(id);
        },
      }
    : asks
      ? {
          // Read mode: the tree picks what a request is about, and changes nothing.
          selected: new Set(readSelected),
          onSelect: (ids, how) => readSel.set(how === "only" ? ids : ids.reduce<string[]>((all, id) => (how === "add" && all.includes(id) ? all : clickSelection(all, id, true)), [...readSelected])),
          onMenu: (id, at) => {
            if (!readSelected.includes(id)) readSel.set([id]);
            setReadMenu(at);
          },
          onDelete: () => {},
          onEdit: (id) => void api.focusElement(id),
        }
      : undefined;

  // A hash that names an element which is gone: say so once for that hash (edge case 133).
  useEffect(() => {
    if (view.store.takeMissingTarget()) toast.toast("That element is no longer on this canvas.");
  }, [view.store, view.snapshot, toast]);

  const shell = useRef<HTMLDivElement>(null);
  const showInspectorToggle = wantsEditor && beside && !gone && !editor.failed;
  // Alt+O and Alt+I, from wherever the focus is, except where the key types a character.
  const panelKeys = useRef({ outline: () => {}, inspector: () => {}, hasInspector: false, export: () => {}, unseen: (() => {}) as (dir: 1 | -1) => void, ask: () => {}, requests: () => {} });
  useEffect(() => {
    panelKeys.current = {
      outline: toggleOutline,
      inspector: () => setInspectorCollapsed(!inspectorCollapsed),
      hasInspector: showInspectorToggle,
      export: () => openExport(),
      unseen: stepToUnseen,
      ask: () => openAsk(),
      requests: toggleRequests,
    };
  });
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // Cmd or Ctrl with Shift+E opens the Export dialog (8.19), under the same rules as the panel keys.
      if ((e.metaKey || e.ctrlKey) && e.shiftKey && !e.altKey && e.key.toLowerCase() === "e") {
        if (e.defaultPrevented || document.querySelector("dialog[open]")) return;
        if (e.target instanceof Element && e.target.closest('input, textarea, select, [contenteditable="true"]')) return;
        e.preventDefault();
        panelKeys.current.export();
        return;
      }
      // Alt+N and Alt+Shift+N step through what is unseen (8.18), under the same rules.
      const step = unseenShortcut(e);
      if (step) {
        if (e.defaultPrevented || document.querySelector("dialog[open]")) return;
        if (e.target instanceof Element && e.target.closest('input, textarea, select, [contenteditable="true"]')) return;
        e.preventDefault();
        panelKeys.current.unseen(step === "next" ? 1 : -1);
        return;
      }
      // Alt+A asks the chat about the selection and Alt+R opens the list of requests (section 15).
      const request = requestShortcut(e);
      if (request) {
        if (e.defaultPrevented || document.querySelector("dialog[open]")) return;
        if (e.target instanceof Element && e.target.closest('input, textarea, select, [contenteditable="true"]')) return;
        e.preventDefault();
        panelKeys.current[request === "ask" ? "ask" : "requests"]();
        return;
      }
      const panel = panelShortcut(e);
      if (!panel || e.defaultPrevented || document.querySelector("dialog[open]")) return;
      if (e.target instanceof Element && e.target.closest('input, textarea, select, [contenteditable="true"]')) return;
      if (panel === "inspector" && !panelKeys.current.hasInspector) return;
      e.preventDefault();
      panelKeys.current[panel]();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);
  // F6 and Shift+F6 move between the regions (10.2), from wherever the focus is on the page: after a
  // load it is on nothing, and a key pressed then never passes through the canvas.
  useEffect(() => {
    const moveRegion = (e: KeyboardEvent) => {
      if (e.key !== "F6" || e.defaultPrevented || !shell.current || document.querySelector("dialog[open]")) return;
      const regions = [...shell.current.querySelectorAll<HTMLElement>("[data-cv-region]")];
      if (!regions.length) return;
      e.preventDefault();
      const at = regions.findIndex((r) => r.contains(document.activeElement));
      const next = regions[at === -1 ? (e.shiftKey ? regions.length - 1 : 0) : (at + (e.shiftKey ? -1 : 1) + regions.length) % regions.length];
      const target =
        next.querySelector<HTMLElement>('[role="treeitem"][tabindex="0"], [data-cv-scroll], [data-cv-editor]') ??
        next.querySelector<HTMLElement>('a[href], button:not([disabled]), input:not([disabled]), [tabindex="0"]');
      target?.focus();
    };
    document.addEventListener("keydown", moveRegion);
    return () => document.removeEventListener("keydown", moveRegion);
  }, []);

  const liveText = said && said.at > (arrival?.at ?? 0) ? said.text : announce && arrival ? arrivalText(arrival) : "";
  const shownTitle = live && live.es.title && live.es.title !== canvas.title && !override ? live.es.title : title;
  const shareLabel = counts.edit > 0 ? "Shared, can edit" : "Share";
  const shareName = `Share, ${counts.active} active ${counts.active === 1 ? "link" : "links"}${counts.edit ? `, ${counts.edit} can edit` : ""}`;
  const shareState = poll.share;

  const requestsName = `Requests, ${requests.open} open${requests.pending ? `, ${requests.pending} waiting for your approval` : ""}`;
  const requestsBadge = requests.pending || requests.open;

  const menu: MenuItem[] = [
    ...(narrow
      ? ([
          { label: outlineOpen ? "Hide outline" : "Outline", icon: <ListTree />, onSelect: toggleOutline },
          { label: "Versions", icon: <History />, onSelect: () => setVersionsOpen(true) },
          { label: shareLabel, icon: <Share2 />, onSelect: () => setShareOpen(true) },
          ...(asks ? [{ label: "Ask the chat", icon: <MessageSquarePlus />, onSelect: () => openAsk() }] : []),
          { label: requestsBadge ? `Requests (${requestsBadge})` : "Requests", icon: <MessageSquare />, onSelect: () => setRequestsOpen(true) },
          ...(mayEdit && roomy ? [{ label: readMode === "read" ? "Edit" : "Read", icon: <Pencil />, onSelect: () => void chooseMode(readMode === "read" ? "edit" : "read") }] : []),
          "separator",
        ] satisfies MenuItem[])
      : []),
    { label: "Rename", icon: <Pencil />, disabled: archived, onSelect: () => titleBox.current?.querySelector("button")?.click() },
    { label: "Copy link to canvas", icon: <Link2 />, onSelect: () => void copyLink() },
    { label: "Export…", icon: <Download />, disabled: gone, onSelect: () => openExport() },
    { label: "Tidy frames", icon: <LayoutGrid />, disabled: archived, onSelect: () => void tidy() },
    { label: "Shortcuts", icon: <Keyboard />, onSelect: () => (live ? live.controller.openDialog({ kind: "shortcuts" }) : setShortcutsOpen(true)) },
    "separator",
    archived
      ? { label: "Restore", icon: <RotateCcw />, onSelect: () => void setArchived(false) }
      : { label: "Archive", icon: <Archive />, onSelect: () => void setArchived(true) },
  ];

  const chip = changed.size > 0 && !gone ? <UnseenChip count={changed.size} onStep={stepToUnseen} onMarkAll={markAllSeen} /> : null;
  // The edge chip points at what arrived off screen and is still unseen. Once it was looked at, the chip goes.
  const arrivedUnseen = arrival?.offscreen && !gone ? arrival.ids.filter((id) => changed.has(id)) : [];
  // A link that died while the page was open has no expiry left to state.
  const frozenLine =
    !owner && !gone && shareState?.frozen ? `Frozen copy${shareState.frozenAt ? ` from ${expiryText(shareState.frozenAt, mounted).replace(/,.*$/, "")}` : ""}` : null;
  const expiryLine = !owner && !gone && shareState?.expiresAt ? `Link expires ${expiryText(shareState.expiresAt, mounted)}` : null;
  const modeText = shareModeText(shareState?.mode ?? "view");
  const readMenuItems: MenuItem[] = [
    { label: "Ask the chat", icon: <MessageSquarePlus />, hint: "Alt+A", onSelect: () => openAsk() },
    ...(readSelected.length === 1 && rows.find((row) => row.id === readSelected[0])?.kind === "frame"
      ? ([{ label: "Export frame…", icon: <Download />, onSelect: () => openExport({ scope: "frame", frame: readSelected[0] }) }] satisfies MenuItem[])
      : []),
    ...(readSelected.length ? (["separator", { label: "Clear selection", hint: "Esc", onSelect: () => readSel.set([]) }] satisfies MenuItem[]) : []),
  ];

  return (
    <div
      ref={shell}
      className={cn("relative flex flex-col bg-bg", owner ? "-m-6 h-[calc(100%+3rem)]" : "h-dvh")}
    >
      <button
        type="button"
        onClick={api.focusCanvas}
        className="sr-only focus:not-sr-only focus:absolute focus:top-2 focus:left-2 focus:z-50 focus:rounded-md focus:bg-surface focus:px-3 focus:py-1.5 focus:text-[13px] focus:font-medium focus:shadow-[var(--shadow-pop)]"
      >
        Skip to canvas
      </button>

      {/* A container: what the bar shows follows its own width, whatever the sidebar and the panels take. */}
      <header data-cv-region="" className="@container flex h-12 shrink-0 items-center gap-1.5 border-b border-border bg-surface px-2 sm:px-3">
        {owner ? (
          <>
            <Link
              href="/canvases"
              onClick={(e) => {
                // Keep the Space the list was filtered to. Read at click time: this shell is also the share page's.
                const selected = new URLSearchParams(window.location.search).get("space");
                if (!selected || e.metaKey || e.ctrlKey || e.shiftKey) return;
                e.preventDefault();
                router.push(href("/canvases", {}, selected));
              }}
              aria-label="Back to canvases"
              title="Back to canvases"
              className={buttonClass("ghost", "md", "pointer-coarse:size-10", true)}
            >
              <ArrowLeft className="size-4" aria-hidden />
            </Link>
            {switcher?.folder && (
              <span className="max-w-40 shrink-0 truncate text-xs text-fg-subtle @max-6xl:hidden" title={`Folder: ${switcher.folder}`}>
                {switcher.folder} /
              </span>
            )}
            {/* The title keeps room for about twelve characters, and the field it turns into takes the free room of the bar. */}
            <div
              ref={titleBox}
              className="shrink has-[input]:max-w-xl has-[input]:flex-[1000_1_0%]"
              style={{ minWidth: `${Math.min(12, shownTitle.length) + 3}ch` }}
              title={shownTitle}
            >
              <EditableTitle
                value={shownTitle}
                onSave={rename}
                disabled={archived}
                label="Canvas title"
                className="truncate text-[14px]! leading-6! [&_button]:mx-0 [&_span]:truncate"
              />
            </div>
            {space && actions && switcher && (
              <CanvasSwitcher
                current={{ ref, title: shownTitle, folder: switcher.folder }}
                canvases={switcher.canvases}
                space={space}
                create={actions.create}
                beforeLeave={editorSaved}
              />
            )}
            <span className="shrink-0 font-mono text-xs text-fg-subtle @max-6xl:hidden">{ref}</span>
            {space && <SpaceChip space={space} className="@max-6xl:hidden" />}
          </>
        ) : (
          <>
            <h1 className="truncate px-1 text-[14px] leading-6 font-semibold" style={{ minWidth: `${Math.min(12, title.length) + 1}ch` }} title={title}>
              {title}
            </h1>
            {shareState && (
              <Chip tone={shareState.mode === "view" ? "neutral" : "accent"} size="xs" className="max-sm:hidden">
                {modeText}
              </Chip>
            )}
            {mode === "edit" && !gone && <GuestNameButton guest={guest} className="max-sm:hidden" />}
            {frozenLine && <span className="shrink-0 text-xs text-fg-muted max-md:hidden">{frozenLine}</span>}
            {expiryLine && <span className="shrink-0 text-xs text-fg-muted max-md:hidden">{expiryLine}</span>}
          </>
        )}

        <div data-cv-status="" role="status" className="min-w-0 shrink truncate text-xs text-fg-subtle max-sm:hidden">
          {live && editor.module ? (
            <editor.module.EditorStatus controller={live.controller} />
          ) : poll.signedOut ? (
            <a href="/login" target="_blank" rel="noreferrer" className="text-danger underline underline-offset-2">
              Signed out. Sign in to save
            </a>
          ) : poll.paused ? (
            "Updates paused"
          ) : null}
        </div>
        {chip && <span className="contents max-sm:hidden">{chip}</span>}

        <div className="min-w-2 flex-1" />

        {owner && mayEdit && roomy !== false && (
          <div role="group" aria-label="Mode" className="inline-flex shrink-0 rounded-md bg-surface-2 p-0.5 max-md:hidden">
            {(["read", "edit"] as const).map((m) => {
              const pressed = (readMode === "read") === (m === "read");
              return (
                <button
                  key={m}
                  type="button"
                  aria-pressed={pressed}
                  onClick={() => void chooseMode(m)}
                  className={cn(
                    "inline-flex h-7 items-center rounded-[5px] px-2.5 text-[13px] font-medium pointer-coarse:h-9",
                    pressed ? "bg-surface text-fg shadow-[0_0_0_1px_var(--border)]" : "text-fg-muted hover:text-fg",
                  )}
                >
                  {m === "read" ? "Read" : "Edit"}
                </button>
              );
            })}
          </div>
        )}
        {!gone && (
          <Tooltip side="bottom" className={cn("shrink-0", owner && "max-md:hidden")} content={`${outlineOpen ? "Hide" : "Show"} the outline (Alt+O)`}>
            <button
              type="button"
              aria-pressed={outlineOpen}
              aria-expanded={outlineOpen}
              aria-controls={outlineOpen ? outlineId : undefined}
              aria-keyshortcuts="Alt+O"
              onClick={() => (outlineOpen ? closeOutline() : setOutline(true))}
              className={barButton(outlineOpen)}
            >
              <ListTree className="size-4" aria-hidden />
              <span className="@max-5xl:sr-only">Outline</span>
            </button>
          </Tooltip>
        )}
        {showInspectorToggle && (
          <Tooltip
            side="bottom"
            className="shrink-0"
            content={inspectorCollapsed ? "Open the inspector on selection (Alt+I)" : "Collapse the inspector (Alt+I)"}
          >
            <button
              type="button"
              aria-pressed={!inspectorCollapsed}
              aria-expanded={inspectorOpen}
              aria-controls={inspectorOpen ? inspectorId : undefined}
              aria-keyshortcuts="Alt+I"
              onClick={() => setInspectorCollapsed(!inspectorCollapsed)}
              className={barButton(!inspectorCollapsed)}
            >
              <PanelRight className="size-4" aria-hidden />
              <span className="@max-5xl:sr-only">Inspector</span>
            </button>
          </Tooltip>
        )}
        {hasRequests && !gone && (
          <>
            {asks && (
              <Tooltip side="bottom" className={cn("shrink-0", owner ? "max-md:hidden" : "max-sm:hidden")} content="Ask the chat about the selection (Alt+A)">
                <button type="button" aria-keyshortcuts="Alt+A" aria-haspopup="dialog" onClick={() => openAsk()} className={barButton(composer !== null)}>
                  <MessageSquarePlus className="size-4" aria-hidden />
                  <span className="@max-7xl:sr-only">Ask</span>
                </button>
              </Tooltip>
            )}
            <button type="button" aria-label={requestsName} aria-keyshortcuts="Alt+R" title="Requests (Alt+R)" onClick={() => setRequestsOpen(true)} className={barButton(false, owner ? "max-md:hidden" : "max-sm:hidden")}>
              <MessageSquare className={cn("size-4", requests.pending > 0 && "text-waiting")} aria-hidden />
              <span className="@max-7xl:hidden">Requests</span>
              {requestsBadge > 0 && (
                <span className={cn("rounded-full px-1.5 text-[11px] leading-4 tabular-nums", requests.pending > 0 ? "bg-waiting-soft text-waiting-fg" : "bg-surface-2 text-fg-muted")}>{requestsBadge}</span>
              )}
            </button>
          </>
        )}
        {owner && (
          <>
            {/* Below a 1280 px bar Versions and Share are an icon each, as Ask and Requests are: with their labels the canvas menu was pushed off the edge in Edit mode. */}
            <button type="button" title="Versions" onClick={() => setVersionsOpen(true)} className={barButton(false, "max-md:hidden")}>
              <History className="size-4" aria-hidden />
              <span className="@max-7xl:sr-only">Versions</span>
            </button>
            <button type="button" aria-label={shareName} title={shareLabel} onClick={() => setShareOpen(true)} className={barButton(false, "max-md:hidden")}>
              <Share2 className={cn("size-4", counts.edit > 0 && "text-waiting")} aria-hidden />
              <span className="@max-7xl:hidden">{shareLabel}</span>
              {counts.active > 0 && (
                <span className={cn("rounded-full px-1.5 text-[11px] leading-4 tabular-nums", counts.edit > 0 ? "bg-waiting-soft text-waiting-fg" : "bg-surface-2 text-fg-muted")}>
                  {counts.active}
                </span>
              )}
            </button>
          </>
        )}
        {!owner && !gone && (
          // On a phone the bar has no room for it: with a share link the line under the bar holds it there.
          <Tooltip side="bottom" className={cn("shrink-0", shareState && "max-sm:hidden")} content="Export a picture or a PDF">
            <button type="button" aria-keyshortcuts="Control+Shift+E Meta+Shift+E" onClick={() => openExport()} className={barButton()}>
              <Download className="size-4" aria-hidden />
              <span className="@max-5xl:sr-only">Export</span>
            </button>
          </Tooltip>
        )}
        {!gone && <ZoomControl zoom={zoom} api={api} />}
        {owner ? (
          <DropdownMenu label="Canvas menu" trigger={<MoreHorizontal className="size-4" aria-hidden />} triggerClassName="h-8 min-w-8 pointer-coarse:size-10" items={menu} />
        ) : (
          <>
            <ThemeToggle className="max-sm:hidden" />
            <ThemeButton className="sm:hidden" />
          </>
        )}
      </header>

      {/* What the bar has no room for on a phone. */}
      {chip && <div className="flex shrink-0 items-center border-b border-border bg-surface px-3 py-1.5 sm:hidden">{chip}</div>}
      {!owner && shareState && !gone && (
        <div className={cn("flex shrink-0 items-center gap-2 border-b border-border bg-surface py-1 pr-2 pl-4 text-xs text-fg-muted md:hidden", !(frozenLine || expiryLine) && "sm:hidden")}>
          <p className="min-w-0 flex-1 py-0.5">
            <span className="sm:hidden">
              {modeText}
              {(frozenLine || expiryLine) && " · "}
            </span>
            {[frozenLine, expiryLine].filter(Boolean).join(" · ")}
          </p>
          {/* On a phone the bar has no room for these two either. */}
          {asks && (
            <button type="button" aria-haspopup="dialog" onClick={() => openAsk()} className={buttonClass("ghost", "sm", "gap-1.5 text-fg-muted pointer-coarse:h-9 sm:hidden")}>
              <MessageSquarePlus className="size-3.5" aria-hidden />
              Ask
            </button>
          )}
          {hasRequests && (
            <button type="button" aria-label={requestsName} onClick={() => setRequestsOpen(true)} className={buttonClass("ghost", "sm", "gap-1.5 text-fg-muted pointer-coarse:h-9 sm:hidden")}>
              <MessageSquare className="size-3.5" aria-hidden />
              {requestsBadge > 0 && <span className="tabular-nums">{requestsBadge}</span>}
            </button>
          )}
          <button
            type="button"
            aria-keyshortcuts="Control+Shift+E Meta+Shift+E"
            onClick={() => openExport()}
            className={buttonClass("ghost", "sm", "gap-1.5 text-fg-muted pointer-coarse:h-9 sm:hidden")}
          >
            <Download className="size-3.5" aria-hidden />
            Export
          </button>
        </div>
      )}

      {archived && (
        <div className="flex shrink-0 flex-wrap items-center gap-3 border-b border-border bg-waiting-soft px-4 py-2 text-[13px] text-waiting-fg">
          <span>Archived. Restore to edit.</span>
          {owner && (
            <Button size="sm" variant="secondary" icon={<RotateCcw className="size-3.5" aria-hidden />} onClick={() => void setArchived(false)}>
              Restore
            </Button>
          )}
        </div>
      )}
      {mayEdit && roomy === false && !gone && (
        <p className="shrink-0 border-b border-border bg-surface px-4 py-1.5 text-xs text-fg-muted">
          Editing needs a wider screen.{mode === "edit" ? " Open this link on a tablet or computer to edit." : ""}
        </p>
      )}
      {editor.failed && wantsEditor && (
        <div role="status" className="flex shrink-0 flex-wrap items-center gap-3 border-b border-border bg-surface px-4 py-2 text-[13px]">
          <span>The editor could not load. You can still read the canvas.</span>
          <Button size="sm" variant="secondary" onClick={() => setEditor((e) => ({ module: null, controller: null, failed: false, attempt: e.attempt + 1 }))}>
            Retry
          </Button>
        </div>
      )}
      {linkEnd.phase === "ending" && (
        <p role="status" className="shrink-0 border-b border-border bg-waiting-soft px-4 py-2 text-[13px] text-waiting-fg">
          This link stops working at {new Date(linkEnd.at).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" })}.
          {mode === "edit" ? " Copy anything you still need." : ""}
        </p>
      )}
      {!owner && (
        <noscript>
          <p className="shrink-0 border-b border-border bg-surface px-4 py-1.5 text-xs text-fg-muted">Live updates and zoom need JavaScript.</p>
        </noscript>
      )}

      <div className="relative flex min-h-0 flex-1">
        {wantsEditor && !gone && !editor.failed && (controller && editor.module ? <editor.module.ToolRail controller={controller} /> : <ToolRailPlaceholder />)}
        {outlineOpen && !gone && (
          <SidePanel id={outlineId} label="Outline" side="left" drawer onClose={closeOutline}>
            <OutlinePanel
              rows={rows}
              changed={changed}
              onlyChanged={onlyChanged}
              onOnlyChanged={setOnlyChanged}
              lastChange={arrival && byChat(arrival) ? arrival : null}
              announce={announce}
              onAnnounce={(on) => setAnnounceStored(on ? "on" : "off")}
              onActivate={activate}
              onReveal={api.reveal}
              editing={outlineEditing}
              images={imageUsage}
              onExportFrame={(id) => openExport({ scope: "frame", frame: id })}
              header={
                live && live.es.notices.length > 0 ? (
                  <ul aria-label="Removed by someone else" className="flex flex-col gap-1">
                    {live.es.notices.map((n) => (
                      <li key={n.id} className="flex items-center gap-1.5 rounded-md bg-waiting-soft px-2 py-1.5 text-xs text-waiting-fg">
                        <span className="min-w-0 flex-1 truncate" title={`Removed by ${n.by}: ${n.id}`}>
                          Removed by {n.by}: {n.id}.
                        </span>
                        <button type="button" onClick={() => live.controller.putBack(n.id)} className="shrink-0 font-medium underline underline-offset-2">
                          Put back
                        </button>
                        <button type="button" aria-label={`Dismiss the removal of ${n.id}`} onClick={() => live.controller.dismissNotice(n.id)} className="inline-flex size-5 shrink-0 items-center justify-center rounded hover:bg-surface-2">
                          <X className="size-3" aria-hidden />
                        </button>
                      </li>
                    ))}
                  </ul>
                ) : undefined
              }
            />
          </SidePanel>
        )}
        <div ref={area} data-cv-region="" onPointerDownCapture={holdInspector} className="relative flex min-w-0 flex-1 flex-col">
          {gone ? (
            <Gone owner={owner} unsent={es?.gone?.unsent ?? 0} />
          ) : live && editor.module ? (
            <>
              {canvas.description && (
                <p className="shrink-0 truncate border-b border-border bg-surface px-4 py-1.5 text-xs text-fg-muted" title={canvas.description}>
                  {canvas.description}
                </p>
              )}
              <editor.module.CanvasEditor controller={live.controller} assetBase={assetBase} initialViewport={live.swap.viewport} initialFocus={live.swap.focus} compact={!beside} />
            </>
          ) : (
            <CanvasView view={view}>{children}</CanvasView>
          )}
          {hasRequests && !gone && (
            <RequestLayer
              viewport={viewport}
              pins={pins}
              reader={requestTransport.reader}
              openId={thread}
              onOpen={togglePin}
              selection={live ? [] : requestRows.filter((row) => readSelected.includes(row.id)).map((row) => row.box)}
              marqueeRef={readSel.marquee}
              editing={editing}
              onReveal={api.reveal}
            />
          )}
          {asks && !live && readSelected.length > 0 && !composer && <ReadSelectionBar count={readSelected.length} onAsk={() => openAsk()} onClear={() => readSel.set([])} />}
          {pickingArea && !gone && <AreaPicker toCanvas={toCanvas} onPick={endAreaPick} onCancel={() => endAreaPick(null)} />}
          {controller && editor.module && <editor.module.LostTexts controller={controller} />}
          {arrival?.offscreen && arrivedUnseen.length > 0 && (
            <button
              type="button"
              onClick={() => {
                // One element is fitted and then counts as seen. Several are shown together, to be looked at one by one.
                if (arrivedUnseen.length === 1) api.showUnseen(arrivedUnseen[0]);
                else api.reveal(arrivedUnseen);
                api.dismissArrival();
              }}
              className={cn(
                "absolute z-20 inline-flex h-7 items-center rounded-full border border-accent bg-accent-soft px-3 text-xs font-medium text-accent-soft-fg shadow-[var(--shadow-pop)] hover:underline pointer-coarse:h-10",
                EDGE_CLASS[arrival.offscreen],
              )}
            >
              Changed by {arrival.by || "someone"}
            </button>
          )}
        </div>
        {live && editor.module && inspectorOpen && (
          <SidePanel
            id={inspectorId}
            label="Inspector"
            side="right"
            onClose={() => {
              setInspector({ opened: null, closed: selectedKey });
              live.controller.focusCanvas();
            }}
            // Beside the canvas the button collapses it for every selection. Opened by hand, it closes as before.
            onCollapse={beside && !inspectorCollapsed ? () => setInspectorCollapsed(true) : undefined}
          >
            <editor.module.Inspector controller={live.controller} assetBase={assetBase} />
          </SidePanel>
        )}
      </div>

      {owner && (
        <>
          <VersionsPanel
            open={versionsOpen}
            onClose={() => setVersionsOpen(false)}
            canvasRef={ref}
            archived={archived}
            onRestored={(r) => {
              // The restore is this tab's own write: it is not announced as someone's change (8.10).
              view.store.ownWrite(r.seq);
              if (live) live.controller.restored(r.seq);
              else router.refresh();
            }}
          />
          <ShareDialog
            open={shareOpen}
            onClose={() => setShareOpen(false)}
            canvasRef={ref}
            archived={archived}
            currentFrame={newestFrame(rows)}
            onLinks={setLinkCounts}
            onImagesRemoved={imagesRemoved}
            onRequestsChanged={requests.reload}
            announce={say}
          />
          <ShortcutsDialog open={shortcutsOpen} onClose={() => setShortcutsOpen(false)} />
        </>
      )}
      {exporting && !gone && (
        <ExportDialog
          key={exporting.n}
          onClose={() => setExporting(null)}
          preset={exporting.preset}
          prefs={exportPrefs}
          onPrefs={setExportPrefs}
          canvasTitle={shownTitle}
          // The editor draws what this tab has, saved or not. Without it the canvas is read again, so the file is not older than the page.
          load={async () => (live ? [...live.controller.getSnapshot().elements.values()] : (await transport.snapshot()).elements)}
          selected={live ? live.es.selected : null}
          view={exporting.view}
          onDrawArea={() => {
            setExporting(null);
            setPickingArea(true);
          }}
          assetUrl={transport.assetUrl}
          credentials={spec.kind === "owner" ? "same-origin" : "omit"}
          say={say}
        />
      )}
      {hasRequests && !gone && (
        <>
          {composer && asks && (
            <RequestComposer
              key={composer.n}
              rt={requestTransport}
              viewport={viewport}
              rows={requestRows}
              initial={composer.ids}
              draft={draft}
              onDraft={setDraft}
              presence={requests.presence}
              approval={owner || requests.list === null ? null : requests.approval}
              guest={owner ? undefined : guest}
              // The editor's own state, saved or not, is what the person sees. Without it the canvas is read again.
              loadElements={async () => (live ? [...live.controller.getSnapshot().elements.values()] : (await transport.snapshot()).elements)}
              assetUrl={transport.assetUrl}
              credentials={spec.kind === "owner" ? "same-origin" : "omit"}
              canvasTitle={shownTitle}
              // A request names elements by id: the server must have what this tab just made.
              beforeSend={editorSaved}
              onSent={requestSent}
              onClose={closeComposer}
            />
          )}
          {openRequest && (
            <FloatingCard
              key={openRequest.id}
              title={requestTitle(openRequest.body, 48)}
              viewport={viewport}
              // Beside the first element the request is about, so its pin stays in sight. Without a pin, the corner of the canvas.
              anchor={() => {
                const pin = pins.find((p) => p.request.id === openRequest.id);
                return pin ? viewport.toScreen(pin.boxes[0]) : null;
              }}
              onClose={closeThread}
              closeOnOutside
            >
              <RequestThread request={openRequest} rt={requestTransport} onChanged={requests.put} onShow={api.reveal} present={present} say={say} onReload={requests.reload} />
            </FloatingCard>
          )}
          <RequestsPanel
            open={requestsOpen}
            onClose={() => setRequestsOpen(false)}
            rt={requestTransport}
            state={requests}
            canvasRef={canvas.ref}
            canSend={asks}
            onAsk={() => openAsk()}
            onShow={showRequest}
            present={present}
            say={say}
          />
          {readMenu && asks && !live && (
            <FloatingMenu
              at={readMenu}
              label="Actions"
              items={readMenuItems}
              onClose={(refocus) => {
                setReadMenu(null);
                if (refocus) api.focusCanvas();
              }}
            />
          )}
        </>
      )}
      {mode === "edit" && <GuestNameDialog guest={guest} />}
      <div aria-live="polite" className="sr-only">
        {liveText}
      </div>
      <div aria-live="assertive" className="sr-only">
        {poll.signedOut || live?.es.status === "signedOut" ? "Signed out" : ""}
      </div>
    </div>
  );
}

/** The frame a copied link opens at: the most recently changed one, which is where the page itself opens. */
function newestFrame(rows: readonly { kind: string; id: string; frame: string | null; seq: number }[]): string | null {
  let best: { key: string; seq: number } | null = null;
  for (const row of rows) {
    const key = row.kind === "frame" ? row.id : row.frame;
    if (key !== null && (!best || row.seq > best.seq)) best = { key, seq: row.seq };
  }
  return best?.key ?? null;
}

const focusOnMount = (el: HTMLElement | null) => el?.focus();

/** The link back to the list, keeping the focused Space of this tab (the address always names it). */
function BackToCanvases() {
  const space = useSearchParams().get("space");
  return (
    <Link href={href("/canvases", {}, space)} className="text-[13px] text-accent underline underline-offset-2">
      Back to canvases
    </Link>
  );
}

/** What replaces the canvas when it, or the link, is gone (8.13 and 8.11). */
function Gone({ owner, unsent }: { owner: boolean; unsent: number }): ReactNode {
  const lost = unsent > 0 ? <p className="max-w-md text-[13px] text-fg-muted">Changes that were not saved yet are lost.</p> : null;
  return (
    <div role="alert" className="flex flex-1 flex-col items-center justify-center gap-2 p-6 text-center">
      {owner ? (
        <>
          <h2 tabIndex={-1} ref={focusOnMount} className="text-[15px] font-semibold outline-none">
            This canvas is no longer available.
          </h2>
          {lost}
          <BackToCanvases />
        </>
      ) : (
        <>
          <h2 tabIndex={-1} ref={focusOnMount} className="text-[15px] font-semibold outline-none">
            This link is not available
          </h2>
          <p className="max-w-md text-[13px] text-fg-muted">
            It may have expired, been turned off, or been cut short when it was copied. Ask the person who sent it for a new one.
          </p>
          {lost}
        </>
      )}
    </div>
  );
}

"use client";

import {
  Activity,
  Archive,
  BarChart3,
  Check,
  ChevronsUpDown,
  Eye,
  EyeOff,
  FileText,
  Flag,
  Folder,
  KanbanSquare,
  Layers,
  LayoutGrid,
  List,
  Lock,
  LogOut,
  Monitor,
  Moon,
  NotebookPen,
  OctagonPause,
  PanelLeftClose,
  PanelLeftOpen,
  Plug,
  Presentation,
  Scale,
  Search,
  Settings,
  Sun,
  X,
} from "lucide-react";
import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useEffect, useRef, useState, useTransition } from "react";
import { buttonClass } from "@/components/ui/button";
import { SpaceDot } from "@/components/ui/chip";
import { Kbd } from "@/components/ui/misc";
import { ThemeToggle, useTheme } from "@/components/theme";
import { sameFolder } from "@/lib/canvas/folders";
import { cn } from "@/lib/cn";
import { href, NAV_ITEMS, type NavKey } from "@/lib/nav";
import { nextThemePref, SIDEBAR_SHORTCUT_LABEL, sidebarToggleLabel } from "@/lib/sidebar-state";
import type { NavCounts, SpaceColor } from "@/lib/types";
import { setSpaceLockAction } from "@/server/actions/focus-actions";
import { useShell } from "./app-shell";
import { CommandPalette, openPalette } from "./command-palette";
import { sidebarIsDocked, toggleSidebar, useSidebarCollapsed } from "./sidebar-collapse";
import { badgeFor, UnseenBadge, useSeenIndex } from "@/components/canvas/unseen-badge";
import { useSidebarCanvasFolders } from "./sidebar-folders";
import { useLockAcrossTabs, useSpaceFocus, writeSpaceCookie } from "./space-focus";

/*
 * Collapsed form (icon rail): every class that differs is keyed on <html data-sidebar="collapsed"> at
 * ≥1024px (`lg:in-data-[sidebar=collapsed]:…`), never on React state, so the right form is painted
 * before hydration. Labels become sr-only there, so each control keeps its accessible name.
 */

export type SidebarSpace = { id: string; name: string; color: SpaceColor };

const ICONS: Record<NavKey, typeof List> = {
  board: KanbanSquare,
  tasks: List,
  blocked: OctagonPause,
  drafts: NotebookPen,
  archive: Archive,
  milestones: Flag,
  documents: FileText,
  decisions: Scale,
  canvases: Presentation,
  statistics: BarChart3,
  activity: Activity,
  spaces: Layers,
  settings: Settings,
  connect: Plug,
};

const COUNTED: Partial<Record<NavKey, keyof NavCounts>> = {
  board: "board",
  tasks: "tasks",
  blocked: "blocked",
  drafts: "drafts",
  archive: "archive",
  milestones: "milestones",
  documents: "documents",
  decisions: "decisions",
  canvases: "canvases",
};

/** Detail routes fall back to their list when the Space changes. */
function listPathFor(pathname: string) {
  const m = /^\/(tasks|documents|decisions|canvases)\/[^/]+/.exec(pathname);
  return m ? `/${m[1]}` : pathname;
}

const MENU_ROW =
  "flex w-full items-center gap-2 rounded-[5px] px-2 py-1.5 text-left text-[13px] hover:bg-surface-2 focus:bg-surface-2 focus:outline-none";

/**
 * The Space switcher. Choosing a Space focuses the whole app on it; "Hide other Spaces" in the
 * footer locks that for screen sharing. While locked the list holds the focused Space and one
 * "Show all Spaces" action, and no other Space is in the page at all.
 */
function SpaceSwitcher({
  spaces,
  current,
  locked,
  lockPending,
  onLock,
}: {
  spaces: SidebarSpace[];
  current?: SidebarSpace;
  locked: boolean;
  lockPending: boolean;
  onLock: (on: boolean) => void;
}) {
  const [open, setOpen] = useState(false);
  const router = useRouter();
  const pathname = usePathname();
  const sp = useSearchParams();
  const wrap = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (!wrap.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [open]);

  const choose = (id: string | null) => {
    setOpen(false);
    // Only the cookie, before the request goes out: the address changes with the navigation below.
    writeSpaceCookie(id);
    const q = new URLSearchParams(sp.toString());
    q.delete("task");
    q.delete("page");
    if (id) q.set("space", id);
    else q.delete("space");
    const s = q.toString();
    router.push(`${listPathFor(pathname)}${s ? `?${s}` : ""}`);
  };

  const options: { id: string | null; name: string; color?: SpaceColor }[] = [
    ...(locked ? [] : [{ id: null, name: "All Spaces" }]),
    ...spaces.map((s) => ({ id: s.id, name: s.name, color: s.color })),
  ];
  const label = current?.name ?? (locked ? "No Space" : "All Spaces");

  return (
    <div
      ref={wrap}
      className="relative"
      onKeyDown={(e) => {
        if (e.key === "Escape") setOpen(false);
        if (!open || (e.key !== "ArrowDown" && e.key !== "ArrowUp")) return;
        e.preventDefault();
        const els = Array.from(wrap.current?.querySelectorAll<HTMLElement>('[role="option"]') ?? []);
        const i = els.indexOf(document.activeElement as HTMLElement);
        els[(i + (e.key === "ArrowDown" ? 1 : -1) + els.length) % els.length]?.focus();
      }}
    >
      <button
        type="button"
        aria-haspopup="listbox"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        data-tip={locked ? `Space: ${label}. Other Spaces are hidden` : `Space: ${label}`}
        className="flex h-8 w-full items-center gap-2 rounded-md border border-border bg-surface px-2 text-left text-[13px] hover:bg-surface-2 lg:in-data-[sidebar=collapsed]:justify-center lg:in-data-[sidebar=collapsed]:px-0"
      >
        {current ? <SpaceDot color={current.color} /> : <LayoutGrid className="size-3.5 text-fg-subtle" aria-hidden />}
        <span className="min-w-0 flex-1 truncate font-medium lg:in-data-[sidebar=collapsed]:sr-only">{label}</span>
        {locked && (
          <span className="lg:in-data-[sidebar=collapsed]:hidden" title="Other Spaces are hidden">
            <Lock className="size-3 text-fg-subtle" aria-hidden />
            <span className="sr-only">Other Spaces are hidden</span>
          </span>
        )}
        <ChevronsUpDown className="size-3.5 text-fg-subtle lg:in-data-[sidebar=collapsed]:hidden" aria-hidden />
      </button>
      {open && (
        <div
          role="listbox"
          aria-label="Space"
          className="absolute inset-x-0 top-full z-50 mt-1 max-h-72 overflow-y-auto rounded-lg border border-border bg-surface p-1 shadow-[var(--shadow-pop)] lg:in-data-[sidebar=collapsed]:top-0 lg:in-data-[sidebar=collapsed]:right-auto lg:in-data-[sidebar=collapsed]:left-full lg:in-data-[sidebar=collapsed]:mt-0 lg:in-data-[sidebar=collapsed]:ml-2 lg:in-data-[sidebar=collapsed]:w-56"
        >
          {options.map((o, i) => {
            const selected = (o.id ?? undefined) === current?.id;
            return (
              <button
                key={o.id ?? "all"}
                type="button"
                role="option"
                aria-selected={selected}
                autoFocus={selected || (i === 0 && !current)}
                onClick={() => (selected ? setOpen(false) : choose(o.id))}
                className={MENU_ROW}
              >
                {o.color ? <SpaceDot color={o.color} /> : <LayoutGrid className="size-3.5 text-fg-subtle" aria-hidden />}
                <span className="min-w-0 flex-1 truncate">{o.name}</span>
                {selected && <Check className="size-3.5 text-accent" aria-hidden />}
              </button>
            );
          })}
          {options.length > 0 && <div className="my-1 h-px bg-border" />}
          <button
            type="button"
            role="option"
            aria-selected={false}
            disabled={lockPending || (!locked && !current)}
            title={!locked && !current ? "Choose a Space first" : undefined}
            onClick={() => {
              setOpen(false);
              onLock(!locked);
            }}
            className={cn(MENU_ROW, "text-fg-muted hover:text-fg disabled:pointer-events-none disabled:opacity-50")}
          >
            {locked ? <Eye className="size-3.5" aria-hidden /> : <EyeOff className="size-3.5" aria-hidden />}
            <span className="min-w-0 flex-1 truncate">{locked ? "Show all Spaces" : "Hide other Spaces"}</span>
          </button>
          <Link
            href={href("/spaces", {}, current?.id)}
            onClick={() => setOpen(false)}
            className="flex w-full items-center gap-2 rounded-[5px] px-2 py-1.5 text-[13px] text-fg-muted hover:bg-surface-2 hover:text-fg"
          >
            <Layers className="size-3.5" aria-hidden /> Manage Spaces
          </Link>
        </div>
      )}
    </div>
  );
}

const THEME_ICON = { light: Sun, system: Monitor, dark: Moon } as const;
const THEME_LABEL = { light: "Light", system: "System", dark: "Dark" } as const;

/** The theme control of the collapsed sidebar: one button that steps light, system, dark. */
function ThemeCycle() {
  const { pref, setPref } = useTheme();
  const next = nextThemePref(pref);
  const Icon = THEME_ICON[pref];
  const label = `Theme: ${THEME_LABEL[pref]}. Switch to ${THEME_LABEL[next]}`;
  return (
    <button
      type="button"
      onClick={() => setPref(next)}
      aria-label={label}
      data-tip={label}
      data-theme-cycle=""
      className="hidden size-7 items-center justify-center rounded-md text-fg-muted hover:bg-surface-2 hover:text-fg lg:in-data-[sidebar=collapsed]:inline-flex"
    >
      <Icon className="size-3.5" aria-hidden />
    </button>
  );
}

type Tip = { text: string; kbd?: string; top: number; left: number };

/**
 * Tooltips of the sidebar, shown beside the control the pointer or the keyboard focus is on. Placed
 * with fixed coordinates because the nav scrolls and would clip one placed inside it. A control asks
 * for one with `data-tip` (and `data-tip-kbd`); it shows on the icon rail only, where the label is
 * hidden, unless `data-tip-when="always"`.
 */
function useRailTips() {
  const [tip, setTip] = useState<Tip | null>(null);
  const show = (target: EventTarget, viaFocus: boolean) => {
    const el = target instanceof Element ? target.closest<HTMLElement>("[data-tip]") : null;
    const wanted =
      el !== null &&
      (!viaFocus || el.matches(":focus-visible")) &&
      el.getAttribute("aria-expanded") !== "true" &&
      sidebarIsDocked() &&
      (el.dataset.tipWhen === "always" || document.documentElement.dataset.sidebar === "collapsed");
    if (!wanted) return setTip(null);
    const r = el.getBoundingClientRect();
    setTip({ text: el.dataset.tip ?? "", kbd: el.dataset.tipKbd, top: r.top + r.height / 2, left: r.right + 8 });
  };
  const hide = () => setTip(null);
  const handlers = {
    onMouseOver: (e: React.MouseEvent) => show(e.target, false),
    onMouseLeave: hide,
    onFocus: (e: React.FocusEvent) => show(e.target, true),
    onBlur: hide,
    onClickCapture: hide,
  };
  const node = tip && (
    <span
      aria-hidden
      style={{ top: tip.top, left: tip.left }}
      className="pointer-events-none fixed z-[60] flex -translate-y-1/2 items-center gap-1.5 whitespace-nowrap rounded-md bg-fg px-2 py-1 text-[11px] font-medium text-bg"
    >
      {tip.text}
      {tip.kbd && <span className="opacity-70">{tip.kbd}</span>}
    </span>
  );
  return { handlers, node, hide };
}

/** Left navigation. Keeps the focused Space on every link. Also mounts the ⌘K palette. */
export function Sidebar({
  spaces,
  counts,
  stopped = [],
  locked = false,
  remembered = null,
}: {
  /** The Spaces the switcher offers: every active Space, or the locked Space alone. */
  spaces: SidebarSpace[];
  counts: Record<string, NavCounts>;
  /** Stopped statuses (Blocked): the "Blocked" item lists tasks in these. */
  stopped?: string[];
  /** "Hide other Spaces" is on. */
  locked?: boolean;
  /** The focused Space the server resolved from the cookies. */
  remembered?: string | null;
}) {
  const pathname = usePathname();
  const sp = useSearchParams();
  const { setMobileOpen } = useShell();
  const current = useSpaceFocus(spaces, locked, remembered);
  const c = counts[current?.id ?? "all"] ?? counts.all;
  // Folders are listed only where they are used: on the Canvases pages of one focused Space.
  const pageFolders = useSidebarCanvasFolders(current?.id);
  const folders = pathname.startsWith("/canvases") ? pageFolders : [];
  const seenIndex = useSeenIndex();
  const openFolder = pathname === "/canvases" ? sp.get("folder") : null;
  const folderIsOpen = openFolder !== null && folders.some((f) => sameFolder(openFolder, f.name));
  const [lockPending, startLock] = useTransition();
  // Turning the lock on loads the document again: what the browser already held of the other Spaces
  // (the switcher's list, pages kept for Back) goes with the old document. Off only needs the re-render.
  const setLock = (on: boolean) =>
    startLock(async () => {
      const r = await setSpaceLockAction(on);
      if (r.ok && on) window.location.reload();
    });
  useLockAcrossTabs(locked);
  const collapsed = useSidebarCollapsed();
  const tips = useRailTips();

  // close the mobile drawer on navigation
  useEffect(() => {
    setMobileOpen(false);
  }, [pathname, sp, setMobileOpen]);

  return (
    <div className="flex h-full flex-col" {...tips.handlers}>
      <div className="flex items-center gap-2 px-3 pt-3 pb-2 lg:in-data-[sidebar=collapsed]:flex-col lg:in-data-[sidebar=collapsed]:px-2">
        <Link
          href={href("/board", { type: "feature" }, current?.id)}
          data-tip="Taskhub"
          className="flex min-w-0 flex-1 items-center gap-2 rounded-md lg:in-data-[sidebar=collapsed]:flex-none"
        >
          <span className="inline-flex size-6 shrink-0 items-center justify-center rounded-md bg-accent-solid text-accent-fg">
            <LayoutGrid className="size-3.5" aria-hidden />
          </span>
          <span className="text-[14px] font-semibold tracking-tight lg:in-data-[sidebar=collapsed]:sr-only">Taskhub</span>
        </Link>
        <button
          type="button"
          onClick={toggleSidebar}
          aria-label={sidebarToggleLabel(collapsed)}
          aria-expanded={!collapsed}
          aria-controls="app-sidebar"
          aria-keyshortcuts="Meta+B Control+B"
          data-tip={sidebarToggleLabel(collapsed)}
          data-tip-kbd={SIDEBAR_SHORTCUT_LABEL}
          data-tip-when="always"
          className={buttonClass("ghost", "sm", "text-fg-subtle max-lg:hidden", true)}
        >
          <PanelLeftClose className="size-4 lg:in-data-[sidebar=collapsed]:hidden" aria-hidden />
          <PanelLeftOpen className="hidden size-4 lg:in-data-[sidebar=collapsed]:block" aria-hidden />
        </button>
        <button
          type="button"
          onClick={() => setMobileOpen(false)}
          aria-label="Close navigation"
          className="inline-flex size-7 items-center justify-center rounded-md text-fg-subtle hover:bg-surface-2 lg:hidden"
        >
          <X className="size-4" />
        </button>
      </div>

      <div className="flex flex-col gap-2 px-3 pb-2 lg:in-data-[sidebar=collapsed]:px-2">
        <SpaceSwitcher spaces={spaces} current={current} locked={locked} lockPending={lockPending} onLock={setLock} />
        <button
          type="button"
          onClick={() => openPalette()}
          data-tip="Search"
          data-tip-kbd="⌘K"
          className="flex h-8 w-full items-center gap-2 rounded-md border border-border bg-surface-2/60 px-2 text-left text-[13px] text-fg-subtle hover:border-border-strong hover:text-fg-muted lg:in-data-[sidebar=collapsed]:justify-center lg:in-data-[sidebar=collapsed]:px-0"
        >
          <Search className="size-3.5" aria-hidden />
          <span className="flex-1 lg:in-data-[sidebar=collapsed]:sr-only">Search…</span>
          <Kbd className="lg:in-data-[sidebar=collapsed]:hidden">⌘K</Kbd>
        </button>
      </div>

      <nav aria-label="Main" onScroll={tips.hide} className="min-h-0 flex-1 overflow-y-auto px-2 py-1">
        <ul className="flex flex-col gap-px">
          {NAV_ITEMS.map((item, i) => {
            const Icon = ICONS[item.key];
            // "Blocked" is All tasks filtered to the stopped statuses; only one of the two is highlighted.
            const isBlockedView = pathname === "/tasks" && !!sp.get("status") && stopped.includes(sp.get("status")!);
            const active =
              item.key === "blocked"
                ? isBlockedView
                : (pathname === item.path || pathname.startsWith(item.path + "/")) &&
                  !(item.key === "tasks" && isBlockedView) &&
                  // An open folder is the highlighted row, not Canvases above it.
                  !(item.key === "canvases" && folderIsOpen);
            const countKey = COUNTED[item.key];
            const n = countKey ? c?.[countKey] : undefined;
            const gap = i === 9 || i === 11; // groups: work · insight · admin
            if (item.key === "blocked" && !stopped.length) return null;
            return (
              <li key={item.key} className={cn(gap && "mt-3")}>
                <Link
                  href={href(
                    item.path,
                    item.key === "blocked" ? { ...item.params, status: stopped.join(",") } : "params" in item ? item.params : {},
                    current?.id,
                  )}
                  aria-current={active ? "page" : undefined}
                  data-tip={n !== undefined && n > 0 ? `${item.label} · ${n}` : item.label}
                  className={cn(
                    "relative flex h-7 items-center gap-2.5 rounded-md px-2 text-[13px] transition-colors",
                    "lg:in-data-[sidebar=collapsed]:justify-center lg:in-data-[sidebar=collapsed]:px-0",
                    active ? "bg-surface-2 font-medium text-fg" : "text-fg-muted hover:bg-surface-2 hover:text-fg",
                  )}
                >
                  <Icon className={cn("size-4 shrink-0", active ? "text-fg" : "text-fg-subtle")} aria-hidden />
                  <span className="flex-1 truncate lg:in-data-[sidebar=collapsed]:sr-only">{item.label}</span>
                  {n !== undefined && n > 0 && (
                    <span
                      className={cn(
                        "text-xs tabular-nums lg:in-data-[sidebar=collapsed]:sr-only",
                        item.key === "blocked" ? "rounded-full bg-danger-soft px-1.5 font-medium text-danger-soft-fg" : "text-fg-subtle",
                      )}
                    >
                      {n}
                    </span>
                  )}
                  {item.key === "blocked" && n !== undefined && n > 0 && (
                    <span
                      aria-hidden
                      className="absolute top-1 right-1.5 hidden size-1.5 rounded-full bg-danger lg:in-data-[sidebar=collapsed]:block"
                    />
                  )}
                </Link>
                {item.key === "canvases" && folders.length > 0 && (
                  // Not on the icon rail: a folder has no icon of its own, and the Canvases icon leads to all of them.
                  <ul aria-label="Canvas folders" className="mt-px flex flex-col gap-px lg:in-data-[sidebar=collapsed]:hidden">
                    {folders.map((f) => {
                      const here = openFolder !== null && sameFolder(openFolder, f.name);
                      return (
                        <li key={f.name}>
                          <Link
                            href={href("/canvases", { folder: f.name }, current?.id)}
                            aria-current={here ? "page" : undefined}
                            className={cn(
                              "flex h-7 items-center gap-2.5 rounded-md pr-2 pl-[26px] text-[13px] transition-colors",
                              here ? "bg-surface-2 font-medium text-fg" : "text-fg-muted hover:bg-surface-2 hover:text-fg",
                            )}
                          >
                            <Folder className={cn("size-3.5 shrink-0", here ? "text-fg" : "text-fg-subtle")} aria-hidden />
                            <span className="flex-1 truncate" title={f.name}>
                              {f.name}
                            </span>
                            {/* The dot alone: the number after it counts canvases, and two numbers in a row would read as one figure. */}
                            <UnseenBadge variant="dot" badge={badgeFor(seenIndex, (f.marks ?? []).map(([id, elementSeq]) => ({ id, elementSeq })))} />
                            <span className="text-xs tabular-nums text-fg-subtle">{f.canvases}</span>
                          </Link>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </li>
            );
          })}
        </ul>
      </nav>

      <div className="flex items-center justify-between gap-2 border-t border-border px-3 py-2.5 lg:in-data-[sidebar=collapsed]:flex-col lg:in-data-[sidebar=collapsed]:gap-1 lg:in-data-[sidebar=collapsed]:px-2">
        <ThemeToggle className="lg:in-data-[sidebar=collapsed]:hidden" />
        <ThemeCycle />
        <form action="/logout" method="post">
          <button
            type="submit"
            data-tip="Sign out"
            className="inline-flex h-7 items-center gap-1.5 rounded-md px-2 text-[13px] text-fg-muted hover:bg-surface-2 hover:text-fg lg:in-data-[sidebar=collapsed]:w-7 lg:in-data-[sidebar=collapsed]:justify-center lg:in-data-[sidebar=collapsed]:px-0"
          >
            <LogOut className="size-3.5" aria-hidden /> <span className="lg:in-data-[sidebar=collapsed]:sr-only">Sign out</span>
          </button>
        </form>
      </div>

      <CommandPalette spaceId={current?.id} spaces={spaces} locked={locked} onLock={setLock} />
      {tips.node}
    </div>
  );
}

"use client";

import { CheckCircle2, Info, X, XCircle } from "lucide-react";
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { cn } from "@/lib/cn";

export type ToastTone = "default" | "success" | "error";
export type ToastInput = {
  title: ReactNode;
  description?: ReactNode;
  tone?: ToastTone;
  durationMs?: number;
  /**
   * A button inside the toast, such as Undo. The toast then stays 30 seconds. Whatever the action
   * does must also be reachable from somewhere that does not time out.
   */
  action?: { label: string; onAction: () => void };
};
type ToastItem = ToastInput & { id: number };

type Ctx = {
  toast: (t: ToastInput | string) => void;
  success: (title: ReactNode, description?: ReactNode) => void;
  error: (title: ReactNode, description?: ReactNode) => void;
};
const ToastContext = createContext<Ctx | null>(null);

const ACTION_MS = 30_000;
const durationOf = (t: ToastInput) => t.durationMs ?? (t.action ? ACTION_MS : t.tone === "error" ? 7000 : 4000);

/** One toast. Its timer pauses while the pointer is over it or focus is inside it, and Escape closes it. */
function ToastRow({ item, onDismiss }: { item: ToastItem; onDismiss: (id: number) => void }) {
  const left = useRef(durationOf(item));
  const started = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const held = useRef({ hover: false, focus: false });

  const run = useCallback(() => {
    clearTimeout(timer.current);
    if (held.current.hover || held.current.focus) return;
    started.current = performance.now();
    timer.current = setTimeout(() => onDismiss(item.id), left.current);
  }, [item.id, onDismiss]);
  const hold = (what: "hover" | "focus", on: boolean) => {
    const was = held.current.hover || held.current.focus;
    held.current[what] = on;
    const is = held.current.hover || held.current.focus;
    if (is && !was) {
      clearTimeout(timer.current);
      left.current = Math.max(1000, left.current - (performance.now() - started.current));
    } else if (!is && was) run();
  };
  useEffect(() => {
    run();
    return () => clearTimeout(timer.current);
  }, [run]);

  const Icon = item.tone === "success" ? CheckCircle2 : item.tone === "error" ? XCircle : Info;
  return (
    <div
      role={item.tone === "error" ? "alert" : "status"}
      tabIndex={-1}
      data-toast=""
      onMouseEnter={() => hold("hover", true)}
      onMouseLeave={() => hold("hover", false)}
      onFocus={() => hold("focus", true)}
      onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) hold("focus", false);
      }}
      onKeyDown={(e) => {
        if (e.key !== "Escape") return;
        e.stopPropagation();
        onDismiss(item.id);
      }}
      className="pointer-events-auto flex items-start gap-2.5 rounded-lg border border-border bg-surface px-3 py-2.5 shadow-[var(--shadow-pop)]"
    >
      <Icon
        className={cn("mt-0.5 size-4 shrink-0", item.tone === "success" ? "text-done" : item.tone === "error" ? "text-danger" : "text-fg-subtle")}
        aria-hidden
      />
      <div className="min-w-0 flex-1 text-[13px]">
        <p className="font-medium">{item.title}</p>
        {item.description && <p className="mt-0.5 text-fg-muted">{item.description}</p>}
      </div>
      {item.action && (
        <button
          type="button"
          onClick={() => {
            item.action?.onAction();
            onDismiss(item.id);
          }}
          className="-my-0.5 inline-flex h-7 shrink-0 items-center rounded-md border border-border px-2 text-[13px] font-medium text-accent hover:bg-surface-2"
        >
          {item.action.label}
        </button>
      )}
      <button
        type="button"
        onClick={() => onDismiss(item.id)}
        aria-label="Dismiss"
        className="-mr-1 inline-flex size-6 shrink-0 items-center justify-center rounded text-fg-subtle hover:bg-surface-2 hover:text-fg"
      >
        <X className="size-3.5" />
      </button>
    </div>
  );
}

/** Mounted once in the root layout. Alt+T moves focus to the newest toast. */
export function ToastProvider({ children }: { children: ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([]);
  const next = useRef(1);
  const region = useRef<HTMLDivElement>(null);
  const dismiss = useCallback((id: number) => setItems((xs) => xs.filter((x) => x.id !== id)), []);
  const toast = useCallback((t: ToastInput | string) => {
    const input = typeof t === "string" ? { title: t } : t;
    const id = next.current++;
    setItems((xs) => [...xs.slice(-3), { ...input, id }]);
  }, []);
  const value = useMemo<Ctx>(
    () => ({
      toast,
      success: (title, description) => toast({ title, description, tone: "success" }),
      error: (title, description) => toast({ title, description, tone: "error" }),
    }),
    [toast],
  );

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!e.altKey || e.ctrlKey || e.metaKey || e.code !== "KeyT") return;
      const all = region.current?.querySelectorAll<HTMLElement>("[data-toast]");
      const newest = all?.[all.length - 1];
      if (!newest) return;
      e.preventDefault();
      newest.focus();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);

  return (
    <ToastContext value={value}>
      {children}
      <div ref={region} aria-live="polite" className="pointer-events-none fixed right-4 bottom-4 z-[100] flex w-[min(360px,calc(100vw-2rem))] flex-col gap-2">
        {items.map((t) => (
          <ToastRow key={t.id} item={t} onDismiss={dismiss} />
        ))}
      </div>
    </ToastContext>
  );
}

/** `const { toast, success, error } = useToast()`. */
export function useToast(): Ctx {
  const ctx = useContext(ToastContext);
  if (!ctx) throw new Error("useToast must be used inside <ToastProvider>");
  return ctx;
}

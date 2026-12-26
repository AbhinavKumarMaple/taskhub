"use client";

import { useEffect, useRef } from "react";
import { cn } from "@/lib/cn";

/**
 * One choice out of a few, as a row of buttons. Arrow keys move the choice, as in a group of radio
 * buttons, and pass over a choice that is disabled. The Share dialog and the Export dialog use it.
 */
export function Segmented<T extends string>({
  labelledBy,
  value,
  options,
  onChange,
  autoFocus,
}: {
  labelledBy: string;
  /** Null while nothing is chosen yet. */
  value: T | null;
  options: readonly { key: T; label: string; disabled?: boolean }[];
  onChange: (value: T) => void;
  /** Moves focus to the choice when the control appears. */
  autoFocus?: boolean;
}) {
  const group = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (autoFocus) group.current?.querySelector<HTMLElement>('[role="radio"][tabindex="0"]')?.focus();
  }, [autoFocus]);
  const onKeyDown = (e: React.KeyboardEvent) => {
    const step = e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 0;
    if (!step) return;
    e.preventDefault();
    let next = Math.max(0, options.findIndex((o) => o.key === value));
    for (let tries = 0; tries < options.length; tries++) {
      next = (next + step + options.length) % options.length;
      if (!options[next].disabled) break;
    }
    if (options[next].disabled) return;
    onChange(options[next].key);
    group.current?.querySelectorAll<HTMLElement>('[role="radio"]')[next]?.focus();
  };
  const firstEnabled = options.findIndex((o) => !o.disabled);
  const chosen = options.some((o) => o.key === value && !o.disabled);
  return (
    <div
      ref={group}
      role="radiogroup"
      aria-labelledby={labelledBy}
      onKeyDown={onKeyDown}
      className="inline-flex max-w-full flex-wrap self-start rounded-md bg-surface-2 p-0.5"
    >
      {options.map((o, i) => {
        const checked = o.key === value;
        const tabbable = (checked && !o.disabled) || (!chosen && i === firstEnabled);
        return (
          <button
            key={o.key}
            type="button"
            role="radio"
            aria-checked={checked}
            aria-disabled={o.disabled || undefined}
            tabIndex={tabbable ? 0 : -1}
            // A dialog moves focus here when it opens (see useNativeDialog).
            {...(autoFocus && tabbable ? { "data-autofocus": "" } : {})}
            onClick={() => !o.disabled && onChange(o.key)}
            className={cn(
              "inline-flex h-7 items-center rounded-[5px] px-2.5 text-[13px] font-medium whitespace-nowrap pointer-coarse:h-9",
              checked ? "bg-surface text-fg shadow-[0_0_0_1px_var(--border)]" : "text-fg-muted hover:text-fg",
              o.disabled && "cursor-not-allowed opacity-50 hover:text-fg-muted",
            )}
          >
            {o.label}
          </button>
        );
      })}
    </div>
  );
}

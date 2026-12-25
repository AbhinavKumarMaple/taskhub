"use client";

import { useCallback, useEffect, useRef } from "react";

/**
 * Returns focus to the control that opened a dialog. The dialogs on a canvas are mounted only while
 * open, and a `<dialog>` that is removed while open does not restore focus by itself. Call the
 * returned function with the opening control before opening: `remember(e.currentTarget)`.
 */
export function useRestoreFocus(open: boolean): (opener: HTMLElement | null) => void {
  const openerRef = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (!open) return;
    const el = openerRef.current;
    return () => {
      if (el?.isConnected) el.focus({ preventScroll: true });
    };
  }, [open]);
  return useCallback((opener) => {
    openerRef.current = opener;
  }, []);
}

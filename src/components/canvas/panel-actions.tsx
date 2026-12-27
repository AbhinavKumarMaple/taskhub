"use client";

import { createContext, useContext, useState, type ReactNode } from "react";
import type {
  createShareAction,
  deleteVersionAction,
  loadSharesAction,
  loadVersionsAction,
  purgeShareRequestsAction,
  renameVersionAction,
  restoreVersionAction,
  revokeShareAction,
  saveVersionAction,
  updateShareAction,
} from "@/app/(app)/canvases/actions";
import type { SharesData } from "./share-logic";

/**
 * The Server Actions of the Versions panel and the Share dialog. The owner page hands them in, as it
 * does for the shell's own actions, so this folder imports them as types only: the share page loads
 * the same shell and must never bundle a reference to an owner action.
 */
export type PanelActions = {
  loadVersions: typeof loadVersionsAction;
  saveVersion: typeof saveVersionAction;
  renameVersion: typeof renameVersionAction;
  deleteVersion: typeof deleteVersionAction;
  restoreVersion: typeof restoreVersionAction;
  loadShares: typeof loadSharesAction;
  createShare: typeof createShareAction;
  updateShare: typeof updateShareAction;
  revokeShare: typeof revokeShareAction;
  purgeShareRequests: typeof purgeShareRequestsAction;
};

type SharesListener = (data: SharesData) => void;
type Panels = {
  actions: PanelActions;
  /** The Versions panel made a frozen link: the Share dialog and the Share button take the new list. */
  publishShares: SharesListener;
  onShares: (listener: SharesListener) => () => void;
};

const PanelContext = createContext<Panels | null>(null);

export function PanelActionsProvider({ actions, children }: { actions: PanelActions; children: ReactNode }) {
  // Built once: the server sends a new `actions` object with every refresh, and the actions in it are the same.
  const [value] = useState<Panels>(() => {
    const listeners = new Set<SharesListener>();
    return {
      actions,
      publishShares: (data) => listeners.forEach((l) => l(data)),
      onShares: (listener) => {
        listeners.add(listener);
        return () => {
          listeners.delete(listener);
        };
      },
    };
  });
  return <PanelContext value={value}>{children}</PanelContext>;
}

/** Null where no owner page is around the shell. */
export function usePanels(): Panels | null {
  return useContext(PanelContext);
}

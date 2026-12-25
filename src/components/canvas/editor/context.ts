"use client";

import { createContext, useContext, useSyncExternalStore } from "react";
import type { ConnectorGeometry } from "@/lib/canvas/geometry";
import type { Connecting, EditorController, EditorSnapshot } from "./controller";

export type EditorEnv = {
  ctrl: EditorController;
  /** URL prefix for images, the same one the static view uses. */
  assetBase: string;
  /** Starts drawing a connector with the pointer that is down, from an element or from one end of a connector. */
  connectFrom(event: React.PointerEvent, from: string, reattach?: Connecting["reattach"]): void;
};

export const EditorContext = createContext<EditorEnv | null>(null);

export function useEditorEnv(): EditorEnv {
  const env = useContext(EditorContext);
  if (!env) throw new Error("useEditorEnv must be used inside the canvas editor");
  return env;
}

/** One value of the editor's snapshot. The selector must return a primitive or a value the snapshot itself holds. */
export function useEditorState<T>(ctrl: EditorController, selector: (snapshot: EditorSnapshot) => T): T {
  return useSyncExternalStore(
    ctrl.subscribe,
    () => selector(ctrl.getSnapshot()),
    () => selector(ctrl.getServerSnapshot()),
  );
}

/** The path of every connector, from the nodes as they are now. */
export const GeometryContext = createContext<ReadonlyMap<string, ConnectorGeometry>>(new Map());

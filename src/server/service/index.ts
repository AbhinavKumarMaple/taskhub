/**
 * The service layer: the ONLY code that touches the database.
 * Every function takes an `Access` first and throws NotFound for anything outside its Spaces.
 */
export * from "./spaces";
export * from "./tasks";
export * from "./attachments";
export * from "./deployments";
export * from "./milestones";
export * from "./documents";
export * from "./decisions";
export * from "./canvases";
export * from "./canvas-elements";
export * from "./canvas-changes";
export * from "./canvas-frames";
export * from "./canvas-layout";
export * from "./canvas-outline";
export * from "./canvas-versions";
export * from "./canvas-assets";
export * from "./canvas-svg";
export * from "./canvas-shares";
export * from "./canvas-requests";
export { forgetRequestMemory, readPresence, touchPresence, touchPresenceQuietly, waitingCount, waitingFor } from "./request-pulse";
export * from "./search";
export * from "./statistics";
export * from "./activity";
export { getAllSettings, getSettings, updateSettings, DEFAULT_SETTINGS } from "./settings";
export type { Access } from "@/lib/types";
export { loginRetryAfter, recordLoginFailure, clearLoginFailures } from "./login-limit";

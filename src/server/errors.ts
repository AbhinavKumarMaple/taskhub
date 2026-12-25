export type ErrorCode =
  | "not_found"
  | "invalid"
  | "conflict"
  | "unauthorized"
  | "forbidden"
  | "rate_limited"
  | "busy"
  | "config"
  | "internal";

/** Fields merged into `error` beside `code` and `message` (Canvas: `rule`, `op`, `id`, `seq`, `outline`). */
export type ErrorExtra = Record<string, unknown>;

export class AppError extends Error {
  /** Seconds for a `Retry-After` header. */
  readonly retryAfter?: number;

  constructor(
    readonly code: ErrorCode,
    readonly status: number,
    message: string,
    readonly extra?: ErrorExtra,
  ) {
    super(message);
    this.name = new.target.name;
  }
}

/** Missing, or outside the caller's Spaces (never reveals existence). HTTP 404. */
export class NotFound extends AppError {
  constructor(message = "Not found", extra?: ErrorExtra) {
    super("not_found", 404, message, extra);
  }
}

/** Bad input or a rule violation. HTTP 400. */
export class Invalid extends AppError {
  constructor(message: string, extra?: ErrorExtra) {
    super("invalid", 400, message, extra);
  }
}

/** Clashes with existing state (duplicate name, value still in use, children exist). HTTP 409. */
export class Conflict extends AppError {
  constructor(message: string, extra?: ErrorExtra) {
    super("conflict", 409, message, extra);
  }
}

/** Missing or wrong credentials. HTTP 401. */
export class Unauthorized extends AppError {
  constructor(message = "Unauthorized") {
    super("unauthorized", 401, message);
  }
}

/** Owner-only operation attempted by a chat (settings). HTTP 403. */
export class Forbidden extends AppError {
  constructor(message = "Only the owner can do this", extra?: ErrorExtra) {
    super("forbidden", 403, message, extra);
  }
}

/** Over a rate limit. HTTP 429 with `Retry-After`. */
export class RateLimited extends AppError {
  readonly retryAfter: number;

  constructor(message: string, retryAfterSeconds: number, extra?: ErrorExtra) {
    super("rate_limited", 429, message, extra);
    this.retryAfter = Math.max(1, Math.ceil(retryAfterSeconds));
  }
}

/** A lock was not free in time. HTTP 503 with `Retry-After: 1`. */
export class Busy extends AppError {
  readonly retryAfter = 1;

  constructor(message = "Busy, try again", extra?: ErrorExtra) {
    super("busy", 503, message, extra);
  }
}

/** Server misconfiguration (e.g. missing env vars in production). HTTP 500. */
export class ConfigError extends AppError {
  constructor(message: string) {
    super("config", 500, message);
  }
}

export function isAppError(err: unknown): err is AppError {
  return err instanceof AppError;
}

/** `{ error: { code, message, ...extra } }` JSON body + status for any thrown value. */
export function errorBody(err: unknown): {
  status: number;
  body: { error: { code: ErrorCode; message: string } & ErrorExtra };
} {
  if (isAppError(err))
    return { status: err.status, body: { error: { ...err.extra, code: err.code, message: err.message } } };
  console.error(err);
  return { status: 500, body: { error: { code: "internal", message: "Internal error" } } };
}

/** Seconds for `Retry-After`, for the errors that carry one. */
export function retryAfterOf(err: unknown): number | undefined {
  return isAppError(err) ? err.retryAfter : undefined;
}

export function errorResponse(err: unknown): Response {
  const { status, body } = errorBody(err);
  const retryAfter = retryAfterOf(err);
  // An error body can hold private text (a stale write returns the outline), so it is never cached.
  const headers: Record<string, string> = { "cache-control": "no-store" };
  if (retryAfter !== undefined) headers["retry-after"] = String(retryAfter);
  return Response.json(body, { status, headers });
}

/** Human message for UI (server actions). */
export function errorMessage(err: unknown): string {
  if (isAppError(err)) return err.message;
  console.error(err);
  return "Something went wrong";
}

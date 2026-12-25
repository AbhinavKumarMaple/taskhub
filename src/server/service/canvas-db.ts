/**
 * Transactions and database errors of canvas code (docs/canvas/SPEC.md 5.1, 5.9 and 11.4). Its own
 * file, so the task and screenshot services can use it without importing the canvas service.
 */
import { sql } from "drizzle-orm";
import { DrizzleQueryError } from "drizzle-orm/errors";
import type { Tx } from "../db";
import { AppError, Busy, isAppError } from "../errors";
import { withTx } from "./context";

const LOCK_NOT_AVAILABLE = "55P03";

/** The Postgres error code of a thrown value, looked for a few causes deep. */
export function pgCode(err: unknown): string | undefined {
  for (let e: unknown = err, depth = 0; e && typeof e === "object" && depth < 4; e = (e as { cause?: unknown }).cause, depth++) {
    const code = (e as { code?: unknown }).code;
    if (typeof code === "string" && /^[0-9A-Z]{5}$/.test(code)) return code;
  }
  return undefined;
}

/**
 * What to throw for an error that came out of a canvas transaction. A lock timeout is 503 `busy`.
 * Any other database error is logged with its Postgres code and the canvas only: a Drizzle error
 * message holds the statement's parameters, which would put note text into the host log.
 */
export function canvasDbError(err: unknown, name: string): unknown {
  if (isAppError(err)) return err;
  const code = pgCode(err);
  if (code === LOCK_NOT_AVAILABLE) return new Busy();
  if (code === undefined && !(err instanceof DrizzleQueryError)) return err;
  console.error(`canvas ${name}: database error ${code ?? "unknown"}`);
  return new AppError("internal", 500, "Internal error");
}

/**
 * A transaction that waits at most 5 seconds for a lock and answers 503 `busy` after that. Every
 * other error passes through unchanged. For writers outside the canvas service that take a lock
 * canvas code also takes, such as `image_store`.
 */
export async function withLockTimeout<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
  try {
    return await withTx(async (tx) => {
      await tx.execute(sql`set local lock_timeout = '5s'`);
      return fn(tx);
    });
  } catch (err) {
    if (!isAppError(err) && pgCode(err) === LOCK_NOT_AVAILABLE) throw new Busy();
    throw err;
  }
}

/**
 * One transaction that writes to a canvas: `lock_timeout` is 5 seconds, and database errors are
 * turned into what the caller may see. `name` is the canvas, for the log.
 */
export async function canvasTx<T>(name: string, fn: (tx: Tx) => Promise<T>): Promise<T> {
  try {
    return await withTx(async (tx) => {
      await tx.execute(sql`set local lock_timeout = '5s'`);
      return fn(tx);
    });
  } catch (err) {
    throw canvasDbError(err, name);
  }
}

/** A canvas read outside a transaction. A database error is logged by its code only, like one from a write (5.1). */
export async function canvasRead<T>(name: string, fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    throw canvasDbError(err, name);
  }
}

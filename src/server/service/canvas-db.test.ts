import { sql } from "drizzle-orm";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as svc from ".";
import * as database from "../db";
import { getDb } from "../db";
import { makeCanvas, ops } from "./canvas-test-helpers";
import { rowsOf } from "./context";
import { makeSpace, OWNER, setupTestDb } from "./test-helpers";

setupTestDb();

afterEach(() => {
  vi.restoreAllMocks();
});

// 1×1 PNG
const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64");

/** The real database with one member replaced. */
async function databaseWith(member: string, replacement: (real: Awaited<ReturnType<typeof getDb>>) => unknown) {
  const real = await getDb();
  const patched = new Proxy(real, {
    get(target, prop, receiver) {
      if (prop === member) return replacement(real);
      const value = Reflect.get(target, prop, receiver);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
  vi.spyOn(database, "getDb").mockResolvedValue(patched as never);
}

describe("a task screenshot behind the image_store lock (5.13)", () => {
  it("waits at most 5 seconds for it", async () => {
    const { space, chat } = await makeSpace();
    const t = await svc.createTask(chat, { spaceId: space.id, title: "Checkout page" });
    let timeout: unknown;
    await databaseWith("transaction", (real) => (fn: (tx: unknown) => Promise<unknown>) =>
      real.transaction(async (tx) => {
        const out = await fn(tx);
        timeout = rowsOf<{ lock_timeout: string }>(await tx.execute(sql`show lock_timeout`))[0].lock_timeout;
        return out;
      }),
    );
    await svc.addAttachment(chat, t.ref, { data: PNG, filename: "before.png" });
    expect(timeout).toBe("5s");
  });

  it("answers 503 busy when the lock is not free in time, and passes any other error on", async () => {
    const { space, chat } = await makeSpace();
    const t = await svc.createTask(chat, { spaceId: space.id, title: "Checkout page" });
    const stuck = Object.assign(new Error("canceling statement due to lock timeout"), { code: "55P03" });
    await databaseWith("transaction", () => () => Promise.reject(new Error("Failed query", { cause: stuck })));
    await expect(svc.addAttachment(chat, t.ref, { data: PNG })).rejects.toMatchObject({ code: "busy", status: 503, retryAfter: 1 });

    vi.restoreAllMocks();
    const other = Object.assign(new Error("disk full"), { code: "53100" });
    await databaseWith("transaction", () => () => Promise.reject(other));
    await expect(svc.addAttachment(chat, t.ref, { data: PNG })).rejects.toBe(other);

    vi.restoreAllMocks();
    expect((await svc.addAttachment(chat, t.ref, { data: PNG })).filename).toMatch(/\.png$/);
  });
});

describe("the canvases of a task (5.15, 11.4)", () => {
  it("logs a database error from canvas rows by its code only", async () => {
    const { ref, claude, space } = await makeCanvas();
    const t = await svc.createTask(OWNER, { spaceId: space.id, title: "Checkout page" });
    await ops(claude, ref, [{ op: "set", id: t.ref, kind: "frame", title: "Checkout page", task: t.ref }]);
    expect((await svc.getTask(OWNER, t.ref)).canvases).toMatchObject([{ ref, frame: t.ref }]);

    const failure = Object.assign(new Error(`Failed query: select ... from "canvas_elements" ... params: ${t.ref},SECRET`), { code: "42703" });
    // Every select works but the one that names `props`, which only the canvas lookup does.
    await databaseWith("select", (real) => (fields?: Record<string, unknown>) => {
      const builder = fields ? real.select(fields as never) : real.select();
      if (!fields || !("frame" in fields && "kind" in fields)) return builder;
      const failing: unknown = new Proxy(() => undefined, {
        get: (_t, prop) => (prop === "then" ? (_ok: unknown, bad: (e: unknown) => void) => bad(failure) : () => failing),
      });
      return failing;
    });
    const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
    await expect(svc.getTask(OWNER, t.ref)).rejects.toMatchObject({ code: "internal", status: 500, message: "Internal error" });
    const lines = logged.mock.calls.map((args) => args.map(String).join(" "));
    expect(lines).toEqual([`canvas links of ${t.ref}: database error 42703`]);
    expect(lines.join("\n")).not.toMatch(/SECRET|Failed query/);
  });
});

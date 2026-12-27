import { describe, expect, it } from "vitest";
import {
  canCancelRequest,
  canEditRequest,
  effectiveStatus,
  GUEST_KEY_PATTERN,
  IDEMPOTENCY_KEY_PATTERN,
  isFinalRequest,
  isHeldRequest,
  isOpenRequest,
  presenceLine,
  randomKey,
  REQUEST_ID_PATTERN,
  REQUEST_REF_PATTERN,
  REQUEST_STATUSES,
  requestStatusLine,
  type CanvasRequest,
  type RequestStatus,
} from "./requests";

const NOW = new Date("2026-12-27T10:00:00Z");
const at = (seconds: number) => new Date(NOW.getTime() + seconds * 1000);

describe("request statuses", () => {
  it("sorts every status into open or final, and held within open", () => {
    const sorted = REQUEST_STATUSES.map((s) => [s, isOpenRequest(s), isFinalRequest(s), isHeldRequest(s)]);
    expect(sorted).toEqual([
      ["pending_approval", true, false, false],
      ["sent", true, false, false],
      ["claimed", true, false, true],
      ["working", true, false, true],
      ["done", false, true, false],
      ["declined", false, true, false],
      ["cancelled", false, true, false],
    ]);
  });

  it("reads a held request as sent again once its lease has passed", () => {
    for (const held of ["claimed", "working"] as const) {
      expect(effectiveStatus(held, at(1), NOW)).toBe(held);
      expect(effectiveStatus(held, at(0), NOW)).toBe("sent");
      expect(effectiveStatus(held, at(-60), NOW)).toBe("sent");
      // As JSON delivers it.
      expect(effectiveStatus(held, at(-60).toISOString(), NOW)).toBe("sent");
      expect(effectiveStatus(held, at(60).toISOString(), NOW)).toBe(held);
      expect(effectiveStatus(held, null, NOW)).toBe(held);
    }
    for (const other of ["pending_approval", "sent", "done", "declined", "cancelled"] as const) expect(effectiveStatus(other, at(-60), NOW)).toBe(other);
  });
});

describe("what the author may still do", () => {
  const request = (status: RequestStatus, kind: "owner" | "guest", direct = false): Pick<CanvasRequest, "status" | "author" | "direct"> => ({
    status,
    author: { kind, name: kind === "owner" ? "owner" : "Priya" },
    direct,
  });

  it("lets the owner edit a guest's waiting request and their own unclaimed one", () => {
    expect(canEditRequest(request("pending_approval", "guest"), "owner")).toBe(true);
    expect(canEditRequest(request("sent", "owner"), "owner")).toBe(true);
    // Approved text is what a chat reads: it does not change after that.
    expect(canEditRequest(request("sent", "guest"), "owner")).toBe(false);
    expect(canEditRequest(request("sent", "guest", true), "owner")).toBe(false);
    for (const status of ["claimed", "working", "done", "declined", "cancelled"] as const) expect(canEditRequest(request(status, "owner"), "owner")).toBe(false);
  });

  it("lets a guest edit while it waits for approval, or while unclaimed on a direct link", () => {
    expect(canEditRequest(request("pending_approval", "guest"), "guest")).toBe(true);
    expect(canEditRequest(request("sent", "guest", true), "guest")).toBe(true);
    expect(canEditRequest(request("sent", "guest", false), "guest")).toBe(false);
    // The owner edited it: the guest can no longer change the text, and the owner still can.
    expect(canEditRequest({ ...request("pending_approval", "guest"), edited: true }, "guest")).toBe(false);
    expect(canEditRequest({ ...request("pending_approval", "guest"), edited: true }, "owner")).toBe(true);
    for (const status of ["claimed", "working", "done", "declined", "cancelled"] as const) expect(canEditRequest(request(status, "guest", true), "guest")).toBe(false);
  });

  it("lets an open request be cancelled", () => {
    expect(REQUEST_STATUSES.filter((status) => canCancelRequest({ status }))).toEqual(["pending_approval", "sent", "claimed", "working"]);
  });
});

describe("the lines a page shows", () => {
  const claim = { by: "claude:shop", at: NOW, leaseExpiresAt: at(900) };
  const line = (status: RequestStatus, reader: "owner" | "guest", held = false) =>
    requestStatusLine({ status, claim: held ? claim : null, author: { kind: "guest", name: "Priya" }, direct: false }, reader);

  it("names the chat for the owner and only says the chat for a guest", () => {
    expect(line("pending_approval", "owner")).toBe("Waiting for your approval");
    expect(line("pending_approval", "guest")).toBe("Waiting for the owner's approval");
    expect(line("sent", "owner")).toBe("Sent, waiting for the chat");
    expect(line("claimed", "owner", true)).toBe("Picked up by claude:shop");
    expect(line("claimed", "guest", true)).toBe("Picked up by the chat");
    expect(line("working", "owner", true)).toBe("claude:shop is working on it");
    expect(line("working", "guest", true)).toBe("The chat is working on it");
    expect(line("done", "guest")).toBe("Done");
    expect(line("declined", "owner")).toBe("Declined");
    expect(line("cancelled", "owner")).toBe("Cancelled");
    for (const status of REQUEST_STATUSES) for (const reader of ["owner", "guest"] as const) expect(line(status, reader, true)).not.toMatch(/—|undefined/);
  });

  it("says who will receive a request", () => {
    expect(presenceLine({ state: "listening", actor: "claude:shop" })).toBe("Chat connected: claude:shop");
    expect(presenceLine({ state: "listening", actor: null })).toBe("Chat connected");
    // A chat that only made a call lately is not waiting: the page does not say it is connected.
    expect(presenceLine({ state: "recent", actor: "claude:shop" })).toBe("A chat was active a moment ago. It sees your request on its next call");
    expect(presenceLine({ state: "none", actor: null })).toBe("No chat connected, your request will wait");
  });
});

describe("keys and refs", () => {
  it("makes keys that fit both patterns and differ each time", () => {
    const keys = Array.from({ length: 50 }, () => randomKey());
    expect(new Set(keys).size).toBe(50);
    for (const key of keys) {
      expect(key).toHaveLength(32);
      expect(IDEMPOTENCY_KEY_PATTERN.test(key)).toBe(true);
      expect(GUEST_KEY_PATTERN.test(key)).toBe(true);
    }
  });

  it("holds refs, ids and keys to their shapes", () => {
    expect(["RQ-7", "RQ-120"].every((r) => REQUEST_REF_PATTERN.test(r))).toBe(true);
    expect(["rq-7", "RQ-", "RQ-7a", "CV-7", " RQ-7"].some((r) => REQUEST_REF_PATTERN.test(r))).toBe(false);
    expect(REQUEST_ID_PATTERN.test("abcdefghij234567abcd")).toBe(true);
    expect(["RQ-7", "abcdefghij234567abc", "ABCDEFGHIJ234567ABCD", "../abcdefghij234567a"].some((r) => REQUEST_ID_PATTERN.test(r))).toBe(false);
    expect(["short", "a".repeat(21), "has space in the key value 1", `${"a".repeat(22)}/`, "a".repeat(65)].some((k) => GUEST_KEY_PATTERN.test(k))).toBe(false);
    expect(["1234567", "a".repeat(65), "with.dots.in.it"].some((k) => IDEMPOTENCY_KEY_PATTERN.test(k))).toBe(false);
  });
});

import { describe, expect, it } from "vitest";
import { SHARE_MAX_EXPIRY_SECONDS, SHARE_MIN_EXPIRY_SECONDS } from "@/lib/canvas/limits";
import {
  canRemoveImages,
  copyHint,
  createBody,
  DEFAULT_LASTS,
  editedPhrase,
  editWarning,
  expiryPhrase,
  lastsNote,
  lastsSeconds,
  LINK_LASTS,
  linkCounts,
  linkTitle,
  openedPhrase,
  purgedPhrase,
  requestsNote,
  requestsPhrase,
  revokedNotice,
  span,
  waitingRequests,
  withFrame,
} from "./share-logic";

const NOW = new Date("2026-12-24T10:00:00Z");
const at = (seconds: number) => new Date(NOW.getTime() + seconds * 1000);

describe("how long a link lasts", () => {
  it("offers 1 hour, 1 day, 7 days, 30 days and a permanent link, and starts on 7 days", () => {
    expect(LINK_LASTS.map((l) => l.label)).toEqual(["1 hour", "1 day", "7 days", "30 days", "Permanent (until you turn it off)"]);
    expect(LINK_LASTS.map((l) => l.seconds)).toEqual([3600, 86_400, 604_800, 2_592_000, null]);
    expect(DEFAULT_LASTS).toBe("7d");
  });

  it("keeps every temporary choice inside what the server accepts", () => {
    for (const l of LINK_LASTS) {
      if (l.seconds === null) continue;
      expect(l.seconds).toBeGreaterThanOrEqual(SHARE_MIN_EXPIRY_SECONDS);
      expect(l.seconds).toBeLessThanOrEqual(SHARE_MAX_EXPIRY_SECONDS);
    }
  });

  it("sends null for the permanent link", () => {
    expect(lastsSeconds("never")).toBeNull();
    expect(lastsSeconds("1h")).toBe(3600);
  });

  it("says which of the two kinds of link it will be", () => {
    expect(lastsNote("7d")).toBe("Temporary link. It stops working 7 days after you create it.");
    expect(lastsNote("1h", true)).toBe("Temporary link. It stops working 1 hour from now.");
    expect(lastsNote("never")).toBe("Permanent link. It never expires.");
  });
});

describe("the warning for an edit link", () => {
  const base = "Anyone with this link can change and delete things on this canvas and upload images. They cannot see anything else in Taskhub.";

  it("shows nothing for a view link", () => {
    expect(editWarning("view", "never")).toBeNull();
  });

  it("says what a visitor can do", () => {
    expect(editWarning("edit", "7d")).toBe(base);
    expect(editWarning("edit", null)).toBe(base);
  });

  it("adds the sentence about a permanent link", () => {
    expect(editWarning("edit", "never")).toBe(`${base} This link never expires. Anyone who gets it can change this canvas until you turn it off.`);
  });
});

describe("what Create sends", () => {
  it("sends the defaults as a 7-day view link without a label", () => {
    expect(createBody({ mode: "view", lasts: "7d", label: "  ", freeze: false })).toEqual({ mode: "view", expiresIn: 604_800 });
  });

  it("trims the label and sends a freeze for a view link", () => {
    expect(createBody({ mode: "view", lasts: "never", label: " Design review ", freeze: true })).toEqual({
      mode: "view",
      label: "Design review",
      expiresIn: null,
      freeze: true,
    });
  });

  it("never sends a frozen edit link", () => {
    expect(createBody({ mode: "edit", lasts: "1d", label: "", freeze: true })).toEqual({ mode: "edit", expiresIn: 86_400 });
  });

  it("pins a version with a view link, and never sends freeze beside it", () => {
    expect(createBody({ mode: "edit", lasts: "1h", label: "", freeze: true, versionId: 12 })).toEqual({ mode: "view", expiresIn: 3600, versionId: 12 });
  });
});

describe("the copied URL", () => {
  it("is the link itself, or opens at a frame", () => {
    expect(withFrame("https://example.test/share/abc", null)).toBe("https://example.test/share/abc");
    expect(withFrame("https://example.test/share/abc", "T-12")).toBe("https://example.test/share/abc#frame=T-12");
    expect(withFrame("https://example.test/share/abc", "checkout-flow")).toBe("https://example.test/share/abc#frame=checkout-flow");
  });

  it("names the key of the visitor's platform when the clipboard is refused", () => {
    expect(copyHint("MacIntel")).toBe("Press Cmd+C to copy");
    expect(copyHint("Win32")).toBe("Press Ctrl+C to copy");
    expect(copyHint("")).toBe("Press Ctrl+C to copy");
  });
});

describe("the count on the Share button", () => {
  it("counts links that are neither revoked nor expired, and those that can edit", () => {
    expect(
      linkCounts([
        { status: "active", mode: "view" },
        { status: "active", mode: "edit" },
        { status: "expired", mode: "edit" },
        { status: "revoked", mode: "view" },
      ]),
    ).toEqual({ active: 2, edit: 1 });
    expect(linkCounts([])).toEqual({ active: 0, edit: 0 });
  });
});

describe("a link in the list", () => {
  it("is named by its label, or by its kind", () => {
    expect(linkTitle({ label: "Design review", mode: "edit", frozen: false })).toBe("Design review");
    expect(linkTitle({ label: "", mode: "view", frozen: false })).toBe("View link");
    expect(linkTitle({ label: "", mode: "edit", frozen: false })).toBe("Edit link");
    expect(linkTitle({ label: "", mode: "view", frozen: true })).toBe("Frozen link");
  });

  it("offers to remove images only for an edit link that has images of its own in store", () => {
    expect(canRemoveImages({ mode: "edit", images: { count: 2, bytes: 120_000 } })).toBe(true);
    // Every upload matched bytes the Space already held: the link stored nothing a revoke could remove.
    expect(canRemoveImages({ mode: "edit", images: { count: 0, bytes: 0 } })).toBe(false);
    expect(canRemoveImages({ mode: "edit" })).toBe(false);
    expect(canRemoveImages({ mode: "view", images: { count: 2, bytes: 120_000 } })).toBe(false);
  });

  it("says what a revoke removed, also when that was nothing", () => {
    expect(revokedNotice({ removedElements: 0, removedAssets: 0 }, false)).toBe("Link turned off.");
    expect(revokedNotice({ removedElements: 2, removedAssets: 1 }, true)).toBe("Link turned off. 2 elements that showed its images were removed.");
    expect(revokedNotice({ removedElements: 1, removedAssets: 0 }, true)).toBe("Link turned off. The element that showed its image was removed.");
    expect(revokedNotice({ removedElements: 0, removedAssets: 1 }, true)).toBe("Link turned off. Its images were no longer on the canvas, and their files are deleted.");
    expect(revokedNotice({ removedElements: 0, removedAssets: 0 }, true)).toBe("Link turned off. No image of this link was left to remove.");
  });
});

describe("lengths of time", () => {
  it("rounds to the nearest whole unit", () => {
    expect(span(0)).toBe("less than a minute");
    expect(span(59)).toBe("less than a minute");
    expect(span(60)).toBe("1 minute");
    expect(span(40 * 60)).toBe("40 minutes");
    expect(span(3600 - 1)).toBe("1 hour");
    expect(span(2 * 3600)).toBe("2 hours");
    expect(span(86_400 - 1)).toBe("1 day");
    expect(span(604_800 - 5)).toBe("7 days");
    expect(span(6 * 86_400)).toBe("6 days");
    expect(span(-5)).toBe("less than a minute");
  });
});

describe("what the list says about a link", () => {
  it("states the expiry of an active link, and that a permanent one has none", () => {
    expect(expiryPhrase({ status: "active", expiresAt: at(6 * 86_400), revokedAt: null }, NOW)).toBe("expires in 6 days");
    expect(expiryPhrase({ status: "active", expiresAt: at(604_800 - 2), revokedAt: null }, NOW)).toBe("expires in 7 days");
    expect(expiryPhrase({ status: "active", expiresAt: at(30), revokedAt: null }, NOW)).toBe("expires in less than a minute");
    expect(expiryPhrase({ status: "active", expiresAt: null, revokedAt: null }, NOW)).toBe("permanent");
  });

  it("states when a past link ended", () => {
    expect(expiryPhrase({ status: "expired", expiresAt: at(-2 * 86_400), revokedAt: null }, NOW)).toBe("expired 2 days ago");
    expect(expiryPhrase({ status: "revoked", expiresAt: at(86_400), revokedAt: at(-3 * 3600) }, NOW)).toBe("turned off 3 hours ago");
    expect(expiryPhrase({ status: "revoked", expiresAt: null, revokedAt: at(-10) }, NOW)).toBe("turned off just now");
  });

  it("reads dates that arrived as text", () => {
    const share = { status: "active" as const, expiresAt: at(3600).toISOString() as unknown as Date, revokedAt: null };
    expect(expiryPhrase(share, NOW)).toBe("expires in 1 hour");
    expect(openedPhrase(at(-7200).toISOString(), NOW)).toBe("last opened 2 hours ago");
  });

  it("states the last use", () => {
    expect(openedPhrase(null, NOW)).toBe("never opened");
    expect(openedPhrase(at(-2 * 3600), NOW)).toBe("last opened 2 hours ago");
    expect(openedPhrase(at(-20), NOW)).toBe("last opened just now");
  });

  it("states the last edit of an edit link only", () => {
    expect(editedPhrase({ mode: "view", lastWriteAt: at(-60) }, NOW)).toBeNull();
    expect(editedPhrase({ mode: "edit", lastWriteAt: null }, NOW)).toBe("no edits yet");
    expect(editedPhrase({ mode: "edit", lastWriteAt: at(-2 * 3600) }, NOW)).toBe("last edit 2 hours ago");
  });
});

describe("requests through a link (section 15)", () => {
  it("sends direct delivery only for a link that can ask or edit, and only when it is switched on", () => {
    expect(createBody({ mode: "ask", lasts: "7d", label: "", freeze: false })).toEqual({ mode: "ask", expiresIn: 604_800 });
    expect(createBody({ mode: "ask", lasts: "7d", label: "", freeze: false, direct: true })).toEqual({ mode: "ask", expiresIn: 604_800, directRequests: true });
    expect(createBody({ mode: "edit", lasts: "1d", label: "", freeze: false, direct: true })).toEqual({ mode: "edit", expiresIn: 86_400, directRequests: true });
    // The switch was set, and then the access went back to "Can view".
    expect(createBody({ mode: "view", lasts: "1d", label: "", freeze: false, direct: true })).toEqual({ mode: "view", expiresIn: 86_400 });
    // A link to one version is a view link whatever the form holds.
    expect(createBody({ mode: "ask", lasts: "1h", label: "", freeze: false, versionId: 3, direct: true })).toEqual({ mode: "view", expiresIn: 3600, versionId: 3 });
  });

  it("an ask link never freezes", () => {
    expect(createBody({ mode: "ask", lasts: "1d", label: "", freeze: true })).toEqual({ mode: "ask", expiresIn: 86_400 });
  });

  it("says who reads a request first, and warns when nobody does", () => {
    expect(requestsNote("view", false)).toBeNull();
    expect(requestsNote("view", true)).toBeNull();
    expect(requestsNote("ask", false)).toEqual({ warn: false, text: expect.stringContaining("You read each request before the chat sees it.") });
    expect(requestsNote("edit", false)?.warn).toBe(false);
    const direct = requestsNote("ask", true);
    expect(direct?.warn).toBe(true);
    expect(direct?.text).toContain("without you reading it first");
    expect(requestsNote("edit", true)?.warn).toBe(true);
  });

  it("names an ask link by its kind", () => {
    expect(linkTitle({ label: "", mode: "ask", frozen: false })).toBe("Ask link");
  });

  it("states what waits, then how requests travel, and nothing for a view link", () => {
    expect(requestsPhrase({ mode: "view", directRequests: false, pendingRequests: 0 })).toBeNull();
    expect(requestsPhrase({ mode: "ask", directRequests: false })).toBeNull();
    expect(requestsPhrase({ mode: "ask", directRequests: true, pendingRequests: 0 })).toBe("requests go straight to the chat");
    expect(requestsPhrase({ mode: "ask", directRequests: false, pendingRequests: 1 })).toBe("1 request waits for you");
    expect(requestsPhrase({ mode: "edit", directRequests: true, pendingRequests: 3 })).toBe("3 requests wait for you");
    expect(waitingRequests({})).toBe(0);
    expect(waitingRequests({ pendingRequests: 2 })).toBe(2);
  });

  it("says how many waiting requests went with a link", () => {
    expect(purgedPhrase(1)).toBe("1 waiting request was removed.");
    expect(purgedPhrase(4)).toBe("4 waiting requests were removed.");
    expect(revokedNotice({ removedElements: 0, removedAssets: 0, purgedRequests: 2 }, false)).toBe("Link turned off. 2 waiting requests were removed.");
    expect(revokedNotice({ removedElements: 1, removedAssets: 1, purgedRequests: 1 }, true)).toBe("Link turned off. The element that showed its image was removed. 1 waiting request was removed.");
    expect(revokedNotice({ removedElements: 0, removedAssets: 0, purgedRequests: 0 }, false)).toBe("Link turned off.");
  });
});

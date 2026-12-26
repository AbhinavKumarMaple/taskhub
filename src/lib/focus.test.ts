import { describe, expect, it } from "vitest";
import { cookieValue, FOCUS_COOKIE, focusCookieString, isSpaceId, resolveFocus, spaceParamOf } from "./focus";

const A = "sp_aaaaaaaaaa";
const B = "sp_bbbbbbbbbb";
const GONE = "sp_cccccccccc";
const active = new Set([A, B]);

describe("resolveFocus", () => {
  it("is All Spaces with no param and no cookie", () => {
    expect(resolveFocus({}, active)).toEqual({ spaceId: null, locked: false, staleCookie: false });
  });

  it("takes a valid ?space= over the cookie", () => {
    expect(resolveFocus({ param: B, cookie: A }, active)).toEqual({ spaceId: B, locked: false, staleCookie: false });
  });

  it("falls back to the cookie when there is no param", () => {
    expect(resolveFocus({ cookie: A }, active).spaceId).toBe(A);
  });

  it("falls back to the cookie when the param names no active Space", () => {
    expect(resolveFocus({ param: GONE, cookie: A }, active).spaceId).toBe(A);
    expect(resolveFocus({ param: "not-an-id", cookie: A }, active).spaceId).toBe(A);
    expect(resolveFocus({ param: "", cookie: A }, active).spaceId).toBe(A);
  });

  it("treats a cookie for a Space that is gone or archived as stale: All Spaces, and clear it", () => {
    expect(resolveFocus({ cookie: GONE }, active)).toEqual({ spaceId: null, locked: false, staleCookie: true });
    expect(resolveFocus({ cookie: "junk" }, active)).toEqual({ spaceId: null, locked: false, staleCookie: true });
    // A valid param still wins, and the cookie is still reported stale.
    expect(resolveFocus({ param: B, cookie: GONE }, active)).toEqual({ spaceId: B, locked: false, staleCookie: true });
  });

  it("ignores the param and the cookie while locked", () => {
    expect(resolveFocus({ param: B, cookie: B, lock: A }, active)).toEqual({ spaceId: A, locked: true, staleCookie: false });
  });

  it("stays locked and shows no Space when the locked Space is gone", () => {
    expect(resolveFocus({ param: B, cookie: B, lock: GONE }, active)).toEqual({ spaceId: null, locked: true, staleCookie: false });
  });

  it("is not locked by a malformed lock cookie", () => {
    expect(resolveFocus({ param: B, lock: "1" }, active)).toEqual({ spaceId: B, locked: false, staleCookie: false });
  });
});

describe("focus helpers", () => {
  it("recognises Space ids", () => {
    expect(isSpaceId(A)).toBe(true);
    expect(isSpaceId("sp_short")).toBe(false);
    expect(isSpaceId(`${A} `)).toBe(false);
    expect(isSpaceId(undefined)).toBe(false);
  });

  it("reads one cookie out of a header", () => {
    const header = `other=1; ${FOCUS_COOKIE}=${A}; x=y`;
    expect(cookieValue(header, FOCUS_COOKIE)).toBe(A);
    expect(cookieValue(header, "missing")).toBeUndefined();
    expect(cookieValue(null, FOCUS_COOKIE)).toBeUndefined();
    expect(cookieValue(`${FOCUS_COOKIE}=%E0%A4%A`, FOCUS_COOKIE)).toBeUndefined();
  });

  it("reads ?space= from a Referer", () => {
    expect(spaceParamOf(`https://app.example/board?type=feature&space=${A}`)).toBe(A);
    expect(spaceParamOf("https://app.example/board")).toBeUndefined();
    expect(spaceParamOf(null)).toBeUndefined();
  });

  it("writes a one-year Lax cookie and clears it", () => {
    expect(focusCookieString(A, true)).toBe(`${FOCUS_COOKIE}=${A}; Max-Age=31536000; Path=/; SameSite=Lax; Secure`);
    expect(focusCookieString(null, false)).toBe(`${FOCUS_COOKIE}=; Max-Age=0; Path=/; SameSite=Lax`);
  });
});

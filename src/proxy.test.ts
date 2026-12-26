import { NextRequest } from "next/server";
import { describe, expect, it } from "vitest";
import { FOCUS_COOKIE, FOCUS_MAX_AGE_S } from "./lib/focus";
import { proxy } from "./proxy";
import { createSessionToken, SESSION_COOKIE } from "./server/session";

const SPACE = "sp_aaaaaaaaaa";
const signedIn = `${SESSION_COOKIE}=${encodeURIComponent(createSessionToken())}`;
const page = (cookie: string, headers: Record<string, string> = {}, method = "GET") =>
  proxy(new NextRequest("http://localhost/board?type=feature", { method, headers: { cookie, ...headers } }));
const setCookie = (res: Response) => res.headers.get("set-cookie") ?? "";

describe("the proxy keeps the focus cookie for a year", () => {
  it("sends the remembered Space back on a page load, readable by the page's script", () => {
    const sent = setCookie(page(`${signedIn}; ${FOCUS_COOKIE}=${SPACE}`, { "sec-fetch-dest": "document" }));
    expect(sent).toContain(`${FOCUS_COOKIE}=${SPACE}`);
    expect(sent).toContain(`Max-Age=${FOCUS_MAX_AGE_S}`);
    expect(sent.toLowerCase()).toContain("samesite=lax");
    expect(sent.toLowerCase()).not.toContain("httponly");
  });

  it("does the same for a browser that sends no Sec-Fetch-Dest, going by Accept", () => {
    expect(setCookie(page(`${signedIn}; ${FOCUS_COOKIE}=${SPACE}`, { accept: "text/html,application/xhtml+xml" }))).toContain(`${FOCUS_COOKIE}=${SPACE}`);
  });

  it("sets nothing without a remembered Space, or for a value that is not a Space id", () => {
    const html = { "sec-fetch-dest": "document" };
    expect(setCookie(page(signedIn, html))).toBe("");
    expect(setCookie(page(`${signedIn}; ${FOCUS_COOKIE}=nonsense`, html))).toBe("");
  });

  it("leaves prefetches and Server Actions alone: they could arrive after All Spaces was chosen", () => {
    const cookie = `${signedIn}; ${FOCUS_COOKIE}=${SPACE}`;
    expect(setCookie(page(cookie, { "sec-fetch-dest": "empty" }))).toBe("");
    expect(setCookie(page(cookie, { accept: "*/*" }))).toBe("");
    expect(setCookie(page(cookie))).toBe("");
    expect(setCookie(page(cookie, { "sec-fetch-dest": "document" }, "POST"))).toBe("");
  });

  it("sets nothing for a visitor who is not signed in", () => {
    const res = page(`${FOCUS_COOKIE}=${SPACE}`, { "sec-fetch-dest": "document" });
    expect(res.status).toBe(307);
    expect(setCookie(res)).toBe("");
  });
});

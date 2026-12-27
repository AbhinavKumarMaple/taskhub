import { afterEach, describe, expect, it, vi } from "vitest";
import { ConfigError } from "./errors";
import { chatActor, missingAuthEnv } from "./session";
import { assertAppHost, isShareHost, shareOrigin, shareOriginProblem, shareUrl } from "./share-origin";
import { parseShareToken, shareKey, sharePath, shareToken, signShareId } from "./share-token";

const ID = "k3f7a2mmq7xw5d2ob4tzn6hy3c5e7g2a";
const OTHER_ID = "a".repeat(32);
const LONG = (c: string) => c.repeat(40);

afterEach(() => {
  vi.unstubAllEnvs();
});

function productionEnv(extra: Record<string, string> = {}) {
  vi.stubEnv("NODE_ENV", "production");
  vi.stubEnv("OWNER_PASSWORD", "a long owner password");
  vi.stubEnv("AGENT_TOKEN", LONG("t"));
  vi.stubEnv("SESSION_SECRET", LONG("s"));
  for (const [k, v] of Object.entries(extra)) vi.stubEnv(k, v);
}

describe("share tokens", () => {
  it("builds <id>.<sig> with a 43-character signature and parses it back", () => {
    const token = shareToken(ID);
    expect(token).toMatch(/^[a-z2-7]{32}\.[A-Za-z0-9_-]{43}$/);
    expect(token).toBe(`${ID}.${signShareId(ID)}`);
    expect(token).toHaveLength(76);
    expect(parseShareToken(token)).toBe(ID);
    expect(sharePath(ID)).toBe(`/share/${token}`);
  });

  it("gives the same token for the same id and secret, so an old link can be copied again", () => {
    expect(shareToken(ID)).toBe(shareToken(ID));
    expect(shareToken(OTHER_ID)).not.toBe(shareToken(ID));
  });

  it("refuses a token with any one character of the id changed", () => {
    const token = shareToken(ID);
    for (let i = 0; i < 32; i++) {
      const c = token[i] === "a" ? "b" : "a";
      expect(parseShareToken(token.slice(0, i) + c + token.slice(i + 1)), `position ${i}`).toBeNull();
    }
  });

  it("refuses a token with any one character of the signature changed", () => {
    const token = shareToken(ID);
    for (let i = 33; i < token.length; i++) {
      const c = token[i] === "A" ? "Q" : "A";
      expect(parseShareToken(token.slice(0, i) + c + token.slice(i + 1)), `position ${i}`).toBeNull();
    }
  });

  it("refuses the signature of another id", () => {
    expect(parseShareToken(`${ID}.${signShareId(OTHER_ID)}`)).toBeNull();
  });

  it("refuses a wrong length, a cut token and other shapes", () => {
    const token = shareToken(ID);
    const [id, sig] = token.split(".");
    for (const bad of [
      "",
      id,
      `${id}.`,
      `.${sig}`,
      token.slice(0, -1),
      token.slice(1),
      `${token}A`,
      `${token}.png`,
      `${id}${sig}`,
      `${id}..${sig}`,
      `${id.toUpperCase()}.${sig}`,
      `${id}.${sig.slice(0, 42)}=`,
      ` ${token}`,
      `${token}\n`,
      `${id}/${sig}`,
    ]) {
      expect(parseShareToken(bad), JSON.stringify(bad)).toBeNull();
    }
    expect(parseShareToken(null)).toBeNull();
    expect(parseShareToken(undefined)).toBeNull();
    expect(parseShareToken(12 as unknown as string)).toBeNull();
  });

  it("stops every link when SHARE_SECRET changes", () => {
    const before = shareToken(ID);
    vi.stubEnv("SHARE_SECRET", LONG("x"));
    const after = shareToken(ID);
    expect(after).not.toBe(before);
    expect(parseShareToken(before)).toBeNull();
    expect(parseShareToken(after)).toBe(ID);
    vi.stubEnv("SHARE_SECRET", LONG("y"));
    expect(parseShareToken(after)).toBeNull();
  });

  it("stops every link when SESSION_SECRET changes and SHARE_SECRET is not set", () => {
    const before = shareToken(ID);
    vi.stubEnv("SESSION_SECRET", LONG("z"));
    expect(parseShareToken(before)).toBeNull();
    expect(parseShareToken(shareToken(ID))).toBe(ID);
  });

  it("keeps links alive across a SESSION_SECRET or password change when SHARE_SECRET is set", () => {
    vi.stubEnv("SHARE_SECRET", LONG("x"));
    const token = shareToken(ID);
    vi.stubEnv("SESSION_SECRET", LONG("z"));
    vi.stubEnv("OWNER_PASSWORD", "another password");
    expect(parseShareToken(token)).toBe(ID);
  });

  it("does not put OWNER_PASSWORD into the derived key", () => {
    const token = shareToken(ID);
    vi.stubEnv("OWNER_PASSWORD", "another password");
    expect(parseShareToken(token)).toBe(ID);
  });

  it("accepts a short SHARE_SECRET outside production", () => {
    vi.stubEnv("SHARE_SECRET", "short");
    expect(shareKey()).toBe("short");
    expect(parseShareToken(shareToken(ID))).toBe(ID);
    expect(missingAuthEnv()).toEqual([]);
  });

  it("is a config error with a short SHARE_SECRET in production", () => {
    productionEnv({ SHARE_SECRET: "x".repeat(31) });
    expect(() => shareKey()).toThrow(ConfigError);
    expect(() => shareToken(ID)).toThrow(ConfigError);
    expect(() => parseShareToken(`${ID}.${"A".repeat(43)}`)).toThrow(ConfigError);
    expect(missingAuthEnv()).toEqual(["SHARE_SECRET (at least 32 characters)"]);
  });

  it("works in production with a long SHARE_SECRET, and without one", () => {
    productionEnv({ SHARE_SECRET: "x".repeat(32) });
    expect(missingAuthEnv()).toEqual([]);
    expect(parseShareToken(shareToken(ID))).toBe(ID);
    vi.stubEnv("SHARE_SECRET", "");
    expect(missingAuthEnv()).toEqual([]);
    expect(parseShareToken(shareToken(ID))).toBe(ID);
  });
});

describe("the share origin", () => {
  const req = (host: string, forwarded?: string) =>
    new Request(`http://${host}/board`, { headers: forwarded ? { "x-forwarded-host": forwarded } : {} });

  it("is off by default: one origin, every host is the app", () => {
    expect(shareOrigin()).toBeNull();
    expect(shareUrl("http://localhost:3110", "/share/abc")).toBe("http://localhost:3110/share/abc");
    expect(isShareHost(req("localhost:3110"))).toBe(false);
    expect(() => assertAppHost(req("localhost:3110"))).not.toThrow();
  });

  it("builds share URLs with SHARE_ORIGIN when it is set", () => {
    vi.stubEnv("SHARE_ORIGIN", "https://shop-share.example.net/");
    expect(shareOrigin()).toBe("https://shop-share.example.net");
    expect(shareUrl("https://shop.example.org", "/share/abc")).toBe("https://shop-share.example.net/share/abc");
  });

  it("tells the share host from the app host, reading x-forwarded-host first", () => {
    vi.stubEnv("SHARE_ORIGIN", "https://shop-share.example.net");
    expect(isShareHost(req("shop-share.example.net"))).toBe(true);
    expect(isShareHost(req("internal:3000", "shop-share.example.net"))).toBe(true);
    expect(isShareHost(req("internal:3000", "SHOP-SHARE.example.net"))).toBe(true);
    expect(isShareHost(req("shop.example.org"))).toBe(false);
    expect(() => assertAppHost(req("shop.example.org"))).not.toThrow();
    expect(() => assertAppHost(req("shop-share.example.net"))).toThrow(expect.objectContaining({ status: 404, code: "not_found" }));
  });

  it("is a config error when the share host is a subdomain of the app host, or the other way round", () => {
    vi.stubEnv("SHARE_ORIGIN", "https://share.shop.example.org");
    expect(shareOriginProblem("shop.example.org")).toMatch(/different site/);
    expect(() => isShareHost(req("shop.example.org"))).toThrow(ConfigError);
    expect(() => assertAppHost(req("shop.example.org"))).toThrow(expect.objectContaining({ status: 500, code: "config" }));
    vi.stubEnv("SHARE_ORIGIN", "https://example.org");
    expect(() => isShareHost(req("shop.example.org"))).toThrow(ConfigError);
  });

  it("names an origin that equals the app host, with or without a port", () => {
    vi.stubEnv("SHARE_ORIGIN", "http://localhost:3118");
    expect(shareOriginProblem("localhost:3118")).toMatch(/different site/);
    expect(shareOriginProblem("localhost:3117")).toMatch(/different site/);
    expect(shareOriginProblem("shop.example.org")).toBeNull();
    expect(shareOriginProblem("notlocalhost")).toBeNull();
  });

  it("is a config error when SHARE_ORIGIN is not an http(s) URL", () => {
    vi.stubEnv("SHARE_ORIGIN", "shop-share.example.net");
    expect(() => shareOrigin()).toThrow(ConfigError);
    vi.stubEnv("SHARE_ORIGIN", "ftp://shop-share.example.net");
    expect(() => shareOrigin()).toThrow(ConfigError);
  });
});

describe("chatActor", () => {
  it("keeps a chat from recording itself as the owner or as a guest, in any letter case", () => {
    expect(chatActor("owner")).toBe("chat:owner");
    expect(chatActor("Owner")).toBe("chat:Owner");
    expect(chatActor("guest:x")).toBe("chat:guest:x");
    expect(chatActor("Guest:x")).toBe("chat:Guest:x");
    expect(chatActor("GUEST:reviewer")).toBe("chat:GUEST:reviewer");
  });

  it("reserves the bare words a request thread uses for the owner and a guest", () => {
    // A request names who closed it and who replied: `owner`, `guest`, or a chat. A chat cannot take the first two.
    expect(chatActor("guest")).toBe("chat:guest");
    expect(chatActor("Guest")).toBe("chat:Guest");
    expect(chatActor("the owner")).toBe("chat:the owner");
    expect(chatActor("The  Owner")).toBe("chat:The  Owner");
  });

  it("leaves other names alone", () => {
    expect(chatActor("claude:shop")).toBe("claude:shop");
    expect(chatActor("guests")).toBe("guests");
    expect(chatActor("owners")).toBe("owners");
    expect(chatActor("  ")).toBe("chat");
    expect(chatActor(null)).toBe("chat");
  });
});

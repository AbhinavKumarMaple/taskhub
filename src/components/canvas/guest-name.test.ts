import { describe, expect, it } from "vitest";
import { cleanGuestName } from "./guest-name";

describe("cleanGuestName", () => {
  it("keeps letters of any script, digits, spaces and . _ ' -", () => {
    expect(cleanGuestName("Reviewer")).toBe("Reviewer");
    expect(cleanGuestName("Ana María O'Neil-Smith jr. team_2")).toBe("Ana María O'Neil-Smith jr. team_2");
    expect(cleanGuestName("Ελένη 李")).toBe("Ελένη 李");
  });

  it("makes one line of at most 40 characters without a colon, a tag or a control character (edge case 111)", () => {
    const raw = `  Design\nreview: <b>QA</b>\u202e team \u200d ${"x".repeat(80)}`;
    const name = cleanGuestName(raw);
    expect(name).toBe(`Design review bQAb team ${"x".repeat(16)}`);
    expect([...name]).toHaveLength(40);
    expect(cleanGuestName("guest:owner")).toBe("guestowner");
  });

  it("is empty for a name with nothing to keep, so the page falls back to Guest", () => {
    expect(cleanGuestName("   ")).toBe("");
    expect(cleanGuestName(":::<>")).toBe("");
    expect(cleanGuestName("\u0301\u0301")).toBe("");
  });
});

import { execFileSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { envExports, keychainCommands, keychainService, shQuote } from "./shell-env";

/** What a real shell makes of the quoted word. */
function shellReads(word: string): string {
  return execFileSync("/bin/sh", ["-c", `printf '%s' ${word}`], { encoding: "utf8" });
}

describe("shQuote", () => {
  it("wraps a plain value in single quotes", () => {
    expect(shQuote("abc123")).toBe("'abc123'");
  });

  it("keeps a single quote inside the word", () => {
    expect(shQuote("it's")).toBe(`'it'\\''s'`);
  });

  it("round-trips hostile values through a shell unchanged", () => {
    for (const value of [`a'; echo pwned; '`, `$(echo pwned)`, "`echo pwned`", `a"b\\c $HOME`, `''`, `'`, ""]) {
      expect(shellReads(shQuote(value))).toBe(value);
    }
  });
});

describe("keychainService", () => {
  it("lowercases the name and keeps its spaces, as th does with a folder name", () => {
    expect(keychainService(" My Side Project ")).toBe("taskhub-space-my side project");
    expect(keychainService("personal")).toBe("taskhub-space-personal");
  });
});

describe("envExports", () => {
  it("exports the token and the key", () => {
    expect(envExports("tok", "sk_1")).toBe(`export TASKHUB_TOKEN='tok'\nexport TASKHUB_KEY='sk_1'`);
  });

  it("leaves a comment when no Space is picked", () => {
    expect(envExports("tok", "")).toBe(`export TASKHUB_TOKEN='tok'\n# pick a Space above to add TASKHUB_KEY`);
  });

  it("sets exactly the given values when a shell runs it", () => {
    const token = `t'k; echo pwned`;
    const out = execFileSync("/bin/sh", ["-c", `${envExports(token, "sk_'x")}\nprintf '%s|%s' "$TASKHUB_TOKEN" "$TASKHUB_KEY"`], {
      encoding: "utf8",
    });
    expect(out).toBe(`${token}|sk_'x`);
  });
});

describe("keychainCommands", () => {
  it("saves only the token when no Space is picked", () => {
    expect(keychainCommands("tok")).toBe(`security add-generic-password -U -a "$USER" -s taskhub-agent-token -w 'tok'`);
  });

  it("adds the picked Space's key under its service name", () => {
    expect(keychainCommands("tok", { name: "Task Hub", key: "sk_1" }).split("\n")[1]).toBe(
      `security add-generic-password -U -a "$USER" -s 'taskhub-space-task hub' -w 'sk_1'`,
    );
  });

  it("quotes a service name a shell would otherwise read", () => {
    expect(keychainCommands("tok", { name: "a;b", key: "sk_1" }).split("\n")[1]).toContain(`-s 'taskhub-space-a;b' -w`);
  });
});

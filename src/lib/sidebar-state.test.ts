import { describe, expect, it } from "vitest";
import {
  isCollapsedValue,
  isSidebarShortcut,
  isTypingTarget,
  nextThemePref,
  SIDEBAR_KEY,
  SIDEBAR_SCRIPT,
  sidebarToggleLabel,
  sidebarValue,
} from "./sidebar-state";

const key = (over: Partial<Parameters<typeof isSidebarShortcut>[0]>) => ({
  key: "b",
  metaKey: false,
  ctrlKey: false,
  altKey: false,
  shiftKey: false,
  ...over,
});

/** Runs the inline script against a fake window and returns the dataset it leaves on <html>. */
function runScript(stored: string | null | Error) {
  const dataset: Record<string, string> = {};
  const localStorage = {
    getItem(k: string) {
      if (stored instanceof Error) throw stored;
      return k === SIDEBAR_KEY ? stored : null;
    },
  };
  new Function("localStorage", "document", SIDEBAR_SCRIPT)(localStorage, { documentElement: { dataset } });
  return dataset;
}

describe("stored sidebar value", () => {
  it("is collapsed only for the collapsed value", () => {
    expect(isCollapsedValue("collapsed")).toBe(true);
    for (const v of ["expanded", "", "true", "COLLAPSED", null, undefined]) expect(isCollapsedValue(v)).toBe(false);
  });

  it("round-trips through sidebarValue", () => {
    expect(isCollapsedValue(sidebarValue(true))).toBe(true);
    expect(isCollapsedValue(sidebarValue(false))).toBe(false);
  });

  it("names the toggle by what it does next", () => {
    expect(sidebarToggleLabel(false)).toBe("Collapse sidebar");
    expect(sidebarToggleLabel(true)).toBe("Expand sidebar");
  });
});

describe("inline script", () => {
  it("marks <html> when the saved state is collapsed", () => {
    expect(runScript("collapsed")).toEqual({ sidebar: "collapsed" });
  });

  it("leaves <html> alone otherwise, and when storage throws", () => {
    expect(runScript("expanded")).toEqual({});
    expect(runScript(null)).toEqual({});
    expect(runScript(new Error("blocked"))).toEqual({});
  });
});

describe("shortcut", () => {
  it("is Cmd+B or Ctrl+B in either case", () => {
    expect(isSidebarShortcut(key({ metaKey: true }))).toBe(true);
    expect(isSidebarShortcut(key({ ctrlKey: true }))).toBe(true);
    expect(isSidebarShortcut(key({ metaKey: true, key: "B" }))).toBe(true);
  });

  it("is not a bare B, another key, or B with Shift or Alt", () => {
    expect(isSidebarShortcut(key({}))).toBe(false);
    expect(isSidebarShortcut(key({ metaKey: true, key: "k" }))).toBe(false);
    expect(isSidebarShortcut(key({ metaKey: true, shiftKey: true }))).toBe(false);
    expect(isSidebarShortcut(key({ ctrlKey: true, altKey: true }))).toBe(false);
  });
});

describe("typing target", () => {
  const inside = (match: boolean) => ({ closest: () => (match ? {} : null) });

  it("is true inside a field or an editable element", () => {
    expect(isTypingTarget(inside(true))).toBe(true);
    expect(isTypingTarget({ isContentEditable: true, closest: () => null })).toBe(true);
  });

  it("is false elsewhere and for targets that are not elements", () => {
    expect(isTypingTarget(inside(false))).toBe(false);
    expect(isTypingTarget(null)).toBe(false);
    expect(isTypingTarget({})).toBe(false);
  });

  it("asks for inputs, textareas, selects and contenteditable", () => {
    let asked = "";
    isTypingTarget({
      closest: (s: string) => {
        asked = s;
        return null;
      },
    });
    for (const part of ["input", "textarea", "select", "[contenteditable]"]) expect(asked).toContain(part);
  });
});

describe("theme cycle", () => {
  it("goes light, system, dark and back", () => {
    expect(nextThemePref("light")).toBe("system");
    expect(nextThemePref("system")).toBe("dark");
    expect(nextThemePref("dark")).toBe("light");
  });
});

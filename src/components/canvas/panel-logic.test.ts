import { describe, expect, it } from "vitest";
import { inspectorIsCollapsed, inspectorShows, outlineIsOpen, outlineToggled, panelShortcut, readPanelPref, unseenShortcut } from "./panel-logic";

describe("readPanelPref", () => {
  it("knows the two stored words and nothing else", () => {
    expect(readPanelPref("open")).toBe("open");
    expect(readPanelPref("closed")).toBe("closed");
    expect(readPanelPref("")).toBeNull();
    expect(readPanelPref(null)).toBeNull();
    expect(readPanelPref(undefined)).toBeNull();
    expect(readPanelPref("true")).toBeNull();
  });
});

describe("outlineIsOpen", () => {
  const base = { session: null, pref: null, wide: true, beside: true } as const;

  it("is closed during hydration, when nothing is known yet", () => {
    expect(outlineIsOpen({ session: null, pref: null, wide: false, beside: false })).toBe(false);
  });

  it("on a first visit opens from 1280 px and stays closed below", () => {
    expect(outlineIsOpen(base)).toBe(true);
    expect(outlineIsOpen({ ...base, wide: false })).toBe(false);
    expect(outlineIsOpen({ ...base, wide: false, beside: false })).toBe(false);
  });

  it("follows what the browser remembers while the panel sits beside the canvas", () => {
    expect(outlineIsOpen({ ...base, pref: "closed" })).toBe(false);
    expect(outlineIsOpen({ ...base, pref: "open", wide: false })).toBe(true);
  });

  it("starts closed below 1024 px even when remembered open", () => {
    expect(outlineIsOpen({ ...base, pref: "open", wide: false, beside: false })).toBe(false);
  });

  it("lets the page's own choice win over what is remembered", () => {
    expect(outlineIsOpen({ ...base, pref: "closed", session: true })).toBe(true);
    expect(outlineIsOpen({ ...base, pref: "open", session: false })).toBe(false);
    expect(outlineIsOpen({ ...base, wide: false, beside: false, session: true })).toBe(true);
  });
});

describe("outlineToggled", () => {
  it("remembers the choice beside the canvas and ends the page's own choice", () => {
    expect(outlineToggled(false, true)).toEqual({ pref: "closed", session: null });
    expect(outlineToggled(true, true)).toEqual({ pref: "open", session: null });
  });

  it("holds for this page only below 1024 px", () => {
    expect(outlineToggled(true, false)).toEqual({ pref: undefined, session: true });
    expect(outlineToggled(false, false)).toEqual({ pref: undefined, session: false });
  });
});

describe("inspectorIsCollapsed", () => {
  it("on a first visit is collapsed below 1280 px only", () => {
    expect(inspectorIsCollapsed(null, true)).toBe(false);
    expect(inspectorIsCollapsed(null, false)).toBe(true);
  });

  it("follows what the browser remembers at any width", () => {
    expect(inspectorIsCollapsed("closed", true)).toBe(true);
    expect(inspectorIsCollapsed("open", false)).toBe(false);
  });
});

describe("inspectorShows", () => {
  const base = { selectedKey: "a", beside: true, collapsed: false, opened: null, closed: null } as const;

  it("never shows without a selection", () => {
    expect(inspectorShows({ ...base, selectedKey: "" })).toBe(false);
    expect(inspectorShows({ ...base, selectedKey: "", collapsed: true, opened: "" })).toBe(false);
  });

  it("opens on selection beside the canvas, except for the selection it was closed for", () => {
    expect(inspectorShows(base)).toBe(true);
    expect(inspectorShows({ ...base, closed: "a" })).toBe(false);
    expect(inspectorShows({ ...base, closed: "b" })).toBe(true);
  });

  it("does not open on selection while collapsed", () => {
    expect(inspectorShows({ ...base, collapsed: true })).toBe(false);
    expect(inspectorShows({ ...base, collapsed: true, selectedKey: "a\nb" })).toBe(false);
  });

  it("collapsed, still shows for the selection it was asked for, and not for the next one", () => {
    expect(inspectorShows({ ...base, collapsed: true, opened: "a" })).toBe(true);
    expect(inspectorShows({ ...base, collapsed: true, opened: "a", selectedKey: "b" })).toBe(false);
  });

  it("below 1024 px shows only when asked for, collapsed or not", () => {
    expect(inspectorShows({ ...base, beside: false })).toBe(false);
    expect(inspectorShows({ ...base, beside: false, opened: "a" })).toBe(true);
    expect(inspectorShows({ ...base, beside: false, collapsed: true, opened: "a" })).toBe(true);
  });
});

describe("panelShortcut", () => {
  const key = (code: string, mods: Partial<{ altKey: boolean; ctrlKey: boolean; metaKey: boolean; shiftKey: boolean }> = { altKey: true }) => ({
    code,
    altKey: false,
    ctrlKey: false,
    metaKey: false,
    shiftKey: false,
    ...mods,
  });

  it("maps Alt+O and Alt+I", () => {
    expect(panelShortcut(key("KeyO"))).toBe("outline");
    expect(panelShortcut(key("KeyI"))).toBe("inspector");
  });

  it("leaves every other key and modifier alone, the main sidebar's keys among them", () => {
    expect(panelShortcut(key("KeyO", {}))).toBeNull();
    expect(panelShortcut(key("KeyT"))).toBeNull();
    expect(panelShortcut(key("KeyB", { metaKey: true }))).toBeNull();
    expect(panelShortcut(key("Backslash", { ctrlKey: true }))).toBeNull();
    expect(panelShortcut(key("KeyO", { altKey: true, ctrlKey: true }))).toBeNull();
    expect(panelShortcut(key("KeyI", { altKey: true, metaKey: true }))).toBeNull();
    expect(panelShortcut(key("KeyI", { altKey: true, shiftKey: true }))).toBeNull();
  });
});

describe("unseenShortcut", () => {
  const key = (code: string, mods: Partial<{ altKey: boolean; ctrlKey: boolean; metaKey: boolean; shiftKey: boolean }>) => ({
    code,
    altKey: false,
    ctrlKey: false,
    metaKey: false,
    shiftKey: false,
    ...mods,
  });

  it("maps Alt+N to the next unseen change and Alt+Shift+N to the previous one", () => {
    expect(unseenShortcut(key("KeyN", { altKey: true }))).toBe("next");
    expect(unseenShortcut(key("KeyN", { altKey: true, shiftKey: true }))).toBe("previous");
  });

  it("leaves a plain N, the browser's own keys and the panel keys alone", () => {
    expect(unseenShortcut(key("KeyN", {}))).toBeNull();
    expect(unseenShortcut(key("KeyN", { metaKey: true }))).toBeNull();
    expect(unseenShortcut(key("KeyN", { altKey: true, ctrlKey: true }))).toBeNull();
    expect(unseenShortcut(key("KeyO", { altKey: true }))).toBeNull();
    expect(panelShortcut(key("KeyN", { altKey: true }))).toBeNull();
  });
});

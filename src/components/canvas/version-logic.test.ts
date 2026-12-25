import { describe, expect, it } from "vitest";
import { VERSION_REASONS } from "@/lib/canvas/types";
import { restoreReport, versionParam, versionTitle } from "./version-logic";

describe("the name of a version in the list", () => {
  it("is the label of a named version", () => {
    expect(versionTitle({ label: "Before the redesign", reason: "manual", actor: "owner" })).toBe("Before the redesign");
    expect(versionTitle({ label: "Pinned by a link", reason: "frame_replace", actor: "claude:shop" })).toBe("Pinned by a link");
  });

  it("says what an automatic version was taken before, and by whom", () => {
    expect(versionTitle({ label: null, reason: "frame_replace", actor: "claude:shop" })).toBe("Automatic, before a frame replace by claude:shop");
    expect(versionTitle({ label: null, reason: "guest_edit", actor: "guest:Reviewer" })).toBe("Automatic, before edits through a link by guest:Reviewer");
    expect(versionTitle({ label: null, reason: "bulk_remove", actor: "owner" })).toBe("Automatic, before a large removal by owner");
  });

  it("calls the copy a restore takes Before your restore", () => {
    expect(versionTitle({ label: null, reason: "restore", actor: "owner" })).toBe("Before your restore");
  });

  it("has words for every reason", () => {
    for (const reason of VERSION_REASONS) expect(versionTitle({ label: null, reason, actor: "owner" })).not.toContain("undefined");
  });
});

describe("the version a preview URL names", () => {
  it("reads a positive whole number", () => {
    expect(versionParam("12")).toBe(12);
    expect(versionParam("2147483647")).toBe(2_147_483_647);
  });

  it("refuses everything else", () => {
    for (const v of [undefined, "", "0", "-1", "1.5", "12abc", " 12", "012", "1e3", "12345678901"]) expect(versionParam(v), String(v)).toBeNull();
  });
});

describe("what a restore reports", () => {
  const result = { seq: 40, restored: ["a", "b"], removed: ["c"], skipped: [], backup: { id: 31 } };

  it("offers the backup version as the undo", () => {
    expect(restoreReport("CV-3", 12, result)).toEqual({ title: "CV-3 restored", description: undefined, changed: true, undo: 31 });
  });

  it("says how many elements were skipped", () => {
    expect(restoreReport("CV-3", 12, { ...result, skipped: [{ id: "x", reason: "bad" }] }).description).toBe("1 element could not be restored.");
    expect(
      restoreReport("CV-3", 12, {
        ...result,
        skipped: [
          { id: "x", reason: "bad" },
          { id: "y", reason: "bad" },
        ],
      }).description,
    ).toBe("2 elements could not be restored.");
  });

  it("offers no undo when no backup was taken", () => {
    expect(restoreReport("CV-3", 12, { ...result, backup: { id: 12 } })).toMatchObject({ changed: true, undo: null });
  });

  it("offers no undo when the canvas already matched the version", () => {
    expect(restoreReport("CV-3", 12, { seq: 39, restored: [], removed: [], skipped: [], backup: { id: 12 } })).toEqual({
      title: "CV-3 already matches this version",
      description: undefined,
      changed: false,
      undo: null,
    });
  });
});

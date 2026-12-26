import { describe, expect, it } from "vitest";
import type { SpaceRef } from "../types";
import { filterFolders, folderKey, folderNames, folderProblem, groupCanvases, hasFolders, normalizeFolder, sameFolder } from "./folders";
import { MAX_FOLDER } from "./limits";

const shop: SpaceRef = { id: "sp_aaaaaaaaaa", name: "Shop", color: "blue" };
const blog: SpaceRef = { id: "sp_bbbbbbbbbb", name: "blog", color: "green" };
const cv = (ref: string, title: string, folder = "", space = shop) => ({ ref, title, folder, space });

describe("folder names", () => {
  it("are trimmed, keep their case, and match with case ignored", () => {
    expect(normalizeFolder("  User   flows \n")).toBe("User flows");
    expect(normalizeFolder(null)).toBe("");
    expect(folderKey(" User Flows ")).toBe("user flows");
    expect(sameFolder("Flows", "flows ")).toBe(true);
    expect(sameFolder("Flows", "Flow")).toBe(false);
    expect(sameFolder("", null)).toBe(true);
  });

  it("drop characters that draw nothing, so look-alike names are one folder", () => {
    expect(normalizeFolder("\u200b")).toBe("");
    expect(normalizeFolder("Flows\u200b")).toBe("Flows");
    expect(normalizeFolder("User\u00ad flows\u202e")).toBe("User flows");
    expect(normalizeFolder("a \u200b b")).toBe("a b");
    expect(normalizeFolder("a\u0007b\tc")).toBe("ab c");
    expect(sameFolder("Flows", "Flows\u200b")).toBe(true);
    // The reserved word cannot be slipped past with a hidden character.
    expect(folderProblem("none\u200b")).toContain("cannot be named");
  });

  it("refuse a name that is too long and the word that lists canvases in no folder", () => {
    expect(folderProblem("")).toBeNull();
    expect(folderProblem("x".repeat(MAX_FOLDER))).toBeNull();
    expect(folderProblem("x".repeat(MAX_FOLDER + 1))).toBe("A folder name can be at most 60 characters.");
    expect(folderProblem(" None ")).toContain('cannot be named "None"');
    expect(folderProblem("None of the above")).toBeNull();
  });
});

describe("groupCanvases", () => {
  it("groups one Space by folder: folders in name order, no folder last, canvases in the order given", () => {
    const groups = groupCanvases([cv("CV-5", "Sign in"), cv("CV-4", "Checkout", "flows"), cv("CV-3", "Pay button", "Before and after"), cv("CV-2", "Refunds", "Flows"), cv("CV-1", "Notes")]);
    expect(groups).toHaveLength(1);
    expect(groups[0].total).toBe(5);
    expect(groups[0].folders.map((f) => [f.name, f.canvases.map((c) => c.ref)])).toEqual([
      ["Before and after", ["CV-3"]],
      // Two spellings are one folder, named by the first one met.
      ["flows", ["CV-4", "CV-2"]],
      ["", ["CV-5", "CV-1"]],
    ]);
    expect(groups[0].folders.map((f) => f.key)).toEqual(["sp_aaaaaaaaaa/before and after", "sp_aaaaaaaaaa/flows", "sp_aaaaaaaaaa/"]);
  });

  it("groups by Space first, in name order with case ignored, and keeps equal folder names of two Spaces apart", () => {
    const groups = groupCanvases([cv("CV-1", "A", "Flows"), cv("CV-2", "B", "Flows", blog), cv("CV-3", "C", "", blog)]);
    expect(groups.map((g) => g.space.name)).toEqual(["blog", "Shop"]);
    expect(groups[0].folders.map((f) => f.name)).toEqual(["Flows", ""]);
    expect(groups[1].folders.map((f) => f.key)).toEqual(["sp_aaaaaaaaaa/flows"]);
    expect(groups[0].folders[0].key).not.toBe(groups[1].folders[0].key);
  });

  it("orders folder names the way people read them, numbers included", () => {
    const names = groupCanvases([cv("CV-1", "a", "Sprint 10"), cv("CV-2", "b", "sprint 2"), cv("CV-3", "c", "Archive ideas")])[0].folders.map((f) => f.name);
    expect(names).toEqual(["Archive ideas", "sprint 2", "Sprint 10"]);
  });

  it("says whether a Space uses folders at all", () => {
    expect(hasFolders(groupCanvases([cv("CV-1", "a"), cv("CV-2", "b")])[0])).toBe(false);
    expect(hasFolders(groupCanvases([cv("CV-1", "a"), cv("CV-2", "b", "Flows")])[0])).toBe(true);
    expect(groupCanvases([])).toEqual([]);
  });
});

describe("filterFolders (the switcher's filter)", () => {
  const folders = groupCanvases([cv("CV-12", "Checkout flow", "Flows"), cv("CV-7", "Refund flow", "Flows"), cv("CV-3", "Pay button", "Before and after"), cv("CV-1", "Loose notes")])[0].folders;

  it("keeps everything for an empty filter", () => {
    expect(filterFolders(folders, "  ")).toEqual(folders);
  });

  it("matches every word against the ref, the title or the folder name, and drops empty folders", () => {
    const refs = (q: string) => filterFolders(folders, q).map((f) => [f.name, f.canvases.map((c) => c.ref)]);
    expect(refs("refund")).toEqual([["Flows", ["CV-7"]]]);
    expect(refs("FLOWS")).toEqual([["Flows", ["CV-12", "CV-7"]]]);
    expect(refs("flows checkout")).toEqual([["Flows", ["CV-12"]]]);
    expect(refs("cv-1")).toEqual([["Flows", ["CV-12"]], ["", ["CV-1"]]]);
    expect(refs("nothing here")).toEqual([]);
  });
});

describe("folderNames (the pickers)", () => {
  it("lists one Space's folders once each, in name order", () => {
    const folders = [
      { space: shop, name: "Flows" },
      { space: shop, name: "Before and after" },
      { space: shop, name: "flows" },
      { space: blog, name: "Posts" },
      { space: shop, name: "" },
    ];
    expect(folderNames(folders, shop.id)).toEqual(["Before and after", "Flows"]);
    expect(folderNames(folders, blog.id)).toEqual(["Posts"]);
    expect(folderNames(folders, null)).toEqual([]);
  });
});

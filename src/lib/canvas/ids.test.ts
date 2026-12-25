import { describe, expect, it } from "vitest";
import {
  didYouMean,
  findCaseClash,
  generateId,
  guestMayCreateId,
  ID_MESSAGE,
  ID_PATTERN,
  idProblem,
  isGeneratedId,
  isValidId,
  RESERVED_ID_MESSAGE,
  sameIdIgnoringCase,
} from "./ids";
import { ELEMENT_KINDS } from "./types";

describe("the id pattern", () => {
  it("accepts letters, digits, dots, dashes and underscores after a letter or digit", () => {
    for (const id of ["T-12", "T-12.3", "co-valid", "cmp-T-12-2", "a", "9", "note_1", "A.b-c_d", "x".repeat(64)]) {
      expect(ID_PATTERN.test(id), id).toBe(true);
      expect(isValidId(id), id).toBe(true);
    }
  });

  it("refuses an empty id, a bad first character, other characters and 65 characters", () => {
    for (const id of ["", "-a", ".a", "_a", "a b", "a/b", "a:b", "é", "a\n", "x".repeat(65)]) {
      expect(idProblem(id), JSON.stringify(id)).toBe(ID_MESSAGE);
    }
    for (const id of [undefined, null, 12, {}, ["a"]]) expect(idProblem(id)).toBe(ID_MESSAGE);
  });

  it("reserves none, in that exact spelling", () => {
    expect(idProblem("none")).toBe(RESERVED_ID_MESSAGE);
    expect(RESERVED_ID_MESSAGE).toBe('"none" cannot be used as an id');
    expect(isValidId("none")).toBe(false);
    expect(isValidId("None")).toBe(true);
    expect(isValidId("none-1")).toBe(true);
  });

  it("lets constructor and toString through, because elements live in a Map", () => {
    const byId = new Map<string, number>();
    for (const id of ["constructor", "toString", "hasOwnProperty", "valueOf"]) {
      expect(isValidId(id), id).toBe(true);
      expect(byId.has(id)).toBe(false);
      byId.set(id, 1);
      expect(byId.get(id)).toBe(1);
    }
    // "__proto__" starts with an underscore, so the pattern already refuses it as an id.
    expect(isValidId("__proto__")).toBe(false);
  });
});

describe("generated ids", () => {
  it("are <kind>-<10 base32 characters> and pass the pattern", () => {
    for (const kind of ELEMENT_KINDS) {
      const id = generateId(kind);
      expect(id).toMatch(new RegExp(`^${kind}-[a-z2-7]{10}$`));
      expect(isValidId(id)).toBe(true);
      expect(isGeneratedId(id)).toBe(true);
      expect(isGeneratedId(id, kind)).toBe(true);
    }
  });

  it("do not repeat", () => {
    const ids = new Set(Array.from({ length: 500 }, () => generateId("note")));
    expect(ids.size).toBe(500);
  });

  it("are told apart from ids a chat would choose", () => {
    expect(isGeneratedId("note-k3f7a2mq7x")).toBe(true);
    expect(isGeneratedId("note-k3f7a2mq7x", "shape")).toBe(false);
    for (const id of ["T-13", "cmp-T-13", "note-K3F7A2MQ7X", "note-k3f7a2mq7", "note-k3f7a2mq7xx", "note-k3f7a2mq18", "thing-k3f7a2mq7x", "t12-why"]) {
      expect(isGeneratedId(id), id).toBe(false);
    }
  });
});

describe("the guest id rule", () => {
  it("allows the generated form with the prefix of the element's kind", () => {
    expect(guestMayCreateId("note-k3f7a2mq7x", "note", false)).toBe(true);
    expect(guestMayCreateId("image-k3f7a2mq7x", "image", false)).toBe(true);
    expect(guestMayCreateId("note-k3f7a2mq7x", "image", false)).toBe(false);
  });

  it("refuses an id a chat will want", () => {
    for (const id of ["T-13", "cmp-T-13", "checkout-flow", "constructor"]) expect(guestMayCreateId(id, "frame", false), id).toBe(false);
  });

  it("allows the id of a tombstone of the canvas, so Put back works", () => {
    expect(guestMayCreateId("T-13", "frame", true)).toBe(true);
    expect(guestMayCreateId("n1", "note", true)).toBe(true);
  });
});

describe("case comparison", () => {
  it("compares ids without case", () => {
    expect(sameIdIgnoringCase("t-12", "T-12")).toBe(true);
    expect(sameIdIgnoringCase("T-12", "T-12")).toBe(true);
    expect(sameIdIgnoringCase("T-12", "T-13")).toBe(false);
  });

  it("finds a live id that differs only by case, and never the id itself", () => {
    const live = ["T-12", "co-valid", "Perf"];
    expect(findCaseClash("t-12", live)).toBe("T-12");
    expect(findCaseClash("PERF", new Set(live))).toBe("Perf");
    expect(findCaseClash("T-12", live)).toBeNull();
    expect(findCaseClash("T-99", live)).toBeNull();
    expect(findCaseClash("t-12", new Map(live.map((id) => [id, 1])).keys())).toBe("T-12");
  });

  it("ends a not-found message with the id that was meant", () => {
    expect(didYouMean("t-12", ["T-12"])).toBe(' Did you mean "T-12"?');
    expect(didYouMean("t-99", ["T-12"])).toBe("");
  });
});

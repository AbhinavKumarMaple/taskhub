import { describe, expect, it } from "vitest";
import { MAX_REQUEST_BODY, MAX_REQUEST_ELEMENTS } from "@/lib/canvas/requests";
import {
  approvalQueue,
  askBox,
  askItems,
  authorText,
  canAsk,
  clickSelection,
  CLOSED_PIN_DAYS,
  decodeRead,
  defaultAskTarget,
  draftProblem,
  encodeRead,
  filterRequests,
  marqueeHits,
  marqueeSelection,
  pinsOf,
  pinTone,
  requestFilters,
  requestNews,
  requestShortcut,
  requestTitle,
  shareModeText,
  showsPin,
  sortRequests,
  targetText,
  withDictation,
  dictationResult,
  dictationTyped,
  startDictation,
  type RequestRow,
} from "./request-logic";
import type { WireRequest } from "./request-transport";
import { parseFlowTransform } from "./request-viewport";

const T0 = "2026-12-27T10:00:00.000Z";
const at = (minutes: number) => new Date(new Date(T0).getTime() + minutes * 60_000).toISOString();

function request(over: Partial<WireRequest> = {}): WireRequest {
  return {
    id: "aaaaaaaaaaaaaaaaaaaa",
    ref: "RQ-1",
    canvas: "CV-1",
    status: "sent",
    author: { kind: "owner", name: "owner" },
    link: null,
    direct: false,
    body: "Move the button up",
    edited: false,
    scope: "elements",
    selection: [{ id: "pay", kind: "shape", title: "Pay now", frame: "f", frameTitle: "Checkout", tasks: [], box: { x: 400, y: 60, w: 200, h: 80 } }],
    snapshot: null,
    claim: null,
    resolution: "",
    changed: { elements: [], tasks: [] },
    replies: [],
    attention: false,
    createdAt: T0,
    updatedAt: T0,
    sentAt: T0,
    closedAt: null,
    closedBy: null,
    ...over,
  };
}

const rows: RequestRow[] = [
  { id: "f", kind: "frame", frame: null, label: "Checkout", box: { x: 0, y: 0, w: 700, h: 400 } },
  { id: "why", kind: "note", frame: "f", label: "Why", box: { x: 20, y: 60, w: 300, h: 120 } },
  { id: "pay", kind: "shape", frame: "f", label: "Pay now", box: { x: 380, y: 60, w: 220, h: 80 } },
  { id: "line", kind: "connector", frame: "f", label: "Why to Pay now", box: { x: 20, y: 60, w: 580, h: 120 } },
  { id: "g", kind: "frame", frame: null, label: "Cart", box: { x: 800, y: 0, w: 500, h: 400 } },
];

describe("canAsk and shareModeText", () => {
  it("lets the owner ask on a canvas that is not archived", () => {
    expect(canAsk({ owner: true, archived: false, share: null })).toBe(true);
    expect(canAsk({ owner: true, archived: true, share: null })).toBe(false);
  });

  it("lets a guest ask on an ask or edit link that is not frozen, and on no other", () => {
    const link = (mode: "view" | "ask" | "edit", frozen = false) => canAsk({ owner: false, archived: false, share: { mode, frozen } });
    expect(link("ask")).toBe(true);
    expect(link("edit")).toBe(true);
    expect(link("view")).toBe(false);
    expect(link("ask", true)).toBe(false);
    expect(canAsk({ owner: false, archived: false, share: null })).toBe(false);
  });

  it("names the three kinds of link", () => {
    expect(shareModeText("view")).toBe("View only");
    expect(shareModeText("ask")).toBe("Can ask");
    expect(shareModeText("edit")).toBe("Can edit");
  });
});

describe("filters and lists", () => {
  const all = [
    request({ id: "a", status: "sent", updatedAt: at(1) }),
    request({ id: "b", status: "done", updatedAt: at(3), closedAt: at(3) }),
    request({ id: "c", status: "pending_approval", author: { kind: "guest", name: "Priya" }, createdAt: at(2), updatedAt: at(2), sentAt: null }),
    request({ id: "d", status: "cancelled", author: { kind: "guest", name: "Sam" }, updatedAt: at(4), closedAt: at(4) }),
    request({ id: "e", status: "pending_approval", author: { kind: "guest", name: "Sam" }, createdAt: at(1), updatedAt: at(5), sentAt: null }),
  ];

  it("offers Mine to the owner only: a guest sees nothing but their own", () => {
    expect(requestFilters("owner").map((f) => f.key)).toEqual(["open", "done", "mine"]);
    expect(requestFilters("guest").map((f) => f.key)).toEqual(["open", "done"]);
  });

  it("splits by open, closed and the owner's own", () => {
    expect(filterRequests(all, "open").map((r) => r.id)).toEqual(["a", "c", "e"]);
    expect(filterRequests(all, "done").map((r) => r.id)).toEqual(["b", "d"]);
    expect(filterRequests(all, "mine").map((r) => r.id)).toEqual(["a", "b"]);
  });

  it("sorts by the last change, newest first, and leaves its input alone", () => {
    expect(sortRequests(all).map((r) => r.id)).toEqual(["e", "d", "b", "c", "a"]);
    expect(all[0].id).toBe("a");
  });

  it("queues what waits for approval, the one that waited longest first", () => {
    expect(approvalQueue(all).map((r) => r.id)).toEqual(["e", "c"]);
  });
});

describe("what a request says about itself", () => {
  it("titles a request with its first line, cut at whole characters", () => {
    expect(requestTitle("  Move it up\nand make it green")).toBe("Move it up");
    expect(requestTitle("")).toBe("Request");
    expect(requestTitle("abcdefghij", 5)).toBe("abcd…");
    expect([...requestTitle("😀😀😀😀😀😀", 4)]).toEqual(["😀", "😀", "😀", "…"]);
  });

  it("says what it is about", () => {
    expect(targetText(request())).toBe("Pay now");
    expect(targetText(request({ scope: "canvas", selection: [] }))).toBe("Whole canvas");
    expect(targetText(request({ selection: [request().selection[0], { ...request().selection[0], id: "x" }] }))).toBe("2 elements");
    expect(targetText(request({ selection: [{ ...request().selection[0], title: "" }] }))).toBe("pay");
  });

  it("marks a guest's name as unverified for the owner, and never shows a guest another name", () => {
    const guest = request({ author: { kind: "guest", name: "Priya" } });
    expect(authorText(request(), "owner")).toBe("You");
    expect(authorText(guest, "owner")).toBe("Priya (guest, unverified name)");
    expect(authorText(request({ author: { kind: "guest", name: "" } }), "owner")).toBe("Guest (guest, unverified name)");
    expect(authorText(guest, "guest")).toBe("You");
    expect(authorText(request(), "guest")).toBe("The owner");
  });
});

describe("pins", () => {
  const now = new Date(at(60)).getTime();

  it("colours a pin by where the request stands", () => {
    expect(pinTone("pending_approval")).toBe("waiting");
    expect(pinTone("sent")).toBe("todo");
    expect(pinTone("claimed")).toBe("progress");
    expect(pinTone("working")).toBe("progress");
    expect(pinTone("done")).toBe("done");
    expect(pinTone("declined")).toBe("danger");
    expect(pinTone("cancelled")).toBe("danger");
  });

  it("shows an open request, and a closed one until it was read or a week passed", () => {
    expect(showsPin(request(), new Set(), now)).toBe(true);
    const done = request({ status: "done", closedAt: at(30) });
    expect(showsPin(done, new Set(), now)).toBe(true);
    expect(showsPin(done, new Set([done.id]), now)).toBe(false);
    expect(showsPin(done, new Set(), now + CLOSED_PIN_DAYS * 86_400_000)).toBe(false);
    // An open request stays even when its id is among the read ones.
    expect(showsPin(request(), new Set([request().id]), now)).toBe(true);
  });

  it("pins a request to the top right corner of its first element as it is now", () => {
    const [pin] = pinsOf([request()], rows, new Set(), now);
    expect(pin.at).toEqual({ x: 600, y: 60 });
    expect(pin.boxes).toEqual([{ x: 380, y: 60, w: 220, h: 80 }]);
    expect(pin.stack).toBe(0);
  });

  it("keeps the place an element had when it is no longer on the canvas", () => {
    const [pin] = pinsOf([request()], rows.filter((row) => row.id !== "pay"), new Set(), now);
    expect(pin.at).toEqual({ x: 600, y: 60 });
    expect(pin.boxes).toEqual([{ x: 400, y: 60, w: 200, h: 80 }]);
  });

  it("pins a request about the whole canvas to the corner of the content, connectors left out", () => {
    const [pin] = pinsOf([request({ scope: "canvas", selection: [] })], rows, new Set(), now);
    expect(pin.at).toEqual({ x: 1300, y: 0 });
    expect(pinsOf([request({ scope: "canvas", selection: [] })], [], new Set(), now)).toEqual([]);
  });

  it("stacks pins on the same corner, the oldest first", () => {
    const pins = pinsOf([request({ id: "new", createdAt: at(5) }), request({ id: "old", createdAt: at(1) }), request({ id: "read", status: "done", closedAt: at(2) })], rows, new Set(["read"]), now);
    expect(pins.map((p) => [p.request.id, p.stack])).toEqual([
      ["old", 0],
      ["new", 1],
    ]);
  });
});

describe("what a composer asks about", () => {
  it("keeps the selected rows that exist, once each, in the order selected", () => {
    expect(askItems(["pay", "gone", "why", "pay"], rows)).toEqual([
      { id: "pay", label: "Pay now", kind: "shape" },
      { id: "why", label: "Why", kind: "note" },
    ]);
  });

  it("stops at the most elements a request may name", () => {
    const many: RequestRow[] = Array.from({ length: MAX_REQUEST_ELEMENTS + 5 }, (_, i) => ({ id: `n${i}`, kind: "note", frame: null, label: "", box: { x: 0, y: 0, w: 1, h: 1 } }));
    const items = askItems(many.map((row) => row.id), many);
    expect(items).toHaveLength(MAX_REQUEST_ELEMENTS);
    expect(items[0].label).toBe("n0");
  });

  it("asks about the frame under the centre of the view when nothing is selected", () => {
    expect(defaultAskTarget(rows, { x: 100, y: 100, w: 400, h: 200 })).toEqual(["f"]);
    expect(defaultAskTarget(rows, { x: 900, y: 100, w: 200, h: 100 })).toEqual(["g"]);
  });

  it("asks about the whole canvas when no frame is under the centre, or the view is not known", () => {
    expect(defaultAskTarget(rows, { x: 700, y: 0, w: 100, h: 100 })).toEqual([]);
    expect(defaultAskTarget(rows, null)).toEqual([]);
  });

  it("takes the smaller of two frames that overlap", () => {
    const inner: RequestRow = { id: "small", kind: "frame", frame: null, label: "Small", box: { x: 250, y: 150, w: 100, h: 100 } };
    expect(defaultAskTarget([...rows, inner], { x: 100, y: 100, w: 400, h: 200 })).toEqual(["small"]);
  });

  it("anchors to the box around the chips, or to nothing for the whole canvas", () => {
    expect(askBox(["why", "pay"], rows)).toEqual({ x: 20, y: 60, w: 580, h: 120 });
    expect(askBox([], rows)).toBeNull();
    expect(askBox(["gone"], rows)).toBeNull();
  });

  it("refuses an empty draft and one that is too long", () => {
    expect(draftProblem("  \n ")).toBe("Write what you want changed.");
    expect(draftProblem("Move it")).toBeNull();
    expect(draftProblem("x".repeat(MAX_REQUEST_BODY))).toBeNull();
    expect(draftProblem("x".repeat(MAX_REQUEST_BODY + 1))).toMatch(/8,000/);
  });
});

describe("selecting in Read mode", () => {
  it("selects what a rectangle touches, a frame only when it is inside, and no connector", () => {
    expect(marqueeHits(rows, { x: 300, y: 100, w: 150, h: 20 })).toEqual(["why", "pay"]);
    expect(marqueeHits(rows, { x: -10, y: -10, w: 720, h: 420 })).toEqual(["f", "why", "pay"]);
    expect(marqueeHits(rows, { x: 720, y: 500, w: 10, h: 10 })).toEqual([]);
  });

  it("selects one with a click, and adds or takes out with Shift", () => {
    expect(clickSelection(["why"], "pay", false)).toEqual(["pay"]);
    expect(clickSelection(["why"], "pay", true)).toEqual(["why", "pay"]);
    expect(clickSelection(["why", "pay"], "why", true)).toEqual(["pay"]);
    expect(clickSelection(["why"], null, false)).toEqual([]);
    expect(clickSelection(["why"], null, true)).toEqual(["why"]);
  });

  it("replaces the selection with a drag, and adds to it with Shift", () => {
    expect(marqueeSelection(["why"], ["pay"], false)).toEqual(["pay"]);
    expect(marqueeSelection(["why"], ["pay", "why"], true)).toEqual(["why", "pay"]);
    expect(marqueeSelection(["why"], [], false)).toEqual([]);
  });
});

describe("requestShortcut", () => {
  const key = (code: string, mods: Partial<{ altKey: boolean; ctrlKey: boolean; metaKey: boolean; shiftKey: boolean }> = {}) => ({ code, altKey: false, ctrlKey: false, metaKey: false, shiftKey: false, ...mods });

  it("takes Alt+A and Alt+R, read from the key's place on the keyboard", () => {
    expect(requestShortcut(key("KeyA", { altKey: true }))).toBe("ask");
    expect(requestShortcut(key("KeyR", { altKey: true }))).toBe("list");
  });

  it("leaves every other combination alone", () => {
    expect(requestShortcut(key("KeyA"))).toBeNull();
    expect(requestShortcut(key("KeyA", { altKey: true, shiftKey: true }))).toBeNull();
    expect(requestShortcut(key("KeyA", { altKey: true, metaKey: true }))).toBeNull();
    expect(requestShortcut(key("KeyA", { altKey: true, ctrlKey: true }))).toBeNull();
    expect(requestShortcut(key("KeyN", { altKey: true }))).toBeNull();
  });
});

describe("withDictation", () => {
  it("adds the spoken words after what was typed, with one space between", () => {
    expect(withDictation("Move it", " up and ", "make it")).toBe("Move it up and make it");
    expect(withDictation("Move it ", "up")).toBe("Move it up");
    expect(withDictation("", " Move it up ")).toBe("Move it up");
    expect(withDictation("Line one\n", "line two")).toBe("Line one\nline two");
  });

  it("leaves the text alone while nothing was heard", () => {
    expect(withDictation("Move it", "", "  ")).toBe("Move it");
  });

  it("never grows past what a request may hold", () => {
    expect([...withDictation("x".repeat(MAX_REQUEST_BODY - 2), "abcdef")]).toHaveLength(MAX_REQUEST_BODY);
  });
});

describe("a dictation", () => {
  const results = (...items: [string, boolean][]) => Object.assign(items.map(([transcript, isFinal]) => ({ isFinal, 0: { transcript } })), {}) as unknown as Parameters<typeof dictationResult>[2];

  it("adds each settled phrase once, and shows the one still being guessed", () => {
    let s = startDictation("Move it");
    let step = dictationResult(s, 0, results(["up a", false]));
    expect(step.text).toBe("Move it up a");
    step = dictationResult(step.state, 0, results(["up and left", true]));
    expect(step.text).toBe("Move it up and left");
    step = dictationResult(step.state, 1, results(["up and left", true], ["then stop", false]));
    expect(step.text).toBe("Move it up and left then stop");
    s = step.state;
    expect(s).toMatchObject({ from: 1, seen: 1 });
  });

  it("does not add a phrase a second time when the person typed while it was still being guessed", () => {
    // The box shows the guess "hello wor". The person types "!". The browser then settles on "hello world".
    let step = dictationResult(startDictation(""), 0, results(["hello wor", false]));
    expect(step.text).toBe("hello wor");
    const typed = dictationTyped(step.state, "hello wor!");
    step = dictationResult(typed, 0, results(["hello world", true]));
    expect(step.text).toBe("hello wor!");
    // What is said next goes after what they typed.
    step = dictationResult(step.state, 1, results(["hello world", true], ["and more", false]));
    expect(step.text).toBe("hello wor! and more");
    step = dictationResult(step.state, 1, results(["hello world", true], ["and more words", true]));
    expect(step.text).toBe("hello wor! and more words");
  });

  it("keeps settled phrases the person then edited, and adds only what is said after", () => {
    let step = dictationResult(startDictation("A"), 0, results(["one", true]));
    expect(step.text).toBe("A one");
    const typed = dictationTyped(step.state, "A won");
    step = dictationResult(typed, 1, results(["one", true], ["two", true]));
    expect(step.text).toBe("A won two");
    // Typing before anything was heard changes only what speech is added to.
    expect(dictationResult(dictationTyped(startDictation(""), "Typed"), 0, results(["said", true])).text).toBe("Typed said");
  });
});

describe("requestNews", () => {
  const claim = { by: "claude:shop", at: T0, leaseExpiresAt: at(15) };

  it("says nothing when nothing a person needs to hear changed", () => {
    expect(requestNews([request()], [request()], "owner")).toBeNull();
    expect(requestNews([], [request()], "owner")).toBeNull();
    expect(requestNews([request()], [], "owner")).toBeNull();
  });

  it("tells the owner about a guest's new request that waits for approval", () => {
    const pending = request({ id: "g", status: "pending_approval", author: { kind: "guest", name: "Priya" } });
    expect(requestNews([], [pending], "owner")).toBe("Priya sent a request that waits for your approval");
    expect(requestNews([], [pending], "guest")).toBeNull();
  });

  it("names the chat to the owner and never to a guest", () => {
    const taken = request({ status: "claimed", claim });
    expect(requestNews([request()], [taken], "owner")).toBe('Request "Move the button up" was picked up by claude:shop');
    expect(requestNews([request()], [taken], "guest")).toBe('Request "Move the button up" was picked up by the chat');
    expect(requestNews([taken], [request({ status: "working", claim })], "guest")).toBe('Request "Move the button up": the chat is working on it');
  });

  it("says each way a request moves on", () => {
    const from = (status: WireRequest["status"]) => [request({ status })];
    expect(requestNews(from("pending_approval"), from("sent"), "guest")).toMatch(/was approved and sent to the chat$/);
    expect(requestNews(from("working"), from("done"), "owner")).toMatch(/is done$/);
    expect(requestNews(from("pending_approval"), from("declined"), "guest")).toMatch(/was declined$/);
    expect(requestNews(from("sent"), from("cancelled"), "owner")).toMatch(/was cancelled$/);
    expect(requestNews(from("claimed"), from("sent"), "owner")).toMatch(/is waiting for a chat again$/);
  });

  it("says a chat replied, and not that the owner did", () => {
    const reply = (kind: "chat" | "owner") => ({ id: 1, kind, author: kind === "chat" ? "claude:shop" : "owner", body: "Done?", tasks: [], elements: [], createdAt: T0 });
    expect(requestNews([request()], [request({ replies: [reply("chat")] })], "owner")).toBe('New reply on request "move the button up"');
    expect(requestNews([request()], [request({ replies: [reply("owner")] })], "owner")).toBeNull();
  });
});

describe("what was read on this device", () => {
  it("reads a stored list, and anything else as empty", () => {
    expect(decodeRead('["a","b"]')).toEqual(["a", "b"]);
    expect(decodeRead(null)).toEqual([]);
    expect(decodeRead("")).toEqual([]);
    expect(decodeRead("{")).toEqual([]);
    expect(decodeRead('{"a":1}')).toEqual([]);
    expect(decodeRead('["a",1,null,"b"]')).toEqual(["a", "b"]);
  });

  it("adds an id once, newest last, and keeps the list short", () => {
    expect(decodeRead(encodeRead(["a", "b"], "a"))).toEqual(["b", "a"]);
    const many = Array.from({ length: 500 }, (_, i) => `r${i}`);
    const kept = decodeRead(encodeRead(many, "new"));
    expect(kept).toHaveLength(400);
    expect(kept[kept.length - 1]).toBe("new");
  });
});

describe("parseFlowTransform", () => {
  it("reads the editor's view from its transform", () => {
    expect(parseFlowTransform("translate(-120.5px, 48px) scale(0.75)")).toEqual({ x: -120.5, y: 48, zoom: 0.75 });
    expect(parseFlowTransform("translate(1e2px,0px) scale(1)")).toEqual({ x: 100, y: 0, zoom: 1 });
  });

  it("reads nothing from anything else", () => {
    expect(parseFlowTransform("")).toBeNull();
    expect(parseFlowTransform("scale(2)")).toBeNull();
    expect(parseFlowTransform("translate(0px, 0px) scale(0)")).toBeNull();
  });
});

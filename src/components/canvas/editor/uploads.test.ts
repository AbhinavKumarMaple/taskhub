import { describe, expect, it } from "vitest";
import { MAX_SVG_BYTES } from "@/lib/canvas/limits";
import { TransportError } from "../transport";
import { chartDataFor } from "./chart-data";
import { imageProblem, imageTypeOf, nameWithoutExtension, rowPlaces, UploadRefused, uploadProblem } from "./uploads";

const file = (name: string, type: string, size = 10) => new File([new Uint8Array(size)], name, { type });

describe("which files the canvas takes", () => {
  it("names a file of another type, and nothing is dropped in silence (edge case 216)", () => {
    expect(imageProblem(file("photo.heic", "image/heic"), false)).toBe("photo.heic is not a PNG, JPEG, GIF, WebP or SVG image");
    expect(imageProblem(file("notes.txt", "text/plain"), false)).toBe("notes.txt is not a PNG, JPEG, GIF, WebP or SVG image");
    for (const [name, type] of [["a.png", "image/png"], ["a.jpg", "image/jpeg"], ["a.gif", "image/gif"], ["a.webp", "image/webp"], ["a.svg", "image/svg+xml"]]) {
      expect(imageProblem(file(name, type), false)).toBeNull();
    }
  });

  it("goes by the extension when the browser gives no type", () => {
    expect(imageTypeOf(file("Shot.PNG", ""))).toBe("image/png");
    expect(imageProblem(file("shot.jpeg", ""), false)).toBeNull();
    expect(imageProblem(file("shot", ""), false)).toBe("shot is not a PNG, JPEG, GIF, WebP or SVG image");
  });

  it("takes no SVG on an edit link, and says so without offering it", () => {
    expect(imageProblem(file("logo.svg", "image/svg+xml"), true)).toBe("logo.svg is not a PNG, JPEG, GIF, WebP image");
    expect(imageProblem(file("a.png", "image/png"), true)).toBeNull();
  });

  it("refuses an SVG over its limit with its size and the limit", () => {
    expect(imageProblem(file("big.svg", "image/svg+xml", MAX_SVG_BYTES + 1), false)).toMatch(/^big\.svg is 2\d\d KB; the limit is 200 KB\.$/);
    expect(imageProblem(file("ok.svg", "image/svg+xml", MAX_SVG_BYTES), false)).toBeNull();
  });

  it("starts the description from the file name without its extension", () => {
    expect(nameWithoutExtension("checkout after.webp")).toBe("checkout after");
    expect(nameWithoutExtension("v1.2.final.png")).toBe("v1.2.final");
    expect(nameWithoutExtension(".png")).toBe("Image");
    expect(nameWithoutExtension("")).toBe("Image");
  });
});

describe("where several files go", () => {
  it("puts them in a row from the first point, 16 px apart, four to a row", () => {
    const sizes = [
      { w: 100, h: 50 },
      { w: 200, h: 80 },
      { w: 100, h: 50 },
      { w: 100, h: 50 },
      { w: 300, h: 40 },
      { w: 100, h: 40 },
    ];
    expect(rowPlaces({ x: 8, y: 16 }, sizes)).toEqual([
      { x: 8, y: 16 },
      { x: 124, y: 16 },
      { x: 340, y: 16 },
      { x: 456, y: 16 },
      // The next row starts under the tallest of the first.
      { x: 8, y: 112 },
      { x: 324, y: 112 },
    ]);
    expect(rowPlaces({ x: 0, y: 0 }, [])).toEqual([]);
  });
});

describe("what a failed upload says", () => {
  it("uses the editor's own words, and the first sentence of a limit the server states", () => {
    expect(uploadProblem(new UploadRefused("The image is 1.6 MB; the limit on this link is 1 MB."), true)).toBe("The image is 1.6 MB; the limit on this link is 1 MB.");
    expect(uploadProblem(new Error("decode"), false)).toBe("The image could not be read.");
    expect(uploadProblem(new TransportError(0, "network", "x"), false)).toBe("No connection.");
    expect(uploadProblem(new TransportError(429, "rate_limited", "x"), true)).toBe("Too many uploads. Try again in a minute.");
    // The wait the server names: 20 uploads in 10 minutes can mean most of the 10 minutes.
    expect(uploadProblem(new TransportError(429, "rate_limited", "x", { retryAfter: 518 }), true)).toBe("Too many uploads. Try again in 9 minutes.");
    expect(uploadProblem(new TransportError(429, "rate_limited", "x", { retryAfter: 20 }), true)).toBe("Too many uploads. Try again in 20 seconds.");
    expect(uploadProblem(new TransportError(429, "rate_limited", "x", { retryAfter: 60 }), true)).toBe("Too many uploads. Try again in a minute.");
    expect(uploadProblem(new TransportError(413, "http", "x"), false)).toBe("The image is too large.");
    expect(uploadProblem(new TransportError(401, "unauthorized", "x"), false)).toBe("Signed out. Sign in to add images.");
    expect(uploadProblem(new TransportError(404, "not_found", "x"), true)).toBe("This link can no longer add images.");
    expect(uploadProblem(new TransportError(404, "not_found", "x"), false)).toBe("This canvas can no longer take images.");
    const limit = new TransportError(400, "invalid", "The image is 3.4 MB; the limit is 3 MB. Save it as WebP or JPEG (on macOS: sips -s format jpeg in.png --out out.jpg) or crop it.");
    expect(uploadProblem(limit, false)).toBe("The image is 3.4 MB; the limit is 3 MB.");
    expect(uploadProblem(new TransportError(500, "internal", "op 2 (set): boom"), false)).toBe("The image could not be stored.");
  });
});

describe("the Data field of a chart", () => {
  it("reads lines of cells and names the line that does not fit", () => {
    expect(chartDataFor("bar", ",Before,After\nHome,2400,1800\nCheckout,3100,2100")).toEqual({
      ok: true,
      labels: ["Home", "Checkout"],
      series: [
        { name: "Before", values: [2400, 3100] },
        { name: "After", values: [1800, 2100] },
      ],
    });
    expect(chartDataFor("bar", ",Before,After\nHome,2400,1800\nCheckout,3100")).toEqual({ ok: false, error: "Line 3 has 1 value, expected 2" });
  });

  it("says a limit in the editor's words before the server would refuse it", () => {
    const wide = `,${Array.from({ length: 7 }, (_, i) => `S${i}`).join(",")}\nHome,${Array.from({ length: 7 }, () => 1).join(",")}`;
    expect(chartDataFor("bar", wide)).toEqual({ ok: false, error: "A chart takes at most 6 series; this has 7." });
    const tall = `,A\n${Array.from({ length: 51 }, (_, i) => `L${i},1`).join("\n")}`;
    expect(chartDataFor("line", tall)).toEqual({ ok: false, error: "A chart takes at most 50 labels; this has 51." });
    expect(chartDataFor("bar", `,A\n${"x".repeat(61)},1`)).toMatchObject({ ok: false, error: expect.stringContaining("is too long") });
    expect(chartDataFor("bar", ",A\nHome,2000000000000")).toEqual({ ok: false, error: "A value must be between -1e12 and 1e12." });
  });

  it("holds a pie to one series of values that add up", () => {
    expect(chartDataFor("pie", ",Before,After\nHome,1,2")).toEqual({ ok: false, error: "A pie chart takes one series." });
    expect(chartDataFor("pie", ",Share\nHome,-1\nCart,3")).toEqual({ ok: false, error: "A pie chart cannot hold a negative value." });
    expect(chartDataFor("pie", ",Share\nHome,0\nCart,0")).toEqual({ ok: false, error: "The values of a pie chart must add up to more than zero." });
    const many = `,Share\n${Array.from({ length: 13 }, (_, i) => `L${i},1`).join("\n")}`;
    expect(chartDataFor("pie", many)).toEqual({ ok: false, error: "A pie chart takes at most 12 labels; this has 13." });
    expect(chartDataFor("pie", ",Share\nHome,2\nCart,3")).toMatchObject({ ok: true, labels: ["Home", "Cart"] });
  });
});

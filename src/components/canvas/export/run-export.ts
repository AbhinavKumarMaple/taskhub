/**
 * Makes the exported file in the browser (docs/canvas/SPEC.md 8.19). This module and the drawing
 * code it imports arrive through `import()` when an export is run, so no page pays for them before.
 *
 * Nothing is sent anywhere. The pictures are read from the same asset URLs the page already shows
 * and put into the SVG as `data:` URLs, which keeps the file whole and the PNG canvas readable.
 */
import { absoluteBox } from "@/lib/canvas/geometry";
import { exportPalette, type ExportTheme } from "@/lib/canvas/export/palette";
import { outputSize, pdfPage, pngPixelLimit, pngSize, type ExportFormat, type OutputSize } from "@/lib/canvas/export/output";
import { planExport, type ExportScope } from "@/lib/canvas/export/scope";
import { EXPORT_FONT, exportSvg, type ExportAsset } from "@/lib/canvas/export/svg";
import type { CanvasElement } from "@/lib/canvas/types";

export type ExportBackground = "theme" | "white" | "transparent";

export type ExportRequest = {
  /** The whole canvas, as the editor or the server has it now. */
  elements: readonly CanvasElement[];
  scope: ExportScope;
  format: ExportFormat;
  /** PNG only: 1 or 2. */
  scale: number;
  background: ExportBackground;
  /** The theme the page shows. */
  theme: ExportTheme;
  /** The URL of an asset on this page: the owner's route or the share link's. */
  assetUrl: (id: number) => string;
  /** `omit` on a share page, where the link is the only credential. */
  credentials: RequestCredentials;
  /** With its extension. */
  fileName: string;
  /** The document's title. */
  title: string;
};

export type ExportOutcome =
  | { ok: true; size: OutputSize; /** Pictures that could not be read and were drawn as "Image not available". */ missing: number; printed: boolean }
  | { ok: false; reason: string };

const IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp", "image/avif", "image/svg+xml"]);
const FETCHES_AT_ONCE = 4;
const PRINT_ATTR = "data-cv-print";
/** How long the print view waits for a browser that never reports the end of printing. */
const PRINT_CLEANUP_MS = 10 * 60_000;
/** The longest wait for a rate limit to clear before a picture is given up on. */
const RETRY_WAIT_MS = 15_000;
/** A PDF page is vector and gets zoomed: its pictures keep twice the pixels of their drawn size. */
const PDF_PICTURE_SCALE = 2;
/** How often a PNG that the browser could not make is tried again at half the size. */
const PNG_TRIES = 4;
const TOO_LARGE = "This browser could not make a picture of that size";

/** The pixels a picture is drawn at, at most: more than this is thrown away by the output anyway. */
type Drawn = { w: number; h: number };

function readAsDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => (typeof reader.result === "string" ? resolve(reader.result) : reject(new Error("not read")));
    reader.onerror = () => reject(reader.error ?? new Error("not read"));
    reader.readAsDataURL(blob);
  });
}

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.decoding = "async";
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error("The picture could not be drawn"));
    img.src = src;
  });
}

/** Lets go of a decoded picture and of a canvas's pixels without waiting for the collector. */
function release(img: HTMLImageElement | null, canvas?: HTMLCanvasElement) {
  if (img) {
    img.onload = null;
    img.onerror = null;
    img.src = "";
  }
  if (canvas) {
    canvas.width = 0;
    canvas.height = 0;
  }
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * The asset's bytes. `force-cache` takes the copy the page's own `<img>` already fetched: an asset
 * never changes under its id, and on a share link every request counts against the link's rate
 * limit. Over that limit, one more try after the wait the server names.
 */
async function fetchAsset(url: string, credentials: RequestCredentials): Promise<Blob | null> {
  let res = await fetch(url, { credentials, cache: "force-cache" });
  if (res.status === 429) {
    const seconds = Number(res.headers.get("retry-after"));
    const wait = Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : 1000;
    if (wait > RETRY_WAIT_MS) return null;
    await sleep(wait);
    res = await fetch(url, { credentials, cache: "force-cache" });
  }
  return res.ok ? await res.blob() : null;
}

/**
 * The picture at no more pixels than it is drawn with, as a `data:` URL, or null when it is small
 * enough as it is or the browser cannot redraw it. An upload may hold 40 million pixels: put whole
 * into the drawing, a dozen of those ask the browser for more memory than a phone has.
 */
function downscaled(img: HTMLImageElement, type: string, drawn: Drawn): string | null {
  const fit = Math.max(drawn.w / img.naturalWidth, drawn.h / img.naturalHeight);
  if (!(fit < 1)) return null;
  const canvas = document.createElement("canvas");
  try {
    canvas.width = Math.max(1, Math.round(img.naturalWidth * fit));
    canvas.height = Math.max(1, Math.round(img.naturalHeight * fit));
    const ctx = canvas.getContext("2d");
    if (!ctx) return null;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    const url = type === "image/jpeg" ? canvas.toDataURL("image/jpeg", 0.9) : canvas.toDataURL("image/png");
    return url.startsWith(`data:${type === "image/jpeg" ? "image/jpeg" : "image/png"};base64,`) && url.length > 64 ? url : null;
  } catch {
    return null;
  } finally {
    release(null, canvas);
  }
}

/**
 * One asset as a `data:` URL with its own pixel size, or null when it cannot be read or is not an
 * image. With `drawn`, a larger picture is made smaller first; without, the bytes stay as they are.
 */
async function loadAsset(url: string, credentials: RequestCredentials, drawn: Drawn | null): Promise<ExportAsset | null> {
  let img: HTMLImageElement | null = null;
  try {
    const body = await fetchAsset(url, credentials);
    if (!body) return null;
    const type = body.type.split(";")[0].trim().toLowerCase();
    if (!IMAGE_TYPES.has(type)) return null;
    // The type is set here, from the fixed list, never taken as the server spelled it.
    const dataUrl = await readAsDataUrl(new Blob([body], { type }));
    // An uploaded SVG is only ever loaded as an image, here and in the exported file.
    img = await loadImage(dataUrl);
    const width = img.naturalWidth;
    const height = img.naturalHeight;
    // A vector picture stays as it is, and so does one whose size the browser does not tell.
    const smaller = drawn && type !== "image/svg+xml" && width > 0 && height > 0 ? downscaled(img, type, drawn) : null;
    return { dataUrl: smaller ?? dataUrl, width, height };
  } catch {
    return null;
  } finally {
    release(img);
  }
}

/** The assets the drawn elements name, each with the largest box it is drawn in, in canvas pixels. */
function assetBoxes(elements: readonly CanvasElement[], only: ReadonlySet<string>): Map<number, Drawn> {
  const byId = new Map(elements.map((e) => [e.id, e]));
  const out = new Map<number, Drawn>();
  const add = (id: unknown, box: Drawn) => {
    if (typeof id !== "number") return;
    const had = out.get(id);
    out.set(id, had ? { w: Math.max(had.w, box.w), h: Math.max(had.h, box.h) } : box);
  };
  for (const el of elements) {
    if (!only.has(el.id)) continue;
    // A comparison draws each side in less than its whole box, so this errs on the large side.
    const box = absoluteBox(el, byId);
    if (el.kind === "image") add(el.asset, box);
    if (el.kind === "compare") for (const side of [el.before, el.after]) if (side) add(side.asset, box);
  }
  return out;
}

async function loadAssets(boxes: ReadonlyMap<number, Drawn>, req: ExportRequest, pixels: number | null): Promise<Map<number, ExportAsset | null>> {
  const ids = [...boxes.keys()];
  const out = new Map<number, ExportAsset | null>();
  let next = 0;
  const worker = async () => {
    while (next < ids.length) {
      const id = ids[next++];
      const box = boxes.get(id)!;
      out.set(id, await loadAsset(req.assetUrl(id), req.credentials, pixels === null ? null : { w: Math.ceil(box.w * pixels), h: Math.ceil(box.h * pixels) }));
    }
  };
  await Promise.all(Array.from({ length: Math.min(FETCHES_AT_ONCE, ids.length) }, worker));
  return out;
}

function download(blob: Blob, fileName: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = fileName;
  a.rel = "noopener";
  a.style.display = "none";
  document.body.appendChild(a);
  a.click();
  a.remove();
  // The download reads the URL after the click returns.
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

const svgBlob = (svg: string) => new Blob([svg], { type: "image/svg+xml;charset=utf-8" });

/** The picture drawn onto a canvas of `size`, as PNG bytes, or null when the browser gives no canvas of that size. */
async function drawPng(img: HTMLImageElement, size: OutputSize, opaque: boolean): Promise<Blob | null> {
  const canvas = document.createElement("canvas");
  try {
    canvas.width = size.width;
    canvas.height = size.height;
    const ctx = canvas.getContext("2d");
    if (!ctx || canvas.width !== size.width || canvas.height !== size.height) return null;
    ctx.drawImage(img, 0, 0, size.width, size.height);
    // Past its limit a browser hands out a canvas that stays empty, with no error: a background that is not there tells.
    if (opaque && ctx.getImageData(0, 0, 1, 1).data[3] === 0) return null;
    return await new Promise<Blob | null>((resolve, reject) => {
      try {
        canvas.toBlob((blob) => resolve(blob), "image/png");
      } catch (e) {
        reject(e);
      }
    });
  } finally {
    release(null, canvas);
  }
}

/**
 * The SVG as PNG bytes of `size`, or of half that, and half again, where the browser cannot make a
 * canvas that large (phones stop well under the limits of `output.ts`). `opaque` says the drawing
 * has a background, which is how an empty canvas is told from a drawn one.
 */
async function toPng(svg: string, size: OutputSize, opaque: boolean): Promise<{ blob: Blob; size: OutputSize }> {
  const draw = async (src: string) => {
    const img = await loadImage(src);
    try {
      // Safari needs the pictures inside the SVG decoded before the first draw.
      await img.decode?.().catch(() => {});
      let at = size;
      for (let i = 0; i < PNG_TRIES; i++) {
        const blob = await drawPng(img, at, opaque);
        if (blob) return { blob, size: at };
        if (at.width <= 1 || at.height <= 1) break;
        at = { width: Math.max(1, Math.floor(at.width / 2)), height: Math.max(1, Math.floor(at.height / 2)), scale: at.scale / 2, reduced: true };
      }
      throw new Error(TOO_LARGE);
    } finally {
      release(img);
    }
  };
  const url = URL.createObjectURL(svgBlob(svg));
  try {
    return await draw(url);
  } catch (e) {
    // Some browsers treat an SVG from a blob URL as another origin's: the same bytes as a data URL are not.
    if (!(e instanceof DOMException && e.name === "SecurityError")) throw e;
    return await draw(`data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`);
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** Takes down the print view that is up, if one is. */
let endPrint: (() => void) | null = null;

/**
 * Opens the browser's print dialog on a page that holds the drawing and nothing else, sized to it,
 * so "Save as PDF" gives one vector page with text that can be selected.
 *
 * The drawing is put into this document for the time of the print, and not into a frame: the share
 * pages forbid frames (`frame-src 'none'`, 11.2), and a print style sheet needs none. The SVG is
 * parsed as XML and its nodes are imported, so no HTML is ever set from a string. Its pictures are
 * `<image>` elements with `data:` URLs, as in the file. On screen the print view is not shown.
 *
 * `@page` asks for a page of the drawing's own size. A browser that does not honour it, or a person
 * who picks a paper size, gets the whole drawing scaled to fit that page: the print view fills the
 * page it is given and the SVG's view box keeps the drawing whole inside it.
 *
 * This returns once the print dialog has been asked for. Some browsers return from `print()` at
 * once and never report the end of printing, so the view is taken down on `afterprint`, after ten
 * minutes, or by the next export, whichever comes first, and nobody waits for that.
 */
function printSvg(svg: string, page: OutputSize, title: string): Promise<void> {
  const parsed = new DOMParser().parseFromString(svg, "image/svg+xml");
  const root = parsed.documentElement;
  if (root.nodeName !== "svg" || parsed.querySelector("parsererror")) return Promise.reject(new Error("The drawing could not be read back"));
  endPrint?.();
  for (const node of document.querySelectorAll(`[${PRINT_ATTR}]`)) node.remove();

  const drawing = document.importNode(root, true) as unknown as SVGSVGElement;
  drawing.setAttribute("width", String(page.width));
  drawing.setAttribute("height", String(page.height));
  // The page's own copy of the typeface, which a file on its own cannot name.
  drawing.style.fontFamily = `var(--font-inter), ${EXPORT_FONT}`;
  const holder = document.createElement("div");
  holder.setAttribute(PRINT_ATTR, "");
  holder.setAttribute("aria-hidden", "true");
  holder.appendChild(drawing);

  const style = document.createElement("style");
  style.setAttribute(PRINT_ATTR, "");
  style.textContent = [
    `@page { size: ${page.width}px ${page.height}px; margin: 0; }`,
    `div[${PRINT_ATTR}] { display: none; }`,
    "@media print {",
    // `color-scheme` too: in the dark theme the browser paints what the drawing leaves of the paper in its own dark grey.
    "  html, body { min-height: 0 !important; margin: 0 !important; padding: 0 !important; overflow: hidden !important; background: #ffffff !important; color-scheme: light !important; }",
    `  body > *:not([${PRINT_ATTR}]) { display: none !important; }`,
    `  div[${PRINT_ATTR}] { display: block !important; position: fixed; inset: 0; width: 100vw; height: 100vh; overflow: hidden; print-color-adjust: exact; -webkit-print-color-adjust: exact; }`,
    `  div[${PRINT_ATTR}] > svg { display: block; width: 100%; height: 100%; }`,
    "}",
  ].join("\n");
  document.head.appendChild(style);
  document.body.appendChild(holder);

  // Browsers offer the document's title as the name of the PDF.
  const before = document.title;
  document.title = title;
  const finish = () => {
    if (endPrint !== finish) return;
    endPrint = null;
    window.removeEventListener("afterprint", finish);
    clearTimeout(timer);
    if (document.title === title) document.title = before;
    holder.remove();
    style.remove();
  };
  const timer = setTimeout(finish, PRINT_CLEANUP_MS);
  endPrint = finish;
  window.addEventListener("afterprint", finish);
  return new Promise<void>((resolve) => {
    // One frame, so the print view is laid out before the dialog takes its picture of the page.
    requestAnimationFrame(() => {
      try {
        window.print();
      } catch {
        finish();
      }
      resolve();
    });
  });
}

/** Draws the scope and hands the file to the browser: a download for PNG and SVG, the print dialog for PDF. */
export async function runExport(req: ExportRequest): Promise<ExportOutcome> {
  const plan = planExport(req.elements, req.scope);
  if (!plan) return { ok: false, reason: "There is nothing to export there." };
  try {
    const limit = pngPixelLimit();
    let size = outputSize(req.format, plan.bounds, req.scale, limit);
    const boxes = assetBoxes(req.elements, plan.only);
    // The SVG file keeps every picture's own bytes. A PNG and a PDF page keep the pixels they show.
    const assets = await loadAssets(boxes, req, req.format === "svg" ? null : req.format === "png" ? size.scale : PDF_PICTURE_SCALE);
    const missing = [...boxes.keys()].filter((id) => !assets.get(id)).length;

    // White paper takes the light colours whatever the page shows: dark-theme text would not be readable on it.
    const palette = exportPalette(req.background === "white" ? "light" : req.theme);
    const background = req.background === "white" ? "#ffffff" : req.background === "transparent" && req.format !== "pdf" ? null : palette.bg;
    const svg = exportSvg(req.elements, assets, plan.bounds, {
      palette,
      background,
      only: plan.only,
      // A PNG is drawn one to one from a document of its own pixel size, which no browser blurs.
      scale: req.format === "png" ? pngSize(plan.bounds, req.scale, limit).scale : 1,
      title: req.title,
      localDays: true,
    });

    if (req.format === "svg") download(svgBlob(`<?xml version="1.0" encoding="UTF-8"?>\n${svg}\n`), req.fileName);
    else if (req.format === "png") {
      const png = await toPng(svg, size, background !== null);
      size = png.size;
      download(png.blob, req.fileName);
    } else await printSvg(svg, pdfPage(plan.bounds), req.fileName.replace(/\.pdf$/i, ""));
    return { ok: true, size, missing, printed: req.format === "pdf" };
  } catch (e) {
    return { ok: false, reason: e instanceof Error && e.message ? e.message : "The export did not finish." };
  }
}

export type SnapshotRequest = Pick<ExportRequest, "elements" | "scope" | "theme" | "assetUrl" | "credentials" | "title"> & {
  /** The longer side of the picture, in pixels, at most. */
  maxSide: number;
  /** The picture is made smaller until it is under this many bytes. */
  maxBytes: number;
  /** Ends the drawing early: the answer is then null. Checked between its steps. */
  signal?: AbortSignal;
};

/**
 * A small PNG of a scope, as bytes: the picture a request carries of what it is about (section 15).
 * Drawn by the same code as an export and never downloaded. Null when there is nothing to draw, or
 * when the browser cannot make it small enough: a request is then sent without a picture.
 */
export async function renderSnapshot(req: SnapshotRequest): Promise<{ blob: Blob; width: number; height: number } | null> {
  const plan = planExport(req.elements, req.scope);
  if (!plan) return null;
  try {
    const limit = pngPixelLimit();
    const palette = exportPalette(req.theme);
    const boxes = assetBoxes(req.elements, plan.only);
    let scale = Math.min(1, req.maxSide / Math.max(1, plan.bounds.w, plan.bounds.h));
    // The images are fetched once, at the first and largest size, and drawn again as they are in the smaller passes.
    let assets: Map<number, ExportAsset | null> | null = null;
    for (let i = 0; i < 3; i++) {
      if (req.signal?.aborted) return null;
      const size = pngSize(plan.bounds, scale, limit);
      assets ??= await loadAssets(boxes, { ...req, format: "png", scale: 1, background: "theme", fileName: "" }, size.scale);
      if (req.signal?.aborted) return null;
      const svg = exportSvg(req.elements, assets, plan.bounds, { palette, background: palette.bg, only: plan.only, scale: size.scale, title: req.title, localDays: true });
      const png = await toPng(svg, size, true);
      if (png.blob.size <= req.maxBytes) return { blob: png.blob, width: png.size.width, height: png.size.height };
      scale = size.scale / 2;
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Image files on their way to the canvas (docs/canvas/SPEC.md 8.5): which files are taken, how they
 * are made smaller first, where several of them go, and what a failed upload says.
 */
import { GUEST_MAX_ASSET_BYTES, MAX_ATTACHMENT_BYTES, MAX_SVG_BYTES, formatBytes, formatLimit } from "@/lib/canvas/limits";
import type { Point, Size } from "@/lib/canvas/geometry";
import { shrinkImage } from "@/lib/shrink-image";
import { TransportError } from "../transport";

export const IMAGE_TYPES = ["image/png", "image/jpeg", "image/gif", "image/webp", "image/svg+xml"] as const;
const BY_EXTENSION: Record<string, string> = { png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif", webp: "image/webp", svg: "image/svg+xml" };

/** Several files go in a row from the first point, this far apart, this many to a row. */
const ROW_GAP = 16;
const PER_ROW = 4;

/** The type of a file: its own, or the one its extension says when the browser gave none. */
export function imageTypeOf(file: File): string {
  return file.type || BY_EXTENSION[file.name.split(".").pop()?.toLowerCase() ?? ""] || "";
}

/** "photo.heic is not a PNG, JPEG, GIF, WebP or SVG image", or null for a file the canvas takes. */
export function imageProblem(file: File, guest: boolean): string | null {
  const type = imageTypeOf(file);
  const name = file.name || "That file";
  const allowed = (IMAGE_TYPES as readonly string[]).includes(type) && !(guest && type === "image/svg+xml");
  if (!allowed) return `${name} is not a PNG, JPEG, GIF, WebP${guest ? "" : " or SVG"} image`;
  if (type === "image/svg+xml" && file.size > MAX_SVG_BYTES) return `${name} is ${formatBytes(file.size)}; the limit is ${formatLimit(MAX_SVG_BYTES)}.`;
  return null;
}

export function nameWithoutExtension(name: string): string {
  return name.replace(/\.[A-Za-z0-9]{1,5}$/, "").trim() || "Image";
}

/** The pixel size of an image file, or null when the browser cannot read it. */
export async function pixelSizeOf(file: File): Promise<{ width: number; height: number } | null> {
  if (imageTypeOf(file) === "image/svg+xml") {
    return new Promise((resolve) => {
      const url = URL.createObjectURL(file);
      const img = new Image();
      const done = (size: { width: number; height: number } | null) => {
        URL.revokeObjectURL(url);
        resolve(size);
      };
      img.onload = () => done(img.naturalWidth > 0 ? { width: img.naturalWidth, height: img.naturalHeight } : null);
      img.onerror = () => done(null);
      img.src = url;
    });
  }
  const bitmap = await createImageBitmap(file).catch(() => null);
  if (!bitmap) return null;
  const size = { width: bitmap.width, height: bitmap.height };
  bitmap.close();
  return size;
}

/** A refusal the editor words itself, before any request. */
export class UploadRefused extends Error {}

/**
 * The file as it is sent: a raster image shrunk to the limits of this page, an SVG or a GIF unchanged.
 * One that is still over its limit is refused with its size and the limit.
 */
export async function prepareImage(file: File, guest: boolean): Promise<File> {
  const limit = guest ? GUEST_MAX_ASSET_BYTES : MAX_ATTACHMENT_BYTES;
  const blob = await shrinkImage(file, guest ? { maxSide: 1600, maxBytes: GUEST_MAX_ASSET_BYTES } : undefined);
  if (blob.size > limit) throw new UploadRefused(`The image is ${formatBytes(blob.size)}; the limit${guest ? " on this link" : ""} is ${formatLimit(limit)}.`);
  if (blob === file) return file;
  const ext = blob.type === "image/webp" ? "webp" : "jpg";
  return new File([blob], `${nameWithoutExtension(file.name)}.${ext}`, { type: blob.type });
}

/** The top left of each box: a row from `origin`, 16 px apart, four to a row. */
export function rowPlaces(origin: Point, sizes: readonly Size[]): Point[] {
  const out: Point[] = [];
  let x = origin.x;
  let y = origin.y;
  let rowHeight = 0;
  sizes.forEach((size, i) => {
    if (i > 0 && i % PER_ROW === 0) {
      x = origin.x;
      y += rowHeight + ROW_GAP;
      rowHeight = 0;
    }
    out.push({ x, y });
    x += size.w + ROW_GAP;
    rowHeight = Math.max(rowHeight, size.h);
  });
  return out;
}

/** How long to wait, from the seconds of a `Retry-After`: "20 seconds", "a minute", "9 minutes". */
export function waitText(seconds: number | undefined): string {
  if (seconds === undefined || (seconds > 45 && seconds <= 90)) return "a minute";
  if (seconds <= 45) return `${Math.max(1, Math.round(seconds))} second${Math.round(seconds) <= 1 ? "" : "s"}`;
  return `${Math.ceil(seconds / 60)} minutes`;
}

/**
 * The reason a failed upload shows. A limit's sentence comes from the server (section 4) and is cut
 * to its first sentence, which leaves out the advice written for chats.
 */
export function uploadProblem(error: unknown, guest: boolean): string {
  if (error instanceof UploadRefused) return error.message;
  if (!(error instanceof TransportError)) return "The image could not be read.";
  if (error.status === 0) return "No connection.";
  if (error.status === 429) return `Too many uploads. Try again in ${waitText(error.detail.retryAfter)}.`;
  if (error.status === 413) return "The image is too large.";
  if (error.status === 401) return "Signed out. Sign in to add images.";
  if (error.status === 403 || error.status === 404) return guest ? "This link can no longer add images." : "This canvas can no longer take images.";
  if (error.status === 400 && error.code === "invalid") return error.message.split(/(?<=[.!?])\s/)[0] || "The image could not be stored.";
  return "The image could not be stored.";
}

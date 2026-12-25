import { MAX_ATTACHMENT_BYTES } from "./limits";

export type ShrinkOptions = {
  /** The longest side the image may keep, in px. */
  maxSide?: number;
  /** The size a redrawn image must fit in. An image over half of it is redrawn. */
  maxBytes?: number;
};

export const SHRINK_MAX_SIDE = 2400;

/**
 * Keeps screenshots small, in the browser, before upload: anything wider or taller than `maxSide`,
 * or over half of `maxBytes`, is redrawn as WebP (JPEG if the browser cannot encode WebP). GIFs are
 * sent as they are (animation), and so are SVGs. When no redraw fits, the file comes back unchanged
 * and the caller decides what to say about its size.
 */
export async function shrinkImage(file: File, { maxSide = SHRINK_MAX_SIDE, maxBytes = MAX_ATTACHMENT_BYTES }: ShrinkOptions = {}): Promise<Blob> {
  if (file.type === "image/gif" || file.type === "image/svg+xml") return file;
  const bitmap = await createImageBitmap(file).catch(() => null);
  if (!bitmap) return file;
  const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height));
  if (scale === 1 && file.size <= maxBytes / 2) {
    bitmap.close();
    return file;
  }
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  canvas.getContext("2d")?.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  for (const [type, q] of [["image/webp", 0.86], ["image/jpeg", 0.85], ["image/webp", 0.7], ["image/jpeg", 0.65]] as const) {
    const blob = await new Promise<Blob | null>((r) => canvas.toBlob(r, type, q));
    if (blob && blob.type === type && blob.size <= maxBytes) return blob;
  }
  return file;
}

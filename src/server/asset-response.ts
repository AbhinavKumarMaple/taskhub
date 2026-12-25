/**
 * The response of every route that serves stored image bytes (docs/canvas/SPEC.md 11.2): canvas
 * assets, task screenshots and the images of a share link. No database and no auth imports, so the
 * public share routes can use it without reaching the module that reads the owner's cookie.
 */

/**
 * `sandbox` keeps an SVG that is opened as a document from running anything. `next.config.ts` sets
 * the same value for the same paths, because a header it sets is not replaced by a handler's.
 */
export const ASSET_CSP = "default-src 'none'; img-src data:; style-src 'unsafe-inline'; frame-ancestors 'none'; sandbox";

/** An asset id never changes its bytes. */
export const ASSET_CACHE = "private, max-age=31536000, immutable";
/** A visitor's browser may keep an image for a day after a revoke. The server stops at once. */
export const SHARE_ASSET_CACHE = "private, max-age=86400, immutable";

export type AssetBody = {
  contentType: string;
  filename: string;
  size: number;
  sha256: string;
  /** Absent when the caller's `If-None-Match` already holds the ETag: the answer is then 304. */
  data?: Uint8Array;
};

/**
 * Stored image bytes, or 304 when `data` is absent. The type comes from the stored row. `?download=1`
 * saves the file, and so does an SVG that a browser asks for as anything but an image, so it never
 * opens as a document.
 */
export function assetResponse(req: Request, file: AssetBody, opts: { cacheControl?: string } = {}): Response {
  const headers: Record<string, string> = {
    etag: `"${file.sha256}"`,
    "cache-control": opts.cacheControl ?? ASSET_CACHE,
    "x-content-type-options": "nosniff",
    "content-security-policy": ASSET_CSP,
    "x-robots-tag": "noindex, nofollow",
    "cross-origin-resource-policy": "same-origin",
  };
  if (!file.data) return new Response(null, { status: 304, headers });
  const svg = file.contentType === "image/svg+xml";
  const dest = req.headers.get("sec-fetch-dest");
  const download = !!new URL(req.url).searchParams.get("download") || (svg && dest !== null && dest !== "image");
  return new Response(new Uint8Array(file.data), {
    headers: {
      ...headers,
      "content-type": svg ? "image/svg+xml; charset=utf-8" : file.contentType,
      // Next's Node server drops this header and sends the body chunked (appendix C).
      "content-length": String(file.size),
      "content-disposition": `${download ? "attachment" : "inline"}; filename="${file.filename.replace(/[^\w .()-]/g, "")}"`,
    },
  });
}

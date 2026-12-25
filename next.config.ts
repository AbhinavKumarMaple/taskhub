import type { NextConfig } from "next";

// React and the dev server need eval and a websocket in development only.
const dev = process.env.NODE_ENV !== "production";

/**
 * Share pages load nothing from other origins and send nothing to them (docs/canvas/SPEC.md 11.2).
 * Scripts keep 'unsafe-inline': a nonce needs every page to render dynamically and does not work
 * with the prerendered shell that `cacheComponents` turns on.
 */
const SHARE_PAGE_CSP = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline'${dev ? " 'unsafe-eval'" : ""}`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self'",
  `connect-src 'self'${dev ? " ws:" : ""}`,
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'self'",
  "frame-src 'none'",
  "frame-ancestors 'none'",
].join("; ");

/**
 * An image opened as a document runs nothing. The handlers send the same value: a route handler
 * cannot replace a header that is already on the response, so under `next start` the value set here
 * is the one that reaches the browser.
 */
const ASSET_HEADERS = [
  { key: "Content-Security-Policy", value: "default-src 'none'; img-src data:; style-src 'unsafe-inline'; frame-ancestors 'none'; sandbox" },
  { key: "X-Robots-Tag", value: "noindex, nofollow" },
];

const nextConfig: NextConfig = {
  /* config options here */
  cacheComponents: true,
  partialPrefetching: true,
  // PGlite ships WASM + data files; load it from node_modules at runtime instead of bundling.
  serverExternalPackages: ["@electric-sql/pglite"],
  // Turns /_next/image off. The optimizer would serve share images to any link holder and keep its
  // own public copy, which would outlive a revoke.
  images: { unoptimized: true },
  // When two entries set the same header for a path, the later one wins.
  async headers() {
    return [
      {
        // The owner UI must never be framed by another site (clickjacking on confirm dialogs).
        source: "/:path*",
        headers: [
          { key: "X-Frame-Options", value: "DENY" },
          { key: "Content-Security-Policy", value: "frame-ancestors 'none'" },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "same-origin" },
        ],
      },
      {
        source: "/share/:path*",
        headers: [
          { key: "Referrer-Policy", value: "no-referrer" },
          { key: "X-Robots-Tag", value: "noindex, nofollow" },
          { key: "Cache-Control", value: "private, no-store" },
          { key: "Content-Security-Policy", value: SHARE_PAGE_CSP },
        ],
      },
      { source: "/api/v1/canvases/:ref/assets/:id", headers: ASSET_HEADERS },
      { source: "/api/share/:token/assets/:id", headers: ASSET_HEADERS },
      { source: "/api/v1/tasks/:ref/attachments/:id", headers: ASSET_HEADERS },
    ];
  },
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;

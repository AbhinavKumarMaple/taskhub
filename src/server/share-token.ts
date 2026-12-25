/**
 * Share link tokens (docs/canvas/SPEC.md 5.14): `<id>.<sig>`, where the id is the `canvas_shares` key
 * and the signature is an HMAC over it. The database stores the id only, so a copy of it opens nothing.
 * Imports only node:crypto and ./session, so the proxy can use it.
 */
import { createHmac } from "node:crypto";
import { authEnv, safeEqual, shareSecret } from "./session";

export const SHARE_ID_LENGTH = 32;
export const SHARE_ID_PATTERN = /^[a-z2-7]{32}$/;
const TOKEN_PATTERN = /^([a-z2-7]{32})\.([A-Za-z0-9_-]{43})$/;

/**
 * The signing key: `SHARE_SECRET`, or a key derived from `SESSION_SECRET` when it is not set. The key
 * does not cover `OWNER_PASSWORD`, so a password change keeps links alive. A new secret ends every link.
 */
export function shareKey(): string | Buffer {
  return shareSecret() ?? createHmac("sha256", authEnv("SESSION_SECRET")).update("taskhub-share-v1").digest();
}

/** The 43-character signature of a share id. */
export function signShareId(id: string): string {
  return createHmac("sha256", shareKey()).update(`share:${id}`).digest("base64url");
}

/** The token that goes in the URL. The same id and secret always give the same token. */
export function shareToken(id: string): string {
  return `${id}.${signShareId(id)}`;
}

/** `/share/<token>`. Callers add the origin with `shareUrl`. */
export function sharePath(id: string): string {
  return `/share/${shareToken(id)}`;
}

/**
 * The share id of a well-formed token with a valid signature, or null. Nothing that fails here may
 * reach the database.
 */
export function parseShareToken(token: string | null | undefined): string | null {
  const m = typeof token === "string" ? TOKEN_PATTERN.exec(token) : null;
  if (!m) return null;
  return safeEqual(m[2], signShareId(m[1])) ? m[1] : null;
}

/**
 * Links in canvas notes (docs/canvas/SPEC.md 11.1 row 2).
 */

const KEPT_PROTOCOLS = new Set(["http:", "https:", "mailto:"]);

function parse(url: string): URL | null {
  try {
    const u = new URL(url);
    return KEPT_PROTOCOLS.has(u.protocol) && !u.username && !u.password ? u : null;
  } catch {
    return null;
  }
}

/**
 * The `urlTransform` of the canvas Markdown variant. Parses the value with `new URL(value)` and no
 * base, and keeps it only for `http:`, `https:` or `mailto:` without a user name or password.
 * Null means the link text renders as plain text.
 */
export function canvasUrlTransform(url: string): string | null {
  return parse(url)?.href ?? null;
}

/** The host to print after a kept link whose visible text is not its URL, or null. */
export function linkHost(url: string, text: string): string | null {
  const u = parse(url);
  if (!u) return null;
  const host = u.protocol === "mailto:" ? u.pathname.split("?")[0] : u.host;
  const shown = text.trim();
  if (!host || shown === host) return null;
  // Text that is itself this URL says where the link goes. Text that is another URL does not.
  if (parse(shown)?.href === u.href || parse(`${u.protocol}//${shown}`)?.href === u.href) return null;
  return host;
}

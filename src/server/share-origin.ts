/**
 * Where share pages live (docs/canvas/SPEC.md 5.14 and 11.3). `SHARE_ORIGIN` is optional and points a
 * second hostname at the same deployment, so the owner's session cookie is never sent to a share page.
 * No database imports: the proxy, `api()` and the MCP handler all use this file.
 */
import { ConfigError, NotFound } from "./errors";

type HasHeaders = { headers: { get(name: string): string | null }; url?: string };

const NOT_A_URL = "SHARE_ORIGIN must be an http(s) origin such as https://<second-name>.vercel.app";
const SAME_SITE =
  "SHARE_ORIGIN must be a different site from the app: a second hostname that shares no registrable domain with it. A subdomain of the app's own domain is the same site.";

/** `SHARE_ORIGIN` as an origin without a trailing slash, or null when it is not set. */
export function shareOrigin(): string | null {
  const raw = process.env.SHARE_ORIGIN?.trim();
  if (!raw) return null;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new ConfigError(NOT_A_URL);
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") throw new ConfigError(NOT_A_URL);
  return url.origin;
}

/**
 * The absolute URL of a share path. `origin` is the origin of the current request and is used when
 * `SHARE_ORIGIN` is not set.
 */
export function shareUrl(origin: string, path: string): string {
  return `${(shareOrigin() ?? origin).replace(/\/+$/, "")}${path.startsWith("/") ? path : `/${path}`}`;
}

/** The host a request came to, read the way `baseUrlFrom` reads it. Lower case, with its port. */
export function requestHost(req: HasHeaders): string {
  const host = req.headers.get("x-forwarded-host") ?? req.headers.get("host") ?? (req.url ? new URL(req.url).host : "");
  return host.split(",")[0].trim().toLowerCase();
}

const hostname = (host: string) => host.replace(/:\d+$/, "");

/**
 * A host for comparing: lower case, without the trailing dot of a fully qualified name and without
 * a default port. `URL.host` already drops the default port of its own scheme, a `Host` header may not.
 */
function comparable(host: string): string {
  const h = host.trim().toLowerCase();
  const port = /:(\d+)$/.exec(h)?.[1];
  const name = hostname(h).replace(/\.$/, "");
  return port && port !== "443" && port !== "80" ? `${name}:${port}` : name;
}

/**
 * Why `SHARE_ORIGIN` cannot be used beside an app on `appHost`, or null. The two must not be equal,
 * and neither may be a subdomain of the other. The full rule (no shared registrable domain) needs the
 * public suffix list and is stated in the README.
 */
export function shareOriginProblem(appHost: string): string | null {
  const origin = shareOrigin();
  if (!origin) return null;
  const share = comparable(new URL(origin).host);
  const app = comparable(appHost);
  if (share === app) return SAME_SITE;
  const [s, a] = [hostname(share), hostname(app)];
  return s === a || s.endsWith(`.${a}`) || a.endsWith(`.${s}`) ? SAME_SITE : null;
}

/**
 * True when the request came to the share hostname. A request to any other host is taken as the app's
 * host and checked against the different-site rule, which throws ConfigError.
 */
export function isShareHost(req: HasHeaders): boolean {
  const origin = shareOrigin();
  if (!origin) return false;
  const host = requestHost(req);
  if (comparable(host) === comparable(new URL(origin).host)) return true;
  const problem = shareOriginProblem(host);
  if (problem) throw new ConfigError(problem);
  return false;
}

/** The API and the MCP endpoint do not exist on the share hostname: 404 there. */
export function assertAppHost(req: HasHeaders): void {
  if (isShareHost(req)) throw new NotFound();
}

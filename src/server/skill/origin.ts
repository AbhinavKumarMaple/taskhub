import { Invalid } from "../errors";

/** `https://host[:port]`, host made of letters, digits, dots and dashes, or an IPv6 literal in brackets. */
const ORIGIN = /^https:\/\/(?:[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?|\[[0-9a-f:]+\])(?::\d{1,5})?$/i;
/** Plain http, for a site on this machine only. */
const LOCAL_ORIGIN = /^http:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::\d{1,5})?$/i;

/**
 * The origin written into the skill's files, without a trailing slash. It comes from request headers
 * and ends up inside a shell script, so anything that is not a plain origin is refused (400). The
 * script is later run with the agent token and fetches its own updates from this origin, so the
 * origin is https, or http on localhost.
 */
export function skillOrigin(origin: string): string {
  const base = origin.trim().replace(/\/+$/, "");
  if (!ORIGIN.test(base) && !LOCAL_ORIGIN.test(base)) throw new Invalid("The skill is served for a plain https origin only (http on localhost).");
  return base;
}

import { NextResponse, type NextRequest } from "next/server";
import { DEAD_LINK_HTML } from "./app/share/dead-link";
import { isAppError } from "./server/errors";
import { missingAuthEnv, SESSION_COOKIE, verifySessionToken } from "./server/session";
import { isShareHost, shareOrigin } from "./server/share-origin";
import { parseShareToken } from "./server/share-token";

const text = (body: string, status: number) =>
  new NextResponse(body, { status, headers: { "content-type": "text/plain; charset=utf-8" } });

/**
 * A page response starts with status 200 before a request-time check can run, so a share path that
 * cannot be a link gets its 404 here: `/share`, `/share/a/b`, or a token cut short when it was copied.
 */
const deadLink = () =>
  new NextResponse(DEAD_LINK_HTML, {
    status: 404,
    headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "x-robots-tag": "noindex, nofollow" },
  });

/**
 * Optimistic page guard: no valid owner cookie → /login?next=…
 * /api/* is excluded (API routes check auth themselves); pages and Server Actions re-check with
 * requireOwner(). /login and /logout pass. /share/<token> passes without a session when the token is
 * well formed and signed. The proxy never queries the database.
 *
 * With SHARE_ORIGIN set, share pages live on that second hostname only: the app's hostname redirects
 * /share/* there, and the share hostname serves no other page.
 */
export function proxy(request: NextRequest) {
  const missing = missingAuthEnv();
  if (missing.length) return text(`Taskhub is not configured: set ${missing.join(", ")} in the environment and redeploy.`, 500);

  const { pathname, search } = request.nextUrl;
  const sharePath = pathname === "/share" || pathname.startsWith("/share/");
  let onShareHost: boolean;
  try {
    onShareHost = isShareHost(request);
  } catch (err) {
    if (isAppError(err) && err.code === "config") return text(`Taskhub is not configured: ${err.message}`, 500);
    throw err;
  }

  if (onShareHost && !sharePath) return text("Not found", 404);
  if (sharePath) {
    const origin = shareOrigin();
    if (origin && !onShareHost) return NextResponse.redirect(`${origin}${pathname}${search}`, 308);
    const token = /^\/share\/([^/]+)$/.exec(pathname)?.[1];
    return parseShareToken(token) ? NextResponse.next() : deadLink();
  }

  // The root goes to the board. Here and not in next.config.ts: a redirect configured there runs
  // before the proxy, so the share hostname would answer it too.
  if (pathname === "/") {
    const board = request.nextUrl.clone();
    board.pathname = "/board";
    board.search = "?type=feature";
    return NextResponse.redirect(board);
  }
  if (pathname === "/login" || pathname === "/logout") return NextResponse.next();
  if (verifySessionToken(request.cookies.get(SESSION_COOKIE)?.value)) return NextResponse.next();
  const url = request.nextUrl.clone();
  const next = pathname + search;
  url.pathname = "/login";
  url.search = next && next !== "/" ? `?next=${encodeURIComponent(next)}` : "";
  return NextResponse.redirect(url);
}

export const config = {
  matcher: [
    // Everything except API, Next internals and the static files of /public, which all sit at the top
    // level. A deeper path that ends like a file (/share/x.png, /canvases/CV-3.png) is a page path.
    "/((?!api/|_next/static|_next/image|favicon.ico|[^/]+\\.(?:svg|png|jpg|jpeg|gif|webp|ico|txt|xml|woff2?)$).*)",
  ],
};

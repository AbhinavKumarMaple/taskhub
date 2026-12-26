import { baseUrlFrom } from "../curl-guide";
import { errorResponse } from "../errors";
import { assertAppHost } from "../share-origin";

/**
 * A skill file as a public text response, built for the origin the request came to. It holds no
 * secrets, but it is never cached: the origin comes from the request's host headers and becomes the
 * site `th` sends the token to, so a copy made for one request must not be served to another.
 */
export function skillResponse(
  req: Request,
  build: (origin: string) => string,
  contentType: string,
  headers: Record<string, string> = {},
): Response {
  try {
    assertAppHost(req);
    return new Response(build(baseUrlFrom(req)), {
      headers: {
        "content-type": `${contentType}; charset=utf-8`,
        "cache-control": "no-store",
        ...headers,
      },
    });
  } catch (err) {
    return errorResponse(err);
  }
}

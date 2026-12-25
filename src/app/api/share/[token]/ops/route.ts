import { Invalid } from "@/server/errors";
import { shareApplyOps } from "@/server/service/canvas-shares";
import { assertOpsBodyBytes, MAX_JSON_DEPTH } from "@/server/validation";
import { shareApi } from "../../_lib/http";

type P = { token: string };

/** Counted on the text, so a body nested far too deeply is refused before it is parsed. */
function assertShallow(json: string): void {
  let depth = 0;
  let inString = false;
  for (let i = 0; i < json.length; i++) {
    const c = json[i];
    if (inString) {
      if (c === "\\") i++;
      else if (c === '"') inString = false;
    } else if (c === '"') inString = true;
    else if (c === "{" || c === "[") {
      if (++depth > MAX_JSON_DEPTH) throw new Invalid("The body is nested too deeply.");
    } else if (c === "}" || c === "]") depth--;
  }
}

/**
 * POST /api/share/{token}/ops: a guest's batch, `{"ops":[...]}` and nothing else. Edit links only.
 * `Content-Type` must be `application/json`, so a plain HTML form on another site cannot post one.
 */
export const POST = shareApi<P>(
  "post",
  async ({ req, resolve, body, now }) => {
    const resolved = await resolve();
    const type = (req.headers.get("content-type") ?? "").split(";")[0].trim().toLowerCase();
    if (type !== "application/json") throw new Invalid("Content-Type must be application/json");
    const text = new TextDecoder().decode(await body());
    assertShallow(text);
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch (err) {
      if (err instanceof SyntaxError) throw new Invalid("Body must be valid JSON");
      throw err;
    }
    return shareApplyOps(resolved, req.headers.get("x-guest-name"), parsed, now);
  },
  { bodyLimit: (bytes) => assertOpsBodyBytes(bytes, { guest: true }) },
);

import * as svc from "@/server/service";
import { Invalid } from "@/server/errors";
import { readLimited } from "@/server/request-body";
import { assertImageBodyBytes } from "@/server/validation";
import { api, camelize, jsonResponse } from "../../../_lib/http";

type P = { ref: string };

/** GET /canvases/{ref}/assets: the assets that live elements of the canvas name, without bytes, each with `usedBy`. */
export const GET = api<P>(async ({ access, params }) => svc.listCanvasAssets(access, params.ref));

const JSON_FORMS = ["dataBase64", "svg", "attachment"] as const;

/** `{data_base64, filename?}`, `{svg, filename?}` or `{attachment}`: exactly one of the three. */
function jsonInput(text: string): svc.AddCanvasAssetInput {
  let body: Record<string, unknown>;
  try {
    body = camelize(JSON.parse(text));
  } catch {
    throw new Invalid("Body must be valid JSON");
  }
  const sent = JSON_FORMS.filter((k) => body[k] !== undefined && body[k] !== null);
  if (sent.length !== 1) throw new Invalid('Send the image as a file, or exactly one of "data_base64", "svg" or "attachment"');
  const filename = body.filename === undefined || body.filename === null ? undefined : String(body.filename);
  if (sent[0] === "attachment") return { attachment: body.attachment as string };
  if (sent[0] === "svg") return { svg: body.svg as string, filename };
  if (typeof body.dataBase64 !== "string") throw new Invalid("data_base64 must be the image as base64 text");
  return { data: new Uint8Array(Buffer.from(body.dataBase64.replace(/^data:[^,]*,/, ""), "base64")), filename };
}

/**
 * POST /canvases/{ref}/assets. Ways to send the image:
 *   multipart/form-data: file=@shot.webp, filename=…  (curl -F; other fields are ignored)
 *   a raw image body, with ?filename=…
 *   JSON: {"data_base64":"…","filename":"…"}, {"svg":"<svg …>"} or {"attachment":"T-12/45"}
 */
export const POST = api<P>(async ({ req, url, access, params }) => {
  const type = (req.headers.get("content-type") ?? "").toLowerCase();
  let input: svc.AddCanvasAssetInput;
  // Read no further than the largest upload there can be, whatever length the request declared.
  const data = await readLimited(req, assertImageBodyBytes);
  if (type.startsWith("multipart/form-data")) {
    // The boundary in the header is case sensitive, so the form is parsed with the header as sent.
    const form = await new Response(data, { headers: { "content-type": req.headers.get("content-type") ?? "" } }).formData().catch(() => {
      throw new Invalid("Could not read the form data");
    });
    const file = form.get("file");
    if (!file || typeof file === "string") throw new Invalid('Send the image in a form field named "file"');
    input = { data: new Uint8Array(await file.arrayBuffer()), filename: String(form.get("filename") ?? file.name ?? "") || undefined };
  } else {
    // No image starts with "{", so a JSON body is read as JSON whatever its Content-Type, as `readBody` does.
    const json = type.startsWith("application/json") || data[data.findIndex((b) => b > 0x20)] === 0x7b;
    input = json ? jsonInput(new TextDecoder().decode(data)) : { data, filename: url.searchParams.get("filename") ?? undefined };
  }
  return jsonResponse(await svc.addCanvasAsset(access, params.ref, input), 201);
});

import { Invalid } from "@/server/errors";
import { shareUploadImage } from "@/server/service/canvas-shares";
import { assertUploadBodyBytes, shareApi } from "../../_lib/http";

type P = { token: string };

/** A text field of the form. A field that is missing or empty is left out. */
function field(form: FormData, name: string): string | undefined {
  const v = form.get(name);
  return typeof v === "string" && v !== "" ? v : undefined;
}

/**
 * POST /api/share/{token}/assets: `multipart/form-data` with `file`, `alt`, the element `id` the
 * editor made, and optionally `frame`, `x`, `y`. Stores the image and creates its `image` element
 * in one step. Other form fields are ignored. Edit links only.
 */
export const POST = shareApi<P>(
  "post",
  async ({ req, resolve, body, now }) => {
    const resolved = await resolve();
    const type = req.headers.get("content-type") ?? "";
    if (!type.toLowerCase().startsWith("multipart/form-data")) throw new Invalid("Content-Type must be multipart/form-data");
    const bytes = await body();
    const form = await new Response(bytes, { headers: { "content-type": type } }).formData().catch(() => {
      throw new Invalid("Could not read the form data");
    });
    const file = form.get("file");
    if (!file || typeof file === "string") throw new Invalid('Send the image in a form field named "file"');
    return shareUploadImage(
      resolved,
      req.headers.get("x-guest-name"),
      {
        data: new Uint8Array(await file.arrayBuffer()),
        filename: field(form, "filename") ?? (file.name || undefined),
        alt: field(form, "alt") ?? "",
        id: field(form, "id"),
        frame: field(form, "frame"),
        x: field(form, "x"),
        y: field(form, "y"),
      },
      now,
    );
  },
  { status: 201, bodyLimit: assertUploadBodyBytes },
);

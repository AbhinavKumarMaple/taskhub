/**
 * The body of "send a request" (docs/canvas/SPEC.md 15.3), the same for the owner's route and a
 * share link's route. Two forms: `multipart/form-data` with the fields `body`, `elements` (a JSON
 * list of element ids), `idempotency_key` and an optional file `snapshot`; or JSON with the same
 * keys and an optional `snapshot_base64`. The service checks every value: this only takes the form apart.
 */
import { Invalid } from "./errors";
import type { RequestSnapshotInput } from "./service/canvas-requests";
import type { CreateRequestInput } from "./validation";

export type RequestForm = { input: CreateRequestInput; snapshot?: RequestSnapshotInput };

function idList(value: unknown): unknown {
  if (value === undefined || value === null || value === "") return [];
  if (typeof value !== "string") return value;
  try {
    return JSON.parse(value);
  } catch {
    throw new Invalid("elements must be a JSON list of element ids");
  }
}

const text = (value: unknown) => (typeof value === "string" ? value : (undefined as unknown as string));

export async function parseRequestForm(contentType: string | null, bytes: Uint8Array<ArrayBuffer>): Promise<RequestForm> {
  const type = contentType ?? "";
  if (type.toLowerCase().startsWith("multipart/form-data")) {
    // The boundary in the header is case sensitive, so the form is parsed with the header as sent.
    const form = await new Response(bytes, { headers: { "content-type": type } }).formData().catch(() => {
      throw new Invalid("Could not read the form data");
    });
    const file = form.get("snapshot");
    return {
      input: {
        body: text(form.get("body")),
        elements: idList(form.get("elements")) as string[],
        idempotencyKey: text(form.get("idempotency_key") ?? form.get("idempotencyKey")),
      },
      ...(file && typeof file !== "string" && file.size > 0
        ? { snapshot: { data: new Uint8Array(await file.arrayBuffer()), filename: file.name || undefined } }
        : {}),
    };
  }
  let data: unknown;
  try {
    data = JSON.parse(new TextDecoder().decode(bytes) || "{}");
  } catch {
    throw new Invalid("Body must be valid JSON");
  }
  if (!data || typeof data !== "object" || Array.isArray(data)) throw new Invalid("Body must be a JSON object");
  const o = data as Record<string, unknown>;
  const base64 = o.snapshot_base64 ?? o.snapshotBase64;
  if (base64 !== undefined && base64 !== null && typeof base64 !== "string") throw new Invalid("snapshot_base64 must be the image as base64 text");
  return {
    input: {
      body: text(o.body),
      elements: idList(o.elements) as string[],
      idempotencyKey: text(o.idempotency_key ?? o.idempotencyKey),
    },
    ...(typeof base64 === "string" && base64
      ? { snapshot: { data: new Uint8Array(Buffer.from(base64.replace(/^data:[^,]*,/, ""), "base64")) } }
      : {}),
  };
}

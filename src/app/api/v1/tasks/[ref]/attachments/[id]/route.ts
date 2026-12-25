import { createHash } from "node:crypto";
import * as svc from "@/server/service";
import { api, assetResponse, intParam, readBody } from "../../../../_lib/http";

type P = { ref: string; id: string };

const idOf = (p: P) => intParam(p.id) ?? 0;

/**
 * GET: the image itself (only for callers holding the task's Space), with the asset headers of
 * docs/canvas/SPEC.md 11.2. `?download=1` saves instead of showing. 304 for a matching `If-None-Match`.
 */
export const GET = api<P>(async ({ req, access, params }) => {
  const f = await svc.getAttachmentFile(access, params.ref, idOf(params));
  const sha256 = createHash("sha256").update(f.data).digest("hex");
  const fresh = svc.etagMatches(req.headers.get("if-none-match"), sha256);
  return assetResponse(req, { contentType: f.contentType, filename: f.filename, size: f.size, sha256, data: fresh ? undefined : f.data });
});

/** PATCH {"caption":"…"} */
export const PATCH = api<P>(async ({ req, access, params }) =>
  svc.updateAttachment(access, params.ref, idOf(params), (await readBody(req)) as { caption?: string }),
);

export const DELETE = api<P>(async ({ access, params }) => svc.deleteAttachment(access, params.ref, idOf(params)));

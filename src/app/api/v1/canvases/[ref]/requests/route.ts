import { parseRequestForm } from "@/server/request-form";
import { readLimited } from "@/server/request-body";
import * as svc from "@/server/service";
import { assertImageBodyBytes } from "@/server/validation";
import { api, jsonResponse } from "../../../_lib/http";

type P = { ref: string };

/**
 * GET /canvases/{ref}/requests: owner only. Every request of the canvas with its thread, newest
 * first, plus `version`, `pendingApproval`, `open` and `presence`.
 */
export const GET = api<P>(async ({ access, params }) => svc.listCanvasRequests(access, params.ref));

/**
 * POST /canvases/{ref}/requests: owner only. `multipart/form-data` with `body`, `elements` (a JSON
 * list of element ids, empty for the whole canvas), `idempotency_key` and an optional file
 * `snapshot`; or JSON with the same keys and `snapshot_base64`. 201, the request. 200 with
 * `existing: true` when that key already made one.
 */
export const POST = api<P>(async ({ req, access, params }) => {
  const form = await parseRequestForm(req.headers.get("content-type"), await readLimited(req, assertImageBodyBytes));
  const request = await svc.createRequest(access, params.ref, form.input, form.snapshot);
  return jsonResponse(request, request.existing ? 200 : 201);
});

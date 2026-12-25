/**
 * Reading a request body no further than its limit. `assertBytes` throws for a size that is too
 * large: it gets `Content-Length` first, so an oversized body is refused before any of it is read,
 * and then the running size, so a body sent without a length or longer than it declared is cut off
 * at the first chunk past the limit.
 */
export async function readLimited(req: Request, assertBytes: (bytes: number) => void): Promise<Uint8Array<ArrayBuffer>> {
  const declared = Number(req.headers.get("content-length") ?? 0);
  if (Number.isFinite(declared)) assertBytes(declared);
  if (!req.body) return new Uint8Array();
  const reader = req.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    try {
      assertBytes(size);
    } catch (err) {
      await reader.cancel().catch(() => undefined);
      throw err;
    }
    chunks.push(value);
  }
  const out = new Uint8Array(size);
  let at = 0;
  for (const chunk of chunks) {
    out.set(chunk, at);
    at += chunk.length;
  }
  return out;
}

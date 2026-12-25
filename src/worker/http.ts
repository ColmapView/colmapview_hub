export interface BoundedStreamOptions {
  /** Return up to `limit` bytes instead of throwing when the stream exceeds `limit`. */
  prefix?: boolean;
  /** Always cancel the underlying stream when finishing, even if fully read. */
  cancelOnDone?: boolean;
  onEmpty?: () => Error;
  onExceed?: () => Error;
}

/** Read a stream up to a fixed byte budget, releasing its reader lock cleanly. */
export async function readBoundedStream(
  body: ReadableStream<Uint8Array> | null,
  limit: number,
  options: BoundedStreamOptions = {},
): Promise<Uint8Array> {
  const reader = body?.getReader();
  if (!reader) throw options.onEmpty ? options.onEmpty() : new Error('Response body is unavailable.');
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    for (;;) {
      if (options.prefix && length >= limit) break;
      const { done, value } = await reader.read();
      if (done) break;
      if (!options.prefix && length + value.byteLength > limit) {
        await reader.cancel().catch(() => undefined);
        throw options.onExceed ? options.onExceed() : new Error('Body exceeds the allowed byte limit.');
      }
      const part = options.prefix ? value.subarray(0, limit - length) : value;
      chunks.push(part);
      length += part.byteLength;
      if (options.prefix && length === limit) break;
    }
  } finally {
    if (options.prefix || options.cancelOnDone) await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
  const result = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    result.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return result;
}

export function jsonResponse(body: unknown, status = 200, extraHeaders?: HeadersInit): Response {
  const headers = new Headers(extraHeaders);
  if (!headers.has('Content-Type')) headers.set('Content-Type', 'application/json; charset=utf-8');
  if (!headers.has('Cache-Control')) headers.set('Cache-Control', 'no-store');
  return new Response(JSON.stringify(body), { status, headers });
}

export function isDocumentNavigation(request: Request): boolean {
  return request.headers.get('Sec-Fetch-Dest') === 'document' || request.headers.get('Sec-Fetch-Mode') === 'navigate';
}

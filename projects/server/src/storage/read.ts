import type { Readable } from "node:stream";

/**
 * The first `limit` bytes of a stored object, or all of a shorter one. The
 * stream is closed there, so what it would have gone on to give is never
 * held.
 */
export async function readStart(
  stream: Readable,
  limit: number,
): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of stream) {
    chunks.push(chunk as Buffer);
    size += (chunk as Buffer).length;
    if (size >= limit) break;
  }
  return Buffer.concat(chunks).subarray(0, limit);
}

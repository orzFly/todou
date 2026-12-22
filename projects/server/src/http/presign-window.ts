/**
 * Where a link handed out now is dated (T-932), in Unix seconds: the start of
 * the current `alignSeconds`-long window, so that every request in the window
 * gets the byte-identical URL, which is what a browser caches by. Null with
 * alignment off (0), when a link is dated at its own second.
 */
export function signingWindow(
  alignSeconds: number,
  now = Date.now(),
): { start: number; end: number } | null {
  if (alignSeconds === 0) return null;
  const start = Math.floor(now / 1000 / alignSeconds) * alignSeconds;
  return { start, end: start + alignSeconds };
}

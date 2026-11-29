/**
 * A version's push message as the page shows it: none when it only repeats
 * the version's own number, which read "v2 v2" beside the number it repeats.
 */
export function shownMessage(
  message: string | null,
  version: number,
): string | null {
  if (message === null) return null;
  return message.trim().toLowerCase() === `v${version}` ? null : message;
}

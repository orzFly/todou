import { declaredHtmlCharset, isUtf8Text } from "@todou/shared";
import type { AppContext } from "../bootstrap.ts";
import { readStart } from "../storage/read.ts";

/**
 * How much of a page is read to tell its encoding. Past it a page is taken
 * for what it is up to there: one that is ASCII so far for UTF-8.
 */
const LOOK_BYTES = 256 * 1024;

/**
 * `served` with the page's encoding said, where the page is HTML in UTF-8 and
 * does not say so itself (T-1246). Undeclared, a browser guesses, and Safari
 * guesses by the system's language, which made every such page in Chinese
 * unreadable on an iPhone.
 *
 * A charset in the header beats the page's own `<meta>`, so a page that names
 * its encoding is left to do so. One that is not UTF-8 is left to the
 * browser's guess, as all were: which of the older encodings it is in cannot
 * be told for certain.
 */
export async function withHtmlCharset(
  ctx: AppContext,
  row: { storageKey: string; size: number },
  served: string,
): Promise<string> {
  // With a charset already on it the uploader said which, and that stands.
  if (served !== "text/html" || row.size === 0) return served;
  const end = Math.min(row.size, LOOK_BYTES);
  const { stream } = await ctx.storage.getStream(row.storageKey, {
    start: 0,
    end: end - 1,
  });
  const start = await readStart(stream, end);
  const utf8 =
    declaredHtmlCharset(start) === null && isUtf8Text(start, end < row.size);
  return utf8 ? `${served}; charset=utf-8` : served;
}

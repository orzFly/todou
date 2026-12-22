import { EXTERNAL_IMAGE_URL_MAX_LENGTH } from "@todou/shared";
import { proxiedAddress, unescapeMarkdown } from "./text.ts";

/**
 * This runs on every read of a text, over whatever its author wrote, so each
 * step has a ceiling: no input makes it take more than a few milliseconds per
 * megabyte. `findMarkdownLinks` has none for unclosed brackets (T-1028),
 * which is why it is not used here.
 */
const MAX_IMAGES = 100;
/** Addresses in image position looked at, whether or not they turn out so. */
const MAX_TRIES = 400;
/** How far back an image's `[` is looked for: the longest description. */
const MAX_ALT = 1000;

const PUNCTUATION = /[!-/:-@[-\x60{-~]/;

/**
 * The outside images `text` holds, as `new URL(…).href` spells them, in the
 * two spellings that make up nearly all of them: `![…](http…)`, and mermaid's
 * `img: "http…"`. One it misses is not lost: the client asks for that address
 * by itself (`mentions`). Fences are not told apart from prose, so an address
 * in a code sample is found too; signing one nobody draws costs nothing.
 */
export function imageAddresses(text: string): string[] {
  if (!text.includes("![") && !/\bimg\s*:/.test(text)) return [];
  const found = new Set<string>();
  const scheme = /https?:\/\//gi;
  let tries = 0;
  for (
    let match = scheme.exec(text);
    match !== null && tries < MAX_TRIES && found.size < MAX_IMAGES;
    match = scheme.exec(text)
  ) {
    const start = match.index;
    const angled = text[start - 1] === "<";
    const open = angled ? start - 1 : start;
    if (text[open - 1] === "(" && text[open - 2] === "]") {
      tries++;
      if (!closesImage(text, open - 2)) continue;
      const raw = destination(text, start, angled);
      if (raw !== null) add(found, unescapeMarkdown(raw));
    } else if (
      /\bimg\s*:\s*["']?$/.test(text.slice(Math.max(0, start - 12), start))
    ) {
      tries++;
      const raw = quoted(text, start);
      if (raw !== null) add(found, raw);
    }
  }
  return [...found];
}

function add(found: Set<string>, raw: string): void {
  const address = proxiedAddress(raw, EXTERNAL_IMAGE_URL_MAX_LENGTH);
  if (address !== null) found.add(address);
}

/** Whether the `]` at `close` ends an image's description, not a link's. */
function closesImage(text: string, close: number): boolean {
  const stop = Math.max(0, close - MAX_ALT);
  let depth = 1;
  for (let i = close - 1; i >= stop; i--) {
    if (text[i - 1] === "\\") continue;
    if (text[i] === "]") depth++;
    else if (text[i] === "[" && --depth === 0) return text[i - 1] === "!";
  }
  return false;
}

/** A link destination from `start` on, escapes and all; null when unending. */
function destination(
  text: string,
  start: number,
  angled: boolean,
): string | null {
  const stop = start + EXTERNAL_IMAGE_URL_MAX_LENGTH;
  let depth = 0;
  for (let i = start; i <= stop; i++) {
    const char = text[i];
    if (char === undefined) return null;
    if (char === "\\" && PUNCTUATION.test(text[i + 1] ?? "")) {
      i++;
    } else if (angled) {
      if (char === ">") return text.slice(start, i);
      if (char === "\n") return null;
    } else if (/\s/.test(char)) {
      return text.slice(start, i);
    } else if (char === "(") {
      depth++;
    } else if (char === ")" && depth-- === 0) {
      return text.slice(start, i);
    }
  }
  return null;
}

/** A mermaid value from `start` to its quote or the first white space. */
function quoted(text: string, start: number): string | null {
  const stop = start + EXTERNAL_IMAGE_URL_MAX_LENGTH;
  const end = text.slice(start, stop).search(/["'\s]/);
  return end === -1 ? null : text.slice(start, start + end);
}

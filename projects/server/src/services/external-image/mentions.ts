import { EXTERNAL_IMAGE_URL_MAX_LENGTH } from "@todou/shared";
import { unescapeMarkdown } from "./text.ts";

/** Hosts respelled per text; past it they are compared as written. */
const MAX_HOSTS = 2000;

/** What the URL parser encodes and an author may not have: all but ASCII. */
function encoded(text: string): string {
  return text.replace(/[^\0-\x7f]+|[{}^\x60]+/g, (run) =>
    // Through a Buffer, which turns half a surrogate pair into U+FFFD, as the
    // URL parser does; `encodeURIComponent` throws on one.
    encodeURIComponent(Buffer.from(run).toString()),
  );
}

/** `text` with its addresses spelled as `new URL(…).href` spells them. */
function normalized(text: string): string {
  let hosts = 0;
  return encoded(
    text
      .replace(/<(?:https?:)?\/\/[^<>\n]*>/gi, (angled) =>
        angled.replaceAll(" ", "%20"),
      )
      .replace(/(?:https?:)?\/\/[^\s/?#"'<>()\\]+/gi, (origin) => {
        if (++hosts > MAX_HOSTS) return origin;
        const at = origin.indexOf("//");
        try {
          const url = new URL(`${at === 0 ? "https:" : ""}${origin}`);
          if (url.username !== "" || url.password !== "") return origin;
          return at === 0 ? `//${url.host}` : url.origin;
        } catch {
          return origin;
        }
      }),
  );
}

/**
 * Every address `text` holds in a place one can stand, whole: in brackets or
 * quotes up to the one that closes them, elsewhere up to white space or a
 * parenthesis the address did not open.
 *
 * Read from the end, so that where an address would stop is known when its
 * start is met. Looking ahead from each start instead takes the square of the
 * text's length on one that is all starts.
 */
function addressesIn(text: string, found: Set<string>): void {
  let space = text.length;
  let line = text.length;
  let angle = -1;
  let double = -1;
  let single = -1;
  /** The closing parentheses ahead that nothing between here and them opens. */
  const closing: number[] = [];
  for (let i = text.length - 1; i >= 0; i--) {
    const char = text[i] as string;
    if (char === ">") angle = i;
    else if (char === '"') double = i;
    else if (char === "'") single = i;
    else if (char === ")") closing.push(i);
    else if (char === "(") closing.pop();
    else if (char === "\n") space = line = i;
    else if (char === "/" && text[i + 1] === "/") {
      const scheme =
        /https?:$/i.exec(text.slice(Math.max(0, i - 6), i))?.[0].length ?? 0;
      const start = i - scheme;
      const before = text[start - 1];
      const closer =
        before === "<"
          ? angle
          : before === '"'
            ? double
            : before === "'"
              ? single
              : null;
      let end: number;
      if (closer !== null) {
        if (closer === -1 || closer > line) continue;
        end = closer;
      } else if (
        before === undefined ||
        /[\s(]/.test(before) ||
        // `[label]:http…` may go without its space. Before a bare `//` a
        // colon is the end of another scheme.
        (before === ":" && scheme > 0)
      ) {
        end = Math.min(space, closing.at(-1) ?? text.length);
      } else {
        continue;
      }
      if (end - start <= EXTERNAL_IMAGE_URL_MAX_LENGTH) {
        found.add(text.slice(start, end));
      }
    } else if (/\s/.test(char)) space = i;
  }
}

/**
 * Looks addresses up in one text, however it writes them down: whether each,
 * as `new URL(…).href` spells it, stands there whole. A text that holds only
 * a longer address starting the same way does not mention it.
 *
 * No markdown is parsed, so an address in prose counts as well. What is
 * proven is that whoever could write the text wrote this address in it.
 *
 * The text is read through once and each question is a lookup: asked for a
 * hundred addresses, a search for each took seconds on a text made for it.
 */
export function mentionsIn(text: string): (href: string) => boolean {
  const found = new Set<string>();
  // As markdown reads it, and as a mermaid file does, which has no escapes.
  addressesIn(normalized(unescapeMarkdown(text)), found);
  if (/[\\&]/.test(text)) addressesIn(normalized(text), found);
  return (href) => {
    const whole = encoded(href);
    return found.has(whole) || found.has(whole.slice(whole.indexOf("//")));
  };
}

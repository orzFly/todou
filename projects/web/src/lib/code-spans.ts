/**
 * Backtick code in a plain-text message, read by CommonMark's code-span rule
 * so that a message can quote a name the user typed even when the name holds
 * backticks itself (T-865). Only code spans: nothing else in the message is
 * markup, because the names it quotes are arbitrary text.
 */

export type MessagePart = { code: boolean; text: string };

/**
 * A run of N backticks opens a span that the next run of exactly N closes;
 * a run with no such partner is literal text. Inside, one space comes off
 * each end when both ends have one and the content is not only spaces.
 */
export function codeSpans(message: string): MessagePart[] {
  const parts: MessagePart[] = [];
  let prose = "";
  let at = 0;
  while (at < message.length) {
    if (message[at] !== "`") {
      prose += message[at];
      at++;
      continue;
    }
    const open = runAt(message, at);
    const close = closingRun(message, at + open, open);
    if (close === -1) {
      prose += "`".repeat(open);
      at += open;
      continue;
    }
    if (prose !== "") parts.push({ code: false, text: prose });
    prose = "";
    parts.push({ code: true, text: trimPad(message.slice(at + open, close)) });
    at = close + open;
  }
  if (prose !== "") parts.push({ code: false, text: prose });
  return parts;
}

/**
 * `text` as one code span that `codeSpans` reads back exactly. An empty
 * string has no code span to be, so a message with nothing to name has to
 * say so in words instead.
 */
export function code(text: string): string {
  const longest = Math.max(
    0,
    ...Array.from(text.matchAll(/`+/g), (m) => m[0].length),
  );
  const fence = "`".repeat(longest + 1);
  const padded =
    text.startsWith("`") ||
    text.endsWith("`") ||
    (text.startsWith(" ") && text.endsWith(" ") && text.trim() !== "");
  return padded ? `${fence} ${text} ${fence}` : `${fence}${text}${fence}`;
}

function runAt(text: string, at: number): number {
  let end = at;
  while (text[end] === "`") end++;
  return end - at;
}

/** Where the next run of exactly `length` backticks starts, or -1. */
function closingRun(text: string, from: number, length: number): number {
  let at = from;
  while (at < text.length) {
    if (text[at] !== "`") {
      at++;
      continue;
    }
    const run = runAt(text, at);
    if (run === length) return at;
    at += run;
  }
  return -1;
}

function trimPad(content: string): string {
  return content.length >= 2 &&
    content.startsWith(" ") &&
    content.endsWith(" ") &&
    content.trim() !== ""
    ? content.slice(1, -1)
    : content;
}

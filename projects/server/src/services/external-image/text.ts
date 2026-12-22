/**
 * A backslash escape, or the character references an address may hold. The
 * backtick is spelled `\x60`, which `no-cjk-in-product`'s scan can read.
 */
const ESCAPES =
  /\\([!-/:-@[-\x60{-~])|&(?:#(\d{1,7})|#[xX]([0-9a-fA-F]{1,6})|(amp|lt|gt|quot|apos));/g;

const NAMED = new Map([
  ["amp", "&"],
  ["lt", "<"],
  ["gt", ">"],
  ["quot", '"'],
  ["apos", "'"],
]);

/**
 * `text` with its backslash escapes and character references read, both in
 * the one pass markdown reads them in, so `\&amp;` stays an escaped `&`.
 */
export function unescapeMarkdown(text: string): string {
  if (!/[\\&]/.test(text)) return text;
  return text.replace(
    ESCAPES,
    (_, punctuation?: string, dec?: string, hex?: string, name?: string) => {
      if (punctuation !== undefined) return punctuation;
      if (name !== undefined) return NAMED.get(name) as string;
      const code = Number.parseInt((dec ?? hex) as string, dec ? 10 : 16);
      return code === 0 || code > 0x10ffff
        ? "\ufffd"
        : String.fromCodePoint(code);
    },
  );
}

/**
 * How `new URL(raw).href` spells an address todou may put on its proxy, or
 * null when it may not: another scheme, too long to travel inside another
 * address, or one with a login in it — the proxy sends no credentials, and
 * would hand these to anyone who reads its own address.
 */
export function proxiedAddress(raw: string, maxLength: number): string | null {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (!/^https?:$/.test(url.protocol)) return null;
  if (url.username !== "" || url.password !== "") return null;
  return url.href.length > maxLength ? null : url.href;
}

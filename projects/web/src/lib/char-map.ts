/**
 * Where in the source each character of a text came from. A text drawn from
 * markdown is not its source: a `\*` is a `*`, an `&amp;` is a `&`, and each
 * line of one inside a list item or a quotation opens with an indent or a `>`
 * that is not drawn.
 */
export type CharMap = {
  /** By UTF-16 unit of the text: where the source of it starts. */
  from: number[];
  /** And where it ends. */
  to: number[];
};

const ESCAPABLE = /[!-/:-@[-`{-~]/;
const ENTITY = /^&(?:#x[\da-f]{1,6}|#\d{1,7}|[a-z][\da-z]{1,31});/i;
/** What stands in the source of a text and is not drawn: how a line opens and ends. */
const UNDRAWN = /[ \t\r\n>]/;
const BREAK = /[\r\n]/;

/**
 * `value`, drawn from `source[start, end)`, or null where the two do not read
 * alike.
 *
 * `code` for a code span, in which a backslash is itself, but for the `\|` of
 * a table's cell, and a line break is a space.
 */
export function charMapOf(
  source: string,
  start: number,
  end: number,
  value: string,
  { code = false } = {},
): CharMap | null {
  const map: CharMap = { from: [], to: [] };
  let at = start;
  const take = (units: number, length: number) => {
    for (let i = 0; i < units; i++) {
      map.from.push(at);
      map.to.push(at + length);
    }
    at += length;
  };
  while (map.from.length < value.length) {
    if (at >= end) return null;
    const drawn = value[map.from.length] ?? "";
    const written = source[at] ?? "";
    const next = source[at + 1] ?? "";
    const escapes = code ? next === "|" : ESCAPABLE.test(next);
    if (written === "\\" && next === drawn && escapes) {
      take(1, 2);
      continue;
    }
    if (written === "&" && !code) {
      const entity = ENTITY.exec(source.slice(at, Math.min(at + 40, end)))?.[0];
      // One that names nothing is drawn as it is written.
      if (entity !== undefined && !value.startsWith(entity, map.from.length)) {
        take(/[\ud800-\udbff]/.test(drawn) ? 2 : 1, entity.length);
        continue;
      }
    }
    if (written === drawn || (code && drawn === " " && BREAK.test(written))) {
      take(1, 1);
      continue;
    }
    if (!UNDRAWN.test(written)) return null;
    at += 1;
  }
  return map;
}

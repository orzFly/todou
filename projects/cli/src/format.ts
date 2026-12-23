import { randomBytes } from "node:crypto";
import type { Writable } from "node:stream";
import { styleText } from "node:util";
import { displayTitle } from "@todou/shared";
import stringWidth from "string-width";

type Style = Parameters<typeof styleText>[0];
export type Painter = (style: Style, text: string) => string;

/**
 * What tells the CLI's own colours from an escape sequence in somebody's text
 * (T-1025): a parameter in every sequence `makePainter` writes, drawn once per
 * run. Text on a card was written before the run began, so it cannot carry it.
 */
const PAINT_MARK = String(Number.parseInt(randomBytes(6).toString("hex"), 16));

/**
 * What a terminal acts on, or shows in an order other than the one it is
 * written in: C0 apart from newline and tab, DEL, C1, the two Unicode line
 * separators, and the bidirectional embeddings, overrides and isolates.
 */
const CONTROL =
  // biome-ignore lint/suspicious/noControlCharactersInRegex: they are what this looks for
  /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u2028-\u202e\u2066-\u2069]/g;
const CONTROLS = new RegExp(`\\r\\n|${CONTROL.source}`, "g");
const PAINT_OR_CONTROLS = new RegExp(
  `\\u001b\\[${PAINT_MARK};([\\d;]*)m|${CONTROLS.source}`,
  "g",
);

function visible(match: string): string {
  if (match === "\r\n") return "\n";
  const code = match.charCodeAt(0);
  return code <= 0xff
    ? `\\x${code.toString(16).padStart(2, "0")}`
    : `\\u${code.toString(16).padStart(4, "0")}`;
}

/** `text` with every control character spelled out: `\x1b[2J`, `\u202e`. */
function escaped(text: string): string {
  return text.replace(CONTROLS, visible);
}

/**
 * A field that shares its line with the CLI's own words: a title, a name, a
 * reason. Whitespace holding a newline becomes one space, or what follows it
 * would start a line, and only the CLI starts lines (T-1025).
 */
export function inline(text: string): string {
  return escaped(
    text.replace(/\s+/g, (run) => (run.includes("\n") ? " " : run)),
  );
}

/**
 * Text of several lines, each behind `indent`: an indented line is somebody's
 * text, and a line that is not is the CLI's (T-1025). Blank lines carry no
 * trailing space.
 */
export function indented(text: string, indent = "  "): string {
  return escaped(text)
    .split("\n")
    .map((line) => (line.trim() === "" ? indent.trimEnd() : indent + line))
    .join("\n");
}

/** `indented`, for text whose first line follows the CLI's own words. */
export function continued(text: string): string {
  return indented(text.trim()).trimStart();
}

/**
 * What may go to a terminal, or to an agent reading one: control characters
 * spelled out — `\x1b[2J`, `\u202e` — except in the colours this run's own
 * painter wrote. Every way out of the CLI passes here, so no renderer has to
 * remember it.
 */
export function printable(text: string): string {
  return text.replace(PAINT_OR_CONTROLS, (match, codes?: string) =>
    codes === undefined ? visible(match) : `\u001b[${codes}m`,
  );
}

/**
 * `JSON.stringify` with the characters `printable` spells out written as JSON
 * escapes, so the document parses to the same value. JSON's own escaping stops
 * at C0, and leaves the rest of them raw.
 */
export function printableJson(value: unknown, space?: number): string {
  return `${JSON.stringify(value, null, space)}`.replace(
    CONTROL,
    (match) => `\\u${match.charCodeAt(0).toString(16).padStart(4, "0")}`,
  );
}

/** One write of `text` and its newline: the only way out for text. */
export function writeText(stream: Writable, text: string): void {
  stream.write(`${printable(text)}\n`);
}

/** Colors only when writing to a TTY; NO_COLOR force-disables them. */
export function makePainter(
  stream: unknown,
  env: Record<string, string | undefined> = process.env,
): Painter {
  const enabled =
    Boolean((stream as { isTTY?: boolean })?.isTTY) && !env.NO_COLOR;
  // The wrapper already decided against `stream`; styleText would otherwise
  // re-validate process.stdout, which is not where commands write.
  return (style, text) => {
    if (!enabled) return text;
    // Styled around a stand-in: `text` may hold sequences of its own, and
    // only the painter's are to be marked.
    const [open = "", close = ""] = styleText(style, "\n", {
      validateStream: false,
    })
      .replaceAll("\u001b[", `\u001b[${PAINT_MARK};`)
      .split("\n");
    return `${open}${text}${close}`;
  };
}

/**
 * What the CLI prints where an issue's title goes (T-785). Unlike the web it
 * never falls back to the body: `issue view` prints the body right below, and
 * a list row stays recognisable by its ref.
 */
export const NO_TITLE = "(no title given)";

export function titleText(item: {
  title: string;
  body_preview?: string | null;
}): string {
  return displayTitle(item).untitled ? NO_TITLE : inline(item.title);
}

/** `"title"`, or the bare placeholder so it can't be read as a literal title. */
export function quotedTitle(item: {
  title: string;
  body_preview?: string | null;
}): string {
  return displayTitle(item).untitled ? NO_TITLE : `"${inline(item.title)}"`;
}

/**
 * Space-aligned columns; empty trailing cells are not padded.
 *
 * Widths are terminal columns, not `.length`: a CJK title occupies two
 * columns per character and `padEnd` counts UTF-16 units, so every list with
 * a Chinese title used to come out ragged — the literal unreadability this
 * card is about. `string-width` also discounts zero-width joiners, which a
 * hand-rolled range table does not get right. Measured on what the terminal
 * will show: without this run's colours, and with the rest spelled out.
 */
export function table(rows: string[][]): string {
  const widthOf = (cell: string) =>
    stringWidth(
      cell.replace(PAINT_OR_CONTROLS, (match, codes?: string) =>
        codes === undefined ? visible(match) : "",
      ),
    );
  const widths: number[] = [];
  for (const row of rows) {
    row.forEach((cell, i) => {
      widths[i] = Math.max(widths[i] ?? 0, widthOf(cell));
    });
  }
  return rows
    .map((row) =>
      row
        .map((cell, i) =>
          i === row.length - 1
            ? cell
            : cell + " ".repeat(Math.max(0, (widths[i] ?? 0) - widthOf(cell))),
        )
        .join("  ")
        .trimEnd(),
    )
    .join("\n");
}

/**
 * An account as the CLI names one. All but the login are optional: an event's
 * payload stored only that, and responses are cast rather than parsed, so an
 * older server leaves out the fields it does not know.
 */
export type Person = {
  login: string;
  display_name?: string;
  kind?: "human" | "machine";
  guest?: boolean;
  hidden?: boolean;
};

/** ` [guest, agent]`: what the account is, in the CLI's words (T-1024). */
export function personMarks(user: Person): string {
  const marks = [
    ...(user.guest ? ["guest"] : []),
    ...(user.kind === "machine" ? ["agent"] : []),
  ];
  return marks.length === 0 ? "" : ` [${marks.join(", ")}]`;
}

/**
 * How every line names a person: `@login [marks] (display name)`. The login
 * leads because it is the only part an account cannot choose freely — display
 * names are neither unique nor checked — so the first `@login` on a line is
 * who the line is about, whatever the name after it says. The name is dropped
 * when it says nothing the login does not.
 *
 * Somebody the server may not name to this reader (T-1055) is `someone`, with
 * no `@`: the login beside the flag is a placeholder, not an account.
 */
export function personHandle(user: Person): string {
  if (user.hidden) return "someone";
  const name = inline(user.display_name?.trim() ?? "");
  return (
    `@${user.login}${personMarks(user)}` +
    (name === "" || name === user.login ? "" : ` (${name})`)
  );
}

/** The noun a count takes: `plural(1, "comment")` is "comment". */
export function plural(n: number, singular: string, many?: string): string {
  return n === 1 ? singular : (many ?? `${singular}s`);
}

/**
 * What a `--last` slice left behind. Shared so the commands that trim a
 * timeline cannot end up wording the same omission three ways.
 */
export function elision(
  omitted: number,
  singular: string,
  many?: string,
): string {
  return `… ${omitted} earlier ${plural(omitted, singular, many)}`;
}

/**
 * A body folded onto one line: runs of whitespace (newlines included)
 * become single spaces, then it is cut to `max`. Counted in code points,
 * not UTF-16 units — slicing by `.length` would halve a surrogate pair and
 * emit a lone half, which is exactly what an emoji or a rare CJK glyph at
 * the cut point would do.
 */
export function summarize(text: string, max: number): string {
  const folded = text.replace(/\s+/g, " ").trim();
  const points = Array.from(folded);
  if (points.length <= max) return folded;
  return `${points.slice(0, max).join("")}…`;
}

const BYTE_UNITS = ["B", "KB", "MB", "GB", "TB"] as const;

/** A size a person can read: `0 B`, `1023 B`, `12.3 KB`, `4.0 MB`. */
export function formatBytes(bytes: number): string {
  let value = bytes;
  let unit = 0;
  // The step-up threshold is the rounded value, not the exact one: 1048575
  // would otherwise print as "1024.0 KB", a quantity that cannot exist.
  while (value >= 1023.95 && unit < BYTE_UNITS.length - 1) {
    value /= 1024;
    unit += 1;
  }
  return unit === 0
    ? `${value} B`
    : `${value.toFixed(1)} ${BYTE_UNITS[unit] as string}`;
}

const STEPS: Array<[limit: number, divisor: number, unit: string]> = [
  [60, 1, "s"],
  [3600, 60, "m"],
  [86400, 3600, "h"],
  [2592000, 86400, "d"],
  [31536000, 2592000, "mo"],
];

/** An elapsed span a person can read: `45s`, `12m`, `2h10m`, `1d3h`. */
export function formatDuration(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  if (seconds < 60) return `${seconds}s`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m`;
  const hours = Math.floor(seconds / 3600);
  if (hours < 24) {
    const minutes = Math.floor((seconds % 3600) / 60);
    return minutes === 0 ? `${hours}h` : `${hours}h${minutes}m`;
  }
  const days = Math.floor(hours / 24);
  return hours % 24 === 0 ? `${days}d` : `${days}d${hours % 24}h`;
}

export function relativeTime(iso: string, now: number = Date.now()): string {
  const seconds = Math.max(0, Math.floor((now - Date.parse(iso)) / 1000));
  for (const [limit, divisor, unit] of STEPS) {
    if (seconds < limit) {
      return `${Math.floor(seconds / divisor)}${unit} ago`;
    }
  }
  return `${Math.floor(seconds / 31536000)}y ago`;
}

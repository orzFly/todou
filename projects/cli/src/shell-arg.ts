import { inline } from "./format.ts";

/** One word that no shell reads anything into, on any system. */
const BARE = /^[\w+./-][\w@+./-]*$/;

/** On Windows an address stays bare: `set NAME="…"` keeps the quotes there. */
const BARE_ON_WINDOWS = /^[\w+./:-][\w@+./:-]*$/;

/**
 * What acts inside double quotes in one of the shells a person has on Windows:
 * `%` in cmd.exe, `$`, the backtick and the curly quotes in PowerShell, `!` in
 * Git Bash. A backslash at the end takes the closing quote with it.
 */
const ACTS_IN_DOUBLE_QUOTES = /["“”„%$`!]|\\$/;

/**
 * `value` as one argument of a command the CLI suggests. Such a command gets
 * pasted into a shell as it stands, by people and by agents, so every value in
 * one goes through here, whoever it came from: an id out of a server's
 * response is a number only by its type. `suggested-commands.guard.test.ts`
 * holds every command to that.
 *
 * The CLI cannot tell which shell will read it. A backslash and a quote stand
 * outside the single quotes because fish takes a backslash inside them for an
 * escape, and PowerShell takes the curly quotes for straight ones. cmd.exe has
 * no single quotes, so Windows gets double ones, and a value they do not hold
 * is left out.
 */
export function shellArg(
  value: string | number,
  platform: NodeJS.Platform = process.platform,
): string {
  const text = inline(String(value));
  if (platform === "win32") {
    if (BARE_ON_WINDOWS.test(text)) return text;
    return ACTS_IN_DOUBLE_QUOTES.test(text)
      ? '"<a value that cannot be quoted here>"'
      : `"${text}"`;
  }
  if (BARE.test(text)) return text;
  const quoted = text.replace(/[\\'‘’‚‛]/g, (char) =>
    char === "\\" ? "'\\\\'" : `'"${char}"'`,
  );
  return `'${quoted}'`;
}

/** Several arguments in a row. */
export function shellArgs(values: readonly (string | number)[]): string {
  return values.map((value) => shellArg(value)).join(" ");
}

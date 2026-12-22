import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const SRC = fileURLToPath(new URL("../src", import.meta.url));

/**
 * The files that may write to stdout or stderr themselves. Everything else
 * goes through `writeText`, `print`, `note`, `output` or `outputBatch`, which
 * spell control characters out (T-1025); a write past them can carry a
 * sequence somebody put on a card into the reader's terminal.
 */
const MAY_WRITE: Record<string, string> = {
  "login-flow.ts":
    "the hidden token prompt: a fixed string without a newline, and the newline after the answer",
  "main.ts": "usage advice about this run's own arguments, before any command",
  "watch-follow.ts": "an empty write, to learn when stdout has drained",
};

/** The two that copy a response body byte for byte, because asked to. */
const MAY_STREAM: Record<string, string> = {
  "commands/api.ts": "a response that is not JSON",
  "commands/attach.ts": "`attach download -o -`",
};

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sources(path);
    return entry.name.endsWith(".ts") ? [path] : [];
  });
}

function matching(pattern: RegExp): string[] {
  return sources(SRC)
    .filter((path) => pattern.test(readFileSync(path, "utf8")))
    .map((path) => relative(SRC, path).replaceAll("\\", "/"))
    .sort();
}

describe("ways out of the CLI", () => {
  it("writes to stdout and stderr only from the files listed here", () => {
    expect(matching(/std(?:out|err)\s*\.write\(/)).toEqual(
      Object.keys(MAY_WRITE),
    );
  });

  it("streams raw bytes to stdout only from the files listed here", () => {
    expect(
      matching(/pipeWebStream\([^;]*?this\.context\.std(?:out|err)/),
    ).toEqual(Object.keys(MAY_STREAM));
  });
});

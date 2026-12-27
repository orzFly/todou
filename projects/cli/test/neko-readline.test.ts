// The neko build's node:readline against Node's own: which of the answer,
// `line`, `SIGINT` and `close` says what, and in which order (T-1132).
import * as node from "node:readline";
import { Readable } from "node:stream";
import { expect, it } from "vitest";

// Not a literal: this project's tsconfig does not have the neko types.
const SHIM = "../neko/node/readline.ts";

/** Everything one question hears, up to the close. */
function heard(rl: node.Interface, onCtrlC: boolean): Promise<string[]> {
  return new Promise((resolve) => {
    const said: string[] = [];
    if (onCtrlC) {
      rl.once("SIGINT", () => {
        said.push("SIGINT");
        rl.close();
      });
    }
    rl.once("line", (line) => said.push(`line ${JSON.stringify(line)}`));
    rl.once("close", () => resolve([...said, "close"]));
    rl.question("", (answer) => {
      said.push(`answer ${JSON.stringify(answer)}`);
      rl.close();
    });
  });
}

const CASES = [
  { chunks: [] },
  { chunks: ["\n"] },
  { chunks: ["token"] },
  { chunks: ["tok", "en"] },
  { chunks: ["token\n"] },
  { chunks: ["token\r\n"] },
  { chunks: ["tok", "en\nmore"] },
];
const KEYS = [
  { chunks: ["\x04"] },
  { chunks: ["ab", "\x04", "\r"] },
  { chunks: ["a", "\x7f", "\x04"] },
  { chunks: ["\x03"] },
  { chunks: ["ab", "\x03"] },
];

it.each([
  ...CASES.map((c) => ({ ...c, terminal: false, onCtrlC: false })),
  ...[...CASES, ...KEYS].map((c) => ({ ...c, terminal: true, onCtrlC: false })),
  ...KEYS.map((c) => ({ ...c, terminal: true, onCtrlC: true })),
])(
  "hears what Node does from $chunks, terminal: $terminal, listening for Ctrl-C: $onCtrlC",
  async ({ chunks, terminal, onCtrlC }) => {
    const bytes = chunks.map((chunk) => Buffer.from(chunk));
    const left = [...bytes];
    const neko = await import(SHIM);
    const ours: node.Interface = neko.createInterface({
      input: { read: async () => left.shift() ?? null },
      terminal,
    });
    const theirs = node.createInterface({
      input: Readable.from(bytes),
      terminal,
    });
    expect(await heard(ours, onCtrlC)).toEqual(await heard(theirs, onCtrlC));
  },
);

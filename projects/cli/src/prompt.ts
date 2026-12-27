import { createInterface } from "node:readline";
import type { Readable, Writable } from "node:stream";
import { printable } from "./format.ts";

/**
 * Ask on `output`, where there is one, and read a line from stdin. Empty when
 * the input is over before there is one, which on a terminal is Ctrl-D.
 *
 * Node answers a question only with a line that was ended: at the end of the
 * input, one that was not comes as a `line` event, and then there is nothing
 * but `close`. Waiting for the answer alone leaves the process with nothing to
 * do, and it exits 0 without a word (T-1132).
 */
export function ask(
  stdin: Readable,
  output: Writable | undefined,
  question: string,
): Promise<string> {
  const terminal = Boolean((stdin as { isTTY?: boolean }).isTTY);
  const rl = createInterface({ input: stdin, output, terminal });
  return new Promise((resolve) => {
    let over = false;
    const answer = (line: string) => {
      over = true;
      rl.close();
      resolve(line);
    };
    rl.question(question, answer);
    // What somebody typed counts once they press Enter, not when the terminal
    // goes away under it.
    if (!terminal) rl.once("line", answer);
    rl.once("close", () => {
      if (over) return;
      output?.write("\n");
      resolve("");
    });
    // In raw mode Ctrl-C is a character like any other. The close comes first
    // to take the terminal out of it.
    rl.once("SIGINT", () => {
      over = true;
      rl.close();
      process.kill(process.pid, "SIGINT");
    });
  });
}

/**
 * Ask a yes/no question on stderr and read the answer from stdin. Default is
 * no: an empty line, EOF, or anything that is not `y`/`yes` declines, so a
 * stray Enter can never be the thing that destroys something.
 *
 * The prompt goes to stderr, not stdout — stdout carries data (see
 * ApiCommand.output), and a piped `--json` run must not find a question
 * mixed into its payload.
 */
export async function confirm(
  stdin: Readable,
  stderr: Writable,
  question: string,
): Promise<boolean> {
  const answer = await ask(stdin, stderr, `${printable(question)} [y/N] `);
  return /^y(es)?$/i.test(answer.trim());
}

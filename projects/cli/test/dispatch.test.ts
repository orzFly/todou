import { PassThrough, Readable } from "node:stream";
import type { RunContext } from "clipanion";
import { describe, expect, it } from "vitest";
import type { CliContext } from "../src/api-command.ts";
import { createCli, dispatch, reachableCommands } from "../src/cli.ts";
import { AttachCommand } from "../src/commands/attach.ts";
import { commands } from "../src/commands/index.ts";
import { IssueListCommand } from "../src/commands/issue.ts";

describe("reachableCommands", () => {
  it.each([[[]], [["--version"]], [["-h"]]])(
    "%j needs no command: a root builtin answers it",
    (argv) => {
      expect(reachableCommands(argv)).toEqual([]);
    },
  );

  it.each([[["-p", "x", "issue", "list"]], [["--json"]]])(
    "%j opens with an option, so it may be any command",
    (argv) => {
      expect(reachableCommands(argv)).toEqual(commands);
    },
  );

  it("narrows two path words to the one command they name", () => {
    expect(reachableCommands(["issue", "list", "-p", "x"])).toEqual([
      IssueListCommand,
    ]);
  });

  const underIssue = commands.filter((command) =>
    command.paths?.some((path) => path[0] === "issue"),
  );

  it.each([[["issue"]], [["issue", "-h"]]])(
    "%j may be any command under `issue`",
    (argv) => {
      expect(underIssue.length).toBeGreaterThan(1);
      expect(reachableCommands(argv)).toEqual(underIssue);
    },
  );

  it("keeps a one-word command whose second word is a positional", () => {
    expect(reachableCommands(["attach", "16", "f.png"])).toEqual([
      AttachCommand,
    ]);
  });
});

type Run = (argv: string[], context: RunContext<CliContext>) => Promise<number>;

async function capture(run: Run, argv: string[]) {
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  const out: Buffer[] = [];
  const err: Buffer[] = [];
  stdout.on("data", (chunk) => out.push(Buffer.from(chunk)));
  stderr.on("data", (chunk) => err.push(Buffer.from(chunk)));
  const exitCode = await run(argv, {
    stdin: Readable.from([""]),
    stdout,
    stderr,
    colorDepth: 1,
    env: {
      HOME: "/nonexistent-todou-home",
      XDG_CONFIG_HOME: "/nonexistent-todou-xdg",
      XDG_STATE_HOME: "/nonexistent-todou-xdg",
    },
    cwd: "/",
    home: "/nonexistent-todou-home",
  });
  return {
    exitCode,
    stdout: Buffer.concat(out).toString("utf8"),
    stderr: Buffer.concat(err).toString("utf8"),
  };
}

describe("dispatch", () => {
  it.each([
    [["--version"]],
    [["--help"]],
    [[]],
    [["issue", "-h"]],
    [["issue", "-h=1"]],
    [["issue", "list", "--definitely-bogus"]],
    [["-p", "bench", "issue", "list", "--help"]],
    [["project", "members", "add", "--help"]],
    // The one argv here whose error on the small CLI differs from the full
    // CLI's: its "did you mean" list there holds only `-h` and `-v`. Only it
    // shows that the fallback re-parses on the full CLI. Through `main` the
    // unknown-command guard answers it first.
    [["issue", "lst"]],
  ])("answers %j word for word as the full CLI does", async (argv) => {
    const full = await capture(
      (args, context) => createCli("0.0.0-test").run(args, context),
      argv,
    );
    const dispatched = await capture(
      (args, context) => dispatch("0.0.0-test", args, context),
      argv,
    );
    expect(full.stdout + full.stderr).not.toBe("");
    expect(dispatched).toEqual(full);
  });
});

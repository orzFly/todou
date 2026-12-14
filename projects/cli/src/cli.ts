import {
  Builtins,
  Cli,
  type Command,
  type CommandClass,
  type RunContext,
} from "clipanion";
import type { CliContext } from "./api-command.ts";
import { commands } from "./commands/index.ts";

/**
 * The listing clipanion builds for `todou issue --help`. Not exported by
 * clipanion, so it is recognised by these two fields.
 */
type HelpListing = {
  commands: number[];
  contexts: Array<{ commandClass: unknown }>;
};

function isHelpListing(command: object): command is HelpListing {
  return (
    Array.isArray((command as Partial<HelpListing>).commands) &&
    Array.isArray((command as Partial<HelpListing>).contexts)
  );
}

/**
 * Clipanion keeps one entry per path, so a command with an alias matches a
 * namespace twice and prints its first path twice (T-728). Keep the first
 * entry per class; `-h=<index>` indexes the same array, so the numbers it
 * accepts still match the ones printed.
 */
function listEachCommandOnce(listing: HelpListing): void {
  const seen = new Set<unknown>();
  listing.commands = listing.commands.filter((index) => {
    const { commandClass } = listing.contexts[index] ?? {};
    if (seen.has(commandClass)) return false;
    seen.add(commandClass);
    return true;
  });
}

export function createCli(
  binaryVersion: string,
  only: readonly CommandClass<CliContext>[] = commands,
): Cli<CliContext> {
  const cli = new Cli<CliContext>({
    binaryLabel: "todou",
    binaryName: "todou",
    binaryVersion,
  });

  for (const command of only) {
    cli.register(command);
  }
  cli.register(Builtins.HelpCommand);
  cli.register(Builtins.VersionCommand);

  const process = cli.process.bind(cli) as (
    ...args: unknown[]
  ) => Command<CliContext>;
  cli.process = ((...args: unknown[]) => {
    const command = process(...args);
    if (isHelpListing(command)) listEachCommandOnce(command);
    return command;
  }) as typeof cli.process;

  return cli;
}

/** The argv a root builtin answers on its own, needing no command at all. */
const ROOT_BUILTINS = new Set(
  [Builtins.HelpCommand, Builtins.VersionCommand].flatMap((builtin) =>
    (builtin.paths ?? []).map((path) => path.join(" ")),
  ),
);

/**
 * The commands a parse of `argv` can end in. Clipanion accepts a command's
 * options ahead of its path, so an argv that opens with an option may be any
 * command, unless it is a lone root builtin. The path itself admits no
 * option between its words, so the words that open the argv can only be the
 * start of it.
 */
export function reachableCommands(
  argv: readonly string[],
): readonly CommandClass<CliContext>[] {
  const words: string[] = [];
  for (const arg of argv) {
    if (arg.startsWith("-") || words.length === 2) break;
    words.push(arg);
  }
  if (words.length === 0) {
    const builtinOnly =
      argv.length === 0 ||
      (argv.length === 1 && ROOT_BUILTINS.has(argv[0] as string));
    return builtinOnly ? [] : commands;
  }
  return commands.filter((command) =>
    (command.paths ?? []).some((path) =>
      path.slice(0, words.length).every((word, i) => word === words[i]),
    ),
  );
}

/**
 * One parse and run of `argv`. Clipanion compiles a state machine over every
 * registered command on each run, which under QuickJS costs most of a
 * command's startup (T-987), so the parse runs on a CLI holding only the
 * commands `argv` can reach. The parsed command still runs on the full CLI,
 * which is where help listings and usage lines come from; and an argv the
 * small CLI cannot parse is parsed again on the full one, whose error names
 * every command the way it always has.
 */
export async function dispatch(
  binaryVersion: string,
  argv: string[],
  context: RunContext<CliContext>,
): Promise<number> {
  const full = createCli(binaryVersion);
  const reachable = reachableCommands(argv);
  if (reachable.length === commands.length) return full.run(argv, context);
  let command: Command<CliContext>;
  try {
    command = createCli(binaryVersion, reachable).process(argv, context);
  } catch {
    return full.run(argv, context);
  }
  return full.run(command, context);
}

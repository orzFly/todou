import { stat } from "node:fs/promises";
import type { Env } from "./config.ts";

/**
 * Finds the programs this CLI starts. On Windows a program named without a
 * directory is looked for in the current directory before PATH, so the bare
 * name `git` would run a `git.exe` that the repository someone works in
 * happens to carry. Every launch there therefore names an absolute path; the
 * one command line a user writes, `$EDITOR`, is `editorLaunch`'s to guard.
 * Other systems search PATH alone, and are handed the bare name.
 *
 * The omp extension cannot import from here and carries its own copy of the
 * search; `programs.test.ts` holds the two to the same cases.
 */
export type ProgramLookup = {
  platform: NodeJS.Platform;
  env: Env;
  isFile(path: string): Promise<boolean>;
};

export function programLookup(
  overrides: Partial<ProgramLookup> = {},
): ProgramLookup {
  return {
    platform: process.platform,
    env: process.env,
    isFile: (path) =>
      stat(path).then(
        (found) => found.isFile(),
        () => false,
      ),
    ...overrides,
  };
}

/**
 * A drive and a root, or a network share. `\tools` and `C:tools` are left out
 * although Node's `isAbsolute` accepts the first: both still depend on the
 * current directory.
 */
const FULLY_QUALIFIED = /^(?:[a-z]:[\\/]|[\\/]{2})/i;

/** What Windows itself can start; a batch file needs `cmd.exe`. */
const EXTENSIONS = [".com", ".exe"];

/** What to start for `name`, or undefined when Windows has no such program. */
export async function findProgram(
  name: string,
  { platform, env, isFile }: ProgramLookup,
): Promise<string | undefined> {
  if (platform !== "win32") return name;
  // An entry may be quoted, and a quoted one may contain the separator.
  for (const entry of env.PATH?.match(/(?:"[^"]*"?|[^";])+/g) ?? []) {
    const dir = entry.replaceAll('"', "");
    if (!FULLY_QUALIFIED.test(dir)) continue;
    for (const extension of EXTENSIONS) {
      const path = `${dir}\\${name}${extension}`;
      if (await isFile(path)) return path;
    }
  }
  return undefined;
}

/** A program that is part of Windows, which PATH has no say in. */
export function windowsSystemProgram(
  file: string,
  env: Env,
): string | undefined {
  const root = env.SystemRoot;
  return root !== undefined && FULLY_QUALIFIED.test(root)
    ? `${root}\\System32\\${file}`
    : undefined;
}

/** The command interpreter, for a command line that has to go through one. */
export function windowsShell(env: Env): string | undefined {
  const chosen = env.ComSpec;
  return chosen !== undefined && FULLY_QUALIFIED.test(chosen)
    ? chosen
    : windowsSystemProgram("cmd.exe", env);
}

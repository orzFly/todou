import { readFile, realpath, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, relative, sep } from "node:path";
import { lazySchema, ProjectRef } from "@todou/shared";
import { parse as parseToml } from "smol-toml";
import { z } from "zod";
import type { Env } from "./config.ts";
import { normalizeServer } from "./config.ts";
import { CliError } from "./errors.ts";
import { inline } from "./format.ts";

/** A directory config in effect: the file found and what it pins. */
export type DirConfig = {
  path: string;
  project: string;
  server?: string;
};

/** Same-directory precedence: the .config/ variant wins (T-133). */
export const DIR_CONFIG_NAMES = [
  join(".config", "todou.toml"),
  ".todou.toml",
] as const;

/**
 * A config path as the user should read it: relative to cwd, "./"-anchored.
 *
 * `path` comes from the walk below or was resolved the same way, so `cwd` has
 * to lose its links too, or the answer climbs to the root and back down
 * (T-1221). Unix hands a process its cwd already resolved; Windows keeps the
 * junction it was entered through.
 */
export async function displayPath(path: string, cwd: string): Promise<string> {
  const rel = relative(await realpathOr(cwd), path);
  return rel.startsWith("..") ? rel : `./${rel}`;
}

const DirConfigFile = lazySchema(() =>
  z.object({
    project: z.string(),
    server: z.string().optional(),
  }),
);

/**
 * These files travel with a directory — often into a committed, public
 * tree — so credential-shaped keys are refused loudly: silently ignoring
 * them would let someone believe their token is configured.
 */
const CREDENTIAL_KEYS = ["token", "tokens", "servers"];

/**
 * These files are written by whoever wrote the checkout, and what they say
 * becomes part of the address of every request made in it. A project and a
 * server are all they may choose there. A flag or a variable is the caller's
 * own word and is left to the server to judge.
 */
function checkProject(project: string, path: string): void {
  // Split as `todou watch` splits it, so a file naming its list still works.
  for (const part of project.split(",").map((one) => one.trim())) {
    if (part === "" || ProjectRef.safeParse(part).success) continue;
    throw new CliError(
      `directory config ${path} names a project "${inline(part)}", which is not a slug or an id`,
      "project slugs use lowercase letters, digits, and dashes",
    );
  }
}

function checkServer(server: string | undefined, path: string): void {
  if (server === undefined || !/^https?:.*[?#]/is.test(server)) return;
  throw new CliError(
    `directory config ${path} names a server "${inline(server)}", which has a "?" or a "#" in it`,
    "a server is an address such as https://todou.example or https://example.com/todou",
  );
}

async function parseDirConfig(path: string): Promise<Omit<DirConfig, "path">> {
  let raw: Record<string, unknown>;
  try {
    raw = parseToml(await readFile(path, "utf8")) as Record<string, unknown>;
  } catch (cause) {
    throw new CliError(
      `cannot parse directory config ${path}: ${String(cause)}`,
    );
  }
  for (const key of CREDENTIAL_KEYS) {
    if (key in raw) {
      throw new CliError(
        `directory config ${path} contains "${key}"`,
        "credentials belong in the user config (`todou login`), never in a directory config",
      );
    }
  }
  if (raw.project === undefined) {
    throw new CliError(
      `directory config ${path} has no "project" key`,
      'a directory config must name a project, e.g. project = "todou"',
    );
  }
  const parsed = DirConfigFile.safeParse(raw);
  if (!parsed.success) {
    throw new CliError(
      `invalid directory config ${path}: ${parsed.error.message}`,
    );
  }
  checkProject(parsed.data.project, path);
  checkServer(parsed.data.server, path);
  return {
    project: parsed.data.project,
    server:
      parsed.data.server === undefined
        ? undefined
        : normalizeServer(parsed.data.server),
  };
}

/** `path` with its links resolved, or as given when it cannot be. */
export async function realpathOr(path: string): Promise<string> {
  try {
    return await realpath(path);
  } catch {
    return path;
  }
}

async function statOrNull(path: string) {
  try {
    return await stat(path);
  } catch {
    return null;
  }
}

async function defaultDevOf(path: string): Promise<number | undefined> {
  return (await statOrNull(path))?.dev;
}

async function resolveHome(env: Env): Promise<string | null> {
  const home = env.HOME && isAbsolute(env.HOME) ? env.HOME : homedir();
  return home ? realpathOr(home) : null;
}

async function resolveXdgConfigHome(
  env: Env,
  home: string | null,
): Promise<string | null> {
  const fromEnv = env.XDG_CONFIG_HOME;
  if (fromEnv && isAbsolute(fromEnv)) return realpathOr(fromEnv);
  return home === null ? null : realpathOr(join(home, ".config"));
}

function isAncestorOf(dir: string, descendant: string): boolean {
  return descendant.startsWith(dir.endsWith(sep) ? dir : dir + sep);
}

/**
 * Whether the walk may continue above `dir` once nothing was found in it.
 * A repository root ends the walk — a repo is self-contained, and with
 * directory configs outranking bindings, walking on would let a file
 * outside the repo hijack every linked repo beneath it. A submodule root
 * is the exception: submodules are components of their superproject, so
 * the walk continues into it.
 */
async function vcsRootStopsWalk(dir: string): Promise<boolean> {
  const gitPath = join(dir, ".git");
  const git = await statOrNull(gitPath);
  if (git?.isDirectory()) return true;
  if (git?.isFile()) {
    let text: string;
    try {
      text = await readFile(gitPath, "utf8");
    } catch {
      return true;
    }
    // A submodule's gitdir points into the superproject's .git/modules/;
    // a linked worktree's points into .git/worktrees/ and is a standalone
    // checkout that may physically sit anywhere — unreadable or unknown
    // contents stop the walk too, erring toward the smaller reach.
    const gitdir = text.match(/^gitdir:\s*(.+)$/m)?.[1];
    return !(gitdir && /\.git[\\/]modules[\\/]/.test(gitdir));
  }
  return (
    (await statOrNull(join(dir, ".hg"))) !== null ||
    (await statOrNull(join(dir, ".svn"))) !== null
  );
}

/**
 * Find the directory config governing `cwd`: walk upward, nearest file
 * wins, `.config/todou.toml` before `.todou.toml` within one directory.
 *
 * The walk never enters global-config territory — $HOME, its ancestors,
 * and $XDG_CONFIG_HOME are walls, so `~/.config/todou.toml` can never be
 * mistaken for a directory config. It also stops at filesystem boundaries
 * (the GIT_DISCOVERY_ACROSS_FILESYSTEM=false semantics) and at VCS roots,
 * except submodule roots which it walks through.
 *
 * A file that exists but cannot be used (bad TOML, no project, credential
 * keys) throws instead of being skipped: skipping would let the command
 * silently resolve to a different project further up.
 */
export async function discoverDirConfig(
  cwd: string,
  env: Env = process.env,
  seams?: {
    devOf?: (path: string) => number | undefined | Promise<number | undefined>;
  },
): Promise<DirConfig | null> {
  let dir: string;
  try {
    dir = await realpath(cwd);
  } catch {
    return null;
  }
  const home = await resolveHome(env);
  const xdgConfigHome = await resolveXdgConfigHome(env, home);
  const devOf = seams?.devOf ?? defaultDevOf;
  const startDev = await devOf(dir);
  if (startDev === undefined) return null;

  while (true) {
    if (home !== null && (dir === home || isAncestorOf(dir, home))) {
      return null;
    }
    if (dir === xdgConfigHome) return null;
    if ((await devOf(dir)) !== startDev) return null;
    for (const name of DIR_CONFIG_NAMES) {
      const candidate = join(dir, name);
      if ((await statOrNull(candidate))?.isFile()) {
        return { path: candidate, ...(await parseDirConfig(candidate)) };
      }
    }
    if (await vcsRootStopsWalk(dir)) return null;
    const parent = dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

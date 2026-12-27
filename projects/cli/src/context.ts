import { execFile } from "node:child_process";
import type {
  ActAsProfile,
  Binding,
  CliConfig,
  Env,
  ServerEntry,
} from "./config.ts";
import { normalizeServer } from "./config.ts";
import type { DirConfig } from "./dir-config.ts";
import { CliError } from "./errors.ts";
import { detectHarnessId } from "./harness/index.ts";
import { findProgram, type ProgramLookup, programLookup } from "./programs.ts";
import {
  buildAliasTable,
  buildNameTable,
  resolveServerInput,
} from "./server-alias.ts";
import { shellArg } from "./shell-arg.ts";

async function git(
  cwd: string,
  args: string[],
  lookup?: Partial<ProgramLookup>,
): Promise<string | null> {
  const program = await findProgram("git", programLookup(lookup));
  if (program === undefined) return null;
  return new Promise((resolve) => {
    execFile(
      program,
      ["-C", cwd, ...args],
      { encoding: "utf8" },
      (error, stdout) => {
        // Set for a spawn failure and for a non-zero exit alike.
        if (error) return resolve(null);
        const out = stdout.trim();
        resolve(out === "" ? null : out);
      },
    );
  });
}

/**
 * The binding key for the repository containing `cwd`: origin's URL, or the
 * sole remote's when there is no origin. Anything ambiguous (several remotes,
 * no remotes, not a repository, git missing) resolves to null so commands
 * fall back to explicit flags instead of guessing.
 */
export async function gitRemoteUrl(
  cwd: string,
  lookup?: Partial<ProgramLookup>,
): Promise<string | null> {
  const origin = await git(cwd, ["remote", "get-url", "origin"], lookup);
  if (origin) return origin;
  const names =
    (await git(cwd, ["remote"], lookup))?.split("\n").filter(Boolean) ?? [];
  if (names.length !== 1) return null;
  return git(cwd, ["remote", "get-url", names[0] as string], lookup);
}

/** Root of the working tree containing `cwd`; null outside any repository. */
export function gitToplevel(
  cwd: string,
  lookup?: Partial<ProgramLookup>,
): Promise<string | null> {
  return git(cwd, ["rev-parse", "--show-toplevel"], lookup);
}

export type TokenSource =
  | "flag-profile"
  | "env-token"
  /** TODOU_TOKEN is set, but not for this server (T-618); token stays unset. */
  | "env-token-withheld"
  | "env-profile"
  | "auto-harness"
  | "auto-harness-shared"
  | "default";

/**
 * One identity for every harness, so a fleet of agents needs a single
 * machine account rather than one per harness. A profile named after a
 * specific harness still wins, which is how one harness is given an
 * identity of its own without disturbing the rest.
 */
const SHARED_HARNESS_PROFILE = "harness";

export type ProjectSource = "flag" | "env" | "dir-config" | "binding";

export type ServerSource =
  | "flag"
  | "env"
  | "dir-config"
  | "binding"
  | "default_server";

export type ResolvedContext = {
  server?: string;
  /** Where `server` came from; null when it stayed unresolved. */
  serverSource: ServerSource | null;
  /** The alias `server` was rewritten from, for `config show`. */
  serverInsteadOf?: string;
  /** The name `server` was resolved from, when the winning input used one. */
  serverName?: string;
  /** The winning input was neither a URL nor a known name (T-366). */
  serverUnknownName: boolean;
  /**
   * A directory config chose `server`, and nothing of the user's own names
   * it. What the user gave without naming a server does not reach it.
   */
  serverOnlyInDirConfig: boolean;
  token?: string;
  tokenSource: TokenSource | null;
  /** Profile name when tokenSource is a profile (incl. both auto rules). */
  tokenProfile?: string;
  /** Agent login the chosen profile sends as x-todou-act-as (T-693). */
  actAs?: string;
  project?: string;
  /** Where `project` came from; null when it stayed unresolved. */
  projectSource: ProjectSource | null;
  binding: Binding | null;
  dirConfig: DirConfig | null;
  remoteUrl: string | null;
};

type PickedToken = Pick<
  ResolvedContext,
  "token" | "tokenSource" | "tokenProfile" | "actAs"
>;

/** Throws CliError for an explicitly requested profile that does not exist. */
async function pickToken(
  flagProfile: string | undefined,
  env: Env,
  server: string | undefined,
  entry: ServerEntry | undefined,
  envTokenFits: boolean,
): Promise<PickedToken> {
  // A profile lookup is meaningless without a server; let the missing-server
  // error surface first instead of a confusing profile complaint.
  if (server === undefined) return { token: undefined, tokenSource: null };

  /**
   * A stored profile as the token it sends. An act-as profile without a
   * token of its own borrows the default one, so the owner's single login
   * serves every agent profile on the machine.
   */
  const fromProfile = (
    name: string,
    value: string | ActAsProfile,
    tokenSource: TokenSource,
  ): PickedToken => {
    if (typeof value === "string") {
      return { token: value, tokenSource, tokenProfile: name };
    }
    const token = value.token ?? entry?.token;
    if (!token) {
      throw new CliError(
        `profile "${name}" acts as "${value.act_as}" with the default token, but none is stored`,
        `run \`todou login ${shellArg(server)}\``,
      );
    }
    return { token, tokenSource, tokenProfile: name, actAs: value.act_as };
  };

  const lookup = (
    name: string,
    tokenSource: "flag-profile" | "env-profile",
  ): PickedToken => {
    if (name === "default") {
      // Reserved name: bypasses the auto rule back to the default token.
      return { token: entry?.token, tokenSource: "default" };
    }
    const value = entry?.tokens[name];
    if (!value) {
      const available = Object.keys(entry?.tokens ?? {});
      throw new CliError(
        `unknown profile "${name}" for ${server}`,
        available.length > 0
          ? `available: ${available.join(", ")} (or "default")`
          : `no profiles stored; run \`todou login ${shellArg(server)} --profile ${shellArg(name)}\``,
      );
    }
    return fromProfile(name, value, tokenSource);
  };

  if (flagProfile) return lookup(flagProfile, "flag-profile");
  if (env.TODOU_TOKEN) {
    // Refused rather than skipped: falling through to a stored token would
    // quietly swap the identity the caller set TODOU_TOKEN to choose.
    if (!envTokenFits)
      return { token: undefined, tokenSource: "env-token-withheld" };
    return { token: env.TODOU_TOKEN, tokenSource: "env-token" };
  }
  if (env.TODOU_PROFILE) return lookup(env.TODOU_PROFILE, "env-profile");
  // A profile named after the detected harness opts that harness into its
  // own identity, and "harness" covers every harness that has none. Being
  // inside a harness is the entire trigger: outside one, neither applies
  // and the auto rule stays inert even when "harness" is stored.
  const harnessId = await detectHarnessId(env);
  if (harnessId) {
    const own = entry?.tokens[harnessId];
    if (own) return fromProfile(harnessId, own, "auto-harness");
    const shared = entry?.tokens[SHARED_HARNESS_PROFILE];
    if (shared) {
      return fromProfile(SHARED_HARNESS_PROFILE, shared, "auto-harness-shared");
    }
  }
  if (entry?.token) return { token: entry.token, tokenSource: "default" };
  return { token: undefined, tokenSource: null };
}

export async function resolveContext(input: {
  flags: { server?: string; project?: string; profile?: string };
  env: Env;
  config: CliConfig;
  remoteUrl: string | null;
  dirConfig: DirConfig | null;
}): Promise<ResolvedContext> {
  const { flags, env, config, remoteUrl, dirConfig } = input;
  // Last match wins, aligning the lookup with merge order ("later wins"):
  // config.toml sits after every fragment, so its binding outranks a
  // fragment's for the same remote.
  const binding = remoteUrl
    ? (config.bindings.filter((b) => b.remote === remoteUrl).at(-1) ?? null)
    : null;

  // A server input is a URL — which may be written at an alias, the public
  // address when the CLI reaches the deployment through a proxy (T-311) —
  // or a short name (T-366). Resolving here, before anything downstream
  // looks at it, is what makes the token lookup find the entry that holds
  // the token and the local-project comparisons below compare like with like.
  const table = buildAliasTable(config);
  const names = buildNameTable(config);

  /**
   * A server input as the base it names, alias or name resolved and
   * normalized. Only the input that wins is ever resolved through here,
   * so a contradiction between two names nobody reached cannot fail a
   * command that never used them — and the comparison calls below stay
   * non-throwing: an input resolving to nothing reads as "no match", the
   * same as a server URL that matches nothing today.
   */
  const asBase = (
    origin: string | undefined,
  ): { server: string; viaName?: string; from?: string } | undefined => {
    if (origin === undefined) return undefined;
    const resolved = resolveServerInput(origin, { names, aliases: table });
    return {
      server: normalizeServer(resolved.server),
      ...(resolved.viaName === undefined ? {} : { viaName: resolved.viaName }),
      ...(resolved.from === undefined ? {} : { from: resolved.from }),
    };
  };

  // A directory config replaces the binding as the local source outright:
  // one local source at a time, never a blend of file and binding fields —
  // so a file without a server key falls through to default_server, not to
  // the binding's server.
  const localServer = dirConfig ? dirConfig.server : binding?.server;
  const winning =
    flags.server || env.TODOU_SERVER || localServer || config.default_server;
  const chosen = asBase(winning);
  const server = chosen?.server;
  /** The alias or name `server` was resolved from; absent when neither. */
  const serverInsteadOf = chosen?.from;
  const serverName = chosen?.viaName;
  // A winning input that resolved to neither a URL nor a known name: the
  // error is raised by `ApiCommand.execute`, not here, so `config show`
  // can still print the whole report around it (T-366).
  const serverUnknownName =
    chosen !== undefined &&
    chosen.viaName === undefined &&
    chosen.from === undefined &&
    !/^https?:\/\//.test(chosen.server);
  // Mirrors the chain above, falsy-for-falsy, so `config show` reports the
  // step that actually won rather than a second opinion about it (T-185).
  // Judged on the raw values: a rewrite never empties an input, so which
  // step wins cannot turn on it.
  const serverSource: ServerSource | null = flags.server
    ? "flag"
    : env.TODOU_SERVER
      ? "env"
      : localServer
        ? dirConfig
          ? "dir-config"
          : "binding"
        : config.default_server
          ? "default_server"
          : null;
  // A directory config travels with a checkout, so whoever wrote it — the
  // author of a PR an agent is reviewing — can name any server. TODOU_TOKEN
  // (T-618) and `upgrade --yes` (T-1050) carry no server of their own, so
  // they only reach where the user's own word points: a flag, TODOU_SERVER,
  // their config's binding or default_server, or a server they have an entry
  // for in their config.
  const serverOnlyInDirConfig =
    serverSource === "dir-config" &&
    server !== asBase(config.default_server)?.server &&
    (server === undefined || config.servers[server] === undefined);
  const picked = await pickToken(
    flags.profile,
    env,
    server,
    server ? config.servers[server] : undefined,
    !serverOnlyInDirConfig,
  );
  // A local project pinned to a server belongs to that server; when
  // --server/TODOU_SERVER points elsewhere, silently reusing the slug
  // could hit an unrelated project that happens to share it. A file
  // without a server key floats onto whatever server is active. Both sides
  // are resolved: a `.todou.toml` naming the public address pins its
  // project to the deployment the CLI actually talks to, rather than
  // having it dropped on a machine that reaches the same server elsewhere.
  const localProject = dirConfig
    ? dirConfig.server === undefined ||
      asBase(dirConfig.server)?.server === server
      ? dirConfig.project
      : undefined
    : binding && asBase(binding.server)?.server === server
      ? binding.project
      : undefined;
  const project = flags.project || env.TODOU_PROJECT || localProject;
  const projectSource: ProjectSource | null = flags.project
    ? "flag"
    : env.TODOU_PROJECT
      ? "env"
      : localProject === undefined
        ? null
        : dirConfig
          ? "dir-config"
          : "binding";

  return {
    server,
    serverSource,
    // Absent rather than undefined-valued, so a whole-object comparison in
    // a test still means "no alias or name was involved".
    ...(serverInsteadOf === undefined ? {} : { serverInsteadOf }),
    ...(serverName === undefined ? {} : { serverName }),
    serverUnknownName,
    serverOnlyInDirConfig,
    ...picked,
    project,
    projectSource,
    binding,
    dirConfig,
    remoteUrl,
  };
}

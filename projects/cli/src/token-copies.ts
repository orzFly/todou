import type { TomlDoc } from "@todou/shared/config";
import { type CliConfig, type Env, tildePath } from "./config.ts";

/** A server's default token, or one of its profiles by name. */
export type TokenEntry = { server: string; entry: string };

/** Where one copy of a token string is written. */
export type TokenCopy = TokenEntry & { file: string };

const DEFAULT_ENTRY = "default";
const profileEntry = (name: string) => `profile:${name}`;

function isTable(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Every place in `files` that holds `token`, whichever server it is filed
 * under: a token copied to a second entry is still the same credential, and
 * rotating or revoking it changes them all. Read off the raw documents, since
 * the merged config cannot say which file a value came from.
 */
export function findTokenCopies(
  files: readonly TomlDoc[],
  token: string,
): TokenCopy[] {
  const found: TokenCopy[] = [];
  for (const { path, doc } of files) {
    if (!isTable(doc.servers)) continue;
    for (const [server, entry] of Object.entries(doc.servers)) {
      if (!isTable(entry)) continue;
      if (entry.token === token) {
        found.push({ file: path, server, entry: DEFAULT_ENTRY });
      }
      if (!isTable(entry.tokens)) continue;
      for (const [name, value] of Object.entries(entry.tokens)) {
        const held = isTable(value) ? value.token : value;
        if (held === token) {
          found.push({ file: path, server, entry: profileEntry(name) });
        }
      }
    }
  }
  return found;
}

/**
 * The copies todou cannot write, as a person reads them: each fragment once,
 * then `TODOU_TOKEN` when it holds the token. `config.toml` is never among
 * them.
 */
export function copiesOutside(
  copies: readonly TokenCopy[],
  ownPath: string,
  env: Env,
  token: string,
): { shown: string[]; paths: string[] } {
  const paths = [
    ...new Set(copies.map((c) => c.file).filter((file) => file !== ownPath)),
  ];
  if (env.TODOU_TOKEN === token) paths.push("TODOU_TOKEN");
  return {
    paths,
    shown: paths.map((p) => (p === "TODOU_TOKEN" ? p : tildePath(p, env))),
  };
}

/** Writes `next` over every copy of `token` in `config`, in place. */
export function replaceTokenCopies(
  config: CliConfig,
  token: string,
  next: string,
): TokenEntry[] {
  const updated: TokenEntry[] = [];
  for (const [server, entry] of Object.entries(config.servers)) {
    if (entry.token === token) {
      entry.token = next;
      updated.push({ server, entry: DEFAULT_ENTRY });
    }
    for (const [name, value] of Object.entries(entry.tokens)) {
      if (value === token) {
        entry.tokens[name] = next;
      } else if (typeof value === "object" && value.token === token) {
        value.token = next;
      } else {
        continue;
      }
      updated.push({ server, entry: profileEntry(name) });
    }
  }
  return updated;
}

/**
 * Deletes every copy of `token` from `config`, in place. A default token
 * loses only its key; a profile holding the token goes whole, act-as ones
 * included, because without the token there is nothing left of it to use.
 */
export function removeTokenCopies(
  config: CliConfig,
  token: string,
): TokenEntry[] {
  const removed: TokenEntry[] = [];
  for (const [server, entry] of Object.entries(config.servers)) {
    if (entry.token === token) {
      delete entry.token;
      removed.push({ server, entry: DEFAULT_ENTRY });
    }
    for (const [name, value] of Object.entries(entry.tokens)) {
      const held = typeof value === "object" ? value.token : value;
      if (held !== token) continue;
      delete entry.tokens[name];
      removed.push({ server, entry: profileEntry(name) });
    }
  }
  return removed;
}

/** `1 entry`, `2 entries`. */
export function entryCount(n: number): string {
  return `${n} ${n === 1 ? "entry" : "entries"}`;
}

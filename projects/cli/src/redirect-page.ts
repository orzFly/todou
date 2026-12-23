import { randomBytes } from "node:crypto";
import { mkdir, readdir, rm, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { configPath, type Env } from "./config.ts";

const PAGE_NAME = /^todou-login-[0-9a-f]{16}\.html$/;

/** Far past any login: what is left of one that was killed outright. */
const STALE_MS = 60 * 60 * 1000;

const CLEANUP_SIGNALS: NodeJS.Signals[] = ["SIGINT", "SIGTERM", "SIGHUP"];

export type RedirectPage = {
  /** The page's path once it is on disk; rejects where it cannot be written. */
  written: Promise<string>;
  /** Removes the page. Safe to call twice, and before it was written. */
  close(): Promise<void>;
};

/**
 * A page of the user's own that sends the browser on to `url`. Every account
 * on the machine can read a process's arguments, so the opener is given the
 * path of this file, which only its owner can read, and not the address.
 *
 * It exists until `close`, or until a signal ends the process. After SIGKILL
 * it stays behind for the next login to sweep; by then nothing listens for
 * the login it names.
 */
export function redirectPage(
  url: string,
  env: Env,
  { snapd = "/var/lib/snapd" }: { snapd?: string } = {},
): RedirectPage {
  const written = (async () => {
    const dir = await pageDirectory(env, snapd);
    await mkdir(dir, { recursive: true, mode: 0o700 });
    await sweepStale(dir);
    const path = join(
      dir,
      `todou-login-${randomBytes(8).toString("hex")}.html`,
    );
    try {
      await writeFile(path, pageFor(url), { flag: "wx", mode: 0o600 });
    } catch (error) {
      // A full disk fails after the file was created.
      await rm(path, { force: true }).catch(() => {});
      throw error;
    }
    return path;
  })();
  // The opener and `close` both look at the outcome; a rejection that arrives
  // before either does must not end the process.
  written.catch(() => {});

  let removed: Promise<void> | undefined;
  const close = () => {
    removed ??= (async () => {
      // First, so that a second Ctrl-C ends a removal that hangs.
      for (const signal of CLEANUP_SIGNALS) process.off(signal, onSignal);
      try {
        await rm(await written, { force: true });
      } catch {
        // Never written, or not removable: the next login's sweep has it.
      }
    })();
    return removed;
  };
  // Re-raised rather than turned into an exit code, so the parent still sees
  // a process that the signal ended.
  const onSignal = (signal: NodeJS.Signals) => {
    void close().then(() => process.kill(process.pid, signal));
  };
  for (const signal of CLEANUP_SIGNALS) process.on(signal, onSignal);
  return { written, close };
}

/**
 * The directory that already keeps the token from other users. Where snapd is
 * installed it is the home directory itself: Ubuntu's default browser is a
 * snap, and a snap can open nothing under a dot-directory, /tmp or /run/user.
 */
async function pageDirectory(env: Env, snapd: string): Promise<string> {
  const snaps = await stat(snapd).then(
    (found) => found.isDirectory(),
    () => false,
  );
  return snaps ? env.HOME || homedir() : dirname(configPath(env));
}

async function sweepStale(dir: string): Promise<void> {
  for (const name of await readdir(dir).catch(() => [])) {
    if (!PAGE_NAME.test(name)) continue;
    const path = join(dir, name);
    try {
      if (Date.now() - (await stat(path)).mtimeMs < STALE_MS) continue;
      await rm(path, { force: true });
    } catch {
      // Housekeeping: a leftover that will not go is not this login's problem.
    }
  }
}

export function escapeHtml(text: string): string {
  return text.replace(
    /[&<>"']/g,
    (character) => `&#${character.charCodeAt(0)};`,
  );
}

/** The server has a say in `url`, and this page runs as a local file. */
function pageFor(url: string): string {
  const href = escapeHtml(url);
  return (
    '<!doctype html><meta charset="utf-8"><title>todou</title>' +
    '<meta name="referrer" content="no-referrer">' +
    `<meta http-equiv="refresh" content="0;url=${href}">` +
    `<a href="${href}">Authorize todou CLI</a>\n`
  );
}

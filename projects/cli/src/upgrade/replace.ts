import { execFile } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import * as fsp from "node:fs/promises";
import { basename, dirname, extname, join } from "node:path";
import { CliError } from "../errors.ts";
import { alive } from "../pid.ts";
import type { Step } from "./plan.ts";

/** The filesystem calls the swap makes, replaceable so the Windows order is testable off Windows. */
export type SwapIo = Pick<typeof fsp, "rename" | "unlink" | "chmod" | "stat">;

export class UnreplaceableError extends CliError {}

/** The bytes were not the ones the plan named: nothing was installed. */
export class VerificationError extends CliError {}

/** The source failed before any bytes could be judged. */
export class DownloadError extends CliError {}

const UNWRITABLE = new Set(["EACCES", "EPERM", "EROFS", "ENOENT", "ENOTDIR"]);

function unreplaceable(target: string, error: unknown): UnreplaceableError {
  const code = (error as { code?: string }).code ?? String(error);
  return new UnreplaceableError(
    `replacing ${target} is not supported: ${dirname(target)} is not writable (${code})`,
    "reinstall it by the means it was installed with, or rerun as a user who can write there",
  );
}

/**
 * The terminations a process can still tidy up after. SIGQUIT is not among
 * them: it asks for things to be left as they are, to be looked at.
 */
const CLEANUP_SIGNALS: NodeJS.Signals[] = ["SIGINT", "SIGTERM", "SIGHUP"];
/** Theirs in the masks of /proc: bit n - 1 for signal n. */
const MASK: Partial<Record<NodeJS.Signals, bigint>> = {
  SIGHUP: 1n << 0n,
  SIGINT: 1n << 1n,
  SIGTERM: 1n << 14n,
};

/**
 * Those of them that would end this process. Listening for one that `nohup`
 * has set to be ignored would undo that. Only Linux tells: Node itself starts
 * with none ignored, but the single-file build keeps what it was started with.
 */
async function endingSignals(): Promise<NodeJS.Signals[]> {
  const status = await fsp
    .readFile("/proc/self/status", "utf8")
    .catch(() => "");
  const ignored = BigInt(
    `0x${/^SigIgn:\s*([0-9a-f]+)$/m.exec(status)?.[1] ?? 0}`,
  );
  return CLEANUP_SIGNALS.filter(
    (signal) => (ignored & (MASK[signal] ?? 0n)) === 0n,
  );
}

export type Reserved = {
  path: string;
  handle: fsp.FileHandle;
  /** Puts the file in the target's place. A signal waits for the end of it. */
  install(platform: NodeJS.Platform, io?: SwapIo): Promise<void>;
  /** Removes the file, unless it was installed. Safe to call twice. */
  release(): Promise<void>;
};

/**
 * The new file lives beside the old one, never in a temp directory: rename(2)
 * is only atomic within one filesystem. Creating it is also the writability
 * check — `access(W_OK)` on the target says nothing about the directory,
 * which is what a rename actually needs.
 *
 * It exists until `release`, or until a signal ends the process. After SIGKILL
 * or a power cut it stays for a later upgrade to sweep, which is what the pid
 * in its name is for.
 */
export async function reserve(target: string): Promise<Reserved> {
  const path = join(
    dirname(target),
    `.${basename(target)}.upgrade-${process.pid}-${randomBytes(6).toString("hex")}${extname(target)}`,
  );
  const signals = await endingSignals();
  let swapping: Promise<void> | undefined;
  let removed: Promise<void> | undefined;
  const release = () => {
    removed ??= (async () => {
      const handle = await opened.catch(() => null);
      if (handle !== null) {
        await swapping?.catch(() => {});
        await handle.close().catch(() => {});
        await fsp.unlink(path).catch(() => {});
      }
      // Last: a closing terminal can send SIGHUP twice, and the second one
      // must not end the process before the file is gone.
      for (const signal of signals) process.off(signal, onSignal);
    })();
    return removed;
  };
  // Re-raised rather than turned into an exit code, so the parent still sees
  // a process that the signal ended.
  const onSignal = (signal: NodeJS.Signals) => {
    void release().then(() => process.kill(process.pid, signal));
  };
  for (const signal of signals) process.on(signal, onSignal);
  const opened = fsp.open(path, "wx", 0o600);
  try {
    return {
      path,
      handle: await opened,
      install: (platform, io) => {
        // The file is on its way out, and the process with it.
        if (removed !== undefined) return new Promise(() => {});
        swapping = swap(path, target, platform, io);
        return swapping;
      },
      release,
    };
  } catch (error) {
    await release();
    const code = (error as { code?: string }).code;
    if (code !== undefined && UNWRITABLE.has(code)) {
      throw unreplaceable(target, error);
    }
    throw error;
  }
}

/**
 * Streams into the reserved file, hashing as it goes. Throws without leaving
 * anything behind but the reserved file, which the caller removes.
 */
export async function download(
  fetchImpl: typeof fetch,
  step: Step,
  handle: fsp.FileHandle,
): Promise<void> {
  let res: Response;
  try {
    res = await fetchImpl(step.url);
  } catch (error) {
    throw new DownloadError(`cannot download ${step.url}: ${String(error)}`);
  }
  if (!res.ok || res.body === null) {
    await res.body?.cancel();
    throw new DownloadError(`cannot download ${step.url}: HTTP ${res.status}`);
  }
  const hash = createHash("sha256");
  let size = 0;
  try {
    for await (const chunk of res.body as AsyncIterable<Uint8Array>) {
      size += chunk.byteLength;
      if (step.size !== undefined && size > step.size) {
        throw new VerificationError(
          `${step.url} sent more than the ${step.size} bytes its manifest declares`,
        );
      }
      hash.update(chunk);
      await handle.write(chunk);
    }
  } catch (error) {
    if (error instanceof VerificationError) throw error;
    throw new DownloadError(
      `download of ${step.url} broke off: ${String(error)}`,
    );
  }
  const got = hash.digest("hex");
  if (got !== step.sha256) {
    throw new VerificationError(
      `${step.url} has sha256 ${got}, expected ${step.sha256} — not installed`,
    );
  }
  // A rename can reach the disk before the bytes it names, and a power cut in
  // between would leave an empty file where the program was.
  await handle.sync();
}

/**
 * Runs the new file once before it replaces anything: a sha256 proves the
 * bytes, not that they start on this machine (T-204 shipped executables that
 * died on every invocation). The same check build-cli.sh makes.
 */
export function smokeVersion(argv: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(
      argv[0] as string,
      argv.slice(1),
      { timeout: 60_000, encoding: "utf8" },
      (error, stdout, stderr) => {
        if (error) reject(new Error(`${error.message}${stderr}`.trim()));
        else resolve(stdout.trim());
      },
    );
  });
}

/**
 * The target's permission bits onto the new file, before the smoke run has
 * to execute it: it was opened 0o600, which nothing can exec.
 */
export async function adoptMode(
  tmp: string,
  target: string,
  platform: NodeJS.Platform,
  io: SwapIo = fsp,
): Promise<void> {
  if (platform === "win32") return;
  let mode = 0o755;
  try {
    mode = (await io.stat(target)).mode & 0o7777;
  } catch {
    // The target vanished mid-run; the usual executable bits will do.
  }
  await io.chmod(tmp, mode);
}

/**
 * Atomic on POSIX: one rename, and a process still running the old file keeps
 * its inode. Windows refuses to overwrite or delete an executable that is
 * running — this one — but lets it be renamed, so the old file steps aside
 * under a unique name first and is swept by a later upgrade.
 */
export async function swap(
  tmp: string,
  target: string,
  platform: NodeJS.Platform,
  io: SwapIo = fsp,
): Promise<void> {
  if (platform !== "win32") {
    try {
      await io.rename(tmp, target);
    } catch (error) {
      throw unreplaceable(target, error);
    }
    return;
  }

  const aside = join(
    dirname(target),
    `.${basename(target)}.old-${randomBytes(6).toString("hex")}`,
  );
  try {
    await io.rename(target, aside);
  } catch (error) {
    throw unreplaceable(target, error);
  }
  try {
    await io.rename(tmp, target);
  } catch (error) {
    await io.rename(aside, target);
    throw unreplaceable(target, error);
  }
  await io.unlink(aside).catch(() => {});
}

/** A download goes on writing, so this is far past any that is still going. */
const IDLE_MS = 24 * 60 * 60 * 1000;

const ASIDE = /^\.old-[0-9a-f]{12}$/;
/** The pid was not in the name before T-1133. */
const NEW = /^\.upgrade-(?:(\d+)-)?[0-9a-f]{12}(\.[^.]*)?$/;

/**
 * Removes what earlier upgrades of `target` left beside it: an old executable
 * that stepped aside while it was running, and the new file of an upgrade that
 * was killed outright. Best effort, and only what is not in use: Windows keeps
 * an executable that is running, and a new file goes once its process is gone.
 * A day after it was last written it goes in any case, for the names without a
 * pid and for a pid that is another program's by now.
 */
export async function sweep(target: string): Promise<void> {
  const stem = `.${basename(target)}`;
  for (const name of await fsp.readdir(dirname(target)).catch(() => [])) {
    if (!name.startsWith(stem)) continue;
    const path = join(dirname(target), name);
    const rest = name.slice(stem.length);
    try {
      const file = await fsp.lstat(path);
      if (!file.isFile()) continue;
      if (!ASIDE.test(rest)) {
        const [match, pid, ext = ""] = NEW.exec(rest) ?? [];
        if (match === undefined || ext !== extname(target)) continue;
        const running = pid === undefined || alive(Number(pid));
        if (running && Date.now() - file.mtimeMs < IDLE_MS) continue;
      }
      await fsp.unlink(path);
    } catch {
      // Housekeeping: a leftover that will not go is not this upgrade's problem.
    }
  }
}

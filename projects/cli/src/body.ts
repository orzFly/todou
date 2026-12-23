import { type SpawnOptions, spawn } from "node:child_process";
import { constants } from "node:fs";
import {
  access,
  mkdtemp,
  readFile,
  rm,
  stat,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { Readable } from "node:stream";
import { CliError } from "./errors.ts";
import {
  findProgram,
  type ProgramLookup,
  programLookup,
  windowsShell,
} from "./programs.ts";

export async function drain(stream: Readable): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) {
    chunks.push(Buffer.from(chunk));
  }
  return Buffer.concat(chunks).toString("utf8");
}

/**
 * A `--body` that is really a `--body-file` argument. `stream` cannot be
 * anything else; `file` might be, so the two are answered differently.
 */
export type BodyPathVerdict =
  | { level: "stream"; why: string }
  | { level: "file" }
  | null;

/**
 * The paths that carry a stream rather than text: `-` is `--body-file`'s own
 * spelling for stdin, and the rest are what a shell hands over for `<(…)`.
 * Matched literally and never stat'd, so the verdict cannot depend on which
 * of them a given kernel exposes — `/dev/fd/63` is the same slip whether or
 * not this process has that descriptor open.
 */
const STREAM_PATHS = [
  /^\/dev\/std(in|out|err)$/,
  /^\/dev\/fd\/\d+$/,
  /^\/proc\/(self|\d+)\/fd\/\d+$/,
];

/**
 * Whether a `--body` value is a path someone meant to pass to `--body-file`.
 *
 * The `file` level is deliberately narrower than "looks like a path": it
 * fires only where `--body-file` would have *succeeded*, so a directory or
 * an unreadable path stays silent — there `--body-file` fails loudly on its
 * own and the slip cannot go unnoticed. A body that is genuinely one
 * existing filename is rare, and it is the reason that level only warns.
 */
export async function classifyBodyValue(
  value: string,
  cwd: string,
): Promise<BodyPathVerdict> {
  if (value === "-") {
    return { level: "stream", why: "which is how --body-file spells stdin" };
  }
  if (STREAM_PATHS.some((pattern) => pattern.test(value))) {
    return { level: "stream", why: "which is a stream path, not body text" };
  }
  if (value.includes("\n")) return null;
  try {
    const path = resolve(cwd, value);
    if (!(await stat(path)).isFile()) return null;
    await access(path, constants.R_OK);
  } catch {
    return null;
  }
  return { level: "file" };
}

/**
 * Both messages lead with whether anything was written, because that is what
 * the reader has to decide first: resend, or go and delete what just landed.
 *
 * The warning can only promise that the write is not blocked, never that it
 * happened — nothing has been sent yet at this point, and for the same
 * reason it cannot name the comment id to delete. What actually landed is
 * the summary line the command prints afterwards.
 */
async function guardBodyPath(
  body: string,
  cwd: string,
  note?: (line: string) => void,
): Promise<void> {
  const verdict = await classifyBodyValue(body, cwd);
  if (verdict === null) return;
  if (verdict.level === "stream") {
    throw new CliError(
      `--body was given ${body}, ${verdict.why}`,
      "nothing was written — use --body-file for the contents, or --allow-body-path to keep the path as the body",
    );
  }
  note?.(
    `warning: --body was given ${body}, an existing file — the body is that path, not the file's contents`,
  );
  note?.(
    "not refused, the write goes ahead — use --body-file for the contents, or --allow-body-path to silence this",
  );
}

/**
 * The file a body was read from, where the user can edit it and send it
 * again; null when it came from anywhere else — `--body`, stdin, `<(…)`,
 * the editor's scratch file — and has to be written out to be fixed. The
 * path is returned as typed, relative paths included, because it is printed
 * back to the person who typed it.
 */
export async function bodyLocation(options: {
  body?: string;
  bodyFile?: string;
  cwd: string;
}): Promise<{ kind: "file"; path: string } | null> {
  const path = options.bodyFile;
  if (options.body !== undefined || path === undefined || path === "-") {
    return null;
  }
  if (STREAM_PATHS.some((pattern) => pattern.test(path))) return null;
  try {
    // A named pipe outside STREAM_PATHS reads once, like stdin.
    if (!(await stat(resolve(options.cwd, path))).isFile()) return null;
  } catch {
    return null;
  }
  return { kind: "file", path };
}

/**
 * Issue/comment body from, in order: --body, --body-file (- = stdin), or —
 * only on a TTY — $EDITOR on a scratch file. Agents never reach the editor:
 * without a TTY the command fails fast instead of hanging on user input.
 *
 * A --body that is itself a path is guarded (T-198): the whole point of the
 * flag mixup it catches is that nothing downstream can tell the two apart,
 * so it has to be caught here, before any request goes out.
 */
export async function readBody(options: {
  body?: string;
  bodyFile?: string;
  stdin: Readable;
  isTTY: boolean;
  env: Record<string, string | undefined>;
  cwd: string;
  allowBodyPath?: boolean;
  note?: (line: string) => void;
  /** Test seam for how the editor is found. */
  lookup?: Partial<Omit<ProgramLookup, "env">>;
}): Promise<string> {
  if (options.body !== undefined) {
    if (!options.allowBodyPath) {
      await guardBodyPath(options.body, options.cwd, options.note);
    }
    return options.body;
  }
  if (options.bodyFile === "-") return drain(options.stdin);
  if (options.bodyFile !== undefined) {
    try {
      return await readFile(options.bodyFile, "utf8");
    } catch (cause) {
      throw new CliError(`cannot read ${options.bodyFile}: ${String(cause)}`);
    }
  }
  if (!options.isTTY) {
    throw new CliError(
      "no body given",
      "pass --body <text> or --body-file <path|->",
    );
  }
  return editBody(programLookup({ ...options.lookup, env: options.env }));
}

async function editBody(lookup: ProgramLookup): Promise<string> {
  const { editor, options } = await editorLaunch(lookup);
  const dir = await mkdtemp(join(tmpdir(), "todou-body-"));
  const file = join(dir, "BODY.md");
  try {
    await writeFile(file, "");
    const throughCmd = lookup.platform === "win32" && options.shell;
    const argument = throughCmd ? quoteForCmd(file) : file;
    if ((await runEditor(editor, argument, options)) !== 0) {
      throw new CliError(`editor ${editor} failed`);
    }
    const body = await readFile(file, "utf8");
    if (body.trim() === "") {
      throw new CliError("aborted: empty body");
    }
    return body;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

/**
 * Through a shell, so an `$EDITOR` carrying its own arguments (`code --wait`)
 * runs the way the user wrote it.
 *
 * `cmd.exe` looks for a bare name in the current directory before PATH, unless
 * the variable set here exists. Without an `$EDITOR`, `vi` skips the shell and
 * is found the way `git` is: few Windows machines have one, and where it is
 * missing the user gets to read which variable to set.
 */
async function editorLaunch(
  lookup: ProgramLookup,
): Promise<{ editor: string; options: SpawnOptions }> {
  const { platform, env } = lookup;
  const chosen = env.EDITOR || env.VISUAL;
  if (platform !== "win32") {
    return { editor: chosen || "vi", options: { shell: true } };
  }
  if (!chosen) {
    const vi = await findProgram("vi", lookup);
    if (vi !== undefined) return { editor: vi, options: {} };
    throw new CliError(
      "no editor is set",
      "set EDITOR, or pass --body <text> or --body-file <path|->",
    );
  }
  const shell = windowsShell(env);
  if (shell === undefined) {
    throw new CliError(
      `cannot run editor ${chosen}: cmd.exe was not found`,
      "set ComSpec to its full path, or pass --body <text> or --body-file <path|->",
    );
  }
  return {
    editor: chosen,
    options: {
      shell,
      env: { ...env, NoDefaultCurrentDirectoryInExePath: "1" },
    },
  };
}

/**
 * A temporary directory lies under the user's name, which may have a space in
 * it. Only a path that needs the quotes gets them, because some commands read
 * a quoted word differently: `start` takes its first one for a window title.
 */
function quoteForCmd(path: string): string {
  return /[\s&()^,;=]/.test(path) ? `"${path}"` : path;
}

/**
 * Runs the editor on one file on the terminal this process holds, and resolves
 * with its exit code — null when it could not be started or was killed by a
 * signal, which a caller reads the same as any other failure.
 */
function runEditor(
  editor: string,
  argument: string,
  options: SpawnOptions,
): Promise<number | null> {
  return new Promise((resolve) => {
    const child = spawn(editor, [argument], { ...options, stdio: "inherit" });
    child.on("error", () => resolve(null));
    child.on("exit", (code) => resolve(code));
  });
}

import { lstat } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { SpecFilePath } from "@todou/shared";
import { CliError } from "./errors.ts";
import { inline } from "./format.ts";

const WINDOWS_DEVICE =
  /^(?:con|prn|aux|nul|conin\$|conout\$|(?:com|lpt)[1-9¹²³]) *(?:\.|$)/i;

/**
 * Why Windows would not keep a file under exactly this name, or null.
 * `NUL.md` opens a device, `a.md:b` is a hidden stream of `a.md`, and a
 * trailing dot or space is dropped, which makes it another file's name.
 */
export function windowsNameProblem(name: string): string | null {
  // biome-ignore lint/suspicious/noControlCharactersInRegex: Windows refuses control characters in names
  if (/[<>:"|?*\\/\u0000-\u001f]/.test(name)) {
    return "Windows allows no such character in a name";
  }
  if (WINDOWS_DEVICE.test(name)) return "Windows reserves that name";
  if (/[. ]$/.test(name)) return "Windows drops the dot or space at the end";
  return null;
}

/**
 * The absolute path of every file a server wants written under `dir`, or an
 * error naming the first one that may not be. The client does not parse
 * responses, so the paths are whatever was sent. All of them are judged
 * before the caller writes any, and they are judged against the disk too: a
 * link inside `dir` leads elsewhere without a `..` in sight. `dir` itself is
 * the user's choice and may be a link.
 */
export async function targetsUnder(
  dir: string,
  files: ReadonlyArray<{ path: string; body: string }>,
): Promise<Array<{ target: string; body: string }>> {
  const root = resolve(dir);
  const all = new Set(files.map((file) => file.path));
  const targets: Array<{ target: string; body: string }> = [];
  for (const { path, body } of files) {
    refuseUnlessPlain(root, dir, path);
    if (typeof body !== "string") {
      throw refusal(path, "the server sent no text for it", NOTHING_WRITTEN);
    }
    const segments = path.split("/");
    for (let depth = 1; depth < segments.length; depth++) {
      const parent = segments.slice(0, depth).join("/");
      if (all.has(parent)) {
        throw refusal(
          path,
          `the server also sent ${inline(parent)} as a file`,
          NOTHING_WRITTEN,
        );
      }
    }
    await refuseIfBlocked(root, path, segments);
    targets.push({ target: resolve(root, path), body });
  }
  return targets;
}

const NOTHING_WRITTEN = "nothing was written";
const FROM_SERVER = `${NOTHING_WRITTEN}; the server sent that path, and \`spec push\` accepts none like it`;
const IN_THE_WAY = `${NOTHING_WRITTEN}; move it aside, or pull into another directory`;
const ON_WINDOWS = `${NOTHING_WRITTEN}; rename the file in the spec, or pull it on another system`;

function refusal(path: unknown, why: string, hint: string): CliError {
  const shown =
    typeof path === "string" && path !== ""
      ? inline(path)
      : JSON.stringify(path);
  return new CliError(`refusing to write ${shown}: ${why}`, hint);
}

function refuseUnlessPlain(root: string, dir: string, path: string): void {
  if (typeof path !== "string") {
    throw refusal(path, "it is not a path", FROM_SERVER);
  }
  const inside = relative(root, resolve(root, path));
  if (inside === ".." || inside.startsWith(`..${sep}`) || isAbsolute(inside)) {
    throw refusal(path, `it leads outside ${dir}`, FROM_SERVER);
  }
  const parsed = SpecFilePath.safeParse(path);
  if (!parsed.success) {
    const why = parsed.error.issues[0]?.message ?? "it is not a spec path";
    throw refusal(path, why, FROM_SERVER);
  }
  if (process.platform !== "win32") return;
  for (const segment of path.split("/")) {
    const why = windowsNameProblem(segment);
    if (why !== null) throw refusal(path, why, ON_WINDOWS);
  }
}

/** Whatever is on disk along the way has to be a plain directory or file. */
async function refuseIfBlocked(
  root: string,
  path: string,
  segments: string[],
): Promise<void> {
  for (let depth = 1; depth <= segments.length; depth++) {
    const part = segments.slice(0, depth).join("/");
    let found: Awaited<ReturnType<typeof lstat>>;
    try {
      found = await lstat(resolve(root, part));
    } catch (error) {
      const { code } = error as { code?: string };
      if (code === "ENOENT") return;
      throw refusal(path, `cannot look at ${part} (${code})`, IN_THE_WAY);
    }
    if (found.isSymbolicLink()) {
      throw refusal(path, `${part} is a symbolic link`, IN_THE_WAY);
    }
    if (depth < segments.length ? !found.isDirectory() : !found.isFile()) {
      const wanted = depth < segments.length ? "directory" : "regular file";
      throw refusal(path, `${part} exists and is not a ${wanted}`, IN_THE_WAY);
    }
  }
}

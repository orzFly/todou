// The line `cmd.exe` gets from the neko build's `spawn` with a shell (T-1059).
// What arrives is worked out here from libuv's rules and cmd's: libuv quotes
// each argument unless it is told to pass them as they are, as Node tells it
// for a shell. The same line runs for real in the conformance cases, on
// Windows.
import { afterEach, describe, expect, it, vi } from "vitest";

type Env = Record<string, string | undefined>;
type Spawned = { argv: string[]; env: Env | undefined; verbatim?: boolean };

// Not a literal: this project's tsconfig does not have the neko types.
const SHIM = "../neko/node/child-process.ts";
const CMD = "C:\\Windows\\System32\\cmd.exe";

async function shellSpawn(
  host: "Windows" | "Linux" | "macOS",
  file: string,
  args: string[],
  options: { shell: boolean | string; env?: Env },
): Promise<Spawned> {
  const spawned: Spawned[] = [];
  vi.resetModules();
  vi.stubGlobal("navigator", { userAgentData: { platform: host } });
  vi.stubGlobal("neko", {
    spawn(
      argv: string[],
      options: { env?: Env; windowsVerbatimArguments?: boolean },
    ) {
      const verbatim = options.windowsVerbatimArguments;
      spawned.push({ argv, env: options.env, verbatim });
      const never = new Promise(() => {});
      return { stdin: null, stdout: null, stderr: null, wait: () => never };
    },
  });
  const shim = await import(SHIM);
  shim.spawn(file, args, { ...options, stdio: "inherit" });
  expect(spawned).toHaveLength(1);
  return spawned[0] as Spawned;
}

afterEach(() => vi.unstubAllGlobals());

/** libuv's `quote_cmd_arg` (src/win/process.c). */
function libuvQuotes(arg: string): string {
  if (arg !== "" && !/[ \t"]/.test(arg)) return arg;
  return `"${arg.replace(/(\\*)("|$)/g, (_all, slashes, quote) => slashes + slashes + (quote && '\\"'))}"`;
}

/**
 * What `cmd /s /c` goes on to parse: it takes one pair of quotes off the ends
 * first, and replaces the variables before it looks at any other quote. A `%`
 * that starts no variable is kept, and the next one may still start one.
 */
function cmdReads({ argv, env = {}, verbatim }: Spawned): string {
  const [, ...switches] = argv.slice(0, 4);
  expect(switches).toEqual(["/d", "/s", "/c"]);
  const rest = argv
    .slice(4)
    .map((arg) => (verbatim ? arg : libuvQuotes(arg)))
    .join(" ");
  const line = rest.startsWith('"')
    ? rest.slice(1).replace(/"([^"]*)$/, "$1")
    : rest;
  const names = Object.keys(env).join("|");
  return line.replace(
    new RegExp(`%(${names})%`, "g"),
    (_all, name) => env[name] ?? "",
  );
}

describe("a shell line on Windows", () => {
  const FILE = "C:\\Temp\\BODY.md";
  const env = { ProgramFiles: "C:\\Program Files" };
  const lines: [what: string, editor: string, args: string[]][] = [
    ["a plain path", "C:\\bin\\ed.exe", [FILE]],
    ["arguments", "code --wait -n", [FILE]],
    ["a quoted path", '"C:\\my tools\\ed.exe"', [FILE]],
    ["a quoted path and arguments", '"C:\\my tools\\ed.exe" --wait', [FILE]],
    ["a quoted path without a space", '"C:\\R&D\\ed.exe" --wait', [FILE]],
    ["quoted arguments", 'ed --title "a  b" -n', [FILE]],
    ["a quoted file", '"C:\\my tools\\ed.exe"', ['"C:\\my temp\\BODY.md"']],
    ["a lone percent sign", '"C:\\100% ours\\ed.exe" --wait', [FILE]],
    ["a percent sign before a quote", 'ed --title "100%" -n', [FILE]],
    ["a backslash before a quote", 'ed "C:\\my notes\\"', [FILE]],
    ["nothing but a quoted path", '"C:\\bin\\ed.exe"', []],
  ];

  it.each(lines)("arrives as written: %s", async (_what, editor, args) => {
    const launch = await shellSpawn("Windows", editor, args, {
      shell: CMD,
      env,
    });
    expect(launch.argv[0]).toBe(CMD);
    expect(launch.env).toEqual(env);
    expect(cmdReads(launch)).toBe([editor, ...args].join(" "));
  });

  it("still has its own variables replaced", async () => {
    const editor = '"%ProgramFiles%\\ed.exe" --wait';
    const options = { shell: CMD, env };
    expect(cmdReads(await shellSpawn("Windows", editor, [FILE], options))).toBe(
      `"C:\\Program Files\\ed.exe" --wait ${FILE}`,
    );
  });

  it("keeps the caller's environment where none is given", async () => {
    vi.stubEnv("TODOU_PROBE", "inherited");
    const launch = await shellSpawn("Windows", '"C:\\my tools\\ed.exe"', [], {
      shell: true,
    });
    expect(launch.env ?? process.env).toMatchObject({
      TODOU_PROBE: "inherited",
    });
    expect(launch.env ?? process.env).not.toHaveProperty("TODOU_CMD_QUOTE");
    vi.unstubAllEnvs();
  });

  it("goes to sh untouched everywhere else", async () => {
    const line = '"/opt/my tools/ed" --title "a  b"';
    for (const host of ["Linux", "macOS"] as const) {
      expect(
        await shellSpawn(host, line, ["/tmp/BODY.md"], { shell: true, env }),
      ).toMatchObject({ argv: ["/bin/sh", "-c", `${line} /tmp/BODY.md`], env });
    }
  });
});

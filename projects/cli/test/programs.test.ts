import { EventEmitter } from "node:events";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";
import { Readable } from "node:stream";
import { fileURLToPath } from "node:url";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";
import { readBody } from "../src/body.ts";
import { gitRemoteUrl, gitToplevel } from "../src/context.ts";
import todou, { windowsProgram } from "../src/integrations/omp/extension.ts";
import { openBrowser } from "../src/login-flow.ts";
import { findProgram } from "../src/programs.ts";

type Launch = {
  file: string;
  args: string[];
  options: { shell?: boolean | string; env?: Record<string, string> };
};

const { launches, files } = vi.hoisted(() => ({
  launches: [] as Launch[],
  /** What exists on the pretended Windows machine. */
  files: new Set<string>(),
}));

vi.mock("node:child_process", async (original) => ({
  ...(await original<typeof import("node:child_process")>()),
  execFile(
    file: string,
    args: string[],
    options: Launch["options"],
    done: (error: null, stdout: string, stderr: string) => void,
  ) {
    launches.push({ file, args, options });
    done(null, "https://git.example/repo.git\n", "");
  },
  spawn(file: string, args: string[], options: Launch["options"]) {
    launches.push({ file, args, options });
    const written = args.at(-1)?.replaceAll('"', "");
    if (written?.endsWith("BODY.md")) writeFileSync(written, "edited");
    const child = Object.assign(new EventEmitter(), { unref() {} });
    queueMicrotask(() => child.emit("exit", 0));
    return child;
  },
}));

vi.mock("node:fs", async (original) => {
  const fs = await original<typeof import("node:fs")>();
  return {
    ...fs,
    statSync: (path: string) =>
      /^[A-Z]:\\/.test(path)
        ? { isFile: () => files.has(path) }
        : fs.statSync(path),
  };
});

beforeEach(() => {
  launches.length = 0;
  files.clear();
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

const isFile = (path: string) => files.has(path);
const win32 = (PATH?: string) => ({
  platform: "win32" as const,
  env: { PATH },
  isFile: async (path: string) => isFile(path),
});

describe("finding a program on Windows", () => {
  const cases: [
    what: string,
    path: string | undefined,
    present: string[],
    found: string | undefined,
  ][] = [
    [
      "takes the first directory on PATH that has it",
      "C:\\Windows;C:\\Git\\cmd;D:\\Git",
      ["C:\\Git\\cmd\\git.exe", "D:\\Git\\git.exe"],
      "C:\\Git\\cmd\\git.exe",
    ],
    [
      "takes .com before .exe, as Windows does",
      "C:\\Git",
      ["C:\\Git\\git.exe", "C:\\Git\\git.com"],
      "C:\\Git\\git.com",
    ],
    [
      "passes over a batch file and a script without an extension",
      "C:\\Shims;C:\\Git",
      ["C:\\Shims\\git", "C:\\Shims\\git.cmd", "C:\\Git\\git.exe"],
      "C:\\Git\\git.exe",
    ],
    [
      "passes over entries that depend on the current directory",
      ".;;tools;\\tools;C:;C:tools;C:\\Git",
      [
        ".\\git.exe",
        "\\git.exe",
        "tools\\git.exe",
        "\\tools\\git.exe",
        "C:\\git.exe",
        "C:tools\\git.exe",
        "C:\\Git\\git.exe",
      ],
      "C:\\Git\\git.exe",
    ],
    [
      "reads a quoted entry, separator and all",
      '"C:\\a;b";"C:\\Program Files\\Git"',
      ["b\\git.exe", "C:\\Program Files\\Git\\git.exe"],
      "C:\\Program Files\\Git\\git.exe",
    ],
    [
      "takes a network share",
      "\\\\server\\tools",
      ["\\\\server\\tools\\git.exe"],
      "\\\\server\\tools\\git.exe",
    ],
    [
      "finds nothing where PATH has none",
      "C:\\Windows",
      ["git.exe"],
      undefined,
    ],
    ["finds nothing without a PATH", undefined, ["git.exe"], undefined],
  ];

  it.each(cases)("%s", async (_what, path, present, found) => {
    for (const file of present) files.add(file);
    expect(await findProgram("git", win32(path))).toBe(found);
    expect(windowsProgram("git", path, isFile)).toBe(found);
  });

  it("takes the batch files Bun can start, for an omp running on it", () => {
    files.add("C:\\Shims\\todou.cmd").add("C:\\Later\\todou.exe");
    const bun = [".exe", ".cmd", ".bat"];
    expect(windowsProgram("todou", "C:\\Shims;C:\\Later", isFile, bun)).toBe(
      "C:\\Shims\\todou.cmd",
    );
  });

  it("takes a name with an extension as it is written", () => {
    files.add("C:\\Tools\\todou.exe");
    expect(windowsProgram("todou.exe", "C:\\Tools", isFile)).toBe(
      "C:\\Tools\\todou.exe",
    );
  });

  it("leaves the name to the system everywhere else", async () => {
    for (const platform of ["linux", "darwin"] as const) {
      expect(await findProgram("git", { ...win32(), platform })).toBe("git");
    }
  });
});

describe("what the CLI starts on Windows", () => {
  const URL = "https://todou.example/cli-auth?port=1&state=abc";

  it("runs the git on PATH", async () => {
    files.add("C:\\Git\\cmd\\git.exe");
    const lookup = win32("C:\\Git\\cmd");
    expect(await gitRemoteUrl("C:\\repo", lookup)).toBe(
      "https://git.example/repo.git",
    );
    await gitToplevel("C:\\repo", lookup);
    expect(launches.map((launch) => launch.file)).toEqual([
      "C:\\Git\\cmd\\git.exe",
      "C:\\Git\\cmd\\git.exe",
    ]);
  });

  it("goes without git where PATH has none", async () => {
    expect(await gitRemoteUrl("C:\\repo", win32("C:\\Windows"))).toBeNull();
    expect(launches).toEqual([]);
  });

  it("opens the browser with the rundll32 of Windows itself", () => {
    openBrowser(URL, "win32", { SystemRoot: "C:\\Windows" });
    expect(launches.map((launch) => launch.file)).toEqual([
      "C:\\Windows\\System32\\rundll32.exe",
    ]);
  });

  it("leaves the URL to the user where Windows cannot be located", () => {
    openBrowser(URL, "win32", {});
    openBrowser(URL, "win32", { SystemRoot: "Windows" });
    expect(launches).toEqual([]);
  });

  const edit = (env: Record<string, string | undefined>) =>
    readBody({
      stdin: Readable.from([]),
      isTTY: true,
      cwd: "C:\\repo",
      env,
      lookup: { platform: "win32", isFile: async (path) => isFile(path) },
    });

  it("runs $EDITOR through a cmd.exe that skips the current directory", async () => {
    const cmd = "C:\\Windows\\System32\\cmd.exe";
    for (const env of [
      { EDITOR: "code --wait", ComSpec: cmd },
      { VISUAL: "code --wait", SystemRoot: "C:\\Windows" },
      { EDITOR: "code --wait", ComSpec: "cmd.exe", SystemRoot: "C:\\Windows" },
    ]) {
      launches.length = 0;
      expect(await edit(env)).toBe("edited");
      expect(launches).toMatchObject([
        {
          file: "code --wait",
          options: {
            shell: cmd,
            env: { ...env, NoDefaultCurrentDirectoryInExePath: "1" },
          },
        },
      ]);
    }
  });

  it("quotes the file for $EDITOR only where cmd.exe would misread its path", async () => {
    const ComSpec = "C:\\Windows\\System32\\cmd.exe";
    const cases: [dir: string, quoted: boolean][] = [
      ["plain", false],
      ["RUNNER~1", false],
      ["用户", false],
      ["First Last", true],
      ["R&D", true],
      ["me(home)", true],
      ["a^b", true],
      ["a,b", true],
    ];
    const root = mkdtempSync(join(tmpdir(), "todou-programs-test-"));
    onTestFinished(() => rmSync(root, { recursive: true, force: true }));
    for (const [dir, quoted] of cases) {
      const temp = join(root, dir);
      mkdirSync(temp);
      vi.stubEnv("TMPDIR", temp);
      launches.length = 0;
      expect(await edit({ EDITOR: "code --wait", ComSpec })).toBe("edited");
      const file = launches[0]?.args.at(-1);
      expect([dir, file?.startsWith(`"${temp}`)]).toEqual([dir, quoted]);
      expect([dir, file?.endsWith('BODY.md"')]).toEqual([dir, quoted]);
    }
  });

  it("does not run $EDITOR through a cmd.exe it cannot locate", async () => {
    await expect(edit({ EDITOR: "code --wait" })).rejects.toThrow(
      "cannot run editor code --wait: cmd.exe was not found",
    );
    expect(launches).toEqual([]);
  });

  it("falls back to the vi on PATH, without a shell", async () => {
    files.add("C:\\Program Files\\Vim\\vi.exe");
    expect(await edit({ PATH: "C:\\Program Files\\Vim" })).toBe("edited");
    expect(launches.map(({ file, options }) => [file, options.shell])).toEqual([
      ["C:\\Program Files\\Vim\\vi.exe", undefined],
    ]);
  });

  it("asks for an editor where there is none to fall back to", async () => {
    await expect(edit({ PATH: "C:\\Windows" })).rejects.toMatchObject({
      message: "no editor is set",
      hint: "set EDITOR, or pass --body <text> or --body-file <path|->",
    });
    expect(launches).toEqual([]);
  });

  /** Asks the extension's tool to start one watch, as the model would. */
  async function startWatch(): Promise<string> {
    vi.stubEnv("TODOU_WATCH_START_GRACE_MS", "50");
    vi.spyOn(process, "platform", "get").mockReturnValue("win32");
    let tool: { execute(...args: unknown[]): Promise<unknown> } | undefined;
    todou({
      on() {},
      sendMessage() {},
      registerCommand() {},
      registerTool(registered: unknown) {
        tool = registered as typeof tool;
      },
      arktype: (definition: unknown) => definition,
    } as never);
    const result = await tool?.execute(
      "call",
      { action: "start" },
      undefined,
      undefined,
      { cwd: "C:\\repo" },
    );
    return JSON.stringify(result);
  }

  it("starts the extension's watch from the todou on PATH", async () => {
    files.add("C:\\Tools\\todou.exe");
    vi.stubEnv("PATH", "C:\\Tools");
    for (const name of ["", "todou", "todou.exe"]) {
      vi.stubEnv("TODOU_BIN", name);
      launches.length = 0;
      await startWatch();
      expect(launches).toMatchObject([
        {
          file: "C:\\Tools\\todou.exe",
          options: { env: { NoDefaultCurrentDirectoryInExePath: "1" } },
        },
      ]);
    }
  });

  it("starts the TODOU_BIN that names a file as it is written", async () => {
    vi.stubEnv("TODOU_BIN", "D:\\build\\todou.exe");
    await startWatch();
    expect(launches.map((launch) => launch.file)).toEqual([
      "D:\\build\\todou.exe",
    ]);
  });

  it("says todou is not on PATH rather than starting anything", async () => {
    vi.stubEnv("PATH", "C:\\Windows");
    vi.stubEnv("TODOU_BIN", "");
    expect(await startWatch()).toContain("`todou` is not on PATH");
    expect(launches).toEqual([]);
  });
});

describe("the places that start a program", () => {
  /** How each of them comes by an absolute path on Windows. */
  const MAY_LAUNCH: Record<string, string> = {
    "body.ts": "`editorLaunch`",
    "codex-push.ts": "`codexBin`",
    "context.ts": "`findProgram`",
    "harness/process-tree.ts": "never reached: `ps` runs on macOS only",
    "integrations/omp/extension.ts": "`windowsProgram`",
    "login-flow.ts": "`windowsSystemProgram`",
    "upgrade/replace.ts": "the file just downloaded, or `process.execPath`",
  };

  it("are the files listed here", () => {
    const src = fileURLToPath(new URL("../src", import.meta.url));
    const found = readdirSync(src, { recursive: true, encoding: "utf8" })
      .filter((name) => /(?<!\.generated)\.ts$/.test(name))
      .filter((name) =>
        readFileSync(join(src, name), "utf8").includes(
          'from "node:child_process"',
        ),
      )
      .map((name) => relative(".", name).replaceAll("\\", "/"));
    expect(found.sort()).toEqual(Object.keys(MAY_LAUNCH));
  });
});

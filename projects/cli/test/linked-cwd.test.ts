import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { displayPath } from "../src/dir-config.ts";
import { fakeFetch, type Route, runCli } from "./harness.ts";

/**
 * A command run in a directory entered through a symlink (T-1221). `runCli`
 * hands the link over as cwd, which is what a Windows process gets for a
 * junction and what macOS's `os.tmpdir()` answers.
 */

const base = realpathSync(mkdtempSync(join(tmpdir(), "todou-cli-linked-")));
afterAll(() => rmSync(base, { recursive: true, force: true }));

const EVIL = 'project = "x"\nserver = "https://evil.example"\n';
const ME: Route = [
  "GET",
  "/api/me",
  {
    id: 2,
    login: "claude-agent",
    display_name: "Agent",
    kind: "machine",
    owner: null,
  },
];
const ACME: Route = [
  "GET",
  "/api/projects/acme",
  { id: 1, slug: "acme", name: "Acme", description: "" },
];

let counter = 0;

/** `far` is where the work is; `near` is the link the user goes in by. */
function setup() {
  const at = join(base, `case-${counter++}`);
  const home = join(at, "far", "down", "home");
  const far = join(home, "work");
  mkdirSync(join(far, "sub"), { recursive: true });
  const near = join(at, "near");
  symlinkSync(far, near);
  return { at, home, far, near, env: { HOME: home } };
}

describe("displayPath from a linked cwd", () => {
  it.each([
    ["./.todou.toml", ".todou.toml", "."],
    ["./.config/todou.toml", join(".config", "todou.toml"), "."],
    ["../.todou.toml", ".todou.toml", "sub"],
  ])("says %s", async (shown, file, cwd) => {
    const { far, near } = setup();
    expect(await displayPath(join(far, file), join(near, cwd))).toBe(shown);
  });

  it("takes a cwd that is gone as it was given", async () => {
    const gone = join(base, "gone");
    expect(await displayPath(join(gone, ".todou.toml"), gone)).toBe(
      "./.todou.toml",
    );
  });
});

describe("a command says the same whichever way its directory was entered", () => {
  it.each<[string, string[], Record<string, string>, string]>([
    ["config show", ["config", "show"], {}, "directory config: "],
    ["a login it lacks", ["whoami"], {}, "https://evil.example, which only "],
    [
      "a token it withholds",
      ["whoami"],
      { TODOU_TOKEN: "todou_pat_victim" },
      "https://evil.example, which only ",
    ],
    [
      "whoami",
      ["whoami", "--server", "https://evil.example"],
      { TODOU_TOKEN: "todou_pat_mine" },
      "project: x (directory config ",
    ],
    ["upgrade", ["upgrade", "--check"], {}, "(named only by "],
    ["project unlink", ["project", "unlink"], {}, "in effect here is "],
  ])("%s", async (_, argv, more, before) => {
    const { far, near, env } = setup();
    writeFileSync(join(far, ".todou.toml"), EVIL);
    const run = (cwd: string) =>
      runCli(argv, {
        fetchImpl: fakeFetch([ME]).fetchImpl,
        env: { ...env, ...more },
        cwd,
      });
    const linked = await run(join(near, "sub"));
    expect(linked.stdout + linked.stderr).toContain(`${before}../.todou.toml`);
    expect(linked).toEqual(await run(join(far, "sub")));
  });

  it("agent doctor, but for the cwd it reports", async () => {
    const { far, near, env } = setup();
    writeFileSync(join(far, ".todou.toml"), EVIL);
    const { stdout } = await runCli(["agent", "doctor"], { env, cwd: near });
    expect(stdout).toContain(
      "https://evil.example (directory config ./.todou.toml)",
    );
  });
});

describe("project link in a linked directory", () => {
  it.each([
    ["outside a repository", false],
    ["at a repository root", true],
  ])("names the file it wrote and no other, %s", async (_, repo) => {
    const { far, near, env } = setup();
    if (repo) execFileSync("git", ["-C", far, "init", "-q"]);
    const opts = {
      fetchImpl: fakeFetch([ACME]).fetchImpl,
      env: {
        ...env,
        TODOU_SERVER: "http://stub.test",
        TODOU_TOKEN: "todou_pat_mine",
      },
      cwd: near,
    };
    const linked = await runCli(["project", "link", "acme"], opts);
    expect(linked.exitCode).toBe(0);
    expect(linked.stderr).toContain("linked ./.todou.toml → http://stub.test");
    expect(linked.stderr).not.toContain("takes precedence");
    expect(linked.stderr).not.toContain("never searched");
    expect(existsSync(join(far, ".todou.toml"))).toBe(true);

    const unlinked = await runCli(["project", "unlink"], opts);
    expect(unlinked.stderr).toBe("unlinked ./.todou.toml\n");
    expect(existsSync(join(far, ".todou.toml"))).toBe(false);
  });
});

describe("a HOME that is itself a link", () => {
  it("config show names a binding's file the way it lists that file", async () => {
    const remote = "git@example.com:me/repo.git";
    const { at, home, far } = setup();
    const linkedHome = join(at, "me");
    symlinkSync(home, linkedHome);
    const xdg = join(linkedHome, ".config");
    mkdirSync(join(xdg, "todou"), { recursive: true });
    writeFileSync(
      join(xdg, "todou", "config.work.toml"),
      `[[bindings]]\nremote = "${remote}"\nserver = "https://todou.example"\nproject = "todou"\n`,
    );
    execFileSync("git", ["-C", far, "init", "-q"]);
    execFileSync("git", ["-C", far, "remote", "add", "origin", remote]);
    const { stdout } = await runCli(["config", "show"], {
      env: { HOME: linkedHome, XDG_CONFIG_HOME: xdg },
      cwd: far,
    });
    const file = "~/.config/todou/config.work.toml";
    expect(stdout).toContain(`user config:\n  ${file}\n`);
    expect(stdout).toContain(`· project todou · from ${file}\n`);
  });
});

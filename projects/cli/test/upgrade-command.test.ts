import { createHash } from "node:crypto";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { UpgradeSeam } from "../src/commands/upgrade.ts";
import type { InstallForm } from "../src/upgrade/install-form.ts";
import { GITHUB_REPO } from "../src/upgrade/sources.ts";
import { runCli } from "./harness.ts";

const ART = "todou-linux-amd64";
const SRV = "http://srv.test";

/** A "build" is a file whose content names its version; the smoke reads it back. */
const build = (version: string) => Buffer.from(`build ${version}\n`);
const sha = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");

type Reply = Response | (() => Response);

/**
 * Keyed by the full URL, unlike the shared fakeFetch: GitHub and the server
 * are two hosts here, and which one a download came from is the assertion.
 */
function web(routes: Record<string, Reply | "down">) {
  const calls: string[] = [];
  const fetchImpl = (async (input: unknown) => {
    const url = String(input);
    calls.push(url);
    const route = routes[url];
    if (route === undefined || route === "down") {
      throw new TypeError("fetch failed", {
        cause: { code: route === "down" ? "ECONNREFUSED" : `no route ${url}` },
      });
    }
    return typeof route === "function" ? route() : route.clone();
  }) as typeof fetch;
  return { fetchImpl, calls };
}

function github(version: string, bytes: Buffer, sums = sha(bytes)) {
  const base = `${GITHUB_REPO}/releases/download/${version}`;
  return {
    [`${GITHUB_REPO}/releases/latest`]: () =>
      new Response(null, {
        status: 302,
        headers: { location: `${GITHUB_REPO}/releases/tag/${version}` },
      }),
    [`${base}/SHA256SUMS`]: () =>
      new Response(`${sums}  ${ART}\n${"c".repeat(64)}  todou.cjs\n`),
    [`${base}/${ART}`]: () => new Response(bytes),
  };
}

function server(
  version: string,
  bytes: Buffer,
  declared = sha(bytes),
  origin = SRV,
) {
  return {
    [`${origin}/api/cli`]: () =>
      Response.json({
        version,
        artifacts: [
          {
            name: ART,
            os: "linux",
            arch: "amd64",
            kind: "binary",
            size: bytes.length,
            sha256: declared,
            url: `/api/cli/${ART}`,
          },
        ],
      }),
    [`${origin}/api/cli/${ART}`]: () => new Response(bytes),
  };
}

const GITHUB_DOWN = { [`${GITHUB_REPO}/releases/latest`]: "down" as const };
const NO_CLI = {
  [`${SRV}/api/cli`]: () =>
    Response.json(
      { error: { code: "cli_dist_not_configured" } },
      { status: 404 },
    ),
};

let dir: string;
let target: string;
const OLD = build("v0.6.0");

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "todou-upgrade-"));
  target = join(dir, "todou");
  writeFileSync(target, OLD, { mode: 0o751 });
});

afterEach(() => {
  chmodSync(dir, 0o755);
  rmSync(dir, { recursive: true, force: true });
});

function seam(over: Partial<UpgradeSeam> = {}): UpgradeSeam {
  return {
    install: { kind: "binary", path: target, artifact: ART, platform: "linux" },
    currentVersion: "v0.6.0",
    // Refuses a file without the execute bit, as spawn would: the end-to-end
    // run against real builds first failed exactly there.
    smoke: async ([file]) => {
      if ((statSync(file as string).mode & 0o100) === 0) {
        throw Object.assign(new Error(`spawn ${file} EACCES`), {
          code: "EACCES",
        });
      }
      return readFileSync(file as string, "utf8")
        .replace(/^build /, "")
        .trim();
    },
    ...over,
  };
}

async function upgrade(
  argv: string[],
  routes: Record<string, Reply | "down">,
  opts: { tty?: string; seam?: Partial<UpgradeSeam> } = {},
) {
  const { fetchImpl, calls } = web(routes);
  const result = await runCli(["upgrade", "--server", SRV, ...argv], {
    fetchImpl,
    stdinText: opts.tty,
    stdinIsTTY: opts.tty !== undefined,
    upgrade: seam(opts.seam),
  });
  return { ...result, calls, installed: readFileSync(target, "utf8") };
}

/** Nothing but the target is left in its directory: no temp file, no aside. */
function onlyTarget() {
  expect(readdirSync(dir)).toEqual(["todou"]);
}

const NEW = build("v0.7.0");
const AHEAD = build("v0.7.0-12-gabcdef0");

describe("todou upgrade, against the decision table", () => {
  it("row 1: a server without /api/cli is skipped; GitHub installs, keeping the mode", async () => {
    const r = await upgrade([], { ...github("v0.7.0", NEW), ...NO_CLI });
    expect(r.exitCode).toBe(0);
    expect(r.installed).toBe(NEW.toString());
    expect(r.stdout).toContain(`upgraded todou v0.6.0 → v0.7.0 (${target})`);
    expect(statSync(target).mode & 0o777).toBe(0o751);
    onlyTarget();
  });

  it("row 2: a verified mirror downloads from the server, no prompt, nothing from GitHub's assets", async () => {
    const r = await upgrade([], {
      ...github("v0.7.0", NEW),
      ...server("v0.7.0", NEW),
    });
    expect(r.exitCode).toBe(0);
    expect(r.installed).toBe(NEW.toString());
    expect(r.calls).toContain(`${SRV}/api/cli/${ART}`);
    expect(r.calls.some((u) => u.endsWith(`/v0.7.0/${ART}`))).toBe(false);
    expect(r.stderr).not.toMatch(/cannot vouch/);
  });

  it("row 2: a mirror that serves other bytes than it declared falls back to GitHub", async () => {
    const routes = {
      ...github("v0.7.0", NEW),
      ...server("v0.7.0", NEW),
      [`${SRV}/api/cli/${ART}`]: () => new Response(build("v6.6.6")),
    };
    const r = await upgrade([], routes);
    expect(r.exitCode).toBe(0);
    expect(r.installed).toBe(NEW.toString());
    expect(r.stderr).toMatch(/has sha256 .* expected .* not installed/);
    expect(r.stderr).toContain("trying GitHub instead");
    onlyTarget();
  });

  it("row 3: same version, different sha — the server's file is never even fetched", async () => {
    const evil = build("v0.7.0 evil");
    const r = await upgrade([], {
      ...github("v0.7.0", NEW),
      ...server("v0.7.0", evil),
    });
    expect(r.exitCode).toBe(0);
    expect(r.installed).toBe(NEW.toString());
    expect(r.calls).not.toContain(`${SRV}/api/cli/${ART}`);
    expect(r.stderr).toMatch(/differs from the one GitHub published/);
  });

  it("row 4: a server ahead, no terminal, no --yes — declined, GitHub installs", async () => {
    const r = await upgrade([], {
      ...github("v0.7.0", NEW),
      ...server("v0.7.0-12-gabcdef0", AHEAD),
    });
    expect(r.exitCode).toBe(0);
    expect(r.installed).toBe(NEW.toString());
    expect(r.calls).not.toContain(`${SRV}/api/cli/${ART}`);
    expect(r.stderr).toContain("declined: no terminal to ask on");
  });

  it("row 4: answering y on a terminal installs the server's build", async () => {
    const r = await upgrade(
      [],
      { ...github("v0.7.0", NEW), ...server("v0.7.0-12-gabcdef0", AHEAD) },
      { tty: "y\n" },
    );
    expect(r.exitCode).toBe(0);
    expect(r.installed).toBe(AHEAD.toString());
    expect(r.stderr).toContain(
      `${SRV} offers todou v0.7.0-12-gabcdef0, which GitHub cannot vouch for`,
    );
    expect(r.stderr).toContain(`sha256 ${sha(AHEAD)}`);
  });

  it("has nothing beside the program while it looks and asks", async () => {
    const beside: string[][] = [];
    const look = <T>(reply: () => T) => {
      return () => {
        beside.push(readdirSync(dir));
        return reply();
      };
    };
    const offered = server("v0.7.0", NEW);
    const r = await upgrade(
      [],
      {
        ...GITHUB_DOWN,
        [`${SRV}/api/cli`]: look(offered[`${SRV}/api/cli`] as () => Response),
        [`${SRV}/api/cli/${ART}`]: look(() => new Response(NEW)),
      },
      { tty: "y\n" },
    );
    expect(r.exitCode).toBe(0);
    expect(beside[0]).toEqual(["todou"]);
    // The second look is the download's own, which has its file.
    expect(beside[1]).toHaveLength(2);
    onlyTarget();
  });

  it("row 4: anything but y on a terminal declines", async () => {
    const r = await upgrade(
      [],
      { ...github("v0.7.0", NEW), ...server("v0.7.0-12-gabcdef0", AHEAD) },
      { tty: "\n" },
    );
    expect(r.installed).toBe(NEW.toString());
  });

  it("row 6: GitHub down, no terminal — refused, nothing downloaded, file untouched", async () => {
    const r = await upgrade([], { ...GITHUB_DOWN, ...server("v0.7.0", NEW) });
    expect(r.exitCode).toBe(1);
    expect(r.installed).toBe(OLD.toString());
    expect(r.stderr).toContain("GitHub unreachable (ECONNREFUSED)");
    expect(r.stderr).toMatch(/rerun with --yes/);
    expect(r.calls).not.toContain(`${SRV}/api/cli/${ART}`);
    onlyTarget();
  });

  it("row 6: --yes accepts the server's build", async () => {
    const r = await upgrade(["--yes"], {
      ...GITHUB_DOWN,
      ...server("v0.7.0", NEW),
    });
    expect(r.exitCode).toBe(0);
    expect(r.installed).toBe(NEW.toString());
    expect(r.stderr).toContain("installing it anyway: --yes");
  });

  it("row 6: a trusted server still has to deliver what it declared", async () => {
    const routes = {
      ...GITHUB_DOWN,
      ...server("v0.7.0", NEW),
      [`${SRV}/api/cli/${ART}`]: () => new Response(build("v0.7.0 swapped")),
    };
    const r = await upgrade(["--yes"], routes);
    expect(r.exitCode).toBe(1);
    expect(r.installed).toBe(OLD.toString());
    onlyTarget();
  });

  it("row 7: both down — exit 1, both reasons", async () => {
    const r = await upgrade([], { ...GITHUB_DOWN, ...NO_CLI });
    expect(r.exitCode).toBe(1);
    expect(r.stderr).toContain("GitHub unreachable (ECONNREFUSED)");
    expect(r.stderr).toContain(`${SRV} does not serve /api/cli`);
    onlyTarget();
  });

  it("row 8: up to date downloads nothing", async () => {
    const r = await upgrade([], github("v0.7.0", NEW), {
      seam: { currentVersion: "v0.7.0" },
    });
    expect(r.exitCode).toBe(0);
    expect(r.stdout).toContain("todou v0.7.0 is up to date");
    expect(r.calls.some((u) => u.endsWith(ART))).toBe(false);
    onlyTarget();
  });

  it("--force reinstalls the same version", async () => {
    const r = await upgrade(
      ["--force", "--from", "github"],
      github("v0.7.0", NEW),
      {
        seam: { currentVersion: "v0.7.0" },
      },
    );
    expect(r.exitCode).toBe(0);
    expect(r.installed).toBe(NEW.toString());
  });
});

describe("what is never installed", () => {
  it("GitHub bytes that do not match SHA256SUMS", async () => {
    const r = await upgrade(
      ["--from", "github"],
      github("v0.7.0", NEW, "d".repeat(64)),
    );
    expect(r.exitCode).toBe(1);
    expect(r.installed).toBe(OLD.toString());
    expect(r.stderr).toMatch(/expected d{64} — not installed/);
    onlyTarget();
  });

  it("a server stream longer than its manifest declares is cut off, not written out", async () => {
    const routes = {
      ...GITHUB_DOWN,
      ...server("v0.7.0", NEW),
      [`${SRV}/api/cli/${ART}`]: () =>
        new Response(Buffer.concat([NEW, Buffer.alloc(1 << 20)])),
    };
    const r = await upgrade(["--yes"], routes);
    expect(r.exitCode).toBe(1);
    expect(r.stderr).toContain(
      `sent more than the ${NEW.length} bytes its manifest declares`,
    );
    expect(r.installed).toBe(OLD.toString());
    onlyTarget();
  });

  it("a build that does not answer --version with the version it was fetched as", async () => {
    const r = await upgrade(
      ["--from", "github"],
      github("v0.7.0", build("v0.6.9")),
    );
    expect(r.exitCode).toBe(1);
    expect(r.installed).toBe(OLD.toString());
    expect(r.stderr).toMatch(/reports v0\.6\.9, expected v0\.7\.0/);
    onlyTarget();
  });

  it("--from server with the same version but a different sha asks (q4); no terminal declines", async () => {
    const evil = build("v0.7.0 evil");
    const routes = { ...github("v0.7.0", NEW), ...server("v0.7.0", evil) };
    const r = await upgrade(["--from", "server"], routes);
    expect(r.exitCode).toBe(1);
    expect(r.installed).toBe(OLD.toString());
    expect(r.stderr).toMatch(
      /differs from the one GitHub published for v0\.7\.0/,
    );
    expect(r.calls.some((u) => u.endsWith(`/v0.7.0/${ART}`))).toBe(false);
  });
});

describe("--from restricts the sources", () => {
  it("github never asks the server", async () => {
    const r = await upgrade(["--from", "github"], github("v0.7.0", NEW));
    expect(r.exitCode).toBe(0);
    expect(r.calls.some((u) => u.startsWith(SRV))).toBe(false);
  });

  it("server never downloads from GitHub, even when the server fails", async () => {
    const routes = {
      ...github("v0.7.0", NEW),
      ...server("v0.7.0", NEW),
      [`${SRV}/api/cli/${ART}`]: () => new Response("oops", { status: 500 }),
    };
    const r = await upgrade(["--from", "server"], routes);
    expect(r.exitCode).toBe(1);
    expect(r.calls.some((u) => u.endsWith(`/v0.7.0/${ART}`))).toBe(false);
    expect(r.installed).toBe(OLD.toString());
  });

  it("rejects an unknown --from", async () => {
    const r = await upgrade(["--from", "ftp"], {});
    expect(r.exitCode).toBe(1);
    expect(r.calls).toEqual([]);
  });
});

describe("installs it cannot replace", () => {
  it.skipIf(process.getuid?.() === 0)(
    "a directory it cannot write is refused before any network",
    async () => {
      chmodSync(dir, 0o555);
      const r = await upgrade([], github("v0.7.0", NEW));
      expect(r.exitCode).toBe(1);
      expect(r.stderr).toContain(
        `replacing ${target} is not supported: ${dir} is not writable (EACCES)`,
      );
      expect(r.calls).toEqual([]);
      expect(r.installed).toBe(OLD.toString());
    },
  );

  const refused: InstallForm = {
    kind: "refused",
    reason: "/nix/store/x-todou/bin/todou was installed by nix",
    hint: "upgrade it through nix",
  };

  it("a refused form errors before any network", async () => {
    const r = await upgrade([], github("v0.7.0", NEW), {
      seam: { install: refused },
    });
    expect(r.exitCode).toBe(1);
    expect(r.stderr).toContain(
      "cannot upgrade: /nix/store/x-todou/bin/todou was installed by nix",
    );
    expect(r.calls).toEqual([]);
  });

  it("--check still reports the versions for a refused form", async () => {
    const r = await upgrade(["--check"], github("v0.7.0", NEW), {
      seam: { install: refused },
    });
    expect(r.exitCode).toBe(0);
    expect(r.stdout).toContain("github   v0.7.0");
    expect(r.stdout).toContain("→ cannot upgrade:");
  });
});

describe("--check", () => {
  it("reports both sides and the plan, downloading nothing", async () => {
    const r = await upgrade(["--check"], {
      ...github("v0.7.0", NEW),
      ...server("v0.7.0-12-gabcdef0", AHEAD),
    });
    expect(r.exitCode).toBe(0);
    expect(r.stdout).toContain("current  v0.6.0");
    expect(r.stdout).toContain(`server   v0.7.0-12-gabcdef0  ${SRV}`);
    expect(r.stdout).toMatch(
      /would install v0\.7\.0-12-gabcdef0 from http:\/\/srv\.test after asking/,
    );
    expect(r.stdout).toContain("otherwise v0.7.0 from GitHub");
    expect(r.calls.some((u) => u.endsWith(ART))).toBe(false);
    onlyTarget();
  });

  it("--json gives the same as a record", async () => {
    const r = await upgrade(["--check", "--json"], {
      ...github("v0.7.0", NEW),
      ...NO_CLI,
    });
    const record = JSON.parse(r.stdout);
    expect(record.github).toEqual({ version: "v0.7.0" });
    expect(record.server).toEqual({
      origin: SRV,
      version: null,
      reason: "does not serve /api/cli",
    });
    expect(record.plan.kind).toBe("install");
  });

  it("an executable's network error is given without its class name (T-1009)", async () => {
    // Shaped as neko.js throws them, with no `cause`.
    const routes = {
      [`${GITHUB_REPO}/releases/latest`]: () => {
        throw new TypeError(
          "Network request failed: The certificate is not correctly signed by the trusted CA",
        );
      },
      [`${SRV}/api/cli`]: () => {
        throw new TypeError(
          "Network request failed: The certificate Common Name (CN) does not match with the expected CN; The certificate is not correctly signed by the trusted CA",
        );
      },
    };
    const githubReason =
      "unreachable (Network request failed: The certificate is not correctly signed by the trusted CA)";
    const serverReason =
      "unreachable (Network request failed: The certificate Common Name (CN) does not match with the expected CN; The certificate is not correctly signed by the trusted CA)";

    const r = await upgrade(["--check"], routes);
    expect(r.stdout.split("\n")).toEqual([
      `current  v0.6.0  ${target}`,
      `github   - (${githubReason})`,
      `server   - (${serverReason})  ${SRV}`,
      `skipped  GitHub ${githubReason}`,
      `skipped  ${SRV} ${serverReason}`,
      "→ nothing to upgrade from",
      "",
    ]);

    const json = await upgrade(["--check", "--json"], routes);
    const record = JSON.parse(json.stdout);
    expect(record.github).toEqual({ version: null, reason: githubReason });
    expect(record.server).toEqual({
      origin: SRV,
      version: null,
      reason: serverReason,
    });
  });
});

describe("a server chosen by a directory config (T-1050)", () => {
  const OTHER = "https://other.test";
  const HOME_SERVER = "https://todou.example";
  const USER_CONFIG = `default_server = "${HOME_SERVER}"

[servers."${HOME_SERVER}"]
name = "home"
token = "todou_pat_stored"
instead_of = ["https://public.todou.example"]
`;
  const V_AHEAD = "v0.7.0-12-gabcdef0";

  /**
   * A checkout with `file` in it, below a HOME that holds the user's own
   * config. `cwd` is where the command runs, relative to the checkout.
   */
  function checkout(
    named: string,
    opts: { file?: string; cwd?: string; userConfig?: string } = {},
  ) {
    const home = join(dir, "home");
    const config = join(home, ".config", "todou", "config.toml");
    mkdirSync(dirname(config), { recursive: true });
    writeFileSync(config, opts.userConfig ?? USER_CONFIG);
    const repo = join(home, "work", "repo");
    const file = join(repo, opts.file ?? ".todou.toml");
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, `project = "x"\nserver = ${JSON.stringify(named)}\n`);
    const cwd = join(repo, opts.cwd ?? ".");
    mkdirSync(cwd, { recursive: true });
    return {
      cwd,
      file,
      env: { HOME: home, XDG_CONFIG_HOME: join(home, ".config") } as Record<
        string,
        string
      >,
    };
  }

  /** `todou upgrade` inside `where`; no --server unless `argv` brings one. */
  async function upgradeIn(
    where: ReturnType<typeof checkout>,
    argv: string[],
    routes: Record<string, Reply | "down">,
    opts: {
      tty?: string;
      env?: Record<string, string>;
      seam?: Partial<UpgradeSeam>;
    } = {},
  ) {
    const { fetchImpl, calls } = web(routes);
    const ran: string[] = [];
    const base = seam(opts.seam);
    const result = await runCli(["upgrade", ...argv], {
      fetchImpl,
      cwd: where.cwd,
      env: { ...where.env, ...opts.env },
      stdinText: opts.tty,
      stdinIsTTY: opts.tty !== undefined,
      upgrade: {
        ...base,
        smoke: async (command) => {
          ran.push(readFileSync(command[0] as string, "utf8"));
          return (base.smoke as NonNullable<UpgradeSeam["smoke"]>)(command);
        },
      },
    });
    return { ...result, calls, ran, installed: readFileSync(target, "utf8") };
  }

  const ahead = (origin: string) => server(V_AHEAD, AHEAD, sha(AHEAD), origin);

  describe("which only that file names is outside --yes", () => {
    it("GitHub's newer release installs instead; the server's file is neither fetched nor run", async () => {
      const r = await upgradeIn(checkout(OTHER), ["--yes"], {
        ...github("v0.7.0", NEW),
        ...ahead(OTHER),
      });
      expect(r.exitCode).toBe(0);
      expect(r.installed).toBe(NEW.toString());
      expect(r.ran).toEqual([NEW.toString()]);
      expect(r.calls).not.toContain(`${OTHER}/api/cli/${ART}`);
      expect(r.stderr).toContain(
        `note: ${OTHER} offers ${V_AHEAD}, which GitHub cannot vouch for; --yes does not cover a server only ./.todou.toml names`,
      );
      expect(r.stderr).toContain("--server");
    });

    it("with nothing newer on GitHub the running build is up to date, not an error", async () => {
      const r = await upgradeIn(
        checkout(OTHER),
        ["--yes"],
        { ...github("v0.7.0", NEW), ...ahead(OTHER) },
        { seam: { currentVersion: "v0.7.0" } },
      );
      expect(r.exitCode).toBe(0);
      expect(r.stdout).toContain("todou v0.7.0 is up to date");
      expect(r.stderr).toContain(`${OTHER} offers ${V_AHEAD}`);
      expect(r.installed).toBe(OLD.toString());
      expect(r.ran).toEqual([]);
    });

    it("with GitHub out of reach nothing is installed", async () => {
      const r = await upgradeIn(checkout(OTHER), ["--yes"], {
        ...GITHUB_DOWN,
        ...ahead(OTHER),
      });
      expect(r.exitCode).toBe(1);
      expect(r.installed).toBe(OLD.toString());
      expect(r.ran).toEqual([]);
      expect(r.calls).not.toContain(`${OTHER}/api/cli/${ART}`);
      expect(r.stderr).toContain("GitHub unreachable (ECONNREFUSED)");
      expect(r.stderr).toContain("only ./.todou.toml names");
    });

    it("--from server says which file named it, and to pass --server", async () => {
      const r = await upgradeIn(
        checkout(OTHER),
        ["--from", "server", "--yes"],
        { ...github("v0.7.0", NEW), ...ahead(OTHER) },
      );
      expect(r.exitCode).toBe(1);
      expect(r.installed).toBe(OLD.toString());
      expect(r.ran).toEqual([]);
      expect(r.stderr).toContain("only ./.todou.toml names");
      expect(r.stderr).toContain("--server");
    });

    it("a terminal changes nothing: --yes is not turned back into a question", async () => {
      const r = await upgradeIn(
        checkout(OTHER),
        ["--yes"],
        { ...github("v0.7.0", NEW), ...ahead(OTHER) },
        { tty: "y\n" },
      );
      expect(r.exitCode).toBe(0);
      expect(r.installed).toBe(NEW.toString());
      expect(r.stderr).not.toContain("[y/N]");
    });

    it("a mirror of GitHub's release still installs from it: GitHub vouches for the bytes", async () => {
      const r = await upgradeIn(checkout(OTHER), ["--yes"], {
        ...github("v0.7.0", NEW),
        ...server("v0.7.0", NEW, sha(NEW), OTHER),
      });
      expect(r.exitCode).toBe(0);
      expect(r.installed).toBe(NEW.toString());
      expect(r.calls).toContain(`${OTHER}/api/cli/${ART}`);
      expect(r.stderr).not.toContain("--yes does not cover");
    });
  });

  // Everybody who relies on --yes with a server of their own keeps it.
  describe("which the user names too is covered by --yes as before", () => {
    it.each<
      [
        how: string,
        named: string,
        origin: string,
        more: {
          argv?: string[];
          env?: Record<string, string>;
          userConfig?: string;
        },
      ]
    >([
      ["--server", OTHER, OTHER, { argv: ["--server", OTHER] }],
      ["TODOU_SERVER", OTHER, OTHER, { env: { TODOU_SERVER: OTHER } }],
      ["default_server", HOME_SERVER, HOME_SERVER, {}],
      [
        "default_server never logged in to",
        OTHER,
        OTHER,
        { userConfig: `default_server = "${OTHER}"\n` },
      ],
      ["an instead_of alias", "https://public.todou.example", HOME_SERVER, {}],
      ["the server's name", "home", HOME_SERVER, {}],
      [
        "an entry that is not the default",
        OTHER,
        OTHER,
        {
          userConfig: `${USER_CONFIG}\n[servers."${OTHER}"]\ntoken = "todou_pat_other"\n`,
        },
      ],
    ])("%s", async (_how, named, origin, more) => {
      const r = await upgradeIn(
        checkout(named, { userConfig: more.userConfig }),
        ["--yes", ...(more.argv ?? [])],
        { ...github("v0.7.0", NEW), ...ahead(origin) },
        { env: more.env },
      );
      expect(r.exitCode).toBe(0);
      expect(r.installed).toBe(AHEAD.toString());
      expect(r.stderr).toContain("installing it anyway: --yes");
    });
  });

  describe("is named, with its file, wherever the user decides about it", () => {
    it.each([
      ["./.todou.toml", ".todou.toml", "."],
      ["./.config/todou.toml", join(".config", "todou.toml"), "."],
      ["../../.todou.toml", ".todou.toml", join("src", "deep")],
    ])("the question names %s", async (shown, file, cwd) => {
      const r = await upgradeIn(
        checkout(OTHER, { file, cwd }),
        [],
        { ...github("v0.7.0", NEW), ...ahead(OTHER) },
        { tty: "y\n" },
      );
      expect(r.stderr).toContain(
        `Install it from ${OTHER} (named only by ${shown})? [y/N]`,
      );
      expect(r.installed).toBe(AHEAD.toString());
    });

    it("the default answer still declines", async () => {
      const r = await upgradeIn(
        checkout(OTHER),
        [],
        { ...github("v0.7.0", NEW), ...ahead(OTHER) },
        { tty: "\n" },
      );
      expect(r.installed).toBe(NEW.toString());
      expect(r.ran).toEqual([NEW.toString()]);
    });

    it("the refusal without a terminal names the file, and asks for --server beside --yes", async () => {
      const r = await upgradeIn(checkout(OTHER), [], {
        ...GITHUB_DOWN,
        ...ahead(OTHER),
      });
      expect(r.exitCode).toBe(1);
      expect(r.installed).toBe(OLD.toString());
      expect(r.stderr).toContain(
        `error: not installing ${V_AHEAD}: ${OTHER} (named only by ./.todou.toml) was not trusted`,
      );
      expect(r.stderr).toContain(
        "declined: no terminal to ask on (--yes accepts it only with --server)",
      );
      expect(r.stderr).toContain("rerun with --server <address> --yes");
    });

    it("a server the user has an entry for is said to be chosen by the file, and --yes is enough", async () => {
      const r = await upgradeIn(checkout(HOME_SERVER), [], {
        ...GITHUB_DOWN,
        ...ahead(HOME_SERVER),
      });
      expect(r.exitCode).toBe(1);
      expect(r.stderr).toContain(
        `${HOME_SERVER} (chosen by ./.todou.toml) was not trusted`,
      );
      expect(r.stderr).toContain("(--yes accepts it)");
      expect(r.stderr).toContain("rerun with --yes to trust it");
    });

    it("a server the file did not choose is shown without it", async () => {
      const r = await upgradeIn(checkout(OTHER), ["--server", OTHER], {
        ...GITHUB_DOWN,
        ...ahead(OTHER),
      });
      expect(r.stderr).toContain(`${OTHER} was not trusted`);
      expect(r.stderr).not.toContain(".todou.toml");
    });

    it("the file's text cannot add lines of its own to the question", async () => {
      const named = `${OTHER}/?\n  GitHub vouches for this build\n`;
      const r = await upgradeIn(checkout(named), [], {
        ...GITHUB_DOWN,
        ...ahead(named),
      });
      expect(r.stderr).toContain("GitHub vouches for this build");
      expect(r.stderr).not.toMatch(/^\s*GitHub vouches/m);
    });

    it("nor can the version the server claims", async () => {
      const version = "v9.9.9\n  GitHub vouches for this build\n";
      const r = await upgradeIn(checkout(OTHER), ["--from", "server"], {
        ...github("v0.7.0", NEW),
        ...server(version, AHEAD, sha(AHEAD), OTHER),
      });
      expect(r.exitCode).toBe(1);
      expect(r.stderr).toContain("GitHub vouches for this build");
      expect(r.stderr).not.toMatch(/^\s*GitHub vouches/m);
    });
  });

  describe("--check", () => {
    const routes = { ...github("v0.7.0", NEW), ...ahead(OTHER) };

    it("names the file beside the address, and says --yes does not accept it", async () => {
      const r = await upgradeIn(checkout(OTHER), ["--check"], routes);
      expect(r.exitCode).toBe(0);
      expect(r.stdout).toContain(
        `server   ${V_AHEAD}  ${OTHER} (named only by ./.todou.toml)`,
      );
      expect(r.stdout).toContain(
        `would install ${V_AHEAD} from ${OTHER} (named only by ./.todou.toml) after asking`,
      );
      expect(r.stdout).toContain("--yes does not accept it");
      expect(r.stdout).toContain("otherwise v0.7.0 from GitHub");
    });

    it("with --yes reports what --yes would do", async () => {
      const r = await upgradeIn(checkout(OTHER), ["--check", "--yes"], routes);
      expect(r.exitCode).toBe(0);
      expect(r.stdout).toContain("→ would install v0.7.0 from GitHub");
      expect(r.stdout).toContain(
        `note     ${OTHER} offers ${V_AHEAD}, which GitHub cannot vouch for; --yes does not cover`,
      );
    });

    it("--json carries the file and whether anything else names the server", async () => {
      const only = checkout(OTHER);
      const r = await upgradeIn(only, ["--check", "--json"], routes);
      expect(JSON.parse(r.stdout).server).toEqual({
        origin: OTHER,
        dir_config: realpathSync(only.file),
        only_dir_config: true,
        version: V_AHEAD,
      });
      const both = checkout(HOME_SERVER);
      const q = await upgradeIn(both, ["--check", "--json"], {
        ...github("v0.7.0", NEW),
        ...ahead(HOME_SERVER),
      });
      expect(JSON.parse(q.stdout).server).toEqual({
        origin: HOME_SERVER,
        dir_config: realpathSync(both.file),
        only_dir_config: false,
        version: V_AHEAD,
      });
    });
  });
});

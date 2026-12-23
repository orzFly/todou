import { type ChildProcess, spawn } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";

const cli = fileURLToPath(new URL("../src/index.ts", import.meta.url));
const TOKEN = "todou_pat_fallback";

// Every case starts a CLI process, which a busy machine is slow to do.
vi.setConfig({ testTimeout: 30_000 });

let root: string;
let server: Server;
let origin: string;
const running = new Set<ChildProcess>();

beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), "todou-login-process-"));
  server = createServer((req, res) => {
    const known = req.headers.authorization === `Bearer ${TOKEN}`;
    const [status, body] =
      req.url === "/api/version"
        ? [200, { version: "v0" }]
        : known
          ? [200, { id: 2, login: "alice", display_name: "A", kind: "human" }]
          : [401, { error: { code: "unauthorized", message: "bad token" } }];
    res.writeHead(status, { "content-type": "application/json" });
    res.end(JSON.stringify(body));
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterEach(() => {
  for (const child of running) child.kill("SIGKILL");
  running.clear();
});
afterAll(() => {
  server.closeAllConnections();
  server.close();
  rmSync(root, { recursive: true, force: true });
});

/**
 * `todou login` as a process of its own. Its PATH holds one program, an
 * opener that writes down the arguments it was started with, so no browser
 * of this machine is ever reached.
 */
function login(
  name: string,
  { opener = true, prepare = (_: string) => {} } = {},
) {
  const home = join(root, name);
  const bin = join(home, "bin");
  const args = join(home, "opener-arguments");
  mkdirSync(bin, { recursive: true });
  if (opener) {
    for (const program of ["xdg-open", "open"]) {
      writeFileSync(
        join(bin, program),
        `#!/bin/sh\nprintf '%s\\n' "$@" > '${args}.part'\n/bin/mv '${args}.part' '${args}'\n`,
      );
      chmodSync(join(bin, program), 0o755);
    }
  }
  const config = join(home, ".config", "todou");
  prepare(config);
  const child = spawn(process.execPath, [cli, "login", origin], {
    cwd: home,
    env: { HOME: home, XDG_CONFIG_HOME: join(home, ".config"), PATH: bin },
    stdio: ["ignore", "ignore", "pipe"],
  });
  running.add(child);
  let stderr = "";
  child.stderr?.on("data", (chunk) => {
    stderr += chunk;
  });
  const ended = new Promise<{ code: number | null; signal: string | null }>(
    (done) => child.on("close", (code, signal) => done({ code, signal })),
  );
  const printed = async () => {
    await expect
      .poll(() => stderr, { timeout: 15_000 })
      .toContain("Waiting for the browser");
    return new URL(/^ {2}(http\S+)$/m.exec(stderr)?.[1] ?? "");
  };
  return {
    child,
    ended,
    printed,
    stderr: () => stderr,
    /** What the opener was started with, once it was. */
    opened: async () => {
      await expect.poll(() => existsSync(args), { timeout: 15_000 }).toBe(true);
      return readFileSync(args, "utf8").trimEnd().split("\n");
    },
    /** What this login left where its page goes, on any kind of host. */
    pages: () =>
      [config, home].flatMap((dir) =>
        existsSync(dir)
          ? readdirSync(dir).filter((file) => file.endsWith(".html"))
          : [],
      ),
    token: () =>
      /^token = "(.*)"$/m.exec(
        readFileSync(join(config, "config.toml"), "utf8"),
      )?.[1],
    /** The form post the page makes. */
    deliver: async (url: URL, token: string) => {
      const base = `http://127.0.0.1:${url.searchParams.get("port")}`;
      const answer = await fetch(`${base}/callback`, {
        method: "POST",
        redirect: "manual",
        body: new URLSearchParams({
          token,
          state: url.searchParams.get("state") ?? "",
        }),
      });
      if (answer.status === 303) await fetch(`${base}/done`);
      return answer.status;
    },
  };
}

const posix = it.skipIf(process.platform === "win32");

posix(
  "starts the opener with a private page, not with the address",
  async () => {
    const run = login("opener");
    const url = await run.printed();
    const args = await run.opened();
    expect(args).toHaveLength(1);
    const [page = ""] = args;
    for (const part of [
      "://",
      "cli-auth",
      url.searchParams.get("state") ?? "?",
      url.searchParams.get("challenge") ?? "?",
    ]) {
      expect(page).not.toContain(part);
    }
    expect(statSync(page).mode & 0o777).toBe(0o600);
    // The page leads to exactly what the terminal shows.
    const href = /<a href="([^"]*)">/.exec(readFileSync(page, "utf8"))?.[1];
    expect(href?.replaceAll("&#38;", "&")).toBe(url.toString());

    expect(await run.deliver(url, TOKEN)).toBe(303);
    expect(await run.ended).toEqual({ code: 0, signal: null });
    expect(run.token()).toBe(TOKEN);
    expect(run.pages()).toEqual([]);
  },
);

posix("a token the server does not know leaves the login waiting", async () => {
  const run = login("unknown-token");
  const url = await run.printed();
  // The last has characters that no header can carry.
  for (const token of ["todou_pat_unknown", "x", "a\nb", "土豆"]) {
    expect(await run.deliver(url, token)).toBe(400);
  }
  expect(run.stderr()).toContain(
    `${origin} does not know the token that was delivered; still waiting`,
  );
  expect(await run.deliver(url, TOKEN)).toBe(303);
  expect(await run.ended).toEqual({ code: 0, signal: null });
  expect(run.token()).toBe(TOKEN);
});

for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
  posix(`${signal} ends the login and takes its page along`, async () => {
    const run = login(signal);
    await run.opened();
    expect(run.pages()).toHaveLength(1);
    run.child.kill(signal);
    expect(await run.ended).toEqual({ code: null, signal });
    expect(run.pages()).toEqual([]);
  });
}

posix("logs in from the printed link where there is no opener", async () => {
  const run = login("no-opener", { opener: false });
  expect(await run.deliver(await run.printed(), TOKEN)).toBe(303);
  expect(await run.ended).toEqual({ code: 0, signal: null });
  expect(run.token()).toBe(TOKEN);
  expect(run.pages()).toEqual([]);
});

// Root writes through these modes, and a snap host has the page elsewhere.
it.skipIf(
  process.platform === "win32" ||
    process.getuid?.() === 0 ||
    existsSync("/var/lib/snapd"),
)(
  "logs in from the printed link where the page cannot be written",
  async () => {
    let directory = "";
    const run = login("read-only", {
      prepare: (config) => {
        directory = config;
        mkdirSync(config, { recursive: true });
        writeFileSync(join(config, "config.toml"), "", { mode: 0o600 });
        chmodSync(config, 0o500);
      },
    });
    try {
      const url = await run.printed();
      await expect
        .poll(run.stderr)
        .toContain("note: the browser was not opened: ");
      expect(await run.deliver(url, TOKEN)).toBe(303);
      expect(await run.ended).toEqual({ code: 0, signal: null });
      expect(run.token()).toBe(TOKEN);
    } finally {
      chmodSync(directory, 0o700);
    }
  },
);

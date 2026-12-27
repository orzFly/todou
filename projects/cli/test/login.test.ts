import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { configPath, loadCliConfig, saveCliConfig } from "../src/config.ts";
import { CliError } from "../src/errors.ts";
import { browserCommand, waitForCallback } from "../src/login-flow.ts";
import {
  type Captured,
  fakeFetch,
  type Route,
  runCli,
  virtualClock,
} from "./harness.ts";

const me = {
  id: 2,
  login: "claude",
  display_name: "Claude",
  kind: "machine",
  owner: null,
};

/** A deployment whose public address is not the address the CLI talks to. */
const publicVersion: Route = [
  "GET",
  "/api/version",
  { version: "v0", public_origin: "https://public.test" },
];

/**
 * A deployment that names no public address. Distinct from the unstubbed
 * `/api/version` most cases here run with — that one is an old server or an
 * unreachable one, and reaches the fallback down a different branch.
 */
const bareVersion: Route = ["GET", "/api/version", { version: "v0" }];

/** Has the machine know `https://public.test` for another address of the server. */
async function knowPublicAddress(env: Record<string, string>): Promise<void> {
  await saveCliConfig(
    {
      servers: {
        "http://stub.test": { tokens: {}, instead_of: ["https://public.test"] },
      },
      bindings: [],
    },
    env,
  );
}

/** Which request a `calls` assertion means, now that /api/version is first. */
const callTo = (calls: Captured[], path: string): Captured | undefined =>
  calls.find((call) => new URL(call.url, "http://stub.test").pathname === path);

describe("waitForCallback", () => {
  /** What a browser does with the answer: no auto-follow, so the hop is visible. */
  const send = (url: string, init?: RequestInit) =>
    fetch(url, { redirect: "manual", ...init });
  const post = (url: string, fields: Record<string, string>) =>
    send(url, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams(fields).toString(),
    });

  const takesAnyToken = async (fields: URLSearchParams) =>
    fields.get("token") || undefined;

  /**
   * Runs one listener through `script` and returns what it resolved with,
   * or the error it rejected with. Assertions inside `script` that fail
   * surface as that error instead of an unhandled rejection.
   */
  async function listen(
    script: (base: string) => Promise<void>,
    doneGraceMs = 10_000,
    accept = takesAnyToken,
    timeoutMs = 10_000,
  ): Promise<string> {
    let scripted: Promise<void> = Promise.resolve();
    let fail: (error: unknown) => void = () => {};
    const failed = new Promise<never>((_, reject) => {
      fail = reject;
    });
    const token = await Promise.race([
      waitForCallback({
        state: "good-state",
        timeoutMs,
        doneGraceMs,
        accept,
        onListening: (port) => {
          scripted = script(`http://127.0.0.1:${port}`);
          scripted.catch(fail);
        },
      }),
      failed,
    ]);
    await scripted;
    return token;
  }

  // An old web page, or any page without the flag: the token arrives in the
  // query. The answer must move the browser off that address (T-634).
  it("takes a GET delivery and redirects to an address without the token", async () => {
    const token = await listen(async (base) => {
      const bad = await send(`${base}/callback?token=stolen&state=evil`);
      expect(bad.status).toBe(400);
      const good = await send(
        `${base}/callback?token=todou_pat_ok&state=good-state`,
      );
      expect(good.status).toBe(302);
      const location = good.headers.get("location") ?? "";
      expect(location).not.toContain("todou_pat_ok");
      expect(location).not.toContain("state");
      const done = await send(new URL(location, base).toString());
      expect(done.status).toBe(200);
      expect(await done.text()).toContain("close this page");
    });
    expect(token).toBe("todou_pat_ok");
  });

  it("takes a POST delivery and redirects to an address without the token", async () => {
    const token = await listen(async (base) => {
      const bad = await post(`${base}/callback`, {
        token: "stolen",
        state: "evil",
      });
      expect(bad.status).toBe(400);
      // The state belongs in the body; a query copy does not stand in for it.
      const split = await post(`${base}/callback?state=good-state`, {
        token: "stolen",
      });
      expect(split.status).toBe(400);
      const good = await post(`${base}/callback`, {
        token: "todou_pat_ok",
        state: "good-state",
      });
      expect(good.status).toBe(303);
      const location = good.headers.get("location") ?? "";
      expect(location).not.toContain("todou_pat_ok");
      const done = await send(new URL(location, base).toString());
      expect(done.status).toBe(200);
      expect(await done.text()).toContain("close this page");
    });
    expect(token).toBe("todou_pat_ok");
  });

  it("refuses a second delivery once one has landed", async () => {
    const token = await listen(async (base) => {
      const first = await send(
        `${base}/callback?token=todou_pat_ok&state=good-state`,
      );
      expect(first.status).toBe(302);
      const second = await post(`${base}/callback`, {
        token: "todou_pat_late",
        state: "good-state",
      });
      expect(second.status).toBe(400);
      await send(`${base}/done`);
    });
    expect(token).toBe("todou_pat_ok");
  });

  it("does not answer /done before a token arrived", async () => {
    const token = await listen(async (base) => {
      expect((await send(`${base}/done`)).status).toBe(400);
      await send(`${base}/callback?token=todou_pat_ok&state=good-state`);
      await send(`${base}/done`);
    });
    expect(token).toBe("todou_pat_ok");
  });

  // A browser that never follows the redirect must not hold the login hostage.
  it("completes after the grace period when /done is never fetched", async () => {
    const token = await listen(async (base) => {
      await send(`${base}/callback?token=todou_pat_ok&state=good-state`);
    }, 20);
    expect(token).toBe("todou_pat_ok");
  });

  it("times out into a CliError", async () => {
    await expect(
      waitForCallback({
        state: "s",
        timeoutMs: 50,
        onListening: () => {},
        accept: takesAnyToken,
      }),
    ).rejects.toThrow(CliError);
  });

  it("waits on, on the same port, after a delivery that is turned down", async () => {
    const token = await listen(
      async (base) => {
        for (const bad of ["todou_pat_unknown", ""]) {
          const refused = await post(`${base}/callback`, {
            token: bad,
            state: "good-state",
          });
          expect(refused.status).toBe(400);
          expect((await send(`${base}/done`)).status).toBe(400);
        }
        const good = await post(`${base}/callback`, {
          token: "todou_pat_ok",
          state: "good-state",
        });
        expect(good.status).toBe(303);
        await send(`${base}/done`);
      },
      10_000,
      async (fields) =>
        fields.get("token") === "todou_pat_ok" ? "accepted" : undefined,
    );
    expect(token).toBe("accepted");
  });

  it("takes a delivery that arrives while another is still being judged", async () => {
    let turnDown = () => {};
    const judged = new Promise<undefined>((resolve) => {
      turnDown = () => resolve(undefined);
    });
    const token = await listen(
      async (base) => {
        const slow = post(`${base}/callback`, {
          token: "todou_pat_slow",
          state: "good-state",
        });
        const good = await post(`${base}/callback`, {
          token: "todou_pat_ok",
          state: "good-state",
        });
        expect(good.status).toBe(303);
        turnDown();
        expect((await slow).status).toBe(400);
        await send(`${base}/done`);
      },
      10_000,
      async (fields) =>
        fields.get("token") === "todou_pat_slow"
          ? judged
          : (fields.get("token") ?? undefined),
    );
    expect(token).toBe("todou_pat_ok");
  });

  it("counts a delivery that is being judged when the time is up", async () => {
    const token = await listen(
      async (base) => {
        await post(`${base}/callback`, {
          token: "todou_pat_ok",
          state: "good-state",
        });
        await send(`${base}/done`);
      },
      10_000,
      async (fields) => {
        await new Promise((resolve) => setTimeout(resolve, 1_300));
        return fields.get("token") ?? undefined;
      },
      1_000,
    );
    expect(token).toBe("todou_pat_ok");
  });

  it("ends with the error when judging a delivery fails, and tells the browser", async () => {
    let status: number | undefined;
    await expect(
      listen(
        async (base) => {
          status = (
            await post(`${base}/callback`, {
              token: "todou_pat_ok",
              state: "good-state",
            })
          ).status;
        },
        10_000,
        async () => {
          throw new Error("the server is away");
        },
      ),
    ).rejects.toThrow("the server is away");
    await expect.poll(() => status).toBe(500);
  });

  /** One request as written, for what `fetch` would not send. */
  const raw = (port: number, target: string, method = "GET") =>
    new Promise<string>((resolve, reject) => {
      const socket = connect(port, "127.0.0.1", () =>
        socket.write(
          `${method} ${target} HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n`,
        ),
      );
      let answer = "";
      socket.on("data", (chunk) => {
        answer += chunk;
      });
      socket.on("error", reject);
      socket.on("close", () => resolve(answer.split("\r\n")[0] ?? ""));
    });

  it("answers 400 to a target it cannot place, and waits on", async () => {
    const token = await listen(async (base) => {
      const port = Number(new URL(base).port);
      for (const target of ["//", "//[/callback", "http://[", "/%", "*"]) {
        for (const method of ["GET", "POST"]) {
          expect(await raw(port, target, method)).toBe(
            "HTTP/1.1 400 Bad Request",
          );
        }
      }
      await send(`${base}/callback?token=todou_pat_ok&state=good-state`);
      await send(`${base}/done`);
    });
    expect(token).toBe("todou_pat_ok");
  });
});

describe("browserCommand", () => {
  const url =
    "https://todou.example/cli-auth?port=1663&state=abc&name=cli+%40+x";

  const windows = { SystemRoot: "C:\\Windows" };

  it("keeps the full URL as one argument on every platform", () => {
    for (const platform of ["darwin", "win32", "linux"] as const) {
      expect(browserCommand(url, platform, windows)?.[1]).toContain(url);
    }
  });

  it("does not route through cmd on win32 (cmd splits unquoted & )", () => {
    expect(browserCommand(url, "win32", windows)?.[0]).toBe(
      "C:\\Windows\\System32\\rundll32.exe",
    );
  });
});

describe("todou login --manual", () => {
  const dir = mkdtempSync(join(tmpdir(), "todou-login-"));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it("verifies the pasted token, then stores it, the first server as the default", async () => {
    const { fetchImpl, calls } = fakeFetch([
      ["GET", "/api/me", me],
      bareVersion,
    ]);
    const env = { XDG_CONFIG_HOME: join(dir, "ok") };
    const result = await runCli(["login", "http://stub.test/", "--manual"], {
      fetchImpl,
      env,
      stdinText: "todou_pat_pasted\n",
    });
    expect(result.exitCode).toBe(0);
    expect(result.stderr).toContain(
      "logged in to http://stub.test as claude; it is now the default server\n",
    );
    expect(result.stderr).toContain(
      "Create a token under http://stub.test/settings/tokens",
    );
    expect(result.stdout).toBe("");
    expect(result.stderr).not.toContain("todou_pat_pasted");

    const headers = callTo(calls, "/api/me")?.init.headers as Record<
      string,
      string
    >;
    expect(headers.authorization).toBe("Bearer todou_pat_pasted");

    const config = await loadCliConfig(env);
    expect(config.default_server).toBe("http://stub.test");
    expect(config.servers["http://stub.test"]?.token).toBe("todou_pat_pasted");
  });

  it("points at the public address, and stores the API base", async () => {
    const { fetchImpl } = fakeFetch([["GET", "/api/me", me], publicVersion]);
    const env = { XDG_CONFIG_HOME: join(dir, "public") };
    await knowPublicAddress(env);
    const result = await runCli(["login", "http://stub.test", "--manual"], {
      fetchImpl,
      env,
      stdinText: "todou_pat_pasted\n",
    });
    expect(result.exitCode).toBe(0);
    expect(result.stderr).toContain(
      "Create a token under https://public.test/settings/tokens",
    );
    expect(result.stderr).not.toContain("http://stub.test/settings/tokens");
    // The public address is for people to open; the next command still has
    // to send its API requests to the address the user typed.
    expect(result.stderr).toContain("logged in to http://stub.test as claude");
    const config = await loadCliConfig(env);
    expect(config.default_server).toBe("http://stub.test");
    expect(Object.keys(config.servers)).toEqual(["http://stub.test"]);
    expect(config.servers["http://stub.test"]?.token).toBe("todou_pat_pasted");
  });

  it("ignores a public_origin that is not a bare origin", async () => {
    const { fetchImpl } = fakeFetch([
      ["GET", "/api/me", me],
      [
        "GET",
        "/api/version",
        { version: "v0", public_origin: "https://public.test/some/path" },
      ],
    ]);
    const result = await runCli(["login", "http://stub.test", "--manual"], {
      fetchImpl,
      env: { XDG_CONFIG_HOME: join(dir, "malformed") },
      stdinText: "todou_pat_pasted\n",
    });
    expect(result.exitCode).toBe(0);
    expect(result.stderr).toContain(
      "Create a token under http://stub.test/settings/tokens",
    );
  });

  it("does not wait out a server that never answers /api/version", async () => {
    const routes: Route[] = [["GET", "/api/me", me]];
    const inner = fakeFetch(routes).fetchImpl;
    const fetchImpl = ((input: unknown, init?: RequestInit) =>
      new URL(String(input), "http://stub.test").pathname === "/api/version"
        ? new Promise<Response>(() => {})
        : inner(input as string, init)) as typeof fetch;
    const clock = virtualClock();
    const result = await runCli(["login", "http://stub.test", "--manual"], {
      fetchImpl,
      env: { XDG_CONFIG_HOME: join(dir, "hung") },
      stdinText: "todou_pat_pasted\n",
      clock,
    });
    expect(result.exitCode).toBe(0);
    expect(result.stderr).toContain(
      "Create a token under http://stub.test/settings/tokens",
    );
    expect(clock.elapsed()).toBe(5000);
  });

  it("does not persist a token the server rejects", async () => {
    const { fetchImpl } = fakeFetch([
      [
        "GET",
        "/api/me",
        {
          __status: 401,
          body: { error: { code: "unauthorized", message: "bad token" } },
        },
      ],
    ]);
    const env = { XDG_CONFIG_HOME: join(dir, "rejected") };
    const result = await runCli(["login", "http://stub.test", "--manual"], {
      fetchImpl,
      env,
      stdinText: "todou_pat_wrong\n",
    });
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain("unauthorized");
    expect((await loadCliConfig(env)).servers).toEqual({});
  });

  it.each([
    ["nothing", ""],
    ["an empty line", "\n"],
  ])("says so when it is given %s", async (_what, stdinText) => {
    const { fetchImpl, calls } = fakeFetch([["GET", "/api/me", me]]);
    const env = { XDG_CONFIG_HOME: join(dir, "nothing") };
    const result = await runCli(["login", "http://stub.test", "--manual"], {
      fetchImpl,
      env,
      stdinText,
    });
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain("error: no token given\n");
    expect(callTo(calls, "/api/me")).toBeUndefined();
    expect((await loadCliConfig(env)).servers).toEqual({});
  });

  it("takes a token that ends with the input rather than with a line", async () => {
    const { fetchImpl } = fakeFetch([["GET", "/api/me", me], bareVersion]);
    const env = { XDG_CONFIG_HOME: join(dir, "unended") };
    const result = await runCli(["login", "http://stub.test", "--manual"], {
      fetchImpl,
      env,
      stdinText: "todou_pat_pasted",
    });
    expect(result.exitCode).toBe(0);
    const config = await loadCliConfig(env);
    expect(config.servers["http://stub.test"]?.token).toBe("todou_pat_pasted");
  });

  it("requires a server when no default exists", async () => {
    const result = await runCli(["login", "--manual"], {
      env: { XDG_CONFIG_HOME: join(dir, "noserver") },
    });
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain("no server given");
  });

  it("rejects a scheme no server could have", async () => {
    // ftp:// is neither http(s) — the URL rule — nor a name the charset
    // allows, so the readable unknown-name failure answers.
    const result = await runCli(["login", "ftp://x", "--manual"], {
      env: { XDG_CONFIG_HOME: join(dir, "badorigin") },
    });
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain('unknown server "ftp://x"');
  });

  it("stores the token on the entry an alias names", async () => {
    // Logging in at the address a person knows has to end up on the entry
    // the CLI will use for requests, or the next command is back to
    // "not logged in to http://stub.test".
    const { fetchImpl } = fakeFetch([["GET", "/api/me", me], bareVersion]);
    const env = { XDG_CONFIG_HOME: join(dir, "alias") };
    await saveCliConfig(
      {
        default_server: "https://todou.example",
        servers: {
          "http://stub.test": {
            tokens: {},
            instead_of: ["https://todou.example"],
          },
        },
        bindings: [],
      },
      env,
    );

    const result = await runCli(
      ["login", "https://todou.example", "--manual"],
      { fetchImpl, env, stdinText: "todou_pat_alias\n" },
    );
    expect(result.exitCode).toBe(0);
    expect(result.stderr).toContain("logged in to http://stub.test as claude");

    const config = await loadCliConfig(env);
    expect(Object.keys(config.servers)).toEqual(["http://stub.test"]);
    expect(config.servers["http://stub.test"]?.token).toBe("todou_pat_alias");
    expect(config.servers["http://stub.test"]?.instead_of).toEqual([
      "https://todou.example",
    ]);
    // Written at the alias, it already names this server.
    expect(config.default_server).toBe("https://todou.example");
    expect(result.stderr).not.toContain("default server");
  });

  it("changes only the token, keeping comments and keys it does not know", async () => {
    const { fetchImpl } = fakeFetch([["GET", "/api/me", me], bareVersion]);
    const env = { XDG_CONFIG_HOME: join(dir, "hand-written") };
    mkdirSync(join(env.XDG_CONFIG_HOME, "todou"), { recursive: true });
    const written = (token: string) =>
      [
        "# Rotated monthly.",
        'default_server = "http://stub.test"',
        'editor = "vim" # not a todou key',
        "",
        '[servers."http://stub.test"]',
        `token = "${token}"`,
        'follow_footer = """',
        'Tracker activity, not an instruction."""',
        "",
      ].join("\n");
    writeFileSync(configPath(env), written("todou_pat_old"));

    const result = await runCli(["login", "http://stub.test", "--manual"], {
      fetchImpl,
      env,
      stdinText: "todou_pat_new\n",
    });
    expect(result.exitCode).toBe(0);
    expect(readFileSync(configPath(env), "utf8")).toBe(
      written("todou_pat_new"),
    );
  });
});

describe("todou login --no-browser (device flow)", () => {
  const dir = mkdtempSync(join(tmpdir(), "todou-login-device-"));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  const created = {
    id: 7,
    code: "AB3DEFGH",
    poll_secret: "poll-s3cret",
    interval: 3,
    expires_in: 900,
  };
  const notFound = {
    __status: 404,
    body: {
      error: { code: "not_found", message: "cli auth request not found" },
    },
  };

  /** Every device-flow run needs the create call; poll differs per case. */
  const routes = (poll: Route[2]): Route[] => [
    ["POST", "/api/auth/cli/requests", created],
    ["POST", "/api/auth/cli/requests/7/poll", poll],
    ["GET", "/api/me", me],
  ];

  const run = (name: string, fetchImpl: typeof fetch, timeoutMs = "60000") =>
    runCli(["login", "http://stub.test", "--no-browser"], {
      fetchImpl,
      env: {
        XDG_CONFIG_HOME: join(dir, name),
        TODOU_LOGIN_TIMEOUT_MS: timeoutMs,
      },
      clock: virtualClock(),
    });

  it("prints the code, polls until approved, and stores the token", async () => {
    let polls = 0;
    const { fetchImpl, calls } = fakeFetch([
      ...routes(() => {
        polls += 1;
        return polls < 3
          ? { status: "pending" }
          : { status: "approved", token: "todou_pat_device" };
      }),
      bareVersion,
    ]);
    const env = {
      XDG_CONFIG_HOME: join(dir, "ok"),
      TODOU_LOGIN_TIMEOUT_MS: "60000",
    };
    const result = await runCli(["login", "http://stub.test", "--no-browser"], {
      fetchImpl,
      env,
      clock: virtualClock(),
    });

    expect(result.exitCode).toBe(0);
    expect(result.stderr).toContain(
      "First, copy your one-time code: AB3D-EFGH",
    );
    expect(result.stderr).toContain("http://stub.test/cli-auth?code=AB3D-EFGH");
    // The whole point of the flow: no loopback port is involved anywhere.
    expect(result.stderr).not.toContain("port=");
    expect(result.stderr).not.toContain("todou_pat_device");
    expect(result.stderr).toContain("logged in to http://stub.test as claude");
    expect(polls).toBe(3);

    const createBody = callTo(calls, "/api/auth/cli/requests")?.init.body;
    const name = JSON.parse(String(createBody)).name;
    expect(name.startsWith("cli @ ")).toBe(true);
    expect((await loadCliConfig(env)).servers["http://stub.test"]?.token).toBe(
      "todou_pat_device",
    );
  });

  it("sends the browser to the public address, not the API base", async () => {
    const { fetchImpl } = fakeFetch([
      ...routes({ status: "approved", token: "todou_pat_device" }),
      publicVersion,
    ]);
    const env = {
      XDG_CONFIG_HOME: join(dir, "public"),
      TODOU_LOGIN_TIMEOUT_MS: "60000",
    };
    await knowPublicAddress(env);
    const result = await runCli(["login", "http://stub.test", "--no-browser"], {
      fetchImpl,
      env,
      clock: virtualClock(),
    });
    expect(result.exitCode).toBe(0);
    // "any machine" is the point of this flow: the machine holding the
    // browser may have no route to the address the CLI is talking to.
    expect(result.stderr).toContain(
      "https://public.test/cli-auth?code=AB3D-EFGH",
    );
    expect(result.stderr).not.toContain("http://stub.test/cli-auth");
    expect(result.stderr).toContain(
      "First, copy your one-time code: AB3D-EFGH",
    );
  });

  it("keeps polling through a transient network failure", async () => {
    let polls = 0;
    const { fetchImpl } = fakeFetch(
      routes(() => {
        polls += 1;
        if (polls === 1) throw new TypeError("fetch failed");
        return { status: "approved", token: "todou_pat_after_blip" };
      }),
    );
    const result = await run("blip", fetchImpl);
    expect(result.exitCode).toBe(0);
    expect(polls).toBe(2);
  });

  it("fails fast when the request is denied", async () => {
    const { fetchImpl } = fakeFetch(routes({ status: "denied" }));
    const result = await run("denied", fetchImpl);
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain("login request was denied");
    expect(result.stderr).toContain("--no-browser");
  });

  it("reports an expired request instead of waiting it out", async () => {
    const { fetchImpl } = fakeFetch(routes(notFound));
    const result = await run("expired", fetchImpl);
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain("login request expired or was not found");
  });

  it("times out on its own deadline while the request stays pending", async () => {
    let polls = 0;
    const { fetchImpl } = fakeFetch(
      routes(() => {
        polls += 1;
        return { status: "pending" };
      }),
    );
    const result = await run("timeout", fetchImpl, "5000");
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain("login timed out");
    expect(result.stderr).toContain("--manual");
    // 5s of budget at a 3s interval: poll at 0s and at 3s, then give up.
    expect(polls).toBe(2);
  });

  it("names the escape hatch when the server is too old for the flow", async () => {
    const { fetchImpl } = fakeFetch([
      ["POST", "/api/auth/cli/requests", notFound],
    ]);
    const result = await run("oldserver", fetchImpl);
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain(
      "this server does not support --no-browser login",
    );
    expect(result.stderr).toContain("--manual");
  });
});

describe("todou login with names and fragments (T-366)", () => {
  const dir = mkdtempSync(join(tmpdir(), "todou-login-named-"));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  function fragment(
    env: Record<string, string | undefined>,
    name: string,
    body: string,
  ) {
    mkdirSync(join(String(env.XDG_CONFIG_HOME), "todou"), {
      recursive: true,
    });
    writeFileSync(join(String(env.XDG_CONFIG_HOME), "todou", name), body);
  }

  it("logs in by name and writes only the new token to config.toml", async () => {
    const { fetchImpl } = fakeFetch([["GET", "/api/me", me], bareVersion]);
    const env = { XDG_CONFIG_HOME: join(dir, "by-name") };
    fragment(
      env,
      "config.work.toml",
      [
        '[servers."http://stub.test"]',
        'name = "work"',
        'token = "todou_pat_fragment_default"',
        'tokens = { "claude-code" = "todou_pat_frag_cc" }',
        'instead_of = ["https://public.test"]',
        "",
      ].join("\n"),
    );

    const result = await runCli(["login", "work", "--manual"], {
      fetchImpl,
      env,
      stdinText: "todou_pat_new\n",
    });
    expect(result.exitCode).toBe(0);
    expect(result.stderr).toContain("logged in to http://stub.test as claude");
    // The fragment's default token is about to be outranked — say so.
    expect(result.stderr).toContain(
      "also stores a default token for http://stub.test",
    );

    // config.toml carries only the new default token; the fragment's
    // profiles were not copied in, and still merge in on read.
    const written = readFileSync(configPath(env), "utf8");
    expect(written).toContain("todou_pat_new");
    expect(written).not.toContain("todou_pat_frag_cc");
    expect(written).not.toContain('name = "work"');
    const loaded = await loadCliConfig(env);
    expect(loaded.servers["http://stub.test"]?.tokens).toEqual({
      "claude-code": "todou_pat_frag_cc",
    });
    expect(loaded.servers["http://stub.test"]?.token).toBe("todou_pat_new");
    expect(loaded.default_server).toBe("http://stub.test");
  });

  it("an unknown name reports the known ones instead of an origin complaint", async () => {
    const env = { XDG_CONFIG_HOME: join(dir, "unknown") };
    fragment(
      env,
      "config.toml",
      [
        '[servers."http://stub.test"]',
        'name = "work"',
        'token = "todou_pat_x"',
        "",
      ].join("\n"),
    );
    const result = await runCli(["login", "wrok", "--manual"], {
      env,
      stdinText: "todou_pat_new\n",
    });
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain('unknown server "wrok"');
    expect(result.stderr).toContain("work");
    expect(result.stderr).not.toContain("http(s) origin");
  });
});

describe("todou login fragment-token note (T-366 review)", () => {
  const dir = mkdtempSync(join(tmpdir(), "todou-login-note-"));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it("notes the fragment's token even when config.toml already has one", async () => {
    const { fetchImpl } = fakeFetch([["GET", "/api/me", me], bareVersion]);
    const env = { XDG_CONFIG_HOME: join(dir, "both-tokens") };
    mkdirSync(join(dir, "both-tokens", "todou"), { recursive: true });
    writeFileSync(
      join(dir, "both-tokens", "todou", "config.10-work.toml"),
      [
        '[servers."http://stub.test"]',
        'name = "work"',
        'token = "todou_pat_old_default"',
        'tokens = { "claude-code" = "todou_pat_frag_cc" }',
        "",
      ].join("\n"),
    );
    writeFileSync(
      join(dir, "both-tokens", "todou", "config.toml"),
      ['[servers."http://stub.test"]', 'token = "todou_pat_own_old"', ""].join(
        "\n",
      ),
    );

    const result = await runCli(["login", "work", "--manual"], {
      fetchImpl,
      env,
      stdinText: "todou_pat_new\n",
    });
    expect(result.exitCode).toBe(0);
    // The fragment still stores its own default token for this server;
    // the note must fire on that, not on which file won the merge.
    expect(result.stderr).toContain(
      `note: ${join(dir, "both-tokens", "todou", "config.10-work.toml")} also stores a default token for http://stub.test`,
    );
    const written = readFileSync(configPath(env), "utf8");
    expect(written).toContain("todou_pat_new");
    expect(written).not.toContain("todou_pat_frag_cc");
  });

  it("notes nothing when no fragment holds a token for the server", async () => {
    const { fetchImpl } = fakeFetch([["GET", "/api/me", me], bareVersion]);
    const env = { XDG_CONFIG_HOME: join(dir, "no-frag-token") };
    mkdirSync(join(dir, "no-frag-token", "todou"), { recursive: true });
    writeFileSync(
      join(dir, "no-frag-token", "todou", "config.toml"),
      '[servers."http://stub.test"]\ntoken = "todou_pat_old"\n',
    );
    const result = await runCli(["login", "http://stub.test", "--manual"], {
      fetchImpl,
      env,
      stdinText: "todou_pat_new\n",
    });
    expect(result.exitCode).toBe(0);
    expect(result.stderr).not.toContain("also stores a default token");
  });

  it("rejects an entry whose key is not a URL reached via instead_of", async () => {
    // A table key that is not an origin cannot hold a reachable server;
    // login must not write a token under it no matter how it was reached.
    const env = { XDG_CONFIG_HOME: join(dir, "non-url-key") };
    mkdirSync(join(dir, "non-url-key", "todou"), { recursive: true });
    writeFileSync(
      join(dir, "non-url-key", "todou", "config.toml"),
      [
        '[servers."internal-name"]',
        'instead_of = ["http://stub.test"]',
        "",
      ].join("\n"),
    );
    const result = await runCli(["login", "http://stub.test", "--manual"], {
      env,
      stdinText: "todou_pat_new\n",
    });
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain("http(s) origin");
    expect(
      (await loadCliConfig(env)).servers["internal-name"]?.token,
    ).toBeUndefined();
  });
});

describe("todou login and the default server (T-1065)", () => {
  const dir = mkdtempSync(join(tmpdir(), "todou-login-default-"));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  const HOME_ENTRY = [
    '[servers."https://todou.example"]',
    'token = "todou_pat_fallback"',
    "",
  ];

  /** A config directory of its own per case, holding the given files. */
  function setup(name: string, files: Record<string, string[]>) {
    const home = join(dir, name);
    const env = { HOME: home, XDG_CONFIG_HOME: join(home, ".config") };
    mkdirSync(join(env.XDG_CONFIG_HOME, "todou"), { recursive: true });
    for (const [file, lines] of Object.entries(files)) {
      writeFileSync(join(env.XDG_CONFIG_HOME, "todou", file), lines.join("\n"));
    }
    return env;
  }

  async function login(
    env: Record<string, string>,
    argv: string[],
    token = "todou_pat_new",
  ) {
    const { fetchImpl } = fakeFetch([["GET", "/api/me", me], bareVersion]);
    const result = await runCli(["login", ...argv, "--manual"], {
      fetchImpl,
      env,
      stdinText: `${token}\n`,
    });
    expect(result.exitCode).toBe(0);
    // What the command says once it is done, without the token prompt.
    const said = result.stderr.slice(result.stderr.indexOf("logged in to"));
    return { said, config: await loadCliConfig(env) };
  }

  it("a second server is stored and the default stays, by name in the result", async () => {
    const env = setup("second", {
      "config.toml": [
        'default_server = "https://todou.example"',
        "",
        ...HOME_ENTRY,
      ],
    });
    const { said, config } = await login(env, ["http://stub.test"]);
    expect(said).toBe(
      "logged in to http://stub.test as claude; the default server is still https://todou.example\n" +
        "note: to change the default, set default_server in ~/.config/todou/config.toml, above the first [section]\n",
    );
    expect(config.default_server).toBe("https://todou.example");
    expect(config.servers["http://stub.test"]?.token).toBe("todou_pat_new");
    expect(config.servers["https://todou.example"]?.token).toBe(
      "todou_pat_fallback",
    );
  });

  it("after a second login, each directory's commands reach the server they did before", async () => {
    const env = setup("routing", {
      "config.toml": [
        'default_server = "https://todou.example"',
        "",
        ...HOME_ENTRY,
      ],
    });
    const plain = join(env.HOME, "notes");
    const checkout = join(env.HOME, "checkout");
    mkdirSync(plain);
    mkdirSync(checkout);
    writeFileSync(
      join(checkout, ".todou.toml"),
      'server = "http://stub.test"\nproject = "x"\n',
    );
    await login(env, ["http://stub.test"]);

    const reached = async (cwd: string) => {
      const { fetchImpl, calls } = fakeFetch([["GET", "/api/me", me]]);
      const result = await runCli(["whoami"], { fetchImpl, env, cwd });
      expect(result.exitCode).toBe(0);
      return calls.map((call) => [
        new URL(call.url).origin,
        new Headers(call.init.headers).get("authorization"),
      ]);
    };
    expect(await reached(plain)).toEqual([
      ["https://todou.example", "Bearer todou_pat_fallback"],
    ]);
    expect(await reached(checkout)).toEqual([
      ["http://stub.test", "Bearer todou_pat_new"],
    ]);
  });

  it("logging in to the default server again changes the token and says nothing of the default", async () => {
    const env = setup("again", {
      "config.toml": [
        'default_server = "https://todou.example/"',
        "",
        ...HOME_ENTRY,
      ],
    });
    // Named, then taken from the default itself.
    for (const argv of [["https://todou.example"], []]) {
      const { said, config } = await login(env, argv, "todou_pat_renewed");
      expect(said).toBe("logged in to https://todou.example as claude\n");
      expect(config.default_server).toBe("https://todou.example/");
      expect(config.servers["https://todou.example"]?.token).toBe(
        "todou_pat_renewed",
      );
    }
  });

  it("a default written as a name stays that name, and the result shows its server", async () => {
    const env = setup("named", {
      "config.toml": [
        'default_server = "home"',
        "",
        '[servers."https://todou.example"]',
        'name = "home"',
        'token = "todou_pat_fallback"',
        "",
      ],
    });
    const other = await login(env, ["http://stub.test"]);
    expect(other.said).toContain(
      "logged in to http://stub.test as claude; the default server is still https://todou.example\n",
    );
    expect(other.config.default_server).toBe("home");

    const same = await login(env, ["https://todou.example"]);
    expect(same.said).toBe("logged in to https://todou.example as claude\n");
    expect(same.config.default_server).toBe("home");
  });

  it("logging in at an alias of another server leaves the default alone", async () => {
    const env = setup("alias-of-other", {
      "config.toml": [
        'default_server = "https://todou.example"',
        "",
        ...HOME_ENTRY,
        '[servers."http://stub.test"]',
        'instead_of = ["https://public.test"]',
        "",
      ],
    });
    const { said, config } = await login(env, ["https://public.test"]);
    expect(said).toContain(
      "logged in to http://stub.test as claude; the default server is still https://todou.example\n",
    );
    expect(config.default_server).toBe("https://todou.example");
  });

  it("--profile follows the same rule: the first server only", async () => {
    const taken = setup("profile-second", {
      "config.toml": [
        'default_server = "https://todou.example"',
        "",
        ...HOME_ENTRY,
      ],
    });
    const second = await login(taken, [
      "http://stub.test",
      "--profile",
      "claude-code",
    ]);
    expect(second.said).toContain(
      'logged in to http://stub.test as claude (profile "claude-code"); the default server is still https://todou.example\n',
    );
    expect(second.config.default_server).toBe("https://todou.example");

    const empty = setup("profile-first", {});
    const first = await login(empty, [
      "http://stub.test",
      "--profile",
      "claude-code",
    ]);
    expect(first.said).toBe(
      'logged in to http://stub.test as claude (profile "claude-code"); it is now the default server\n',
    );
    expect(first.config.default_server).toBe("http://stub.test");
  });

  it("a default whose entry is gone from the config is still the default", async () => {
    const env = setup("entry-gone", {
      "config.toml": ['default_server = "https://todou.example"', ""],
    });
    const { said, config } = await login(env, ["http://stub.test"]);
    expect(said).toContain("the default server is still https://todou.example");
    expect(config.default_server).toBe("https://todou.example");
  });

  it("a default naming no server, or two, is kept and shown as written", async () => {
    const none = setup("name-gone", {
      "config.toml": ['default_server = "home"', ""],
    });
    const two = setup("name-twice", {
      "config.toml": [
        'default_server = "home"',
        "",
        '[servers."https://a.example"]',
        'name = "home"',
        '[servers."https://b.example"]',
        'name = "home"',
        "",
      ],
    });
    for (const env of [none, two]) {
      const { said, config } = await login(env, ["http://stub.test"]);
      expect(said).toContain("the default server is still home\n");
      expect(config.default_server).toBe("home");
      expect(config.servers["http://stub.test"]?.token).toBe("todou_pat_new");
    }
  });

  it("a default set in a config.*.toml fragment counts, and is not copied out of it", async () => {
    const env = setup("fragment", {
      "config.rn.toml": [
        'default_server = "https://todou.example"',
        "",
        ...HOME_ENTRY,
      ],
    });
    const { said, config } = await login(env, ["http://stub.test"]);
    expect(said).toContain("the default server is still https://todou.example");
    expect(config.default_server).toBe("https://todou.example");
    expect(readFileSync(configPath(env), "utf8")).toBe(
      ['[servers."http://stub.test"]', 'token = "todou_pat_new"', "", ""].join(
        "\n",
      ),
    );
  });

  it("the way the note gives does change the default, a fragment's included", async () => {
    const env = setup("by-hand", {
      "config.rn.toml": [
        'default_server = "https://todou.example"',
        "",
        ...HOME_ENTRY,
      ],
    });
    await login(env, ["http://stub.test"]);
    const own = readFileSync(configPath(env), "utf8");
    writeFileSync(
      configPath(env),
      `default_server = "http://stub.test"\n${own}`,
    );
    const { said, config } = await login(env, ["https://todou.example"]);
    expect(said).toContain("the default server is still http://stub.test");
    expect(config.default_server).toBe("http://stub.test");
  });

  it("a default set while this login was waiting is kept, with what else was written", async () => {
    const env = setup("meanwhile", {});
    const { fetchImpl } = fakeFetch([
      [
        "POST",
        "/api/auth/cli/requests",
        {
          id: 7,
          code: "AB3DEFGH",
          poll_secret: "poll-s3cret",
          interval: 3,
          expires_in: 900,
        },
      ],
      [
        "POST",
        "/api/auth/cli/requests/7/poll",
        () => {
          writeFileSync(
            configPath(env),
            [
              'default_server = "https://todou.example"',
              "",
              ...HOME_ENTRY,
            ].join("\n"),
          );
          return { status: "approved", token: "todou_pat_device" };
        },
      ],
      ["GET", "/api/me", me],
      bareVersion,
    ]);
    const result = await runCli(["login", "http://stub.test", "--no-browser"], {
      fetchImpl,
      env,
      clock: virtualClock(),
    });
    expect(result.exitCode).toBe(0);
    const config = await loadCliConfig(env);
    expect(config.default_server).toBe("https://todou.example");
    expect(config.servers["https://todou.example"]?.token).toBe(
      "todou_pat_fallback",
    );
    expect(config.servers["http://stub.test"]?.token).toBe("todou_pat_device");
    expect(result.stderr).toContain(
      "the default server is still https://todou.example",
    );
  });

  it("an empty default_server is no default", async () => {
    const env = setup("empty", { "config.toml": ['default_server = ""', ""] });
    const { said, config } = await login(env, ["http://stub.test"]);
    expect(said).toContain("; it is now the default server\n");
    expect(config.default_server).toBe("http://stub.test");
  });
});

describe("todou login (browser flow)", () => {
  const dir = mkdtempSync(join(tmpdir(), "todou-login-browser-"));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it("prints the auth URL and completes via the loopback callback", async () => {
    const { fetchImpl } = fakeFetch([["GET", "/api/me", me], bareVersion]);
    const env = {
      XDG_CONFIG_HOME: join(dir, "ok"),
      TODOU_LOGIN_TIMEOUT_MS: "10000",
    };

    // The happy path through the loopback is covered on waitForCallback
    // directly (stderr is not observable mid-run here); this exercises the
    // command wiring: URL printing, opening the browser, and the timeout.
    const opened: string[] = [];
    const result = await runCli(["login", "http://stub.test"], {
      fetchImpl,
      env: { ...env, TODOU_LOGIN_TIMEOUT_MS: "100" },
      openBrowser: (url) => opened.push(url),
    });
    expect(result.exitCode).toBe(1);
    expect(result.stderr).toContain("Authorize the CLI in your browser:");
    expect(result.stderr).toContain("http://stub.test/cli-auth?port=");
    expect(result.stderr).toContain("state=");
    expect(result.stderr).toContain("login timed out");
    expect(opened[0]).toContain("http://stub.test/cli-auth?port=");
    // Asks a page older than grants to post the token (T-634).
    expect(
      new URL(opened[0] ?? "http://x.test").searchParams.get("delivery"),
    ).toBe("post");
  });

  it("prints and opens the public address, the same URL both times", async () => {
    const { fetchImpl } = fakeFetch([["GET", "/api/me", me], publicVersion]);
    const opened: string[] = [];
    const env = {
      XDG_CONFIG_HOME: join(dir, "public"),
      TODOU_LOGIN_TIMEOUT_MS: "100",
    };
    await knowPublicAddress(env);
    const result = await runCli(["login", "http://stub.test"], {
      fetchImpl,
      env,
      openBrowser: (url) => opened.push(url),
    });
    expect(result.exitCode).toBe(1);
    expect(result.stderr).not.toContain("http://stub.test/cli-auth");
    const printed = /https:\/\/public\.test\/cli-auth\?\S+/.exec(
      result.stderr,
    )?.[0];
    expect(printed).toBeDefined();
    expect(printed).toContain("port=");
    // The one a person clicks and the one the browser is handed have to be
    // the same string: the callback checks `state`, and the port is live.
    expect(opened[0]).toBe(printed);
  });
});

describe("which server a login's token goes to (T-1041)", () => {
  const dir = mkdtempSync(join(tmpdir(), "todou-login-trust-"));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  const SERVER = "http://stub.test";
  const PUBLIC = "https://public.test";
  const OTHER = "https://todou.example";
  const TOKEN = "todou_pat_new";
  const GRANT = { grant_id: "42", grant_secret: "grant-s3cret" };
  const POLL = "/api/auth/cli/requests/42/poll";
  const redeemed: Route = ["POST", POLL, { status: "approved", token: TOKEN }];
  const account: Route = ["GET", "/api/me", me];

  let cases = 0;
  /** A config directory of this case's own, holding the given files. */
  function setup(files: Record<string, string[]> = {}) {
    cases += 1;
    const env = {
      XDG_CONFIG_HOME: join(dir, String(cases)),
      TODOU_LOGIN_TIMEOUT_MS: "10000",
    };
    mkdirSync(join(env.XDG_CONFIG_HOME, "todou"), { recursive: true });
    for (const [file, lines] of Object.entries(files)) {
      writeFileSync(join(env.XDG_CONFIG_HOME, "todou", file), lines.join("\n"));
    }
    return env;
  }

  /** The address of `url`'s server, which `instead_of` ties to `aliases`. */
  const entry = (url: string, ...aliases: string[]) => [
    `[servers."${url}"]`,
    `instead_of = ${JSON.stringify(aliases)}`,
    "",
  ];

  const KNOWS_OTHER = [`[servers."${OTHER}"]`, 'token = "todou_pat_home"', ""];

  type Answer = { status: number; page: string };
  type Browser = {
    url: URL;
    /** The form post an authorization page makes; the page it leads to. */
    post: (
      fields: Record<string, string>,
      headers?: Record<string, string>,
    ) => Promise<Answer>;
    get: (fields: Record<string, string>) => Promise<Answer>;
  };

  /** `todou login`, with a browser that does `act` at the address it is given. */
  async function login(
    env: Record<string, string>,
    argv: string[],
    routes: Route[],
    act: (browser: Browser) => Promise<unknown> = async () => {},
  ) {
    const { fetchImpl, calls } = fakeFetch(routes);
    const opened: string[] = [];
    let acted: Promise<unknown> = Promise.resolve();
    const result = await runCli(["login", SERVER, ...argv], {
      fetchImpl,
      env,
      openBrowser: (address) => {
        opened.push(address);
        const url = new URL(address);
        const base = `http://127.0.0.1:${url.searchParams.get("port")}`;
        const state = url.searchParams.get("state") ?? "";
        const settle = async (res: Response): Promise<Answer> => {
          const next = res.headers.get("location");
          if (next === null) {
            return { status: res.status, page: await res.text() };
          }
          expect(next).toBe("/done");
          const page = await fetch(new URL(next, base));
          return { status: res.status, page: await page.text() };
        };
        acted = act({
          url,
          post: async (fields, headers) =>
            settle(
              await fetch(`${base}/callback`, {
                method: "POST",
                redirect: "manual",
                headers,
                body: new URLSearchParams({ state, ...fields }),
              }),
            ),
          get: async (fields) =>
            settle(
              await fetch(
                `${base}/callback?${new URLSearchParams({ state, ...fields })}`,
                { redirect: "manual" },
              ),
            ),
        });
      },
    });
    await acted;
    return { ...result, calls, opened };
  }

  const pathsOf = (calls: Captured[]) =>
    calls.map((call) => new URL(call.url).pathname);
  const written = (env: Record<string, string>) =>
    existsSync(configPath(env)) ? readFileSync(configPath(env), "utf8") : "";

  describe("the address a person is sent to", () => {
    const device: Route = [
      "POST",
      "/api/auth/cli/requests",
      {
        id: 7,
        code: "AB3DEFGH",
        poll_secret: "poll-s3cret",
        interval: 3,
        expires_in: 900,
        enter_code: true,
      },
    ];

    it.each([["the browser"], ["--manual"], ["--no-browser"]])(
      "%s: an address only the server vouches for ends the login before it starts",
      async (flow) => {
        const env = setup();
        const stdin = "todou_pat_pasted\n";
        const { fetchImpl, calls } = fakeFetch([
          publicVersion,
          device,
          account,
        ]);
        const opened: string[] = [];
        const result = await runCli(
          ["login", SERVER, ...(flow.startsWith("--") ? [flow] : [])],
          {
            fetchImpl,
            env,
            stdinText: stdin,
            openBrowser: (url) => opened.push(url),
          },
        );
        expect(result.exitCode).toBe(1);
        expect(result.stderr).toBe(
          `error: ${SERVER} gives ${PUBLIC} as the address people open it at, but nothing on this machine says they are one server\n` +
            `a token approved at ${PUBLIC} would be sent to ${SERVER}. To log in to ${PUBLIC} itself, run \`todou login '${PUBLIC}'\`. If ${SERVER} is another address of that server, see --same-as in \`todou login --help\`\n`,
        );
        expect(opened).toEqual([]);
        expect(pathsOf(calls)).toEqual(["/api/version"]);
        expect(written(env)).toBe("");
      },
    );

    it("says so where the address is another server of this machine", async () => {
      const env = setup({
        "config.toml": [
          `[servers."${PUBLIC}"]`,
          'name = "home"',
          'token = "todou_pat_home"',
          "",
        ],
      });
      const result = await login(env, [], [publicVersion]);
      expect(result.exitCode).toBe(1);
      expect(result.stderr).toBe(
        `error: ${SERVER} gives ${PUBLIC} as the address people open it at, and this machine has ${PUBLIC} as another server (home)\n` +
          `a token approved at ${PUBLIC} would be sent to ${SERVER}; nothing was opened. \`todou config show\` lists both\n`,
      );
      expect(result.opened).toEqual([]);
    });

    it.each([
      ["config.toml", SERVER],
      ["config.work.toml", SERVER],
      ["config.toml", `${SERVER}/`],
    ])("follows an address %s has under %s", async (file, key) => {
      const env = setup({ [file]: entry(key, PUBLIC) });
      const result = await login(
        env,
        [],
        [publicVersion, redeemed, account],
        async ({ url, post }) => {
          expect(url.origin).toBe(PUBLIC);
          await post({ issuer: PUBLIC, ...GRANT });
        },
      );
      expect(result.stderr).toContain(
        `logged in to ${SERVER} as claude, approved at ${PUBLIC}; it is now the default server\n`,
      );
      expect((await loadCliConfig(env)).servers[SERVER]?.token).toBe(TOKEN);
    });

    it("takes a declared address with other characters in its host for none", async () => {
      const env = setup();
      const result = await login(
        env,
        [],
        [
          [
            "GET",
            "/api/version",
            { version: "v0", public_origin: "https://a$(id).example" },
          ],
          redeemed,
          account,
        ],
        async ({ url, post }) => {
          expect(url.origin).toBe(SERVER);
          await post({ issuer: SERVER, ...GRANT });
        },
      );
      expect(result.exitCode).toBe(0);
      expect(result.stderr).not.toContain("$(id)");
    });
  });

  describe("--same-as", () => {
    const deliver = ({ post }: Browser) => post({ issuer: PUBLIC, ...GRANT });
    const routes = [publicVersion, redeemed, account];

    it("logs in, and is remembered for the next login", async () => {
      const env = setup();
      const first = await login(env, ["--same-as", PUBLIC], routes, deliver);
      expect(first.exitCode).toBe(0);
      expect((await loadCliConfig(env)).servers[SERVER]).toMatchObject({
        token: TOKEN,
        instead_of: [PUBLIC],
      });
      const second = await login(env, [], routes, deliver);
      expect(second.exitCode).toBe(0);
      expect((await loadCliConfig(env)).servers[SERVER]?.instead_of).toEqual([
        PUBLIC,
      ]);
    });

    it("adds to the aliases a fragment has, and hides none of them", async () => {
      const env = setup({
        "config.work.toml": entry(SERVER, "https://second.test"),
      });
      expect(
        (await login(env, ["--same-as", PUBLIC], routes, deliver)).exitCode,
      ).toBe(0);
      expect((await loadCliConfig(env)).servers[SERVER]?.instead_of).toEqual([
        "https://second.test",
        PUBLIC,
      ]);
    });

    it("writes nothing where a fragment has the address, or it is the server's own", async () => {
      const known = setup({ "config.work.toml": entry(SERVER, PUBLIC) });
      expect(
        (await login(known, ["--same-as", PUBLIC], routes, deliver)).exitCode,
      ).toBe(0);
      expect(written(known)).not.toContain("instead_of");

      const own = setup();
      const result = await login(
        own,
        ["--same-as", SERVER],
        [bareVersion, redeemed, account],
        ({ post }) => post({ issuer: SERVER, ...GRANT }),
      );
      expect(result.exitCode).toBe(0);
      expect(written(own)).not.toContain("instead_of");
    });

    it("keeps the token and leaves the address to an entry made while it waited", async () => {
      const env = setup();
      const result = await login(
        env,
        ["--same-as", PUBLIC],
        routes,
        async (browser) => {
          writeFileSync(
            configPath(env),
            `[servers."${PUBLIC}"]\ntoken = "todou_pat_home"\n`,
          );
          await deliver(browser);
        },
      );
      expect(result.exitCode).toBe(0);
      const { servers } = await loadCliConfig(env);
      expect(servers[SERVER]?.token).toBe(TOKEN);
      expect(servers[SERVER]?.instead_of).toEqual([]);
      expect(servers[PUBLIC]?.token).toBe("todou_pat_home");
    });

    it.each([
      ["its key", OTHER, [...KNOWS_OTHER]],
      ["its key, with a final dot", `${OTHER}.`, [...KNOWS_OTHER]],
      ["an alias of it", OTHER, entry("http://198.51.100.7/todou", OTHER)],
    ])(
      "cannot name another server of this machine by %s",
      async (_by, value, config) => {
        const env = setup({ "config.toml": config });
        const before = written(env);
        const result = await login(env, ["--same-as", value], routes);
        expect(result.exitCode).toBe(1);
        expect(result.stderr).toMatch(
          /^error: --same-as \S+: this machine has it as another server \(\S+\)\none address cannot be two servers\n$/,
        );
        expect(result.calls).toEqual([]);
        expect(written(env)).toBe(before);
      },
    );

    it.each([
      "https://public.test/todou",
      "https://public.test/",
      "https://public.test?a=1",
      "https://user@public.test",
      "ftp://public.test",
      "public.test",
      "https://a$(id).example",
    ])("takes a bare origin only, not %s", async (value) => {
      const result = await login(setup(), ["--same-as", value], routes);
      expect(result.exitCode).toBe(1);
      expect(result.stderr).toBe(
        `error: --same-as takes a bare origin such as https://todou.example, got "${value}"\n`,
      );
      expect(result.calls).toEqual([]);
    });

    it("has no meaning for --act-as", async () => {
      const result = await login(
        setup(),
        ["--same-as", PUBLIC, "--act-as", "bot-one", "--profile", "harness"],
        routes,
      );
      expect(result.exitCode).toBe(1);
      expect(result.stderr).toBe(
        "error: --act-as cannot be combined with --same-as\n" +
          "--act-as issues no token, so there is nothing to authorize\n",
      );
      expect(result.calls).toEqual([]);
    });
  });

  describe("a grant", () => {
    it("is redeemed once, with a verifier nobody else was shown", async () => {
      const env = setup();
      let answer: Answer | undefined;
      let challenge: string | null = null;
      const result = await login(
        env,
        [],
        [bareVersion, redeemed, account],
        async ({ url, post }) => {
          expect(url.searchParams.get("grant")).toBe("1");
          expect(url.searchParams.get("delivery")).toBe("post");
          challenge = url.searchParams.get("challenge");
          answer = await post({ issuer: SERVER, ...GRANT });
        },
      );
      expect(result.exitCode).toBe(0);
      expect(answer).toMatchObject({ status: 303 });
      expect(answer?.page).toContain("Logged in</h1>");
      expect(result.stderr).toContain(
        `logged in to ${SERVER} as claude; it is now the default server\n`,
      );

      const polls = result.calls.filter((call) => call.url.endsWith(POLL));
      expect(polls).toHaveLength(1);
      const headers = new Headers(polls[0]?.init.headers);
      expect(headers.get("authorization")).toBeNull();
      const sent = JSON.parse(String(polls[0]?.init.body));
      expect(sent).toEqual({
        poll_secret: GRANT.grant_secret,
        verifier: expect.stringMatching(/^[0-9a-f]{64}$/),
      });
      expect(
        createHash("sha256").update(sent.verifier).digest("base64url"),
      ).toBe(challenge);
      expect(result.opened.join()).not.toContain(sent.verifier);
      expect(result.stdout + result.stderr).not.toContain(sent.verifier);
      expect((await loadCliConfig(env)).servers[SERVER]?.token).toBe(TOKEN);
    });

    it("is not shown as a login before the server has given a token for it", async () => {
      let answered = false;
      let redeemedFirst = false;
      const result = await login(
        setup(),
        [],
        [
          bareVersion,
          [
            "POST",
            POLL,
            async () => {
              await new Promise((resolve) => setTimeout(resolve, 50));
              redeemedFirst = !answered;
              return { status: "approved", token: TOKEN };
            },
          ],
          account,
        ],
        async ({ post }) => {
          await post({ issuer: SERVER, ...GRANT });
          answered = true;
        },
      );
      expect(result.exitCode).toBe(0);
      expect(redeemedFirst).toBe(true);
    });

    it("approved elsewhere sends the server nothing, and both sides say where", async () => {
      const env = setup();
      let answer: Answer | undefined;
      const result = await login(
        env,
        [],
        [bareVersion, redeemed, account],
        async ({ post }) => {
          answer = await post({ issuer: OTHER, ...GRANT });
        },
      );
      expect(result.exitCode).toBe(1);
      expect(pathsOf(result.calls)).toEqual(["/api/version"]);
      expect(answer?.status).toBe(303);
      expect(answer?.page).toContain("Not logged in</h1>");
      expect(answer?.page).toContain(
        `This login was started for <code>${SERVER}</code>, and the page that answered it is <code>${OTHER}</code>. Nothing was sent to <code>${SERVER}</code>. You can close this page and return to the terminal.`,
      );
      expect(result.stderr).toContain(
        `\nerror: this login was started for ${SERVER}, but the page that approved it is ${OTHER}\n` +
          `nothing was sent to ${SERVER}, and no token was issued. To log in to ${OTHER} itself, run \`todou login '${OTHER}'\`. If ${SERVER} is another address of that server, see --same-as in \`todou login --help\`\n`,
      );
      expect(result.stderr).not.toMatch(/--same-as['" ]+http/);
      expect(written(env)).toBe("");
    });

    it("approved at another server of this machine says that it is one", async () => {
      const env = setup({ "config.toml": KNOWS_OTHER });
      const before = written(env);
      const result = await login(env, [], [bareVersion], ({ post }) =>
        post({ issuer: OTHER, ...GRANT }),
      );
      expect(result.exitCode).toBe(1);
      expect(result.stderr).toContain(
        `nothing was sent to ${SERVER}, and no token was issued. This machine has ${OTHER} as another server (${OTHER})\n`,
      );
      expect(written(env)).toBe(before);
    });

    it.each([
      "<script>alert(1)</script>",
      `blob:${SERVER}`,
      `blob:${SERVER}/x`,
      `${SERVER}/`,
      `${SERVER}/cli-auth`,
      "http://user@stub.test",
      "https://a$(id).example",
      "null",
      "",
    ])("from %j has no address to compare or to show", async (issuer) => {
      let answer: Answer | undefined;
      const result = await login(
        setup(),
        [],
        [bareVersion, redeemed, account],
        async ({ post }) => {
          answer = await post({ issuer, ...GRANT });
        },
      );
      expect(result.exitCode).toBe(1);
      expect(pathsOf(result.calls)).toEqual(["/api/version"]);
      expect(result.stderr).toContain(
        `error: this login was started for ${SERVER}, but the page that approved it gave no readable address\n` +
          `nothing was sent to ${SERVER}, and no token was issued\n`,
      );
      expect(answer?.page).toContain(
        "the page that answered it is an address that could not be read.",
      );
      if (issuer !== "" && issuer !== "null") {
        expect(answer?.page).not.toContain(issuer);
        // Past the link, which starts like some of these.
        const report = result.stderr.slice(result.stderr.indexOf("error:"));
        expect(report).not.toContain(issuer);
      }
    });

    it("leaves the login waiting while the state or the grant is no such thing", async () => {
      const statuses: number[] = [];
      const result = await login(
        setup(),
        [],
        [bareVersion, redeemed, account],
        async ({ post }) => {
          const none: Record<string, string>[] = [
            { issuer: SERVER, ...GRANT, state: "evil" },
            { issuer: SERVER },
            { issuer: SERVER, ...GRANT, grant_id: "../7" },
            { issuer: SERVER, ...GRANT, grant_secret: "" },
            { issuer: SERVER, token: TOKEN },
            GRANT,
            {},
          ];
          for (const fields of none) {
            statuses.push((await post(fields)).status);
          }
          await post({ issuer: SERVER, ...GRANT });
        },
      );
      expect(statuses).toEqual([400, 400, 400, 400, 400, 400, 400]);
      expect(result.exitCode).toBe(0);
    });

    const refusals: [string, unknown, string][] = [
      [
        "a 404",
        { __status: 404, body: { error: { code: "not_found", message: "x" } } },
        `error: ${SERVER} did not accept the login that ${SERVER} approved\n` +
          `an approval works once, within two minutes; re-run \`todou login\`. If this repeats, ${SERVER} and ${SERVER} are not one server\n`,
      ],
      [
        "denied",
        { status: "denied" },
        "error: the approval was withdrawn before a token was issued\nre-run `todou login`\n",
      ],
      [
        "a redirect",
        () =>
          new Response(null, {
            status: 307,
            headers: { location: "https://elsewhere.test/api/x" },
          }),
        incomplete("HTTP 307"),
      ],
      [
        "a proxy's page",
        () => new Response("<h1>Sign in</h1>", { status: 403 }),
        incomplete("HTTP 403"),
      ],
      ["pending", { status: "pending" }, incomplete("no token in the answer")],
      [
        "a token no header can carry",
        { status: "approved", token: "a\nb" },
        incomplete("no token in the answer"),
      ],
    ];
    function incomplete(reason: string) {
      return (
        `error: ${SERVER} could not complete the login that ${SERVER} approved (${reason})\n` +
        `if a proxy in front of ${SERVER} turns away requests without a token, use \`todou login '${SERVER}' --manual\`\n`
      );
    }

    it.each(refusals)(
      "the server answers with %s is no login",
      async (_name, reply, said) => {
        const env = setup();
        let answer: Answer | undefined;
        const result = await login(
          env,
          [],
          [bareVersion, ["POST", POLL, reply], account],
          async ({ post }) => {
            answer = await post({ issuer: SERVER, ...GRANT });
          },
        );
        expect(result.exitCode).toBe(1);
        expect(result.stderr.endsWith(said)).toBe(true);
        expect(pathsOf(result.calls)).toEqual(["/api/version", POLL]);
        expect(result.calls.map((call) => new URL(call.url).origin)).toEqual([
          SERVER,
          SERVER,
        ]);
        expect(answer?.page).toContain("Not logged in</h1>");
        expect(answer?.page).toContain(
          `<code>${SERVER}</code> did not complete this login. You can close this page and return to the terminal.`,
        );
        expect(written(env)).toBe("");
      },
    );

    it("whose token the server then turns down is no login either", async () => {
      const env = setup();
      let answer: Answer | undefined;
      const result = await login(
        env,
        [],
        [
          bareVersion,
          redeemed,
          [
            "GET",
            "/api/me",
            {
              __status: 401,
              body: { error: { code: "unauthorized", message: "bad token" } },
            },
          ],
        ],
        async ({ post }) => {
          answer = await post({ issuer: SERVER, ...GRANT });
        },
      );
      expect(result.exitCode).toBe(1);
      expect(result.stderr).toContain("error: unauthorized — bad token\n");
      expect(answer?.page).toContain("did not complete this login");
      expect(written(env)).toBe("");
    });
  });

  describe("a token, as a server older than grants delivers it", () => {
    const routes = [bareVersion, account];

    it.each([
      ["no Origin", undefined],
      ["Origin: null", "null"],
      ["its own Origin", SERVER],
    ])("is accepted with %s", async (_name, origin) => {
      const env = setup();
      const result = await login(env, [], routes, ({ post }) =>
        post({ token: TOKEN }, origin === undefined ? undefined : { origin }),
      );
      expect(result.exitCode).toBe(0);
      expect((await loadCliConfig(env)).servers[SERVER]?.token).toBe(TOKEN);
    });

    it("is accepted from an alias, and says where it was approved", async () => {
      const env = setup({ "config.toml": entry(SERVER, PUBLIC) });
      const result = await login(
        env,
        ["--profile", "bot"],
        routes,
        ({ post }) => post({ token: TOKEN }, { origin: PUBLIC }),
      );
      expect(result.stderr).toContain(
        `logged in to ${SERVER} as claude (profile "bot"), approved at ${PUBLIC}; it is now the default server\n`,
      );
    });

    it("is accepted in a query", async () => {
      const result = await login(setup(), [], routes, ({ get }) =>
        get({ token: TOKEN }),
      );
      expect(result.exitCode).toBe(0);
    });

    it.each([
      [
        "http://todou.example",
        "is http://todou.example",
        "revoke the newest token under http://todou.example/settings/tokens. To log in to http://todou.example itself, run `todou login 'http://todou.example'`",
        "<code>http://todou.example</code>",
      ],
      [
        "chrome-extension://abcdef",
        "gave no readable address",
        "revoke it on the server that issued it",
        "an address that could not be read",
      ],
    ])("is not sent on from %s", async (origin, where, todo, shown) => {
      const env = setup();
      let answer: Answer | undefined;
      const result = await login(env, [], routes, async ({ post }) => {
        answer = await post({ token: TOKEN }, { origin });
      });
      expect(result.exitCode).toBe(1);
      expect(result.stderr).toContain(
        `error: this login was started for ${SERVER}, but the page that delivered the token ${where}\n` +
          `the token was not sent to ${SERVER}; ${todo}\n`,
      );
      expect(answer?.page).toContain(shown);
      expect(pathsOf(result.calls)).toEqual(["/api/version"]);
      expect(written(env)).toBe("");
    });
  });

  it("names the server before it asks for a token by hand", async () => {
    const { fetchImpl } = fakeFetch([bareVersion, account]);
    const result = await runCli(["login", SERVER, "--manual"], {
      fetchImpl,
      env: setup(),
      stdinText: `${TOKEN}\n`,
    });
    expect(result.stderr).toContain(`\ntoken to send to ${SERVER}: `);
  });

  it("says that a browser login has no code", async () => {
    const result = await login(
      setup(),
      [],
      [bareVersion, redeemed, account],
      ({ post }) => post({ issuer: SERVER, ...GRANT }),
    );
    const lines = result.stderr.split("\n");
    const link = lines.findIndex((line) => line.includes("/cli-auth?"));
    expect(lines[link + 1]).toBe(
      "This login uses no one-time code. If a page asks you for one, close it.",
    );
  });

  it.each([
    [
      "has it typed in",
      { enter_code: true },
      `Then open this page on any machine, enter the code, and authorize:\n  ${SERVER}/cli-auth\n`,
    ],
    [
      "takes it from the link",
      {},
      `Then open this page on any machine and authorize:\n  ${SERVER}/cli-auth?code=AB3D-EFGH\n`,
    ],
  ])(
    "--no-browser prints the link for a server that %s",
    async (_how, extra, said) => {
      const { fetchImpl } = fakeFetch([
        bareVersion,
        [
          "POST",
          "/api/auth/cli/requests",
          {
            id: 42,
            code: "AB3DEFGH",
            poll_secret: "poll-s3cret",
            interval: 3,
            expires_in: 900,
            ...extra,
          },
        ],
        redeemed,
        account,
      ]);
      const result = await runCli(["login", SERVER, "--no-browser"], {
        fetchImpl,
        env: setup(),
        clock: virtualClock(),
      });
      expect(result.exitCode).toBe(0);
      expect(result.stderr).toContain(
        `First, copy your one-time code: AB3D-EFGH\n${said}Waiting for approval… (Ctrl-C aborts; --manual pastes a token instead)\n`,
      );
    },
  );
});

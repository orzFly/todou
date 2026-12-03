import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ACT_AS_HEADER } from "@todou/shared";
import { afterAll, describe, expect, it } from "vitest";
import { configPath, loadCliConfig } from "../src/config.ts";
import { type Captured, fakeFetch, runCli } from "./harness.ts";

const SERVER = "http://stub.test";
const OLD = "todou_pat_old";
const NEW = "todou_pat_new_secret";

const rotated = {
  id: 7,
  token: NEW,
  prefix: "todou_pat_new_se",
  name: "cli @ laptop",
  expires_at: null,
  scopes: [],
};

/** Every place the token can sit in config.toml, plus two that are not it. */
const CONFIG = [
  `default_server = "${SERVER}"`,
  "",
  `[servers."${SERVER}"]`,
  `token = "${OLD}"`,
  "",
  "# kept through the rewrite",
  `[servers."${SERVER}".tokens]`,
  `ci = "${OLD}"`,
  'other = "todou_pat_other"',
  `harness = { act_as = "bot-one", token = "${OLD}" }`,
  'borrow = { act_as = "bot-two" }',
  "",
  '[servers."http://mirror.test"]',
  `token = "${OLD}"`,
  "",
].join("\n");

const header = (call: Captured | undefined, name: string) =>
  call ? new Headers(call.init.headers).get(name) : undefined;

describe("todou token rotate (T-640)", () => {
  const root = mkdtempSync(join(tmpdir(), "todou-token-rotate-"));
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  let n = 0;
  function setup(files: Record<string, string> = { "config.toml": CONFIG }) {
    const env = { XDG_CONFIG_HOME: join(root, String(n++)) };
    const dir = join(env.XDG_CONFIG_HOME, "todou");
    mkdirSync(dir, { recursive: true });
    for (const [name, body] of Object.entries(files)) {
      writeFileSync(join(dir, name), body);
    }
    return { env, dir };
  }
  const stub = () =>
    fakeFetch([["POST", "/api/me/token/rotate", () => rotated]]);

  it("replaces every copy in config.toml and leaves the rest alone", async () => {
    const { env } = setup();
    const { fetchImpl, calls } = stub();
    const result = await runCli(["token", "rotate"], { fetchImpl, env });
    expect(result.exitCode, result.stderr).toBe(0);
    expect(calls).toHaveLength(1);
    expect(result.stderr).toContain(
      `rotated token cli @ laptop (todou_pat_new_se…) on ${SERVER}; updated 4 entries in`,
    );

    const loaded = await loadCliConfig(env);
    const entry = loaded.servers[SERVER];
    expect(entry?.token).toBe(NEW);
    expect(entry?.tokens).toEqual({
      ci: NEW,
      other: "todou_pat_other",
      harness: { act_as: "bot-one", token: NEW },
      borrow: { act_as: "bot-two" },
    });
    expect(loaded.servers["http://mirror.test"]?.token).toBe(NEW);
    const text = readFileSync(configPath(env), "utf8");
    expect(text).not.toContain(OLD);
    expect(text).toContain("# kept through the rewrite");
  });

  it("never sends x-todou-act-as, even from an act-as profile", async () => {
    for (const profile of ["harness", "borrow"]) {
      const { env } = setup();
      const { fetchImpl, calls } = stub();
      const result = await runCli(["token", "rotate", "--profile", profile], {
        fetchImpl,
        env,
      });
      expect(result.exitCode, result.stderr).toBe(0);
      expect(header(calls[0], ACT_AS_HEADER)).toBeNull();
      expect(header(calls[0], "authorization")).toBe(`Bearer ${OLD}`);
    }
  });

  it("says so when the profile borrows the default token", async () => {
    const { env } = setup();
    const { fetchImpl } = stub();
    const result = await runCli(["token", "rotate", "--profile", "borrow"], {
      fetchImpl,
      env,
    });
    expect(result.stderr).toContain(
      'profile "borrow" borrows the default token; that is the one rotated',
    );
  });

  it("refuses, sending nothing, when a fragment holds a copy", async () => {
    const fragment = [
      `[servers."${SERVER}".tokens]`,
      `work = "${OLD}"`,
      "",
    ].join("\n");
    const { env, dir } = setup({
      "config.toml": CONFIG,
      "config.work.toml": fragment,
    });
    const { fetchImpl, calls } = stub();
    const result = await runCli(["token", "rotate"], { fetchImpl, env });
    expect(result.exitCode).toBe(1);
    expect(calls).toHaveLength(0);
    expect(result.stderr).toContain(
      `this token is also stored in ${join(dir, "config.work.toml")}, which todou never writes`,
    );
    expect(result.stderr).toContain("todou api POST /me/token/rotate");
    expect(readFileSync(join(dir, "config.toml"), "utf8")).toBe(CONFIG);
    expect(readFileSync(join(dir, "config.work.toml"), "utf8")).toBe(fragment);
  });

  it("refuses, sending nothing, when TODOU_TOKEN holds it", async () => {
    const { env, dir } = setup();
    const { fetchImpl, calls } = stub();
    const result = await runCli(["token", "rotate"], {
      fetchImpl,
      env: { ...env, TODOU_SERVER: SERVER, TODOU_TOKEN: OLD },
    });
    expect(result.exitCode).toBe(1);
    expect(calls).toHaveLength(0);
    expect(result.stderr).toContain(
      "this token is also stored in TODOU_TOKEN, which todou never writes",
    );
    expect(readFileSync(join(dir, "config.toml"), "utf8")).toBe(CONFIG);
  });

  it("prints the new token when config.toml cannot be written", async () => {
    const { env, dir } = setup();
    const file = join(dir, "config.toml");
    chmodSync(file, 0o400);
    try {
      const { fetchImpl } = stub();
      const result = await runCli(["token", "rotate"], { fetchImpl, env });
      expect(result.exitCode).toBe(1);
      expect(result.stdout).toBe(`${NEW}\n`);
      expect(result.stderr).toContain(
        "the server rotated the token, but writing",
      );
      expect(result.stderr).toContain(
        "the new token is printed above — store it yourself",
      );
    } finally {
      chmodSync(file, 0o600);
    }
  });

  it("prints the token's record under --json, without the secret", async () => {
    const { env } = setup();
    const { fetchImpl } = stub();
    const result = await runCli(["token", "rotate", "--json"], {
      fetchImpl,
      env,
    });
    expect(result.exitCode, result.stderr).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({
      id: 7,
      name: "cli @ laptop",
      prefix: "todou_pat_new_se",
      expires_at: null,
      scopes: [],
    });
    expect(result.stdout).not.toContain(NEW);
  });
});

import {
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
import { loadCliConfig } from "../src/config.ts";
import { type Captured, fakeFetch, runCli } from "./harness.ts";

const SERVER = "http://stub.test";
const OLD = "todou_pat_old";

/** Every place the token can sit in config.toml, plus two that are not it. */
const CONFIG = [
  `default_server = "${SERVER}"`,
  "",
  `[servers."${SERVER}"]`,
  `token = "${OLD}"`,
  "",
  `[servers."${SERVER}".tokens]`,
  `ci = "${OLD}"`,
  'other = "todou_pat_other"',
  `harness = { act_as = "bot-one", token = "${OLD}" }`,
  'borrow = { act_as = "bot-two" }',
  "",
].join("\n");

const header = (call: Captured | undefined, name: string) =>
  call ? new Headers(call.init.headers).get(name) : undefined;

describe("todou logout (T-640)", () => {
  const root = mkdtempSync(join(tmpdir(), "todou-logout-"));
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
  const stub = (reply: unknown = { __status: 204 }) =>
    fakeFetch([["DELETE", "/api/me/token", reply]]);

  it.each([
    [204, "revoked the token on http://stub.test"],
    [401, "the token was already invalid"],
  ])("on %i, removes every copy from config.toml", async (status, said) => {
    const { env } = setup();
    const { fetchImpl, calls } = stub({
      __status: status,
      body:
        status === 401
          ? { error: { code: "unauthorized", message: "invalid token" } }
          : undefined,
    });
    const result = await runCli(["logout", "--profile", "harness"], {
      fetchImpl,
      env,
    });
    expect(result.exitCode, result.stderr).toBe(0);
    expect(calls).toHaveLength(1);
    expect(header(calls[0], ACT_AS_HEADER)).toBeNull();
    expect(result.stderr).toContain(`${said}; removed 3 entries from`);

    const loaded = await loadCliConfig(env);
    const entry = loaded.servers[SERVER];
    expect(entry?.token).toBeUndefined();
    expect(entry?.tokens).toEqual({
      other: "todou_pat_other",
      borrow: { act_as: "bot-two" },
    });
  });

  it("drops a profile borrowing the default token, and sends nothing", async () => {
    const { env } = setup();
    const { fetchImpl, calls } = stub();
    const result = await runCli(["logout", "--profile", "borrow", "--json"], {
      fetchImpl,
      env,
    });
    expect(result.exitCode, result.stderr).toBe(0);
    expect(calls).toHaveLength(0);
    expect(result.stderr).toContain(
      'removed profile "borrow"; it borrowed the default token, which stays valid',
    );
    expect(JSON.parse(result.stdout)).toEqual({
      revoked: false,
      removed: [{ server: SERVER, entry: "profile:borrow" }],
      left: [],
    });
    const entry = (await loadCliConfig(env)).servers[SERVER];
    expect(entry?.token).toBe(OLD);
    expect(entry?.tokens.borrow).toBeUndefined();
    expect(entry?.tokens.ci).toBe(OLD);
  });

  it("refuses to drop a borrowing profile that only a fragment defines", async () => {
    const fragment = [
      `[servers."${SERVER}".tokens]`,
      'elsewhere = { act_as = "bot-three" }',
      "",
    ].join("\n");
    const { env, dir } = setup({
      "config.toml": CONFIG,
      "config.work.toml": fragment,
    });
    const { fetchImpl, calls } = stub();
    const result = await runCli(["logout", "--profile", "elsewhere"], {
      fetchImpl,
      env,
    });
    expect(result.exitCode).toBe(1);
    expect(calls).toHaveLength(0);
    expect(result.stderr).toContain(
      `profile "elsewhere" is defined in ${join(dir, "config.work.toml")}, which todou never writes`,
    );
    expect(readFileSync(join(dir, "config.toml"), "utf8")).toBe(CONFIG);
  });

  it("names the copies it cannot remove, and still succeeds", async () => {
    const fragment = [
      `[servers."${SERVER}".tokens]`,
      `work = "${OLD}"`,
      "",
    ].join("\n");
    const { env, dir } = setup({
      "config.toml": CONFIG,
      "config.work.toml": fragment,
    });
    const { fetchImpl } = stub();
    const result = await runCli(["logout", "--json"], {
      fetchImpl,
      env: { ...env, TODOU_SERVER: SERVER, TODOU_TOKEN: OLD },
    });
    expect(result.exitCode, result.stderr).toBe(0);
    const work = join(dir, "config.work.toml");
    expect(result.stderr).toContain(
      `still stored in ${work}; it no longer works — remove it there`,
    );
    expect(result.stderr).toContain(
      "still stored in TODOU_TOKEN; it no longer works — remove it there",
    );
    expect(JSON.parse(result.stdout)).toEqual({
      revoked: true,
      removed: [
        { server: SERVER, entry: "default" },
        { server: SERVER, entry: "profile:ci" },
        { server: SERVER, entry: "profile:harness" },
      ],
      left: [work, "TODOU_TOKEN"],
    });
    expect(readFileSync(work, "utf8")).toBe(fragment);
  });

  it("leaves config.toml byte for byte when the server fails", async () => {
    const { env, dir } = setup();
    const { fetchImpl } = stub({
      __status: 500,
      body: { error: { code: "internal", message: "boom" } },
    });
    const result = await runCli(["logout"], { fetchImpl, env });
    expect(result.exitCode).not.toBe(0);
    expect(readFileSync(join(dir, "config.toml"), "utf8")).toBe(CONFIG);
  });
});

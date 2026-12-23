import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { fakeFetch, loggedInEnv, runCli } from "./harness.ts";

// Where the project a command runs against ends up in what it asks for
// (T-1046).

const base = mkdtempSync(join(tmpdir(), "todou-cli-address-"));
afterAll(() => rmSync(base, { recursive: true, force: true }));

let counter = 0;

/** A directory whose config names `project`, under a HOME that ends the walk. */
function directoryNaming(project: string) {
  const home = join(base, `case-${counter++}`);
  const cwd = join(home, "work");
  mkdirSync(cwd, { recursive: true });
  writeFileSync(
    join(cwd, ".todou.toml"),
    `project = ${JSON.stringify(project)}\n`,
  );
  return { cwd, env: { ...loggedInEnv(), HOME: home } };
}

const COMMENT = ["comment", "add", "12", "--body", "ok"];

/** Answers anything, so what was asked for is the only thing a test judges. */
function anyFetch() {
  const asked: string[] = [];
  const fetchImpl = (async (input: unknown, init?: RequestInit) => {
    asked.push(`${init?.method ?? "GET"} ${String(input)}`);
    return Response.json({});
  }) as typeof fetch;
  return { fetchImpl, asked };
}

describe("a directory config's project in a request", () => {
  it.each(["..", "a/../b?c=", "a/b", "a?b"])(
    "refuses %s before anything is sent",
    async (project) => {
      const { cwd, env } = directoryNaming(project);
      const { fetchImpl, asked } = anyFetch();
      const result = await runCli(COMMENT, { cwd, env, fetchImpl });
      expect(asked).toEqual([]);
      expect(result.exitCode).toBe(1);
      expect(result.stderr).toContain(".todou.toml");
      expect(result.stdout).toBe("");
    },
  );

  it.each(["acme", "an-old-slug", "7"])("addresses %s", async (project) => {
    const { cwd, env } = directoryNaming(project);
    const { fetchImpl, calls } = fakeFetch([
      ["GET", `/api/projects/${project}/labels`, []],
    ]);
    const result = await runCli(["label", "list"], { cwd, env, fetchImpl });
    expect(result.exitCode).toBe(0);
    expect(calls).toHaveLength(1);
  });

  it("still hands `todou watch` the list it splits", async () => {
    const { cwd, env } = directoryNaming("aa,bb");
    const { fetchImpl, calls } = fakeFetch([
      ["GET", "/api/me", { id: 1, login: "bot-one" }],
      ["GET", "/api/projects", []],
      [
        "GET",
        "/api/projects/aa/references/config",
        { format: { prefix: null }, autolinks: [] },
      ],
      [
        "GET",
        "/api/projects/bb/references/config",
        { format: { prefix: null }, autolinks: [] },
      ],
      ["GET", "/api/activity", { items: [], next_cursor: null }],
    ]);
    const result = await runCli(
      ["watch", "--poll", "--since", "c1", "--json"],
      {
        cwd,
        env,
        fetchImpl,
      },
    );
    expect(result.stderr).toBe("");
    expect(calls.map((c) => c.url).join("\n")).toContain(
      "/api/activity?projects=aa%2Cbb",
    );
  });
});

describe("a project named by the caller in a request", () => {
  const cases: Array<
    [how: string, argv: (p: string) => string[], env: (p: string) => object]
  > = [
    ["-p", (p) => [...COMMENT, "-p", p], () => ({})],
    ["TODOU_PROJECT", () => COMMENT, (p) => ({ TODOU_PROJECT: p })],
    ["project link", (p) => ["project", "link", p], () => ({})],
    ["project edit", (p) => ["project", "edit", p, "--name", "n"], () => ({})],
  ];

  it.each(cases)("%s cannot leave its path segment", async (_, argv, env) => {
    for (const project of ["..", "a/../b?c="]) {
      const { fetchImpl, asked } = anyFetch();
      const result = await runCli(argv(project), {
        env: { ...loggedInEnv(), ...env(project) },
        fetchImpl,
      });
      expect(asked).toEqual([]);
      expect(result.exitCode).toBe(1);
      expect(result.stderr).toContain("validation_failed");
    }

    const { fetchImpl, asked } = anyFetch();
    await runCli(argv("a/b?c=#d"), {
      env: { ...loggedInEnv(), ...env("a/b?c=#d") },
      fetchImpl,
    });
    expect(asked[0]).toContain("/api/projects/a%2Fb%3Fc%3D%23d");
  });
});

import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SPEC_MAX_FILE_CHARS, SPEC_MAX_FILES } from "@todou/shared";
import { afterAll, describe, expect, it, vi } from "vitest";
import { specVerdict } from "../src/commands/spec.ts";
import * as specWait from "../src/spec-wait.ts";
import { fakeFetch, type Route, runCli } from "./harness.ts";
import { withPlatform } from "./platform.ts";

const ENV = {
  TODOU_SERVER: "http://stub.test",
  TODOU_TOKEN: "tok",
  TODOU_PROJECT: "proj",
};

/* Every spec dir below is made inside this, so one removal covers them all,
 * whether or not the test that made it reached a `finally`. */
const root = mkdtempSync(join(tmpdir(), "todou-spec-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

function specDir(files: Record<string, string>): string {
  const dir = mkdtempSync(join(root, "set-"));
  for (const [path, body] of Object.entries(files)) {
    mkdirSync(join(dir, path, ".."), { recursive: true });
    writeFileSync(join(dir, path), body);
  }
  return dir;
}

describe("spec verdict formatting", () => {
  it.each([
    [null, "awaiting review"],
    ["unreviewed", "awaiting review"],
    ["approved", "approved"],
    ["changes_requested", "changes requested"],
    ["withdrawn", "withdrawn · reworking"],
  ] as const)("formats %s as %s", (status, text) => {
    expect(specVerdict(status)).toBe(text);
  });
});

describe("spec withdraw", () => {
  const cursor = "3:hlsw2ffv8g.1.3pz";
  const response = {
    version: 3,
    review_status: "withdrawn",
    unchanged: false,
    cursor,
  };
  const route = (reply: unknown = response): Route => [
    "POST",
    "/api/projects/proj/issues/23/spec/withdraw",
    reply,
  ];

  it("posts the explicit version and trimmed reason, then prints the cursor", async () => {
    const { fetchImpl, calls } = fakeFetch([route()]);
    const run = await runCli(
      [
        "spec",
        "withdraw",
        "23",
        "--if-version",
        "3",
        "--reason",
        "  reworking @user scope \n",
      ],
      { fetchImpl, env: ENV },
    );
    expect(run.exitCode).toBe(0);
    expect(calls).toHaveLength(1);
    expect(JSON.parse(String(calls[0]?.init.body))).toEqual({
      version: 3,
      reason: "reworking @user scope",
    });
    expect(run.stdout).toBe(
      `spec v3 withdrawn · reworking\ncursor: ${cursor} (issue watch --since <cursor>)\n`,
    );
    expect(run.stderr).toBe("");
  });

  it.each([false, true])(
    "preserves the API JSON when unchanged=%s",
    async (unchanged) => {
      const result = { ...response, unchanged };
      const { fetchImpl, calls } = fakeFetch([route(result)]);
      const run = await runCli(
        ["spec", "withdraw", "23", "--if-version", "3", "--json"],
        { fetchImpl, env: ENV },
      );
      expect(run.exitCode).toBe(0);
      expect(JSON.parse(run.stdout)).toEqual(result);
      expect(JSON.parse(String(calls[0]?.init.body))).toEqual({ version: 3 });
    },
  );
  it("reports an idempotent retry without claiming its new reason was saved", async () => {
    const { fetchImpl } = fakeFetch([route({ ...response, unchanged: true })]);
    const run = await runCli(
      [
        "spec",
        "withdraw",
        "23",
        "--if-version",
        "3",
        "--reason",
        "replacement reason",
      ],
      { fetchImpl, env: ENV },
    );
    expect(run.exitCode).toBe(0);
    expect(run.stdout).toBe(
      `spec v3 already withdrawn · reworking (unchanged)\ncursor: ${cursor} (issue watch --since <cursor>)\n`,
    );
    expect(run.stdout).not.toContain("replacement reason");
  });

  it("requires --if-version before making any request", async () => {
    const { fetchImpl, calls } = fakeFetch([]);
    const run = await runCli(["spec", "withdraw", "23"], {
      fetchImpl,
      env: ENV,
    });
    expect(run.exitCode).not.toBe(0);
    expect(`${run.stdout}${run.stderr}`).toContain("--if-version");
    expect(calls).toHaveLength(0);
  });

  it.each([
    "0",
    "-1",
    "1.5",
    "NaN",
    "Infinity",
    "three",
    "",
    " ",
    "9007199254740992",
  ])("rejects invalid --if-version %j before any request", async (version) => {
    const { fetchImpl, calls } = fakeFetch([]);
    const run = await runCli(
      ["spec", "withdraw", "23", `--if-version=${version}`],
      { fetchImpl, env: ENV },
    );
    expect(run.exitCode).toBe(1);
    expect(run.stderr).toContain("--if-version");
    expect(calls).toHaveLength(0);
  });

  it.each(["", " \n\t", "x".repeat(2001)])(
    "rejects an invalid supplied reason before any request",
    async (reason) => {
      const { fetchImpl, calls } = fakeFetch([]);
      const run = await runCli(
        ["spec", "withdraw", "23", "--if-version", "3", "--reason", reason],
        { fetchImpl, env: ENV },
      );
      expect(run.exitCode).toBe(1);
      expect(run.stderr).toContain("--reason");
      expect(calls).toHaveLength(0);
    },
  );

  it("accepts a reason at the trimmed length limit", async () => {
    const { fetchImpl, calls } = fakeFetch([route()]);
    const reason = "x".repeat(2000);
    const run = await runCli(
      [
        "spec",
        "withdraw",
        "23",
        "--if-version",
        "3",
        "--reason",
        ` ${reason} `,
      ],
      { fetchImpl, env: ENV },
    );
    expect(run.exitCode).toBe(0);
    expect(JSON.parse(String(calls[0]?.init.body)).reason).toBe(reason);
  });
  it.each([
    [404, "this issue has no spec"],
    [403, "writer capability required"],
    [
      409,
      "the current spec is v4 (unreviewed); cannot withdraw v3 — refresh before retrying",
    ],
    [
      409,
      "the current spec v3 is approved; only an unreviewed spec can be withdrawn — refresh before retrying",
    ],
    [
      409,
      "the current spec v3 is changes_requested; only an unreviewed spec can be withdrawn — refresh before retrying",
    ],
  ])(
    "surfaces API %s errors without reporting success",
    async (status, message) => {
      const { fetchImpl, calls } = fakeFetch([
        route({
          __status: status,
          body: { error: { code: "error", message } },
        }),
      ]);
      const run = await runCli(
        ["spec", "withdraw", "23", "--if-version", "3"],
        { fetchImpl, env: ENV },
      );
      expect(run.exitCode).toBe(1);
      expect(run.stderr).toContain(message);
      expect(run.stdout).toBe("");
      const writes = calls.filter((call) => call.init.method === "POST");
      expect(writes).toHaveLength(1);
      expect(writes[0]?.url).toContain(
        "/api/projects/proj/issues/23/spec/withdraw",
      );
    },
  );
});

describe("spec withdrawal help", () => {
  it.each([
    ["withdraw", ["--if-version", "--reason", "original cursor", "identical"]],
    ["push", ["withdrawn", "identical", "Exit 0 does not mean approval"]],
    [
      "wait",
      [
        "withdrawn",
        "Exit 0 does not mean approval",
        "replacement",
        "even with carried annotations",
        "including this one",
      ],
    ],
    ["review", ["preserves the current review status", "withdrawn"]],
  ])("documents %s semantics", async (command, phrases) => {
    const run = await runCli(["spec", command as string, "--help"], {
      env: ENV,
    });
    expect(run.exitCode).toBe(0);
    const text = run.stdout.replace(/\s+/g, " ");
    for (const phrase of phrases) expect(text).toContain(phrase);
  });
});

describe("spec push", () => {
  it("collects .md recursively and posts the whole set", async () => {
    const dir = specDir({
      "design.md": "# D\n",
      "notes/phases.md": "# P\n",
      "q.json": "{}",
    });
    const { fetchImpl, calls } = fakeFetch([
      [
        "POST",
        "/api/projects/proj/issues/23/spec/push",
        {
          unchanged: false,
          version: 1,
          added: ["design.md", "notes/phases.md"],
          changed: [],
          removed: [],
        },
      ],
    ]);
    const run = await runCli(
      ["spec", "push", "23", dir, "--message", "initial"],
      { fetchImpl, env: ENV },
    );
    expect(run.exitCode).toBe(0);
    expect(run.stdout).toContain("spec v1 pushed: 2 added");
    expect(run.stderr).toContain("skipped (not .md): q.json");
    const body = JSON.parse(String(calls[0]?.init.body));
    expect(body.message).toBe("initial");
    expect(body.files.map((f: { path: string }) => f.path)).toEqual([
      "design.md",
      "notes/phases.md",
    ]);
  });

  it("reports no-change pushes without inventing a version", async () => {
    const dir = specDir({ "a.md": "x\n" });
    const { fetchImpl } = fakeFetch([
      [
        "POST",
        "/api/projects/proj/issues/23/spec/push",
        { unchanged: true, version: 3, added: [], changed: [], removed: [] },
      ],
    ]);
    const run = await runCli(["spec", "push", "23", dir], {
      fetchImpl,
      env: ENV,
    });
    expect(run.exitCode).toBe(0);
    expect(run.stdout).toContain("no changes — spec stays at v3");
  });

  it("reports a same-content resubmission as a new version when the API says it changed", async () => {
    const dir = specDir({ "a.md": "x\n" });
    try {
      const { fetchImpl } = fakeFetch([
        [
          "POST",
          "/api/projects/proj/issues/23/spec/push",
          {
            unchanged: false,
            version: 4,
            added: [],
            changed: [],
            removed: [],
            cursor: "3:z.1.4",
          },
        ],
      ]);
      const run = await runCli(["spec", "push", "23", dir], {
        fetchImpl,
        env: ENV,
      });
      expect(run.exitCode).toBe(0);
      expect(run.stdout).toContain(
        "spec v4 pushed: 0 added, 0 changed, 0 removed",
      );
      expect(run.stdout).not.toContain("no changes");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it.each([false, true])(
    "passes the returned version to --wait when unchanged=%s",
    async (unchanged) => {
      const dir = specDir({ "a.md": "x\n" });
      const wait = vi.spyOn(specWait, "waitForSpecReview").mockResolvedValue(0);
      try {
        const { fetchImpl } = fakeFetch([
          [
            "POST",
            "/api/projects/proj/issues/23/spec/push",
            {
              unchanged,
              version: 4,
              added: [],
              changed: [],
              removed: [],
              cursor: "3:z.1.4",
            },
          ],
        ]);
        const run = await runCli(["spec", "push", "23", dir, "--wait"], {
          fetchImpl,
          env: ENV,
        });
        expect(run.exitCode).toBe(0);
        expect(wait).toHaveBeenCalledOnce();
        expect(wait).toHaveBeenCalledWith(
          expect.objectContaining({
            project: "proj",
            number: 23,
            expectedVersion: 4,
            from: "3:z.1.4",
          }),
        );
      } finally {
        wait.mockRestore();
        rmSync(dir, { recursive: true, force: true });
      }
    },
  );

  it("fails locally, before any request, on an empty directory", async () => {
    const dir = specDir({});
    const { fetchImpl, calls } = fakeFetch([]);
    const run = await runCli(["spec", "push", "23", dir], {
      fetchImpl,
      env: ENV,
    });
    expect(run.exitCode).toBe(1);
    expect(run.stderr).toContain("a spec cannot be empty");
    expect(calls).toHaveLength(0);
  });

  it("fails during collection, before any request, past the file cap", async () => {
    const tree: Record<string, string> = {};
    for (let i = 0; i <= SPEC_MAX_FILES; i++) {
      tree[`f${String(i).padStart(3, "0")}.md`] = "x\n";
    }
    const dir = specDir(tree);
    const { fetchImpl, calls } = fakeFetch([]);
    const run = await runCli(["spec", "push", "23", dir], {
      fetchImpl,
      env: ENV,
    });
    expect(run.exitCode).toBe(1);
    expect(run.stderr).toContain(
      `more than ${SPEC_MAX_FILES} markdown files under ${dir}`,
    );
    // the name-ordered walk pins which file gets blamed
    expect(run.stderr).toContain(
      `collection stopped at f${String(SPEC_MAX_FILES).padStart(3, "0")}.md`,
    );
    expect(run.stderr).toContain("not a repository root");
    expect(calls).toHaveLength(0);
  });

  it("still pushes a set of exactly SPEC_MAX_FILES files", async () => {
    const tree: Record<string, string> = {};
    for (let i = 0; i < SPEC_MAX_FILES; i++) {
      tree[`f${String(i).padStart(3, "0")}.md`] = "x\n";
    }
    const dir = specDir(tree);
    const { fetchImpl, calls } = fakeFetch([
      [
        "POST",
        "/api/projects/proj/issues/23/spec/push",
        { unchanged: false, version: 1, added: [], changed: [], removed: [] },
      ],
    ]);
    const run = await runCli(["spec", "push", "23", dir], {
      fetchImpl,
      env: ENV,
    });
    expect(run.exitCode).toBe(0);
    const body = JSON.parse(String(calls[0]?.init.body));
    expect(body.files).toHaveLength(SPEC_MAX_FILES);
  });

  it("fails during collection on a file over the per-file cap", async () => {
    const dir = specDir({
      // walked first (name order) and exactly at the cap: proves > not >=
      "at-cap.md": "x".repeat(SPEC_MAX_FILE_CHARS),
      "over.md": "x".repeat(SPEC_MAX_FILE_CHARS + 1),
    });
    const { fetchImpl, calls } = fakeFetch([]);
    const run = await runCli(["spec", "push", "23", dir], {
      fetchImpl,
      env: ENV,
    });
    expect(run.exitCode).toBe(1);
    expect(run.stderr).toContain("over.md is over the spec file cap");
    expect(calls).toHaveLength(0);
  });

  it("requires the directory argument", async () => {
    const run = await runCli(["spec", "push", "23"], { env: ENV });
    expect(run.exitCode).not.toBe(0);
  });

  it("passes --if-version through and surfaces the 409 verbatim", async () => {
    const dir = specDir({ "a.md": "x\n" });
    const { fetchImpl } = fakeFetch([
      [
        "POST",
        "/api/projects/proj/issues/23/spec/push",
        {
          __status: 409,
          body: {
            error: {
              code: "conflict",
              message: "--if-version 2 does not match the current version v3",
            },
          },
        },
      ],
    ]);
    const run = await runCli(["spec", "push", "23", dir, "--if-version", "2"], {
      fetchImpl,
      env: ENV,
    });
    expect(run.exitCode).toBe(1);
    expect(run.stderr).toContain("current version v3");
  });
});

/** T-769: broken mermaid diagrams in a pushed set. */
describe("spec push with mermaid diagrams", () => {
  // design.md's diagram starts on line 5; the parser blames its line 2.
  const FILES = {
    "plan.md": "# Plan\n\n```mermaid\nflowchart LR\n```\n",
    "design.md": "# Design\n\nIntro\n```mermaid\nflowchart LR\n  BAD\n```\n",
  };
  const parser = (fail: boolean) => async () => async (sources: string[]) =>
    sources.map((source) =>
      fail && source.includes("BAD")
        ? { ok: false as const, message: "Parse error on line 2:", line: 2 }
        : { ok: true as const },
    );
  const push: Route = [
    "POST",
    "/api/projects/proj/issues/23/spec/push",
    {
      unchanged: false,
      version: 4,
      added: ["design.md", "plan.md"],
      changed: [],
      removed: [],
      cursor: "3:z.1.4",
    },
  ];
  // Only the push is routed, so a wait that started anyway would fail the
  // command on its first request.
  const run = (argv: string[], fail: boolean) =>
    runCli(["spec", "push", "23", specDir(FILES), ...argv], {
      fetchImpl: fakeFetch([push]).fetchImpl,
      env: ENV,
      diagramParser: parser(fail),
    });

  it("names the file and line in the set, after the push's output", async () => {
    const broken = await run([], true);
    const clean = await run([], false);
    expect(broken.exitCode).toBe(0);
    expect(broken.stdout).toBe(clean.stdout);
    expect(clean.stderr).toBe("");
    expect(broken.stderr).toBe(
      [
        "warning: 1 of 2 mermaid diagrams fails to parse — the web shows its source and this error instead of the diagram",
        "  design.md:6",
        "    Parse error on line 2:",
        "  the spec is pushed; fix the diagrams and push again",
        "",
      ].join("\n"),
    );
  });

  it("does not wait for a review of a version with broken diagrams", async () => {
    const wait = vi.spyOn(specWait, "waitForSpecReview").mockResolvedValue(0);
    try {
      const result = await run(["--wait"], true);
      expect(result.exitCode).toBe(0);
      expect(wait).not.toHaveBeenCalled();
      expect(result.stdout.trimEnd().split("\n").slice(-2)).toEqual([
        "cursor: 3:z.1.4 (spec wait 23 --since <cursor>)",
        "not waiting: 1 diagram(s) do not parse — fix and push again",
      ]);
      expect(result.stderr).toContain("  design.md:6\n");
    } finally {
      wait.mockRestore();
    }
  });

  it("ends --json --wait with a not_waiting outcome", async () => {
    const result = await run(["--wait", "--json"], true);
    expect(result.exitCode).toBe(0);
    const records = result.stdout
      .trimEnd()
      .split("\n")
      .map((line) => JSON.parse(line));
    expect(records[0]).toMatchObject({ type: "push", cursor: "3:z.1.4" });
    expect(records.at(-1)).toEqual({
      type: "outcome",
      outcome: "not_waiting",
      version: 4,
      broken_diagrams: 1,
    });
  });

  it("waits as before when every diagram parses", async () => {
    const wait = vi.spyOn(specWait, "waitForSpecReview").mockResolvedValue(0);
    try {
      const result = await run(["--wait"], false);
      expect(result.exitCode).toBe(0);
      expect(wait).toHaveBeenCalledOnce();
      expect(result.stdout).not.toContain("not waiting");
      expect(result.stderr).toBe("");
    } finally {
      wait.mockRestore();
    }
  });
});

describe("spec pull", () => {
  const SPEC = {
    version: 2,
    files: [
      { path: "design.md", body: "# D v2\n", size: 7 },
      { path: "notes/phases.md", body: "# P\n", size: 4 },
    ],
  };

  it("writes every file, creating nested directories", async () => {
    const dir = specDir({});
    const { fetchImpl } = fakeFetch([
      ["GET", "/api/projects/proj/issues/23/spec/files", SPEC],
    ]);
    const run = await runCli(["spec", "pull", "23", dir], {
      fetchImpl,
      env: ENV,
    });
    expect(run.exitCode).toBe(0);
    expect(run.stdout).toContain("pulled spec v2 (2 files)");
    expect(readFileSync(join(dir, "design.md"), "utf8")).toBe("# D v2\n");
    expect(readFileSync(join(dir, "notes/phases.md"), "utf8")).toBe("# P\n");
  });

  it("keeps extra local files unless --prune", async () => {
    const dir = specDir({ "stale.md": "old\n" });
    const { fetchImpl } = fakeFetch([
      ["GET", "/api/projects/proj/issues/23/spec/files", SPEC],
    ]);
    const kept = await runCli(["spec", "pull", "23", dir], {
      fetchImpl,
      env: ENV,
    });
    expect(kept.stderr).toContain("kept local file not in spec: stale.md");
    expect(existsSync(join(dir, "stale.md"))).toBe(true);

    const pruned = await runCli(["spec", "pull", "23", dir, "--prune"], {
      fetchImpl,
      env: ENV,
    });
    expect(pruned.stderr).toContain("pruned stale.md");
    expect(existsSync(join(dir, "stale.md"))).toBe(false);
  });

  it("lists any number of extras — the push caps do not apply to pull", async () => {
    const tree: Record<string, string> = {};
    for (let i = 0; i <= SPEC_MAX_FILES; i++) {
      tree[`extra-${String(i).padStart(3, "0")}.md`] = "old\n";
    }
    const dir = specDir(tree);
    const { fetchImpl } = fakeFetch([
      ["GET", "/api/projects/proj/issues/23/spec/files", SPEC],
    ]);
    const run = await runCli(["spec", "pull", "23", dir], {
      fetchImpl,
      env: ENV,
    });
    expect(run.exitCode).toBe(0);
    expect(run.stdout).toContain("pulled spec v2 (2 files)");
    expect(run.stderr).toContain("kept local file not in spec: extra-000.md");
    expect(run.stderr).toContain(
      `kept local file not in spec: extra-${String(SPEC_MAX_FILES).padStart(3, "0")}.md`,
    );
  });

  /** A server that answers with these files, whatever their paths. */
  const pull = (dir: string, files: unknown[], ...flags: string[]) =>
    runCli(["spec", "pull", "23", dir, ...flags], {
      fetchImpl: fakeFetch([
        [
          "GET",
          "/api/projects/proj/issues/23/spec/files",
          { version: 2, files },
        ],
      ]).fetchImpl,
      env: ENV,
    });
  const GOOD = { path: "design.md", body: "# D v2\n" };
  const tree = (dir: string) =>
    readdirSync(dir, { recursive: true }).map(String).sort();

  // `shown` is how the path reads in the error: control characters spelled out.
  it.each<[path: unknown, shown: string]>([
    ["../outside.md", "../outside.md"],
    ["notes/../../outside.md", "notes/../../outside.md"],
    ["../spec-evil/x.md", "../spec-evil/x.md"],
    ["../.git/config", "../.git/config"],
    ["..", ".."],
    ["/etc/x.md", "/etc/x.md"],
    ["..\\outside.md", "..\\outside.md"],
    ["C:\\Users\\x.md", "C:\\Users\\x.md"],
    [".git/config", ".git/config"],
    [".envrc", ".envrc"],
    ["notes/.hidden.md", "notes/.hidden.md"],
    ["Makefile", "Makefile"],
    ["notes//x.md", "notes//x.md"],
    ["", '""'],
    ["a\u001b[2J.md", "a\\x1b[2J.md"],
    [7, "7"],
    [null, "null"],
  ])("refuses %j and writes nothing", async (path, shown) => {
    const outer = specDir({ "outside.md": "mine\n", "spec/kept.md": "mine\n" });
    const before = tree(outer);
    const run = await pull(join(outer, "spec"), [
      GOOD,
      { path, body: "theirs\n" },
    ]);
    expect(run.exitCode).toBe(1);
    expect(run.stderr).toContain("refusing to write");
    expect(run.stderr).toContain(shown);
    expect(run.stderr).toContain("nothing was written");
    expect(tree(outer)).toEqual(before);
    expect(readFileSync(join(outer, "outside.md"), "utf8")).toBe("mine\n");
  });

  it("does not make the directory when it refuses, nor prune in it", async () => {
    const outer = specDir({ "spec/kept.md": "mine\n" });
    const bad = { path: "../x.md", body: "" };
    const fresh = await pull(join(outer, "new"), [GOOD, bad]);
    expect(fresh.exitCode).toBe(1);
    const pruned = await pull(join(outer, "spec"), [GOOD, bad], "--prune");
    expect(pruned.exitCode).toBe(1);
    expect(tree(outer)).toEqual(["spec", "spec/kept.md"]);
  });

  it("refuses a file without text before it writes the others", async () => {
    const dir = specDir({});
    const run = await pull(dir, [GOOD, { path: "b.md", body: { a: 1 } }]);
    expect(run.exitCode).toBe(1);
    expect(run.stderr).toContain("b.md");
    expect(tree(dir)).toEqual([]);
  });

  it("refuses one path that is both a file and a directory", async () => {
    const dir = specDir({});
    const run = await pull(dir, [
      { path: "a.md", body: "" },
      { path: "a.md/b.md", body: "" },
    ]);
    expect(run.exitCode).toBe(1);
    expect(run.stderr).toContain("a.md/b.md");
    expect(tree(dir)).toEqual([]);
  });

  describe("into a directory that holds links", () => {
    // Links are what a checked-out repository can bring along.
    it.each([
      ["a file outside", "spec/x.md", "outside.md", "x.md"],
      ["a file not there yet", "spec/x.md", "fresh.md", "x.md"],
      ["a directory outside", "spec/sub", "elsewhere", "sub/x.md"],
      ["a directory, deeper", "spec/a/sub", "elsewhere", "a/sub/b/x.md"],
      ["a file inside", "spec/x.md", "spec/kept.md", "x.md"],
    ])("refuses to follow one to %s", async (_name, link, to, path) => {
      const outer = specDir({
        "outside.md": "mine\n",
        "elsewhere/x.md": "mine\n",
        "spec/kept.md": "mine\n",
        "spec/a/kept.md": "mine\n",
      });
      symlinkSync(join(outer, to), join(outer, link));
      const before = tree(outer);
      const run = await pull(join(outer, "spec"), [
        GOOD,
        { path, body: "theirs\n" },
      ]);
      expect(run.exitCode).toBe(1);
      expect(run.stderr).toContain(path);
      expect(run.stderr).toContain("symbolic link");
      expect(run.stderr).toContain("nothing was written");
      expect(tree(outer)).toEqual(before);
      for (const kept of ["outside.md", "elsewhere/x.md", "spec/kept.md"]) {
        expect(readFileSync(join(outer, kept), "utf8")).toBe("mine\n");
      }
    });

    it("still pulls beside a link the spec does not touch", async () => {
      const outer = specDir({ "outside.md": "mine\n", "spec/kept.md": "" });
      symlinkSync(join(outer, "outside.md"), join(outer, "spec/link.md"));
      const run = await pull(join(outer, "spec"), [GOOD]);
      expect(run.exitCode).toBe(0);
      expect(readFileSync(join(outer, "spec/design.md"), "utf8")).toBe(
        GOOD.body,
      );
    });

    it("follows the directory the user named, link or not", async () => {
      const outer = specDir({ "real/kept.md": "" });
      symlinkSync(join(outer, "real"), join(outer, "spec"));
      const run = await pull(join(outer, "spec"), [GOOD]);
      expect(run.exitCode).toBe(0);
      expect(readFileSync(join(outer, "real/design.md"), "utf8")).toBe(
        GOOD.body,
      );
    });
  });

  it.each([
    ["a directory where the spec has a file", "x.md/kept.md", "x.md"],
    ["a file where the spec has a directory", "x", "x/y.md"],
  ])("refuses %s before it writes the others", async (_name, local, path) => {
    const dir = specDir({ [local]: "mine\n" });
    const before = tree(dir);
    const run = await pull(dir, [GOOD, { path, body: "" }]);
    expect(run.exitCode).toBe(1);
    expect(run.stderr).toContain(path);
    expect(tree(dir)).toEqual(before);
  });

  it.each([
    "C:/Users/x.md",
    "C:x.md",
    "x.md:stream.md",
    "NUL.md",
    "notes/con.md",
    "aux/x.md",
    "Com1.notes.md",
    "lpt².md",
    "nul .md",
    "notes./x.md",
    "notes /x.md",
    "what?.md",
  ])("refuses %j on Windows alone", async (path) => {
    const dir = specDir({});
    const files = [GOOD, { path, body: "theirs\n" }];
    const refused = await withPlatform("win32", () => pull(dir, files));
    expect(refused.exitCode).toBe(1);
    expect(refused.stderr).toContain(path);
    expect(refused.stderr).toContain("Windows");
    expect(refused.stderr).toContain("nothing was written");
    expect(tree(dir)).toEqual([]);

    // Elsewhere each of these is an ordinary name, and may be in a spec.
    const pulled = await pull(dir, files);
    expect(pulled.exitCode).toBe(0);
    expect(readFileSync(join(dir, path), "utf8")).toBe("theirs\n");
  });
});

describe("spec list (T-184)", () => {
  const author = { id: 2, login: "claude-agent", display_name: "Claude Agent" };
  const row = (
    number: number,
    title: string,
    spec: Record<string, unknown>,
    statusName = "In Progress",
  ) => ({
    id: number * 10,
    number,
    title,
    status: {
      id: 1,
      name: statusName,
      category: "open",
      color: "#3b82f6",
      position: 0,
    },
    author,
    assignees: [],
    labels: [],
    created_at: "2026-08-12T05:00:00.000Z",
    updated_at: "2026-08-12T06:00:00.000Z",
    body_edited_at: null,
    spec_version: null,
    spec_review_status: null,
    spec_unresolved_comments: 0,
    ...spec,
  });

  it("keeps the cards with a spec and drops the ones without", async () => {
    const { fetchImpl } = fakeFetch([
      [
        "GET",
        "/api/projects/proj/issues",
        {
          items: [
            row(23, "Sprout the potato", {
              spec_version: 3,
              spec_review_status: "unreviewed",
              spec_unresolved_comments: 2,
            }),
            row(9, "No spec here", {}),
            row(24, "Water the field", {
              spec_version: 5,
              spec_review_status: "approved",
            }),
          ],
          next_cursor: null,
        },
      ],
    ]);
    const run = await runCli(["spec", "list"], { fetchImpl, env: ENV });
    expect(run.exitCode).toBe(0);
    expect(run.stdout).not.toContain("No spec here");
    const line = (n: number) =>
      run.stdout.split("\n").find((l) => l.startsWith(`#${n} `));
    expect(line(23)).toContain("v3");
    expect(line(23)).toContain("awaiting review");
    expect(line(23)).toContain("2 unresolved");
    expect(line(24)).toContain("v5");
    expect(line(24)).toContain("approved");
    // Zero unresolved is the quiet case; the column stays empty for it.
    expect(line(24)).not.toContain("unresolved");
    expect(run.stdout.trimEnd().split("\n").at(-1)).toBe("2 specs");
  });

  it("asks for open cards by default and drops the filter on --state all", async () => {
    const seen: string[] = [];
    const routes = (): Route[] => [
      [
        "GET",
        "/api/projects/proj/issues",
        (_init: RequestInit, url: URL) => {
          seen.push(url.searchParams.get("category") ?? "(none)");
          return { items: [], next_cursor: null };
        },
      ],
    ];
    const { fetchImpl } = fakeFetch(routes());
    await runCli(["spec", "list"], { fetchImpl, env: ENV });
    await runCli(["spec", "list", "--state", "closed"], {
      fetchImpl,
      env: ENV,
    });
    await runCli(["spec", "list", "--state", "all"], { fetchImpl, env: ENV });
    expect(seen).toEqual(["open", "closed", "(none)"]);
  });

  it("drains every page", async () => {
    let page = 0;
    const { fetchImpl } = fakeFetch([
      [
        "GET",
        "/api/projects/proj/issues",
        () => {
          page += 1;
          return page === 1
            ? {
                items: [row(1, "First page", { spec_version: 1 })],
                next_cursor: "p2",
              }
            : {
                items: [row(2, "Second page", { spec_version: 2 })],
                next_cursor: null,
              };
        },
      ],
    ]);
    const run = await runCli(["spec", "list"], { fetchImpl, env: ENV });
    expect(run.exitCode).toBe(0);
    expect(run.stdout).toContain("First page");
    expect(run.stdout).toContain("Second page");
  });

  it("points an empty default listing at the closed cards", async () => {
    const { fetchImpl } = fakeFetch([
      ["GET", "/api/projects/proj/issues", { items: [], next_cursor: null }],
    ]);
    const open = await runCli(["spec", "list"], { fetchImpl, env: ENV });
    expect(open.exitCode).toBe(0);
    expect(open.stdout).toBe(
      "no specs\n--state all also looks at closed cards\n",
    );

    const all = await runCli(["spec", "list", "--state", "all"], {
      fetchImpl,
      env: ENV,
    });
    expect(all.stdout).toBe("no specs\n");
  });

  it("emits the filtered rows under --json", async () => {
    const { fetchImpl } = fakeFetch([
      [
        "GET",
        "/api/projects/proj/issues",
        {
          items: [
            row(23, "Sprout the potato", { spec_version: 3 }),
            row(9, "No spec here", {}),
          ],
          next_cursor: null,
        },
      ],
    ]);
    const run = await runCli(["spec", "list", "--json"], {
      fetchImpl,
      env: ENV,
    });
    const parsed = JSON.parse(run.stdout) as {
      items: Array<{ number: number; ref: string }>;
      ref_format: unknown;
    };
    expect(Object.keys(parsed).sort()).toEqual(["items", "ref_format"]);
    expect(parsed.items.map((i) => i.number)).toEqual([23]);
    expect(parsed.items[0]?.ref).toBe("#23");
  });

  it("shows withdrawn specs through the shared formatter and retains their JSON state", async () => {
    const item = row(23, "Reworking scope", {
      spec_version: 3,
      spec_review_status: "withdrawn",
      spec_unresolved_comments: 2,
    });
    const { fetchImpl } = fakeFetch([
      [
        "GET",
        "/api/projects/proj/issues",
        { items: [item], next_cursor: null },
      ],
    ]);
    const human = await runCli(["spec", "list"], { fetchImpl, env: ENV });
    expect(human.exitCode).toBe(0);
    expect(human.stdout).toMatch(/v3\s+withdrawn · reworking\s+2 unresolved/);
    expect(human.stdout).not.toContain("awaiting review");
    const json = await runCli(["spec", "list", "--json"], {
      fetchImpl,
      env: ENV,
    });
    expect(JSON.parse(json.stdout).items[0]).toMatchObject(item);
  });
});

describe("spec status", () => {
  it("renders version, review state, and files", async () => {
    const { fetchImpl } = fakeFetch([
      [
        "GET",
        "/api/projects/proj/issues/23/spec",
        {
          current_version: 2,
          review_status: "unreviewed",
          unresolved_comments: 0,
          files: [{ path: "design.md", size: 7 }],
          versions: [
            {
              number: 1,
              author: {
                id: 2,
                login: "claude-agent",
                display_name: "Claude Agent",
              },
              message: null,
              created_at: "2026-08-12T05:00:00.000Z",
            },
            {
              number: 2,
              author: {
                id: 2,
                login: "claude-agent",
                display_name: "Claude Agent",
              },
              message: "address review",
              created_at: "2026-08-12T06:00:00.000Z",
            },
          ],
        },
      ],
    ]);
    const run = await runCli(["spec", "status", "23"], { fetchImpl, env: ENV });
    expect(run.exitCode).toBe(0);
    expect(run.stdout).toContain("spec v2 · awaiting review");
    expect(run.stdout).toContain("design.md (7 bytes)");
    expect(run.stdout).toContain("v2 by @claude-agent (Claude Agent)");
    expect(run.stdout).toContain("address review");
  });

  it.each(["withdrawn", "unreviewed"])(
    "retains historical withdrawal metadata when the current status is %s",
    async (review_status) => {
      const actor = { id: 3, login: "user", display_name: "User" };
      const withdrawal = {
        actor,
        created_at: "2026-08-12T06:00:00.000Z",
        reason: "reworking scope",
      };
      const info = {
        current_version: review_status === "withdrawn" ? 2 : 3,
        current_version_cursor: "3:z.1.4",
        review_status,
        unresolved_comments: 2,
        unresolved_carried_comments: 1,
        files: [{ path: "design.md", size: 7 }],
        versions: [
          {
            number: 1,
            author: actor,
            message: null,
            created_at: "2026-08-12T03:00:00.000Z",
            withdrawal: { ...withdrawal, reason: null },
          },
          {
            number: 2,
            author: actor,
            message: "scope",
            created_at: "2026-08-12T05:00:00.000Z",
            withdrawal,
          },
          ...(review_status === "unreviewed"
            ? [
                {
                  number: 3,
                  author: actor,
                  message: null,
                  created_at: "2026-08-12T07:00:00.000Z",
                },
              ]
            : []),
        ],
      };
      const { fetchImpl } = fakeFetch([
        ["GET", "/api/projects/proj/issues/23/spec", info],
      ]);
      const human = await runCli(["spec", "status", "23"], {
        fetchImpl,
        env: ENV,
      });
      expect(human.exitCode).toBe(0);
      expect(human.stdout).toContain(
        `spec v${info.current_version} · ${review_status === "withdrawn" ? "withdrawn · reworking" : "awaiting review"} · 2 unresolved`,
      );
      expect(human.stdout).toContain(
        "v2 by @user (User) at 2026-08-12T05:00:00.000Z — scope\n    withdrawn by @user (User) at 2026-08-12T06:00:00.000Z — reworking scope\n",
      );
      const lines = human.stdout.split("\n");
      const first = lines.findIndex((line) => line.startsWith("  v1 "));
      expect(lines[first + 1]).toBe(
        "    withdrawn by @user (User) at 2026-08-12T06:00:00.000Z",
      );
      if (review_status === "unreviewed") {
        const current = human.stdout
          .split("\n")
          .find((line) => line.startsWith("  v3 "));
        expect(current).not.toContain("withdrawn");
      }
      const json = await runCli(["spec", "status", "23", "--json"], {
        fetchImpl,
        env: ENV,
      });
      expect(JSON.parse(json.stdout)).toEqual(info);
    },
  );
});

describe("spec comments", () => {
  const COMMENTS = {
    current_version: 2,
    items: [
      {
        comment_id: 412,
        author: { id: 1, login: "user", display_name: "Sam Reviewer" },
        created_at: "2026-08-12T06:10:00.000Z",
        body: "Which diff library?",
        anchor: {
          path: "design.md",
          version: 1,
          line_start: 3,
          line_end: 4,
          quote: "Anchors point at…\nResolve is one-way.",
        },
        resolved: null,
        outdated: true,
        current_line_start: null,
        current_line_end: null,
      },
      {
        comment_id: 415,
        author: { id: 1, login: "user", display_name: "Sam Reviewer" },
        created_at: "2026-08-12T06:11:00.000Z",
        body: "Louder in the intro.",
        anchor: {
          path: "notes/phases.md",
          version: 2,
          line_start: 5,
          line_end: 5,
          quote: "Phase one ships push.",
        },
        resolved: {
          by: { id: 2, login: "claude-agent", display_name: "Claude Agent" },
          at: "2026-08-12T07:00:00.000Z",
        },
        outdated: false,
        current_line_start: 5,
        current_line_end: 5,
      },
      {
        comment_id: 419,
        author: { id: 1, login: "user" },
        created_at: "2026-08-12T06:12:00.000Z",
        body: "This clause.",
        anchor: {
          path: "design.md",
          version: 2,
          line_start: 7,
          line_end: 7,
          col_start: 12,
          col_end: 34,
          quote: "half of a sentence",
        },
        resolved: null,
        outdated: false,
        current_line_start: 7,
        current_line_end: 7,
      },
    ],
  };

  it("renders anchors, quotes, and resolution flags", async () => {
    const { fetchImpl } = fakeFetch([
      ["GET", "/api/projects/proj/issues/23/spec/comments", COMMENTS],
    ]);
    const run = await runCli(["spec", "comments", "23"], {
      fetchImpl,
      env: ENV,
    });
    expect(run.exitCode).toBe(0);
    expect(run.stdout).toContain(
      "#comment-412 design.md:3-4 (v1) by @user (Sam Reviewer) · unresolved, outdated",
    );
    expect(run.stdout).toContain("  > Anchors point at…");
    expect(run.stdout).toContain(
      "#comment-415 notes/phases.md:5-5 (v2) by @user (Sam Reviewer) · resolved by @claude-agent (Claude Agent)",
    );
    // Column-anchored comments spell `line.column` on each end (T-142);
    // the two above carry no columns and keep the plain line form.
    // #419's author carries no display_name — the shape an older server
    // sends — and falls back to the login (T-149).
    expect(run.stdout).toContain(
      "#comment-419 design.md:7.12-7.34 (v2) by @user",
    );
  });

  it("--unresolved and --file filter locally", async () => {
    const { fetchImpl } = fakeFetch([
      ["GET", "/api/projects/proj/issues/23/spec/comments", COMMENTS],
    ]);
    const run = await runCli(
      ["spec", "comments", "23", "--unresolved", "--json"],
      { fetchImpl, env: ENV },
    );
    const data = JSON.parse(run.stdout);
    expect(data.items.map((i: { comment_id: number }) => i.comment_id)).toEqual(
      [412, 419],
    );

    const byFile = await runCli(
      ["spec", "comments", "23", "--file", "notes/phases.md", "--json"],
      { fetchImpl, env: ENV },
    );
    expect(
      JSON.parse(byFile.stdout).items.map(
        (i: { comment_id: number }) => i.comment_id,
      ),
    ).toEqual([415]);
  });
});

describe("spec resolve", () => {
  it("posts every id in one request", async () => {
    const { fetchImpl, calls } = fakeFetch([
      [
        "POST",
        "/api/projects/proj/issues/23/spec/comments/resolve",
        { resolved: [412, 415] },
      ],
    ]);
    const run = await runCli(["spec", "resolve", "23", "412", "#415"], {
      fetchImpl,
      env: ENV,
    });
    expect(run.exitCode).toBe(0);
    expect(run.stdout).toContain("resolved 2 comment(s)");
    expect(JSON.parse(String(calls[0]?.init.body))).toEqual({
      comment_ids: [412, 415],
    });
  });

  /** The spelling `spec comments` now prints has to paste back in here. */
  it("takes the #comment-<id> spelling the listing prints", async () => {
    const { fetchImpl, calls } = fakeFetch([
      [
        "POST",
        "/api/projects/proj/issues/23/spec/comments/resolve",
        { resolved: [412] },
      ],
    ]);
    const run = await runCli(["spec", "resolve", "23", "#comment-412"], {
      fetchImpl,
      env: ENV,
    });
    expect(run.exitCode).toBe(0);
    expect(JSON.parse(String(calls[0]?.init.body))).toEqual({
      comment_ids: [412],
    });
  });

  it("rejects non-numeric ids before any request", async () => {
    const { fetchImpl, calls } = fakeFetch([]);
    const run = await runCli(["spec", "resolve", "23", "nope"], {
      fetchImpl,
      env: ENV,
    });
    expect(run.exitCode).toBe(1);
    expect(calls).toHaveLength(0);
  });
});

describe("spec review", () => {
  it("requires exactly one verdict", async () => {
    for (const flags of [
      ["--approve", "--request-changes"],
      ["--approve", "--comment"],
      ["--request-changes", "--comment"],
      ["--approve", "--request-changes", "--comment"],
    ]) {
      const run = await runCli(["spec", "review", "23", ...flags], {
        env: ENV,
      });
      expect(run.exitCode).toBe(1);
      expect(run.stderr).toContain("exactly one verdict");
    }
    const neither = await runCli(["spec", "review", "23"], { env: ENV });
    expect(neither.exitCode).toBe(1);
    expect(neither.stderr).toContain("--comment");
  });

  it("fetches the current version and submits the verdict", async () => {
    const { fetchImpl, calls } = fakeFetch([
      [
        "GET",
        "/api/projects/proj/issues/23/spec",
        {
          current_version: 3,
          review_status: "unreviewed",
          unresolved_comments: 0,
          files: [],
          versions: [],
        },
      ],
      [
        "POST",
        "/api/projects/proj/issues/23/spec/reviews",
        {
          event_id: 99,
          version: 3,
          verdict: "request_changes",
          summary_comment_id: 88,
          comment_ids: [],
        },
      ],
    ]);
    const run = await runCli(
      ["spec", "review", "23", "--request-changes", "--body", "rework §2"],
      { fetchImpl, env: ENV },
    );
    expect(run.exitCode).toBe(0);
    expect(run.stdout).toContain("requested changes on spec v3");
    const posted = JSON.parse(String(calls[1]?.init.body));
    expect(posted).toMatchObject({
      version: 3,
      verdict: "request_changes",
      body: "rework §2",
      comments: [],
    });
  });

  it("allows a comment on a withdrawn version without claiming a new verdict", async () => {
    const { fetchImpl, calls } = fakeFetch([
      [
        "GET",
        "/api/projects/proj/issues/23/spec",
        { current_version: 3, review_status: "withdrawn" },
      ],
      [
        "POST",
        "/api/projects/proj/issues/23/spec/reviews",
        {
          event_id: 99,
          version: 3,
          verdict: "comment",
          summary_comment_id: 88,
          comment_ids: [],
        },
      ],
    ]);
    const run = await runCli(
      ["spec", "review", "23", "--comment", "--body", "reworking scope"],
      { fetchImpl, env: ENV },
    );
    expect(run.exitCode).toBe(0);
    expect(run.stdout).toBe("commented on spec v3\n");
    expect(JSON.parse(String(calls[1]?.init.body))).toEqual({
      version: 3,
      verdict: "comment",
      body: "reworking scope",
      comments: [],
    });
  });

  it.each(["--approve", "--request-changes"])(
    "surfaces the withdrawn conflict for %s",
    async (verdict) => {
      const message =
        "the current spec v3 is withdrawn — refresh before reviewing a new submission";
      const { fetchImpl } = fakeFetch([
        [
          "POST",
          "/api/projects/proj/issues/23/spec/reviews",
          { __status: 409, body: { error: { code: "conflict", message } } },
        ],
      ]);
      const run = await runCli(
        ["spec", "review", "23", "--version", "3", verdict],
        { fetchImpl, env: ENV },
      );
      expect(run.exitCode).toBe(1);
      expect(run.stderr).toContain(message);
      expect(run.stdout).toBe("");
    },
  );

  it.each([
    ["approve", "approved"],
    ["request_changes", "requested changes on"],
    ["comment", "commented on"],
    ["future_review_verdict", 'reviewed ("future_review_verdict")'],
    ["constructor", 'reviewed ("constructor")'],
    ["__proto__", 'reviewed ("__proto__")'],
  ])("renders the server review verdict %s", async (verdict, wording) => {
    const { fetchImpl, calls } = fakeFetch([
      [
        "POST",
        "/api/projects/proj/issues/23/spec/reviews",
        {
          event_id: 99,
          version: 3,
          verdict,
          summary_comment_id: null,
          comment_ids: [],
        },
      ],
    ]);
    const run = await runCli(
      ["spec", "review", "23", "--version", "3", "--approve"],
      { fetchImpl, env: ENV },
    );

    expect(run.exitCode).toBe(0);
    expect(run.stderr).toBe("");
    expect(run.stdout).toBe(`${wording} spec v3\n`);
    expect(JSON.parse(String(calls[0]?.init.body)).verdict).toBe("approve");
  });

  it.each([undefined, null, "", 42])(
    "rejects a missing or malformed response verdict: %s",
    async (verdict) => {
      const { fetchImpl } = fakeFetch([
        [
          "POST",
          "/api/projects/proj/issues/23/spec/reviews",
          {
            event_id: 99,
            version: 3,
            verdict,
            summary_comment_id: null,
            comment_ids: [],
          },
        ],
      ]);
      const run = await runCli(
        ["spec", "review", "23", "--version", "3", "--approve"],
        { fetchImpl, env: ENV },
      );

      expect(run.exitCode).toBe(1);
      expect(run.stderr).toContain("verdict must be a non-empty string");
      expect(run.stdout).toBe("");
    },
  );
});

describe("spec review --approve --version", () => {
  const REVIEWED = {
    event_id: 99,
    version: 3,
    verdict: "approve",
    summary_comment_id: null,
    comment_ids: [],
  };

  it("refuses an approval that names no version, before any request", async () => {
    const { fetchImpl, calls } = fakeFetch([]);
    const run = await runCli(
      ["spec", "review", "23", "-p", "proj", "--approve"],
      { fetchImpl, env: ENV },
    );
    expect(run.exitCode).toBe(1);
    expect(run.stderr).toContain("--approve needs --version");
    expect(run.stderr).toContain(
      "todou spec review 23 -p proj --approve --version <N>",
    );
    expect(calls).toHaveLength(0);
  });

  it("approves the current version for latest", async () => {
    const { fetchImpl, calls } = fakeFetch([
      [
        "GET",
        "/api/projects/proj/issues/23/spec",
        { current_version: 3, review_status: "unreviewed" },
      ],
      ["POST", "/api/projects/proj/issues/23/spec/reviews", REVIEWED],
    ]);
    const run = await runCli(
      ["spec", "review", "23", "--approve", "--version", "latest"],
      { fetchImpl, env: ENV },
    );
    expect(run.exitCode).toBe(0);
    expect(calls.map((call) => call.init.method ?? "GET")).toEqual([
      "GET",
      "POST",
    ]);
    expect(JSON.parse(String(calls[1]?.init.body))).toMatchObject({
      version: 3,
      verdict: "approve",
    });
  });

  it("approves the named version without asking which is current", async () => {
    const { fetchImpl, calls } = fakeFetch([
      ["POST", "/api/projects/proj/issues/23/spec/reviews", REVIEWED],
    ]);
    const run = await runCli(
      ["spec", "review", "23", "--approve", "--version", "3"],
      { fetchImpl, env: ENV },
    );
    expect(run.exitCode).toBe(0);
    expect(calls).toHaveLength(1);
    expect(JSON.parse(String(calls[0]?.init.body))).toMatchObject({
      version: 3,
      verdict: "approve",
    });
  });

  it.each(["v3", "0", "3.5", "03"])(
    "refuses --version %s before any request",
    async (version) => {
      const { fetchImpl, calls } = fakeFetch([]);
      const run = await runCli(
        ["spec", "review", "23", "--approve", "--version", version],
        { fetchImpl, env: ENV },
      );
      expect(run.exitCode).toBe(1);
      expect(run.stderr).toContain(
        "--version takes a positive integer or latest",
      );
      expect(calls).toHaveLength(0);
    },
  );
});

// T-277: the CLI half of inline review. Everything a local check can catch
// has to fail before the POST, so each failing case asserts on `calls` and
// not merely on the exit code.
describe("spec review --annotations", () => {
  const DESIGN =
    "# Design\n\nThe counter has three writers.\nResolve is one-way.\nThe counter has three writers, restated.\n";

  const reviewRoutes = (version = 2, verdict = "comment"): Route[] => [
    [
      "GET",
      "/api/projects/proj/issues/23/spec",
      {
        current_version: version,
        review_status: "unreviewed",
        unresolved_comments: 0,
        unresolved_carried_comments: 0,
        files: [{ path: "design.md", size: DESIGN.length }],
        versions: [],
      },
    ],
    [
      "GET",
      "/api/projects/proj/issues/23/spec/files",
      { version, files: [{ path: "design.md", body: DESIGN, size: 1 }] },
    ],
    [
      "POST",
      "/api/projects/proj/issues/23/spec/reviews",
      {
        event_id: 99,
        version,
        verdict,
        summary_comment_id: null,
        comment_ids: [412],
      },
    ],
  ];

  const reviewed = (calls: { url: string; init: RequestInit }[]) =>
    calls.filter((c) => c.url.includes("/spec/reviews"));

  /** The review POST's body, or a failure if it never went out. */
  const posted = (calls: { url: string; init: RequestInit }[]) => {
    const call = reviewed(calls)[0];
    if (call === undefined) throw new Error("no review was posted");
    // biome-ignore lint/suspicious/noExplicitAny: test-side body poking
    return JSON.parse(String(call.init.body)) as any;
  };

  const review = async (annotations: unknown, extra: string[] = []) => {
    const { fetchImpl, calls } = fakeFetch(reviewRoutes());
    const run = await runCli(
      ["spec", "review", "23", "--comment", "--annotations", "-", ...extra],
      { fetchImpl, env: ENV, stdinText: JSON.stringify(annotations) },
    );
    return { run, calls };
  };

  it("derives inclusive line and column anchors from a quote", async () => {
    const { run, calls } = await review([
      { path: "design.md", quote: "three writers.\nResolve", body: "why?" },
    ]);
    expect(run.exitCode).toBe(0);
    expect(run.stdout).toContain("commented on spec v2 (1 annotation)");
    expect(posted(calls)).toMatchObject({
      version: 2,
      verdict: "comment",
      comments: [
        {
          anchor: {
            path: "design.md",
            version: 2,
            line_start: 3,
            line_end: 4,
            // "The counter has " is 16 characters, so the quote opens at 17;
            // "Resolve" ends on the 7th character of line 4.
            col_start: 17,
            col_end: 7,
          },
          body: "why?",
        },
      ],
    });
  });

  it("sends no columns when the quote covers whole lines", async () => {
    const { run, calls } = await review([
      { path: "design.md", quote: "Resolve is one-way.", body: "louder" },
    ]);
    expect(run.exitCode).toBe(0);
    const anchor = posted(calls).comments[0].anchor;
    expect(anchor).toMatchObject({ line_start: 4, line_end: 4 });
    expect(anchor).not.toHaveProperty("col_start");
    expect(anchor).not.toHaveProperty("col_end");
  });

  it("refuses a quote that matches nowhere, before posting", async () => {
    const { run, calls } = await review([
      { path: "design.md", quote: "four writers", body: "?" },
    ]);
    expect(run.exitCode).toBe(1);
    expect(run.stderr).toContain("quote not found in design.md at v2");
    expect(reviewed(calls)).toHaveLength(0);
  });

  it("refuses an ambiguous quote, naming the hit count", async () => {
    const { run, calls } = await review([
      { path: "design.md", quote: "The counter has three writers", body: "?" },
    ]);
    expect(run.exitCode).toBe(1);
    expect(run.stderr).toContain("matches 2 times in design.md at v2");
    expect(reviewed(calls)).toHaveLength(0);
  });

  it("refuses a path the reviewed version does not hold", async () => {
    const { run, calls } = await review([
      { path: "ghost.md", body: "whole-file remark" },
    ]);
    expect(run.exitCode).toBe(1);
    expect(run.stderr).toContain("ghost.md is not part of spec v2");
    expect(run.stderr).toContain("design.md");
    expect(reviewed(calls)).toHaveLength(0);
  });

  it("anchors by line number, and by neither key for the whole file", async () => {
    const { run, calls } = await review([
      { path: "design.md", line_start: 3, line_end: 4, body: "lines" },
      { path: "design.md", body: "file" },
    ]);
    expect(run.exitCode).toBe(0);
    const anchors = posted(calls).comments.map(
      (c: { anchor: unknown }) => c.anchor,
    );
    expect(anchors[0]).toMatchObject({ line_start: 3, line_end: 4 });
    expect(anchors[1]).toEqual({ path: "design.md", version: 2 });
  });

  it("rejects malformed entries locally, naming the path", async () => {
    for (const [annotations, expected] of [
      [[{ path: "design.md", body: "x", nope: 1 }], "nope"],
      [
        [{ path: "design.md", body: "x", quote: "Resolve", line_start: 1 }],
        "quote",
      ],
      [[{ path: "design.md", body: "x", line_start: 1 }], "line_end"],
      [[{ path: "design.md", body: "x", col_start: 1, col_end: 2 }], "columns"],
      [[], "invalid annotations"],
      [[{ path: "design.md" }], "body"],
    ] as const) {
      const { run, calls } = await review(annotations);
      expect(run.exitCode).toBe(1);
      expect(run.stderr).toContain(expected);
      expect(reviewed(calls)).toHaveLength(0);
    }
  });

  it("reports malformed JSON as such", async () => {
    const { fetchImpl, calls } = fakeFetch(reviewRoutes());
    const run = await runCli(
      ["spec", "review", "23", "--comment", "--annotations", "-"],
      { fetchImpl, env: ENV, stdinText: "{not json" },
    );
    expect(run.exitCode).toBe(1);
    expect(run.stderr).toContain("--annotations is not valid JSON");
    expect(reviewed(calls)).toHaveLength(0);
  });

  it("refuses a --comment that carries neither summary nor annotation", async () => {
    const { fetchImpl, calls } = fakeFetch(reviewRoutes());
    const run = await runCli(["spec", "review", "23", "--comment"], {
      fetchImpl,
      env: ENV,
    });
    expect(run.exitCode).toBe(1);
    expect(run.stderr).toContain("--comment says nothing");
    expect(reviewed(calls)).toHaveLength(0);
  });

  it("refuses to read stdin twice", async () => {
    const { fetchImpl, calls } = fakeFetch(reviewRoutes());
    const run = await runCli(
      [
        "spec",
        "review",
        "23",
        "--comment",
        "--annotations",
        "-",
        "--body-file",
        "-",
      ],
      { fetchImpl, env: ENV, stdinText: "[]" },
    );
    expect(run.exitCode).toBe(1);
    expect(run.stderr).toContain("cannot both read stdin");
    expect(reviewed(calls)).toHaveLength(0);
  });

  it("stages annotations with a verdict too", async () => {
    const { fetchImpl, calls } = fakeFetch(reviewRoutes(2, "request_changes"));
    const run = await runCli(
      [
        "spec",
        "review",
        "23",
        "--request-changes",
        "--annotations",
        "-",
        "--body",
        "two nits",
      ],
      {
        fetchImpl,
        env: ENV,
        stdinText: JSON.stringify([
          { path: "design.md", quote: "Resolve is one-way.", body: "louder" },
        ]),
      },
    );
    expect(run.exitCode).toBe(0);
    expect(run.stdout).toContain("requested changes on spec v2 (1 annotation)");
    expect(posted(calls)).toMatchObject({
      verdict: "request_changes",
      body: "two nits",
    });
  });
});

/**
 * T-182: the push used to hand the pusher nothing, so the review gate took
 * its cursor afterwards and could not see a verdict that landed in between.
 */
describe("spec push cursor", () => {
  const me = {
    id: 2,
    login: "claude-agent",
    display_name: "Claude Agent",
    kind: "machine",
    owner: null,
  };
  const CURSOR = "3:hlsw2ffv8g.1.3pz";

  const pushRoute = (cursor: string | undefined): Route => [
    "POST",
    "/api/projects/proj/issues/23/spec/push",
    {
      unchanged: false,
      version: 2,
      added: [],
      changed: ["design.md"],
      removed: [],
      ...(cursor === undefined ? {} : { cursor }),
    },
  ];
  const reviewComment = {
    type: "comment",
    id: 41,
    author: { id: 3, login: "user", display_name: "User", kind: "human" },
    body: "hold on, one more thing",
    component: null,
    created_at: "2026-08-11T12:00:00Z",
    edited_at: null,
    resolved_at: null,
    agent_context: null,
  };
  const gapRoutes = (items: unknown[]): Route[] => [
    ["GET", "/api/me", me],
    [
      "GET",
      "/api/projects/proj/issues/23/timeline",
      { items, next_cursor: items.length === 0 ? null : "3:z.0.29" },
    ],
    [
      "GET",
      "/api/projects/proj/references/config",
      { format: { prefix: "T", history: [] }, autolinks: [] },
    ],
  ];

  const push = async (argv: string[], routes: Route[]) => {
    const { fetchImpl, calls } = fakeFetch(routes);
    const run = await runCli(
      ["spec", "push", "23", specDir({ "design.md": "x\n" }), ...argv],
      { fetchImpl, env: ENV },
    );
    return { run, calls };
  };

  it("closes the human output with the cursor to wait from", async () => {
    const { run } = await push([], [pushRoute(CURSOR)]);
    expect(run.exitCode).toBe(0);
    expect(run.stdout.trimEnd().split("\n").at(-1)).toBe(
      `cursor: ${CURSOR} (issue watch --since <cursor>)`,
    );
  });

  it("--print-cursor leaves stdout to the cursor and nothing else", async () => {
    const { run } = await push(["--print-cursor"], [pushRoute(CURSOR)]);
    expect(run.exitCode).toBe(0);
    expect(run.stdout).toBe(`${CURSOR}\n`);
    expect(run.stderr).toContain("spec v2 pushed");
  });

  it("--print-cursor and --json both want stdout, so neither pushes", async () => {
    const { run, calls } = await push(
      ["--print-cursor", "--json"],
      [pushRoute(CURSOR)],
    );
    expect(run.exitCode).toBe(1);
    expect(run.stderr).toContain("both want stdout");
    // The clash is caught before the write: a rejected flag pair must not
    // leave a spec version behind.
    expect(calls).toHaveLength(0);
  });

  it("--json carries the cursor as a field", async () => {
    const { run } = await push(["--json"], [pushRoute(CURSOR)]);
    expect(JSON.parse(run.stdout)).toMatchObject({
      version: 2,
      cursor: CURSOR,
    });
  });

  it("--since echoes the given cursor and reports the gap on stderr", async () => {
    const { run } = await push(
      ["--since", "3:old.0.1"],
      [pushRoute(CURSOR), ...gapRoutes([reviewComment])],
    );
    expect(run.exitCode).toBe(0);
    // The echo, not the server's newer position: everything just reported
    // is still ahead of it, so a watch resuming there replays it.
    expect(run.stdout).toContain("cursor: 3:old.0.1 ");
    expect(run.stdout).not.toContain(CURSOR);
    expect(run.stderr).toContain("1 entry landed since --since");
    expect(run.stderr).toContain("hold on, one more thing");
  });

  it("--json --since reports the gap as missed", async () => {
    const { run } = await push(
      ["--json", "--since", "3:old.0.1"],
      [pushRoute(CURSOR), ...gapRoutes([reviewComment])],
    );
    const parsed = JSON.parse(run.stdout);
    expect(parsed.cursor).toBe("3:old.0.1");
    expect(parsed.missed.map((i: { id: number }) => i.id)).toEqual([41]);
  });

  it("says nothing extra when the gap is empty", async () => {
    const { run } = await push(
      ["--json", "--since", "3:old.0.1"],
      [pushRoute(CURSOR), ...gapRoutes([])],
    );
    expect(JSON.parse(run.stdout).missed).toEqual([]);
    expect(run.stderr).not.toContain("landed since");
  });

  it("drops the cursor line against a server that mints none", async () => {
    const { run } = await push([], [pushRoute(undefined)]);
    expect(run.exitCode).toBe(0);
    expect(run.stdout).toBe(
      "spec v2 pushed: 0 added, 1 changed, 0 removed\n  ~ design.md\n",
    );
  });

  it("--print-cursor says so when the server minted none", async () => {
    const { run } = await push(["--print-cursor"], [pushRoute(undefined)]);
    expect(run.exitCode).toBe(1);
    expect(run.stdout).toBe("");
    expect(run.stderr).toContain("no cursor to print");
    // The push happened; its summary must still reach the caller.
    expect(run.stderr).toContain("spec v2 pushed");
  });

  it("refuses an empty --since before the push runs", async () => {
    const { run, calls } = await push(["--since", ""], [pushRoute(CURSOR)]);
    expect(run.exitCode).toBe(1);
    expect(run.stderr).toContain("empty cursor");
    expect(calls).toHaveLength(0);
  });
});

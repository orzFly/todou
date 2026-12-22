import { describe, expect, it } from "vitest";
import { joinSearchTerms, paintSnippet } from "../src/commands/search.ts";
import type { Painter } from "../src/format.ts";
import { fakeFetch, loggedInEnv, type Route, runCli } from "./harness.ts";

const statuses = [
  { id: 1, name: "Todo", category: "open", color: "#6b7280", position: 0 },
  { id: 2, name: "Next", category: "open", color: "#3b82f6", position: 1 },
];
const labels = [{ id: 7, name: "area:cli", color: "#ef4444" }];
const members = [
  {
    id: 2,
    login: "claude",
    display_name: "Claude",
    kind: "machine",
    owner: null,
    role: "writer",
  },
];

const hit = (over: Record<string, unknown> = {}) => ({
  kind: "issue",
  issue: { number: 141, title: "全文搜索", status: statuses[0] },
  comment_id: null,
  spec_path: null,
  field: "title",
  snippet: { text: "增加项目内全文搜索功能", ranges: [[5, 9]] },
  updated_at: "2026-08-30T08:00:00Z",
  ...over,
});

const refConfig = { format: { prefix: "T", history: [] }, autolinks: [] };

function routes(page: object, extra: Route[] = []): Route[] {
  return [
    ["GET", "/api/projects/todou/references/config", refConfig],
    ["GET", "/api/projects/todou/search", { diagnostics: [], ...page }],
    ...extra,
  ];
}

describe("todou search", () => {
  it("prints one line per hit, with the locator and a count", async () => {
    const { fetchImpl, calls } = fakeFetch(
      routes({
        items: [
          hit(),
          hit({
            kind: "comment",
            comment_id: 88,
            field: "body",
            snippet: { text: "实测：全文搜索走 GIN", ranges: [[3, 7]] },
          }),
          hit({
            kind: "spec",
            spec_path: "design.md",
            field: "body",
            snippet: { text: "全文搜索的定稿", ranges: [[0, 4]] },
          }),
        ],
        has_more: false,
      }),
    );
    const res = await runCli(["search", "全文搜索"], {
      fetchImpl,
      env: loggedInEnv("todou"),
    });
    expect(res.exitCode).toBe(0);
    const lines = res.stdout.trimEnd().split("\n");
    expect(lines).toHaveLength(4);
    expect(lines[0]).toMatch(/^T-141\s+issue\s+增加项目内全文搜索功能$/);
    expect(lines[1]).toMatch(/^T-141\s+#comment-88\s+实测：全文搜索走 GIN$/);
    expect(lines[2]).toMatch(/^T-141\s+spec design\.md\s+全文搜索的定稿$/);
    expect(lines[3]).toBe("3 hits");

    const url = new URL(
      calls.find((c) => c.url.includes("/search"))?.url as string,
      "http://stub.test",
    );
    expect(url.searchParams.get("q")).toBe("全文搜索");
    expect(url.searchParams.get("in")).toBeNull();
  });

  describe("who wrote each hit (T-815)", () => {
    const claude = {
      id: 2,
      login: "claude",
      display_name: "Claude",
      kind: "machine",
      avatar_url: null,
      owner: { id: 1, login: "alice" },
    };
    const alice = {
      id: 1,
      login: "alice",
      display_name: "Alice",
      kind: "human",
      avatar_url: null,
      owner: null,
    };
    const twoDaysAgo = () =>
      new Date(Date.now() - 2 * 86_400_000 - 60_000).toISOString();
    const by = (
      author: Record<string, unknown>,
      agent: string | null,
      over: Record<string, unknown> = {},
    ) =>
      hit({
        author,
        agent_context:
          agent === null
            ? null
            : { agent, model: "m", session_id: "5e1d9a70-3b2c-4f8e" },
        created_at: twoDaysAgo(),
        spec_version: null,
        ...over,
      });

    it("adds who and when between the locator and the snippet", async () => {
      const { fetchImpl } = fakeFetch(
        routes({
          items: [
            by(alice, "codex"),
            by(claude, "claude-code", {
              kind: "comment",
              comment_id: 88,
              field: "body",
              snippet: { text: "实测：全文搜索走 GIN", ranges: [[3, 7]] },
            }),
            by(alice, null, {
              kind: "spec",
              spec_path: "design.md",
              spec_version: 3,
              field: "body",
              snippet: { text: "全文搜索的定稿", ranges: [[0, 4]] },
            }),
          ],
          has_more: false,
        }),
      );
      const res = await runCli(["search", "全文搜索"], {
        fetchImpl,
        env: loggedInEnv("todou"),
      });
      expect(res.exitCode).toBe(0);
      const lines = res.stdout.trimEnd().split("\n");
      expect(lines).toHaveLength(4);
      expect(lines[0]).toMatch(
        /^T-141\s+issue\s+@alice \(codex\)\s+2d ago\s+增加项目内全文搜索功能$/,
      );
      expect(lines[1]).toMatch(
        /^T-141\s+#comment-88\s+@claude \[agent\] \(claude-code\)\s+2d ago\s+实测：全文搜索走 GIN$/,
      );
      expect(lines[2]).toMatch(
        /^T-141\s+spec design\.md \(v3\)\s+@alice\s+2d ago\s+全文搜索的定稿$/,
      );
      // The session id is left out: it would be the widest cell in the row.
      expect(res.stdout).not.toContain("5e1d9a70");
    });

    it("prints an older server's page exactly as before", async () => {
      const { fetchImpl } = fakeFetch(
        routes({
          items: [
            hit(),
            hit({
              kind: "spec",
              spec_path: "design.md",
              field: "body",
              snippet: { text: "全文搜索的定稿", ranges: [[0, 4]] },
            }),
          ],
          has_more: false,
        }),
      );
      const res = await runCli(["search", "全文搜索"], {
        fetchImpl,
        env: loggedInEnv("todou"),
      });
      // Literal spacing: `\s+` would also accept two blank columns' padding.
      expect(res.stdout).toBe(
        [
          "T-141  issue           增加项目内全文搜索功能",
          "T-141  spec design.md  全文搜索的定稿",
          "2 hits",
          "",
        ].join("\n"),
      );
    });

    it("leaves both cells blank on a hit without them, still aligned", async () => {
      const { fetchImpl } = fakeFetch(
        routes({
          items: [
            by(claude, "claude-code", {
              kind: "comment",
              comment_id: 88,
              field: "body",
              snippet: { text: "实测：全文搜索走 GIN", ranges: [[3, 7]] },
            }),
            hit(),
          ],
          has_more: false,
        }),
      );
      const res = await runCli(["search", "全文搜索"], {
        fetchImpl,
        env: loggedInEnv("todou"),
      });
      expect(res.exitCode).toBe(0);
      const [attributed, bare] = res.stdout.trimEnd().split("\n") as [
        string,
        string,
      ];
      expect(bare).toMatch(/^T-141\s+issue\s+增加项目内全文搜索功能$/);
      expect(bare).not.toContain("@");
      // Everything ahead of the snippets is ASCII, so the string index is
      // the terminal column.
      expect(bare.indexOf("增加")).toBe(attributed.indexOf("实测"));
      expect(bare.indexOf("增加")).toBeGreaterThan(
        "T-141  #comment-88  @claude (claude-code)  2d ago".length,
      );
    });

    it("passes the four fields through --json", async () => {
      const created = twoDaysAgo();
      const item = by(claude, "claude-code", {
        kind: "spec",
        spec_path: "design.md",
        spec_version: 3,
        field: "body",
        created_at: created,
      });
      const { fetchImpl } = fakeFetch(
        routes({ items: [item], has_more: false }),
      );
      const res = await runCli(["search", "x", "--json"], {
        fetchImpl,
        env: loggedInEnv("todou"),
      });
      const [got] = JSON.parse(res.stdout).items;
      expect(got.author).toEqual(claude);
      expect(got.agent_context).toEqual({
        agent: "claude-code",
        model: "m",
        session_id: "5e1d9a70-3b2c-4f8e",
      });
      expect(got.created_at).toBe(created);
      expect(got.spec_version).toBe(3);
    });
  });

  it.each(["future_search_kind", "constructor", "__proto__"])(
    "prints unknown search kind %s without relabeling it as an issue",
    async (kind) => {
      const { fetchImpl } = fakeFetch(
        routes({ items: [hit({ kind })], has_more: false }),
      );
      const result = await runCli(["search", "x"], {
        fetchImpl,
        env: loggedInEnv("todou"),
      });
      expect(result.exitCode).toBe(0);
      expect(result.stderr).toBe("");
      expect(result.stdout).toContain(`unknown kind: ${kind}`);
      expect(result.stdout).not.toMatch(/T-141\s+issue\s/);
    },
  );

  it.each([undefined, null, "", 42])(
    "rejects missing or malformed search kind %j",
    async (kind) => {
      const { fetchImpl } = fakeFetch(
        routes({ items: [hit({ kind })], has_more: false }),
      );
      const result = await runCli(["search", "x"], {
        fetchImpl,
        env: loggedInEnv("todou"),
      });
      expect(result.exitCode).toBe(1);
      expect(result.stderr).toContain("search kind must be a non-empty string");
      expect(result.stdout).toBe("");
    },
  );

  it("exits 0 on no matches", async () => {
    const { fetchImpl } = fakeFetch(routes({ items: [], has_more: false }));
    const res = await runCli(["search", "nothing"], {
      fetchImpl,
      env: loggedInEnv("todou"),
    });
    expect(res.exitCode).toBe(0);
    expect(res.stdout).toBe("no matches\n");
  });

  it("says when the page was cut short", async () => {
    const { fetchImpl } = fakeFetch(routes({ items: [hit()], has_more: true }));
    const res = await runCli(["search", "x", "-L", "1"], {
      fetchImpl,
      env: loggedInEnv("todou"),
    });
    expect(res.stdout.trimEnd().split("\n").at(-1)).toBe(
      "1 hit shown · more available (raise --limit)",
    );
  });

  it("puts a diagnostic on stderr and leaves stdout to the hits", async () => {
    const { fetchImpl } = fakeFetch(
      routes({
        items: [],
        has_more: false,
        diagnostics: [
          {
            severity: "error",
            key: "label",
            value: "不存在",
            message: 'no label named "不存在" in this project',
            suggestion: null,
          },
          {
            severity: "note",
            key: "harness",
            value: "claud",
            message: '"claud" is not a harness todou knows',
            suggestion: "claude-code",
          },
        ],
      }),
    );
    const res = await runCli(["search", "label:不存在", "慢"], {
      fetchImpl,
      env: loggedInEnv("todou"),
    });
    expect(res.exitCode).toBe(0);
    expect(res.stdout).toBe("no matches\n");
    expect(res.stderr.trimEnd().split("\n")).toEqual([
      'warning: no label named "不存在" in this project',
      'warning: "claud" is not a harness todou knows; did you mean claude-code?',
    ]);
  });

  it("carries the diagnostics into --json", async () => {
    const diagnostics = [
      {
        severity: "error",
        key: "status",
        value: "Nxt",
        message: 'no status named "Nxt" in this project',
        suggestion: "Next",
      },
    ];
    const { fetchImpl } = fakeFetch(
      routes({ items: [], has_more: false, diagnostics }),
    );
    const res = await runCli(["search", "status:Nxt", "--json"], {
      fetchImpl,
      env: loggedInEnv("todou"),
    });
    expect(JSON.parse(res.stdout).diagnostics).toEqual(diagnostics);
  });

  it("is reachable as `issue search` too", async () => {
    const { fetchImpl } = fakeFetch(
      routes({ items: [hit()], has_more: false }),
    );
    const res = await runCli(["issue", "search", "全文搜索"], {
      fetchImpl,
      env: loggedInEnv("todou"),
    });
    expect(res.exitCode).toBe(0);
    expect(res.stdout).toContain("T-141");
  });

  it("sends every term, quoting the ones the shell kept together", async () => {
    const { fetchImpl, calls } = fakeFetch(
      routes({ items: [], has_more: false }),
    );
    await runCli(["search", "cursor", "中文 分词"], {
      fetchImpl,
      env: loggedInEnv("todou"),
    });
    const url = new URL(
      calls.find((c) => c.url.includes("/search"))?.url as string,
      "http://stub.test",
    );
    expect(url.searchParams.get("q")).toBe('cursor "中文 分词"');
  });

  it("resolves --in, --status, --label and --assignee to ids", async () => {
    const { fetchImpl, calls } = fakeFetch(
      routes({ items: [], has_more: false }, [
        ["GET", "/api/projects/todou/statuses", statuses],
        ["GET", "/api/projects/todou/labels", labels],
        ["GET", "/api/projects/todou/members", members],
        // `@me` resolves through the account, not the member list.
        ["GET", "/api/me", members[0]],
      ]),
    );
    const res = await runCli(
      [
        "search",
        "x",
        "--in",
        "comments,specs",
        "--status",
        "Next",
        "--label",
        "area:cli",
        "--assignee",
        "@me",
      ],
      { fetchImpl, env: loggedInEnv("todou") },
    );
    expect(res.exitCode).toBe(0);
    const url = new URL(
      calls.find((c) => c.url.includes("/search"))?.url as string,
      "http://stub.test",
    );
    expect(url.searchParams.get("in")).toBe("comments,specs");
    expect(url.searchParams.get("status")).toBe("2");
    expect(url.searchParams.get("label")).toBe("7");
    expect(url.searchParams.get("assignee")).toBe("2");
  });

  it("rejects an unknown domain before making a request", async () => {
    const { fetchImpl, calls } = fakeFetch(
      routes({ items: [], has_more: false }),
    );
    const res = await runCli(["search", "x", "--in", "events"], {
      fetchImpl,
      env: loggedInEnv("todou"),
    });
    expect(res.exitCode).not.toBe(0);
    expect(res.stderr).toContain("--in must be one of");
    expect(calls.some((c) => c.url.includes("/search"))).toBe(false);
  });

  it("spells the ref on every item under --json", async () => {
    const { fetchImpl } = fakeFetch(
      routes({ items: [hit()], has_more: false }),
    );
    const res = await runCli(["search", "x", "--json"], {
      fetchImpl,
      env: loggedInEnv("todou"),
    });
    const doc = JSON.parse(res.stdout);
    expect(doc.items[0].issue.ref).toBe("T-141");
    expect(doc.items[0].issue.number).toBe(141);
    expect(doc.ref_format).toEqual({ prefix: "T", token: "T-" });
    expect(doc.has_more).toBe(false);
  });
});

describe("joinSearchTerms", () => {
  it("leaves single words alone", () => {
    expect(joinSearchTerms(["a", "b"])).toBe("a b");
  });

  it("re-quotes a term the shell already unquoted", () => {
    expect(joinSearchTerms(["a b", "c"])).toBe('"a b" c');
  });

  it("quotes a qualifier's value rather than the whole expression", () => {
    // `"status:In Progress"` would open with a quote, and the server would
    // read the lot as one literal phrase with the qualifier gone.
    expect(joinSearchTerms(["status:In Progress"])).toBe(
      'status:"In Progress"',
    );
    expect(joinSearchTerms(["-status:In Progress"])).toBe(
      '-status:"In Progress"',
    );
  });

  it("leaves a qualifier alone when nothing needs quoting", () => {
    expect(joinSearchTerms(["label:kind:bug"])).toBe("label:kind:bug");
    expect(joinSearchTerms(["harness:codex", "is:comment", "部署"])).toBe(
      "harness:codex is:comment 部署",
    );
  });

  it("does not double-quote a value the shell handed over quoted", () => {
    expect(joinSearchTerms(['status:"In Progress"'])).toBe(
      'status:"In Progress"',
    );
  });

  it("still quotes a phrase that only looks like a qualifier", () => {
    expect(joinSearchTerms(["kind:bug 慢"])).toBe('"kind:bug 慢"');
    expect(joinSearchTerms(["含空格的 自由词"])).toBe('"含空格的 自由词"');
  });

  it("keeps a metadata condition's value whole (T-282)", () => {
    // The whole `<ns>/<key>=<value>` is the qualifier's value, so the space
    // inside it is re-quoted like any other — the shared grammar knowing the
    // key is all this needs.
    expect(joinSearchTerms(["metadata:ci/last-run=a b"])).toBe(
      'metadata:"ci/last-run=a b"',
    );
    expect(joinSearchTerms(["meta:orch/phase=in progress"])).toBe(
      'meta:"orch/phase=in progress"',
    );
  });
});

describe("paintSnippet", () => {
  const paint: Painter = (_style, text) => `[${text}]`;

  it("marks every range", () => {
    expect(
      paintSnippet(
        {
          text: "alpha beta alpha",
          ranges: [[0, 5] as [number, number], [11, 16]],
        },
        paint,
      ),
    ).toBe("[alpha] beta [alpha]");
  });

  it("skips a range already covered by the one before it", () => {
    // Two terms hitting the same run — "search" and "searching" both start
    // at 0, and painting the second from behind the cursor would duplicate
    // the text it already emitted.
    expect(
      paintSnippet(
        { text: "searching", ranges: [[0, 9] as [number, number], [0, 6]] },
        paint,
      ),
    ).toBe("[searching]");
  });

  it("returns the text untouched when nothing matched", () => {
    expect(paintSnippet({ text: "plain", ranges: [] }, paint)).toBe("plain");
  });
});

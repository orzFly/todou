import { describe, expect, it } from "vitest";
import {
  parseRefLocator,
  resolveClaim,
  resolveSlugAt,
  type ScanConfig,
  type SlugClaim,
  scanReferenceTokens,
} from "../src/references-grammar.ts";

const SINCE = "2026-01-01T00:00:00Z";
const AFTER = "2026-06-01T00:00:00Z";
const BEFORE = "2025-06-01T00:00:00Z";

const DIRECTORY = {
  entries: [{ prefix: "T", slug: "todou", from: SINCE, to: null }],
  contested: [],
};

function crossConfig(over: Partial<ScanConfig> = {}): ScanConfig {
  return {
    internalPrefix: null,
    cross: {
      slugs: ["todou", "mirror"],
      directory: DIRECTORY,
      at: AFTER,
    },
    ...over,
  };
}

type Ref = { slug: string | null; number: number; commentId?: number };

function refs(text: string, config: ScanConfig): Ref[] {
  return scanReferenceTokens(text, config).flatMap((token) =>
    token.type === "issue"
      ? [
          {
            slug: token.slug,
            number: token.number,
            ...(token.commentId === undefined
              ? {}
              : { commentId: token.commentId }),
          },
        ]
      : [],
  );
}

function rendered(text: string, config: ScanConfig): string {
  return scanReferenceTokens(text, config)
    .map((token) => token.text)
    .join("");
}

describe("scanReferenceTokens without cross input", () => {
  it("reproduces the #N grammar", () => {
    expect(
      refs("see #12 and #13, not #12 again", { internalPrefix: null }),
    ).toEqual([
      { slug: null, number: 12 },
      { slug: null, number: 13 },
      { slug: null, number: 12 },
    ]);
    expect(refs("channel#4chat", { internalPrefix: null })).toEqual([]);
    expect(refs("#7 first", { internalPrefix: null })).toEqual([
      { slug: null, number: 7 },
    ]);
  });

  it("reproduces the PREFIX-N grammar and its boundaries", () => {
    const config = { internalPrefix: "T" };
    expect(refs("fixes T-76, see T-9", config)).toEqual([
      { slug: null, number: 76 },
      { slug: null, number: 9 },
    ]);
    expect(refs("SOME-T-76", config)).toEqual([]);
    expect(refs("xT-76", config)).toEqual([]);
    expect(refs("see #12", config)).toEqual([]);
    expect(refs("fixes T-76", { internalPrefix: null })).toEqual([]);
    expect(refs("t-76", config)).toEqual([]);
    expect(refs("T-1234567890", config)).toEqual([]);
    expect(refs("FOOBAR-8?", { internalPrefix: "FOOBAR" })).toEqual([
      { slug: null, number: 8 },
    ]);
  });

  it("leaves autolink tokens to the autolink rules, in order", () => {
    const config: ScanConfig = {
      internalPrefix: "T",
      autolinks: [
        { prefix: "GH-", url_template: "https://example.com/gh/<num>" },
        { prefix: "#", url_template: "https://example.com/hash/<num>" },
      ],
    };
    expect(scanReferenceTokens("T-1 GH-2 #3", config)).toEqual([
      { type: "issue", slug: null, number: 1, start: 0, end: 3, text: "T-1" },
      { type: "text", start: 3, end: 4, text: " " },
      {
        type: "autolink",
        href: "https://example.com/gh/2",
        start: 4,
        end: 8,
        text: "GH-2",
      },
      { type: "text", start: 8, end: 9, text: " " },
      {
        type: "autolink",
        href: "https://example.com/hash/3",
        start: 9,
        end: 11,
        text: "#3",
      },
    ]);
  });

  it("keeps the new syntax dark", () => {
    const config = { internalPrefix: "T" };
    expect(refs("todou/T-12", config)).toEqual([{ slug: null, number: 12 }]);
    expect(refs("todou#12", { internalPrefix: null })).toEqual([]);
    expect(refs("#comment-99", { internalPrefix: null })).toEqual([]);
  });
});

describe("qualified cross-project forms", () => {
  it("accepts all four spellings as one meaning", () => {
    for (const written of ["todou#12", "todou/12", "todou/T-12", "todou/#12"]) {
      expect(refs(`see ${written} here`, crossConfig())).toEqual([
        { slug: "todou", number: 12 },
      ]);
    }
  });

  it("does not check the written prefix, only its shape", () => {
    expect(refs("todou/NOPE-12", crossConfig())).toEqual([
      { slug: "todou", number: 12 },
    ]);
    expect(refs("todou/nope-12", crossConfig())).toEqual([]);
  });

  it("outranks this project's own format", () => {
    expect(refs("todou/T-12", crossConfig({ internalPrefix: "T" }))).toEqual([
      { slug: "todou", number: 12 },
    ]);
  });

  it("swallows an unknown project rather than falling back to a local ref", () => {
    const config = crossConfig({ internalPrefix: "T" });
    expect(refs("nowhere/T-12", config)).toEqual([]);
    expect(rendered("nowhere/T-12", config)).toBe("nowhere/T-12");
  });

  it("needs the usual left boundary", () => {
    expect(refs("xtodou#12", crossConfig())).toEqual([]);
    expect(refs("SOME-todou#12", crossConfig())).toEqual([]);
  });

  it("swallows a shape that follows a slash, known slug or not", () => {
    const config = crossConfig({ internalPrefix: "T" });
    for (const written of [
      "owner/todou#12",
      "a/todou/12",
      "a/todou/#12",
      "a/todou/T-12",
      "https://example.com/todou#12",
      "see /todou#12",
    ]) {
      expect(refs(written, config)).toEqual([]);
      expect(rendered(written, config)).toBe(written);
    }
  });

  it("lets an autolink claim a cross-repository shape", () => {
    const config = crossConfig({
      autolinks: [
        {
          prefix: "owner/todou#",
          url_template: "https://example.com/owner/todou/issues/<num>",
        },
      ],
    });
    expect(scanReferenceTokens("owner/todou#12", config)).toEqual([
      {
        type: "autolink",
        href: "https://example.com/owner/todou/issues/12",
        start: 0,
        end: 14,
        text: "owner/todou#12",
      },
    ]);
  });

  it("matches a `+/` autolink on its own and inside a project path", () => {
    const config = crossConfig({
      autolinks: [
        { prefix: "+/", url_template: "https://gerrit.example/c/+/<num>" },
      ],
    });
    const matched = (text: string) =>
      scanReferenceTokens(text, config).flatMap((token) =>
        token.type === "autolink" ? [token.text] : [],
      );
    expect(matched("+/33")).toEqual(["+/33"]);
    expect(matched("tools/+/33")).toEqual(["+/33"]);
    expect(matched("a+/33")).toEqual([]);

    const scoped = crossConfig({
      autolinks: [
        {
          prefix: "tools/+/",
          url_template: "https://gerrit.example/c/tools/+/<num>",
        },
      ],
    });
    expect(scanReferenceTokens("tools/+/33", scoped)).toEqual([
      {
        type: "autolink",
        href: "https://gerrit.example/c/tools/+/33",
        start: 0,
        end: 10,
        text: "tools/+/33",
      },
    ]);
  });
});

describe("bare foreign prefixes", () => {
  it("resolves through a single holder", () => {
    expect(refs("fixes T-12", crossConfig())).toEqual([
      { slug: "todou", number: 12 },
    ]);
  });

  it("stays text with no holder or several", () => {
    expect(refs("fixes X-12", crossConfig())).toEqual([]);
    const contested = crossConfig();
    expect(
      refs("fixes T-12", {
        ...contested,
        cross: {
          ...contested.cross,
          slugs: ["todou"],
          directory: {
            entries: DIRECTORY.entries,
            contested: [{ prefix: "T", from: SINCE, to: null }],
          },
        },
      }),
    ).toEqual([]);
  });

  it("never shadows this project's own format", () => {
    expect(refs("fixes T-12", crossConfig({ internalPrefix: "T" }))).toEqual([
      { slug: null, number: 12 },
    ]);
  });

  it("yields to an autolink claiming the same token", () => {
    const config = crossConfig({
      autolinks: [
        { prefix: "T-", url_template: "https://example.com/t/<num>" },
      ],
    });
    expect(refs("fixes T-12", config)).toEqual([]);
    expect(scanReferenceTokens("T-12", config)[0]).toMatchObject({
      type: "autolink",
      href: "https://example.com/t/12",
    });
  });

  it("stays text without a directory", () => {
    const config = crossConfig();
    expect(
      refs("fixes T-12", {
        ...config,
        cross: { slugs: ["todou"], at: AFTER },
      }),
    ).toEqual([]);
  });
});

describe("comment anchors", () => {
  it("binds to the issue token in front of it", () => {
    expect(refs("todou/T-12#comment-99", crossConfig())).toEqual([
      { slug: "todou", number: 12, commentId: 99 },
    ]);
    expect(refs("#12#comment-99", crossConfig())).toEqual([
      { slug: null, number: 12, commentId: 99 },
    ]);
    expect(
      refs("T-12#comment-99", crossConfig({ internalPrefix: "T" })),
    ).toEqual([{ slug: null, number: 12, commentId: 99 }]);
  });

  it("stands alone for this project", () => {
    expect(scanReferenceTokens("see #comment-99", crossConfig())).toEqual([
      { type: "text", start: 0, end: 4, text: "see " },
      {
        type: "comment",
        commentId: 99,
        start: 4,
        end: 15,
        text: "#comment-99",
      },
    ]);
  });

  it("outranks an autolink of the same shape", () => {
    const config = crossConfig({
      autolinks: [
        { prefix: "comment-", url_template: "https://example.com/c/<num>" },
      ],
    });
    expect(scanReferenceTokens("#comment-99", config)[0]).toMatchObject({
      type: "comment",
      commentId: 99,
    });
  });

  it("leaves a malformed suffix as text behind the issue ref", () => {
    expect(scanReferenceTokens("todou#12#comment-x", crossConfig())).toEqual([
      {
        type: "issue",
        slug: "todou",
        number: 12,
        start: 0,
        end: 8,
        text: "todou#12",
      },
      { type: "text", start: 8, end: 18, text: "#comment-x" },
    ]);
  });
});

const dated = (at: string): ScanConfig => ({
  internalPrefix: null,
  cross: { slugs: ["todou"], directory: DIRECTORY, at },
});

describe("content written before the directory's holds", () => {
  it("resolves a qualified form and a standalone comment anchor", () => {
    expect(refs("see todou#12", dated(BEFORE))).toEqual([
      { slug: "todou", number: 12 },
    ]);
    expect(scanReferenceTokens("see #comment-99", dated(BEFORE))[1]).toEqual({
      type: "comment",
      commentId: 99,
      start: 4,
      end: 15,
      text: "#comment-99",
    });
  });

  it("leaves a bare prefix nobody held at that instant as text", () => {
    expect(refs("fixes T-12", dated(BEFORE))).toEqual([]);
    expect(refs("fixes T-12", dated(AFTER))).toEqual([
      { slug: "todou", number: 12 },
    ]);
  });
});

describe("token stream integrity", () => {
  it("covers the input exactly, whatever the config", () => {
    const text = "a todou#12 b T-3 c #comment-9 d GH-4 e nowhere/T-1 f";
    for (const config of [
      { internalPrefix: null },
      { internalPrefix: "T" },
      crossConfig(),
      crossConfig({ internalPrefix: "T" }),
      crossConfig({
        autolinks: [
          { prefix: "GH-", url_template: "https://example.com/<num>" },
        ],
      }),
    ]) {
      expect(rendered(text, config)).toBe(text);
    }
  });
});

describe("a word with no end in sight", () => {
  // Each row takes seconds when the word is read again from every character
  // of it, and a few milliseconds when it is read once (T-1029).
  const fill = (unit: string) => unit.repeat(Math.ceil(16_384 / unit.length));
  const words: Array<[string, string]> = [
    ["lower case", fill("a")],
    ["digits", fill("1")],
    ["hex", fill("deadbeef01")],
    ["hyphens in it", fill("a-")],
    ["upper case", fill("A")],
    ["underscores in it", fill("A_")],
    ["a slug's tail", `todou/${fill("1")}`],
    ["a login", `@${fill("a")}`],
  ];
  for (const [name, word] of words) {
    it(`is read once: ${name}`, () => {
      const text = `${word} T-12 ${word}-T-14`;
      const config = crossConfig({ internalPrefix: "T", mentions: true });
      const started = performance.now();
      const found = refs(text, config);
      expect(performance.now() - started).toBeLessThan(1000);
      expect(found).toEqual([{ slug: null, number: 12 }]);
    });
  }
});

describe("resolveClaim", () => {
  const entries = [
    {
      prefix: "T",
      slug: "todou",
      from: "2026-01-01T00:00:00Z",
      to: "2026-03-01T00:00:00Z",
    },
    { prefix: "T", slug: "mirror", from: "2026-03-01T00:00:00Z", to: null },
  ];

  it("treats a hold as [from, to)", () => {
    expect(resolveClaim(entries, [], "T", "2026-01-01T00:00:00Z")).toBe(
      "todou",
    );
    expect(resolveClaim(entries, [], "T", "2026-02-28T23:59:59Z")).toBe(
      "todou",
    );
    expect(resolveClaim(entries, [], "T", "2026-03-01T00:00:00Z")).toBe(
      "mirror",
    );
    expect(resolveClaim(entries, [], "T", "2025-12-31T23:59:59Z")).toBeNull();
  });

  it("reads an omitted time off the open holds alone (T-360)", () => {
    // Stamped by a database clock running ahead of this process: the hold
    // is in force whatever `new Date()` here would have said.
    const ahead = [
      { prefix: "T", slug: "todou", from: "2099-01-01T00:00:00Z", to: null },
    ];
    expect(resolveClaim(ahead, [], "T")).toBe("todou");
    expect(resolveClaim(entries, [], "T")).toBe("mirror");
    expect(
      resolveClaim(
        [{ prefix: "T", slug: "todou", from: SINCE, to: AFTER }],
        [],
        "T",
      ),
    ).toBeNull();
    expect(
      resolveClaim(ahead, [{ prefix: "T", from: SINCE, to: null }], "T"),
    ).toBeNull();
  });

  it("declines overlapping and contested windows", () => {
    const overlap = [
      { prefix: "T", slug: "todou", from: SINCE, to: null },
      { prefix: "T", slug: "mirror", from: SINCE, to: null },
    ];
    expect(resolveClaim(overlap, [], "T", AFTER)).toBeNull();
    expect(
      resolveClaim(
        [{ prefix: "T", slug: "todou", from: SINCE, to: null }],
        [{ prefix: "T", from: SINCE, to: null }],
        "T",
        AFTER,
      ),
    ).toBeNull();
  });
});

const T1 = "2026-02-01T00:00:00Z";
const BETWEEN = "2026-03-01T00:00:00Z";
const T2 = "2026-04-01T00:00:00Z";

/**
 * Two shapes at once: `oldname` was retired and nobody took it, while
 * `handover` changed hands at T2 — the project that held it renamed itself
 * to `todou` and another took the spelling over.
 */
const SLUG_ENTRIES: SlugClaim[] = [
  { slug: "oldname", canonical: "todou", from: T1, to: T2 },
  { slug: "handover", canonical: "todou", from: T1, to: T2 },
  { slug: "todou", canonical: "todou", from: T2, to: null },
  { slug: "handover", canonical: "handover", from: T2, to: null },
];

function historyConfig(at: string, entries = SLUG_ENTRIES): ScanConfig {
  return {
    internalPrefix: null,
    cross: {
      slugs: ["todou", "handover"],
      at,
      slugEntries: entries,
    },
  };
}

describe("qualified forms through slug history", () => {
  it("resolves a retired spelling to the project that held it", () => {
    expect(refs("see oldname#12", historyConfig(BETWEEN))).toEqual([
      { slug: "todou", number: 12 },
    ]);
  });

  it("follows a reused slug across the handover", () => {
    expect(refs("handover#12", historyConfig(BETWEEN))).toEqual([
      { slug: "todou", number: 12 },
    ]);
    expect(refs("handover#12", historyConfig(AFTER))).toEqual([
      { slug: "handover", number: 12 },
    ]);
  });

  it("resolves an unclaimed old spelling to its last holder", () => {
    expect(refs("oldname#12", historyConfig(AFTER))).toEqual([
      { slug: "todou", number: 12 },
    ]);
  });

  it("still resolves content older than the project's current slug", () => {
    expect(refs("todou#12", historyConfig(T1))).toEqual([
      { slug: "todou", number: 12 },
    ]);
  });

  it("stays literal for a slug nobody ever held", () => {
    expect(refs("nowhere#12", historyConfig(AFTER))).toEqual([]);
    expect(rendered("nowhere#12", historyConfig(AFTER))).toBe("nowhere#12");
  });

  it("normalises the token while leaving the author's spelling alone", () => {
    expect(scanReferenceTokens("oldname/T-12", historyConfig(AFTER))).toEqual([
      {
        type: "issue",
        slug: "todou",
        number: 12,
        start: 0,
        end: 12,
        text: "oldname/T-12",
      },
    ]);
  });

  it("falls back to the slug set with no history to consult", () => {
    expect(refs("oldname#12", historyConfig(AFTER, []))).toEqual([]);
    expect(refs("todou#12", historyConfig(AFTER, []))).toEqual([
      { slug: "todou", number: 12 },
    ]);
    const config = crossConfig();
    expect(refs("oldname#12", config)).toEqual([]);
    expect(refs("todou#12", config)).toEqual([{ slug: "todou", number: 12 }]);
  });
});

describe("resolveSlugAt", () => {
  it("prefers the holder at the time over the current one", () => {
    expect(
      resolveSlugAt(SLUG_ENTRIES, ["todou", "handover"], "handover", BETWEEN),
    ).toBe("todou");
    expect(
      resolveSlugAt(SLUG_ENTRIES, ["todou", "handover"], "handover", AFTER),
    ).toBe("handover");
  });

  it("treats a hold as [from, to)", () => {
    expect(resolveSlugAt(SLUG_ENTRIES, [], "handover", T1)).toBe("todou");
    expect(resolveSlugAt(SLUG_ENTRIES, [], "handover", T2)).toBe("handover");
  });

  it("falls through to the current holder, then the last one", () => {
    expect(resolveSlugAt(SLUG_ENTRIES, ["todou"], "todou", BEFORE)).toBe(
      "todou",
    );
    expect(resolveSlugAt(SLUG_ENTRIES, [], "oldname", AFTER)).toBe("todou");
    expect(resolveSlugAt(SLUG_ENTRIES, [], "nowhere", AFTER)).toBeNull();
  });

  it("reads an omitted time off the open holds alone (T-360)", () => {
    expect(resolveSlugAt(SLUG_ENTRIES, ["todou", "handover"], "handover")).toBe(
      "handover",
    );
    expect(resolveSlugAt(SLUG_ENTRIES, [], "oldname")).toBe("todou");
  });

  it("still resolves a live slug when the timestamp is unusable", () => {
    expect(resolveSlugAt(SLUG_ENTRIES, ["todou"], "todou", "not a date")).toBe(
      "todou",
    );
  });
});

describe("parseRefLocator (T-214)", () => {
  it("reads a bare prefix off the whole argument", () => {
    expect(parseRefLocator("T-76")).toEqual({
      kind: "prefixed",
      prefix: "T",
      number: 76,
    });
    expect(parseRefLocator("FOOBAR-8")).toEqual({
      kind: "prefixed",
      prefix: "FOOBAR",
      number: 8,
    });
    expect(parseRefLocator("A_2X-9")).toEqual({
      kind: "prefixed",
      prefix: "A_2X",
      number: 9,
    });
  });

  it("reads all four qualified spellings, carrying the prefix", () => {
    const bare = { kind: "qualified", slug: "todou", number: 16, prefix: null };
    expect(parseRefLocator("todou/16")).toEqual(bare);
    expect(parseRefLocator("todou#16")).toEqual(bare);
    expect(parseRefLocator("todou/#16")).toEqual(bare);
    expect(parseRefLocator("todou/T-76")).toEqual({
      kind: "qualified",
      slug: "todou",
      number: 76,
      prefix: "T",
    });
  });

  it.each([
    // The first two are deliberately uncovered: no shape question to answer,
    // and the CLI's own parser takes numbers past the nine-digit cap here.
    "16",
    "#16",
    "t-76",
    "2T-76",
    "T-",
    "T-1234567890",
    "T-76x",
    "todou/",
    "todou/abc",
    "TODOU/16",
    "todou/1234567890",
    // A locator is one whole argument; a comment anchor is not part of it.
    "todou#16#comment-3",
  ])('reads nothing out of "%s"', (value) => {
    expect(parseRefLocator(value)).toBeNull();
  });
});

describe("mention tokens (@login)", () => {
  const MENTIONS: ScanConfig = { internalPrefix: null, mentions: true };

  it("stay dark without the flag: the token stream is byte-identical", () => {
    expect(scanReferenceTokens("hi @alice", { internalPrefix: null })).toEqual([
      { type: "text", start: 0, end: 9, text: "hi @alice" },
    ]);
  });

  it("produce one mention token, login folded to lowercase", () => {
    expect(scanReferenceTokens("hi @alice", MENTIONS)).toEqual([
      { type: "text", start: 0, end: 3, text: "hi " },
      { type: "mention", login: "alice", start: 3, end: 9, text: "@alice" },
    ]);
    expect(scanReferenceTokens("@alice-bot and @a1", MENTIONS)).toEqual([
      {
        type: "mention",
        login: "alice-bot",
        start: 0,
        end: 10,
        text: "@alice-bot",
      },
      { type: "text", start: 10, end: 15, text: " and " },
      { type: "mention", login: "a1", start: 15, end: 18, text: "@a1" },
    ]);
  });

  it("keeps the typed case in text, folds the login", () => {
    expect(scanReferenceTokens("@Alice", MENTIONS)).toEqual([
      { type: "mention", login: "alice", start: 0, end: 6, text: "@Alice" },
    ]);
  });

  it("rejects email, npm scope, doubled @, and a leading domain", () => {
    expect(scanReferenceTokens("noreply@example.com", MENTIONS)).toEqual([
      { type: "text", start: 0, end: 19, text: "noreply@example.com" },
    ]);
    expect(scanReferenceTokens("see @todou/shared", MENTIONS)).toEqual([
      { type: "text", start: 0, end: 17, text: "see @todou/shared" },
    ]);
    expect(scanReferenceTokens("@a@b", MENTIONS)).toEqual([
      { type: "text", start: 0, end: 4, text: "@a@b" },
    ]);
    expect(scanReferenceTokens("@example.com", MENTIONS)).toEqual([
      { type: "text", start: 0, end: 12, text: "@example.com" },
    ]);
  });

  it("survives a sentence-final period and an apostrophe", () => {
    expect(scanReferenceTokens("ping @alice.", MENTIONS)).toEqual([
      { type: "text", start: 0, end: 5, text: "ping " },
      { type: "mention", login: "alice", start: 5, end: 11, text: "@alice" },
      { type: "text", start: 11, end: 12, text: "." },
    ]);
    expect(scanReferenceTokens("@alice's turn", MENTIONS)).toEqual([
      { type: "mention", login: "alice", start: 0, end: 6, text: "@alice" },
      { type: "text", start: 6, end: 13, text: "'s turn" },
    ]);
  });

  it("refuses a login past Login's own cap", () => {
    const long = `@${"a".repeat(65)}`;
    expect(scanReferenceTokens(long, MENTIONS)).toEqual([
      { type: "text", start: 0, end: long.length, text: long },
    ]);
    const edge = `@${"a".repeat(64)}`;
    expect(scanReferenceTokens(edge, MENTIONS)).toEqual([
      {
        type: "mention",
        login: edge.slice(1),
        start: 0,
        end: edge.length,
        text: edge,
      },
    ]);
  });
});

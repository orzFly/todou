import { describe, expect, it } from "vitest";
import {
  type ReferenceToken,
  type ScanConfig,
  scanReferenceTokens,
} from "../src/references-grammar.ts";
import {
  findMarkdownLinks,
  hrefFor,
  linkEdit,
  linkFor,
  maskForResolve,
  maskMarkdownCode,
  parseInternalHref,
  type ResolvedTarget,
  type ResolveEdit,
  referencesAsTyped,
  spliceResolved,
} from "../src/resolve-links.ts";

const AT = "2026-06-01T00:00:00Z";
const ORIGIN = "https://todou.example";

/** Project ids the fake resolver below hands out, one per slug. */
const IDS: Record<string, number> = { todou: 7, alpha: 12, beta: 3 };

/** User ids the fake resolver hands out, one per login. */
const USER_IDS: Record<string, number> = { alice: 12, bot: 30 };

const ANCHOR: ScanConfig = {
  internalPrefix: null,
  cross: {
    slugs: ["todou", "alpha", "beta"],
    directory: {
      entries: [{ prefix: "T", slug: "todou", from: "2025-01-01", to: null }],
      contested: [],
    },
    at: AT,
  },
};

/**
 * The server's job, stubbed: a token names a project by slug or means "here",
 * and every card exists at the number written. That is enough to exercise the
 * splice and the masking, which is all this module owns.
 */
function targetOf(
  token: ReferenceToken,
  here = "todou",
): ResolvedTarget | null {
  if (token.type === "issue") {
    const slug = token.slug ?? here;
    const id = IDS[slug];
    if (id === undefined) return null;
    return {
      kind: "issue",
      projectId: id,
      number: token.number,
      ...(token.commentId === undefined ? {} : { commentId: token.commentId }),
    };
  }
  if (token.type === "comment") {
    return {
      kind: "issue",
      projectId: IDS[here] as number,
      number: 1,
      commentId: token.commentId,
    };
  }
  return null;
}

/** The whole pure pipeline: mask, scan, rewrite tokens and hrefs, splice. */
function resolve(text: string, options: { origin?: string } = {}): string {
  const links = findMarkdownLinks(text, options);
  const masked = maskForResolve(text, links);
  const edits: ResolveEdit[] = [];
  for (const token of scanReferenceTokens(masked, ANCHOR)) {
    if (token.type === "text" || token.type === "autolink") continue;
    const target = targetOf(token);
    if (target === null) continue;
    edits.push(
      linkEdit(text, token.start, token.end, linkFor(target, token.text)),
    );
  }
  for (const link of links) {
    const found = link.target;
    if (found === null) continue;
    if (found.kind === "user") {
      if (found.user.kind === "id") continue;
      const uid = USER_IDS[found.user.login];
      if (uid === undefined) continue;
      edits.push(
        link.bare
          ? linkEdit(
              text,
              link.start,
              link.end,
              linkFor({ kind: "user", userId: uid }, link.href),
            )
          : {
              start: link.hrefStart,
              end: link.hrefEnd,
              text: hrefFor({ kind: "user", userId: uid }),
            },
      );
      continue;
    }
    if (found.project.kind === "id") continue;
    const id = IDS[found.project.slug];
    if (id === undefined) continue;
    const target: ResolvedTarget =
      found.kind === "issue"
        ? {
            kind: "issue",
            projectId: id,
            number: found.number,
            ...(found.commentId === undefined
              ? {}
              : { commentId: found.commentId }),
          }
        : {
            kind: "attachment",
            projectId: id,
            id: found.id,
            variant: found.variant,
            name: found.name,
          };
    edits.push(
      link.bare
        ? linkEdit(text, link.start, link.end, linkFor(target, link.href))
        : {
            start: link.hrefStart,
            end: link.hrefEnd,
            text: hrefFor(target),
          },
    );
  }
  return spliceResolved(text, edits);
}

describe("token rewrites", () => {
  const cases: Array<[string, string]> = [
    ["#12", "[#12](/projects/7/issues/12)"],
    ["alpha#3", "[alpha#3](/projects/12/issues/3)"],
    ["alpha/3", "[alpha/3](/projects/12/issues/3)"],
    ["alpha/#3", "[alpha/#3](/projects/12/issues/3)"],
    ["beta/T-3", "[beta/T-3](/projects/3/issues/3)"],
    ["T-9", "[T-9](/projects/7/issues/9)"],
    ["#12#comment-34", "[#12#comment-34](/projects/7/issues/12#comment-34)"],
    ["#comment-34", "[#comment-34](/projects/7/issues/1#comment-34)"],
  ];
  for (const [written, stored] of cases) {
    it(`stores ${written} as an id link`, () => {
      expect(resolve(`see ${written} now`)).toBe(`see ${stored} now`);
    });
  }

  it("keeps a target nobody claims verbatim", () => {
    expect(resolve("see nowhere#3 and elsewhere/4")).toBe(
      "see nowhere#3 and elsewhere/4",
    );
  });

  it("reads a hyphen between two refs as a separator", () => {
    expect(resolve("#12-#15")).toBe(
      "[#12](/projects/7/issues/12)-[#15](/projects/7/issues/15)",
    );
  });

  it("resolves a reference between escaped backticks", () => {
    expect(resolve("see \\`T-9\\` now")).toBe(
      "see \\`[T-9](/projects/7/issues/9)\\` now",
    );
  });

  const escaped: Array<[string, string]> = [
    ["\\#12 x", "[#12](/projects/7/issues/12) x"],
    ["\\\\#12 x", "\\\\[#12](/projects/7/issues/12) x"],
    ["\\\\\\#12 x", "\\\\[#12](/projects/7/issues/12) x"],
    ["\\#comment-34 x", "[#comment-34](/projects/7/issues/1#comment-34) x"],
    ["\\T-9 x", "\\\\[T-9](/projects/7/issues/9) x"],
    ["\\alpha#3 x", "\\\\[alpha#3](/projects/12/issues/3) x"],
    ["x #12", "x [#12](/projects/7/issues/12)"],
  ];
  for (const [written, stored] of escaped) {
    it(`keeps a backslash before ${written} from escaping the link`, () => {
      expect(resolve(written)).toBe(stored);
    });
  }

  const bang: Array<[string, string]> = [
    ["wow!#12 x", "wow\\![#12](/projects/7/issues/12) x"],
    ["!T-9 x", "\\![T-9](/projects/7/issues/9) x"],
    ["!#comment-34 x", "\\![#comment-34](/projects/7/issues/1#comment-34) x"],
    ["!alpha#3 x", "\\![alpha#3](/projects/12/issues/3) x"],
    ["!\\#12 x", "\\![#12](/projects/7/issues/12) x"],
    ["\\!#12 x", "\\![#12](/projects/7/issues/12) x"],
    ["\\\\!#12 x", "\\\\\\![#12](/projects/7/issues/12) x"],
    ["!\\T-9 x", "!\\\\[T-9](/projects/7/issues/9) x"],
    ["!!#12 x", "!\\![#12](/projects/7/issues/12) x"],
    ["#11!#12", "[#11](/projects/7/issues/11)\\![#12](/projects/7/issues/12)"],
  ];
  for (const [written, stored] of bang) {
    it(`keeps a ! before ${written} from making the link an image`, () => {
      expect(resolve(written)).toBe(stored);
    });
  }
});

describe("href normalisation", () => {
  it("rewrites a slug-form issue href and leaves the text alone", () => {
    expect(resolve("[the card](/projects/alpha/issues/3)")).toBe(
      "[the card](/projects/12/issues/3)",
    );
  });

  it("carries a comment anchor across", () => {
    expect(resolve("[there](/projects/alpha/issues/3#comment-9)")).toBe(
      "[there](/projects/12/issues/3#comment-9)",
    );
  });

  it("rewrites an attachment href, name segment intact", () => {
    expect(
      resolve("![shot](/api/projects/alpha/attachments/5/download/a%20b.png)"),
    ).toBe("![shot](/api/projects/12/attachments/5/download/a%20b.png)");
  });

  it("keeps the /view twin a /view twin", () => {
    expect(resolve("[f](/api/projects/beta/attachments/8/view)")).toBe(
      "[f](/api/projects/3/attachments/8/view)",
    );
  });

  it("rewrites a login-form user href to the id form", () => {
    expect(resolve("[@alice](/users/alice)")).toBe("[@alice](/users/12)");
  });

  it("leaves an id-form user href exactly as written", () => {
    expect(resolve("[@alice](/users/12)")).toBe("[@alice](/users/12)");
  });

  it("recognises a same-origin absolute user URL too", () => {
    const text = "[@alice](https://todou.example/users/alice)";
    expect(resolve(text)).toBe(text);
    expect(resolve(text, { origin: ORIGIN })).toBe("[@alice](/users/12)");
  });

  it("refuses a user href carrying a query or a hash", () => {
    expect(parseInternalHref("/users/12?x=1")).toBeNull();
    expect(parseInternalHref("/users/12#comment-3")).toBeNull();
    // And the parse side of the id/login split:
    expect(parseInternalHref("/users/12")).toEqual({
      kind: "user",
      user: { kind: "id", id: 12 },
    });
    expect(parseInternalHref("/users/alice")).toEqual({
      kind: "user",
      user: { kind: "login", login: "alice" },
    });
    // hrefFor returns to the id form.
    expect(hrefFor({ kind: "user", userId: 12 })).toBe("/users/12");
  });

  it("leaves an external href alone", () => {
    expect(resolve("[gh](https://example.com/projects/alpha/issues/3)")).toBe(
      "[gh](https://example.com/projects/alpha/issues/3)",
    );
  });

  it("normalises a same-origin absolute URL only when the origin is known", () => {
    const text = "[here](https://todou.example/projects/alpha/issues/3)";
    expect(resolve(text)).toBe(text);
    expect(resolve(text, { origin: ORIGIN })).toBe(
      "[here](/projects/12/issues/3)",
    );
  });

  it("wraps a bare pasted URL, keeping it as the link text", () => {
    expect(
      resolve("see https://todou.example/projects/alpha/issues/3 today", {
        origin: ORIGIN,
      }),
    ).toBe(
      "see [https://todou.example/projects/alpha/issues/3](/projects/12/issues/3) today",
    );
  });

  it("wraps an angle-bracket autolink", () => {
    expect(
      resolve("<https://todou.example/projects/alpha/issues/3>", {
        origin: ORIGIN,
      }),
    ).toBe(
      "[https://todou.example/projects/alpha/issues/3](/projects/12/issues/3)",
    );
  });

  it("keeps a ! before an angle-bracket autolink from making it an image", () => {
    expect(
      resolve("!<https://todou.example/projects/alpha/issues/3>", {
        origin: ORIGIN,
      }),
    ).toBe(
      "\\![https://todou.example/projects/alpha/issues/3](/projects/12/issues/3)",
    );
  });

  it("leaves a sentence's full stop out of the URL", () => {
    expect(
      resolve("go to https://todou.example/projects/alpha/issues/3.", {
        origin: ORIGIN,
      }),
    ).toBe(
      "go to [https://todou.example/projects/alpha/issues/3](/projects/12/issues/3).",
    );
  });
});

describe("what the rewrite must not touch", () => {
  it("leaves a fenced block verbatim", () => {
    const text = "```\n#12 and alpha#3\n```\n#4";
    expect(resolve(text)).toBe(
      "```\n#12 and alpha#3\n```\n[#4](/projects/7/issues/4)",
    );
  });

  it("leaves an inline code span verbatim", () => {
    expect(resolve("`#12` but #4")).toBe(
      "`#12` but [#4](/projects/7/issues/4)",
    );
  });

  it("leaves a link inside a fence unrecognised", () => {
    const text = "```\n[a](/projects/alpha/issues/3)\n```";
    expect(findMarkdownLinks(text)).toEqual([]);
    expect(resolve(text)).toBe(text);
  });

  it("does not scan tokens inside a link's own text", () => {
    const text = "[see #12 here](https://example.com/)";
    expect(resolve(text)).toBe(text);
  });

  it("does not scan tokens inside a link's href", () => {
    const text = "[x](https://example.com/#12)";
    expect(resolve(text)).toBe(text);
  });

  it("leaves a reference-style definition verbatim", () => {
    const text = "[ref]: /projects/alpha/issues/3\n\nsee [ref]";
    expect(resolve(text)).toBe(text);
  });
});

describe("idempotence", () => {
  const sources = [
    "#12 and alpha#3 and #comment-7",
    "[the card](/projects/alpha/issues/3) plus #4",
    "![shot](/api/projects/alpha/attachments/5/download/a.png)",
    "see https://todou.example/projects/alpha/issues/3 today",
    "`#12` in code, #12 outside, ```\nfenced #12\n```",
    "\\`#12\\` and `#13`",
    "\\#12 and \\T-9",
    "wow!#12 and !\\#4 and \\\\!T-9",
  ];
  for (const source of sources) {
    it(`settles after one pass: ${source.slice(0, 32)}`, () => {
      const once = resolve(source, { origin: ORIGIN });
      expect(resolve(once, { origin: ORIGIN })).toBe(once);
      // Nothing is left for a second pass to see, which is the stronger
      // claim: the mask hides the whole rewritten link from the scanner.
      const masked = maskForResolve(
        once,
        findMarkdownLinks(once, { origin: ORIGIN }),
      );
      expect(
        scanReferenceTokens(masked, ANCHOR).filter(
          (token) => token.type !== "text",
        ),
      ).toEqual([]);
    });
  }
});

describe("findMarkdownLinks", () => {
  it("reports spans that index back into the source", () => {
    const text = "a [b](/projects/alpha/issues/3) c";
    const [link] = findMarkdownLinks(text);
    expect(link).toBeDefined();
    expect(text.slice(link?.start, link?.end)).toBe(
      "[b](/projects/alpha/issues/3)",
    );
    expect(text.slice(link?.hrefStart, link?.hrefEnd)).toBe(
      "/projects/alpha/issues/3",
    );
    expect(link?.bare).toBe(false);
  });

  it("covers the image marker in the span", () => {
    const text = "![b](/x)";
    expect(findMarkdownLinks(text)[0]?.start).toBe(0);
  });

  it("reads a destination in angle brackets", () => {
    const [link] = findMarkdownLinks("[b](</projects/alpha/issues/3>)");
    expect(link?.href).toBe("/projects/alpha/issues/3");
    expect(link?.target).toEqual({
      kind: "issue",
      project: { kind: "slug", slug: "alpha" },
      number: 3,
    });
  });

  it("reads a destination followed by a title", () => {
    const [link] = findMarkdownLinks('[b](/projects/alpha/issues/3 "t")');
    expect(link?.href).toBe("/projects/alpha/issues/3");
  });

  it("handles nested brackets in the link text", () => {
    const [link] = findMarkdownLinks("[a [b] c](/projects/alpha/issues/3)");
    expect(link?.href).toBe("/projects/alpha/issues/3");
  });

  it("skips an escaped bracket", () => {
    expect(findMarkdownLinks("\\[a](/x)")).toEqual([]);
  });

  const hrefs: Array<[string, string[]]> = [
    ["![ [a](/x)", ["/x"]],
    ["[a](/x [b](/y)", ["/y"]],
    ["[a \\] b](/x)", ["/x"]],
    ["[a](/x(1)) )", ["/x(1)"]],
    ["[a](/x\\) )", ["/x\\)"]],
    ["[a](</x y\\>> 'it\\'s')", ["/x y\\>"]],
    ["[a](</x\n>)", []],
    ["[a](  /x  (t)  )", ["/x"]],
    ['[a](/x "t)', []],
    ["(http://a.test/(b)))", ["http://a.test/(b)"]],
    ["< <http://a.test>", ["http://a.test"]],
  ];
  for (const [text, expected] of hrefs) {
    it(`finds ${JSON.stringify(expected)} in ${JSON.stringify(text)}`, () => {
      expect(findMarkdownLinks(text).map((link) => link.href)).toEqual(
        expected,
      );
    });
  }

  // Every row takes well over a second when a search starts over from each
  // opener, and a few milliseconds when none does (T-1028).
  const KB = 1024;
  const fill = (unit: string, size: number) =>
    unit.repeat(Math.ceil(size / unit.length));
  const slow: Array<[string, string, string[]]> = [
    ["images that never close", fill("![", 40 * KB), []],
    ["links that never close", fill("[", 40 * KB), []],
    ["brackets that close late", fill("![", 40 * KB) + fill("]", 40 * KB), []],
    ["destinations that never close", fill("[a](", 40 * KB), []],
    ["<…> destinations that never close", fill("[a](<", 128 * KB), []],
    ["titles that never close", fill("[a](x (", 128 * KB), []],
    [
      "destinations that share the spaces after them",
      `${fill("[a](<", 40 * KB)}>${fill(" ", 40 * KB)}`,
      [],
    ],
    [
      "destinations that share an unclosed title",
      `${fill("[a](<", 128 * KB)}> "${fill("t", 128 * KB)}`,
      [],
    ],
    [
      "a URL with a run of closing parentheses",
      `http://a.test/${fill(")", 40 * KB)}`,
      ["http://a.test/"],
    ],
    ["stray <", fill("<", 1024 * KB), []],
  ];
  for (const [name, text, expected] of slow) {
    it(`answers at once on ${name}`, () => {
      const started = performance.now();
      const links = findMarkdownLinks(text);
      expect(performance.now() - started).toBeLessThan(1000);
      expect(links.map((link) => link.href)).toEqual(expected);
    });
  }
});

describe("parseInternalHref", () => {
  it("tells an id spelling from a slug spelling", () => {
    expect(parseInternalHref("/projects/7/issues/3")).toEqual({
      kind: "issue",
      project: { kind: "id", id: 7 },
      number: 3,
    });
    expect(parseInternalHref("/projects/alpha/issues/3")).toEqual({
      kind: "issue",
      project: { kind: "slug", slug: "alpha" },
      number: 3,
    });
  });

  it("rejects a query, a foreign anchor and a protocol-relative URL", () => {
    expect(parseInternalHref("/projects/7/issues/3?x=1")).toBeNull();
    expect(parseInternalHref("/projects/7/issues/3#event-4")).toBeNull();
    expect(parseInternalHref("//todou.example/projects/7/issues/3")).toBeNull();
  });

  it("rejects an absolute URL from another origin", () => {
    expect(
      parseInternalHref(
        "https://elsewhere.example/projects/7/issues/3",
        ORIGIN,
      ),
    ).toBeNull();
  });

  it("reads a card's address with the collection it was opened from (T-936)", () => {
    const card = {
      kind: "issue",
      project: { kind: "slug", slug: "alpha" },
      number: 3,
    };
    for (const from of ["inbox", "list", "board"]) {
      expect(
        parseInternalHref(`/projects/alpha/issues/3?from=${from}`),
      ).toEqual(card);
      expect(
        parseInternalHref(
          `${ORIGIN}/projects/alpha/issues/3?from=${from}`,
          ORIGIN,
        ),
      ).toEqual(card);
    }
    expect(
      parseInternalHref("/projects/alpha/issues/3?from=board#comment-1"),
    ).toEqual({ ...card, commentId: 1 });
    expect(
      parseInternalHref(
        `${ORIGIN}/projects/alpha/issues/3?from=board#comment-1`,
        ORIGIN,
      ),
    ).toEqual({ ...card, commentId: 1 });
  });

  it("refuses any other query on a card's address", () => {
    for (const query of [
      "?from=x",
      "?from=inbox&a=1",
      "?v=2",
      "?attachment=a.png",
    ]) {
      expect(parseInternalHref(`/projects/alpha/issues/3${query}`)).toBeNull();
      expect(
        parseInternalHref(`${ORIGIN}/projects/alpha/issues/3${query}`, ORIGIN),
      ).toBeNull();
    }
  });
});

describe("spliceResolved", () => {
  it("keeps every byte outside a span", () => {
    expect(
      spliceResolved("abcdef", [
        { start: 1, end: 3, text: "XY Z" },
        { start: 4, end: 5, text: "" },
      ]),
    ).toBe("aXY Zdf");
  });

  it("sorts edits given out of order", () => {
    expect(
      spliceResolved("abcdef", [
        { start: 4, end: 5, text: "E" },
        { start: 0, end: 1, text: "A" },
      ]),
    ).toBe("AbcdEf");
  });

  it("throws on overlapping spans", () => {
    expect(() =>
      spliceResolved("abcdef", [
        { start: 0, end: 3, text: "x" },
        { start: 2, end: 4, text: "y" },
      ]),
    ).toThrow(/overlap/);
  });

  it("throws on a span outside the text", () => {
    expect(() =>
      spliceResolved("abc", [{ start: 1, end: 9, text: "x" }]),
    ).toThrow(/outside the text/);
  });
});

describe("stored forms", () => {
  it("writes a comment anchor into the href", () => {
    expect(
      hrefFor({ kind: "issue", projectId: 7, number: 3, commentId: 9 }),
    ).toBe("/projects/7/issues/3#comment-9");
  });

  it("escapes a bracket in the link text", () => {
    expect(
      linkFor({ kind: "issue", projectId: 7, number: 3 }, "https://x/a[1]"),
    ).toBe("[https://x/a\\[1\\]](/projects/7/issues/3)");
  });
});

describe("referencesAsTyped", () => {
  const typed: Array<[string, string]> = [
    ["a mention", "[@alice](/users/3) hi"],
    ["a card", "see [#12](/projects/7/issues/12)."],
    ["a prefixed card", "see [T-12](/projects/7/issues/12)."],
    ["another project's card", "[beta/T-3](/projects/9/issues/3)"],
    ["a comment", "[T-12#comment-5](/projects/7/issues/12#comment-5)"],
    ["a loose comment", "[#comment-5](/projects/7/issues/12#comment-5)"],
    ["a URL", "[https://x.example/a\\[1\\]](/projects/7/issues/3)"],
    ["a mention after a bang", "wow\\![@alice](/users/3)"],
  ];
  const wanted = [
    "@alice hi",
    "see #12.",
    "see T-12.",
    "beta/T-3",
    "T-12#comment-5",
    "#comment-5",
    "https://x.example/a[1]",
    "wow!@alice",
  ];
  it.each(typed.map(([name, stored], i) => [name, stored, wanted[i]]))(
    "gives back %s",
    (_, stored, want) => {
      expect(referencesAsTyped(stored as string)).toBe(want);
    },
  );

  it.each([
    ["a link with words of its own", "[the login bug](/projects/7/issues/12)"],
    ["a link elsewhere", "[T-12](https://other.example/issues/12)"],
    ["a link that names a login", "[@alice](/users/alice)"],
    ["a titled link", '[@alice](/users/3 "her page")'],
    ["an image", "![@alice](/users/3)"],
    ["code", "`[@alice](/users/3)`\n\n```\n[#12](/projects/7/issues/12)\n```"],
    ["plain text", "@alice, see T-12"],
  ])("leaves %s as it is", (_, stored) => {
    expect(referencesAsTyped(stored)).toBe(stored);
  });

  it("undoes what the pass wrote, wherever it stands", () => {
    const body = "@alice and T-12, then (T-12) again\n\n- `@alice` #9!\n";
    const target = { kind: "issue", projectId: 7, number: 12 } as const;
    const edits = [...body.matchAll(/T-12/g)].map(({ index }) =>
      linkEdit(body, index, index + 4, linkFor(target, "T-12")),
    );
    const stored = spliceResolved(body, edits);
    expect(stored).not.toBe(body);
    expect(referencesAsTyped(stored)).toBe(body);
  });
});

describe("linkEdit", () => {
  const link = "[x](/projects/7/issues/1)";
  const cases: Array<[number, string, ResolveEdit]> = [
    [0, "#12", { start: 0, end: 3, text: link }],
    [0, "T-9", { start: 0, end: 3, text: link }],
    [2, "#12", { start: 2, end: 5, text: link }],
    [2, "T-9", { start: 2, end: 5, text: link }],
    [1, "#12", { start: 0, end: 4, text: link }],
    [1, "T-9", { start: 1, end: 4, text: `\\${link}` }],
    [3, "#12", { start: 2, end: 6, text: link }],
    [3, "T-9", { start: 3, end: 6, text: `\\${link}` }],
  ];
  for (const [backslashes, token, edit] of cases) {
    it(`after ${backslashes} backslash(es), before ${token}`, () => {
      const text = `${"\\".repeat(backslashes)}${token} x`;
      expect(
        linkEdit(text, backslashes, backslashes + token.length, link),
      ).toEqual(edit);
    });
  }

  const bang: Array<[string, number, ResolveEdit]> = [
    ["!#12 x", 1, { start: 0, end: 4, text: `\\!${link}` }],
    ["!T-9 x", 1, { start: 0, end: 4, text: `\\!${link}` }],
    ["!\\#12 x", 2, { start: 0, end: 5, text: `\\!${link}` }],
    ["\\!#12 x", 2, { start: 2, end: 5, text: link }],
    ["\\\\!#12 x", 3, { start: 2, end: 6, text: `\\!${link}` }],
    ["!\\T-9 x", 2, { start: 2, end: 5, text: `\\${link}` }],
    ["!\\\\#12 x", 3, { start: 3, end: 6, text: link }],
  ];
  for (const [text, start, edit] of bang) {
    it(`keeps the ! in ${text} from making the link an image`, () => {
      expect(linkEdit(text, start, start + 3, link)).toEqual(edit);
    });
  }
});

describe("maskMarkdownCode", () => {
  it("blanks code regions without moving an offset", () => {
    const text = [
      "before `#1` after",
      "```",
      "#2 inside a fence",
      "```",
      "#3 outside",
    ].join("\n");
    const masked = maskMarkdownCode(text);

    expect(masked).toHaveLength(text.length);
    expect(masked.split("\n").map((line) => line.length)).toEqual(
      text.split("\n").map((line) => line.length),
    );
    expect(masked.split("\n")[0]).toBe("before      after");
    expect(masked.split("\n")[2]).toBe(" ".repeat("#2 inside a fence".length));
    expect(masked.split("\n")[4]).toBe("#3 outside");
  });

  it("takes tildes, an indented fence and a multi-backtick run", () => {
    const text = ["   ~~~", "#1", "   ~~~", "``#2`` and ``#3``"].join("\n");
    const masked = maskMarkdownCode(text);

    expect(masked).toHaveLength(text.length);
    expect(masked.split("\n")[1]).toBe("  ");
    // Two spans, not one: the closing run is the first match of the opening
    // one, so the prose between them is not code and must survive.
    expect(masked.split("\n")[3]).toBe("       and       ");
  });

  it("masks an unclosed fence to the end of the text", () => {
    const text = ["intro #1", "```ts", "#2", "still #3"].join("\n");
    const masked = maskMarkdownCode(text);

    expect(masked).toHaveLength(text.length);
    expect(masked.split("\n")[0]).toBe("intro #1");
    expect(masked.slice(masked.indexOf("\n") + 1)).toBe(
      `${" ".repeat("```ts".length)}\n  \n${" ".repeat("still #3".length)}`,
    );
  });

  it("leaves text with no code alone", () => {
    const text = "plain #1 and beta#7";
    expect(maskMarkdownCode(text)).toBe(text);
  });

  // Each row is what mdast-util-from-markdown reads as a code span, measured
  // when T-1003 was specified: the stored text has to agree with the render.
  const commonmark: Array<[string, string | null, string[]]> = [
    ["\\`T-12\\`", null, ["T-12"]],
    ["\\``foo`", "`foo`", []],
    ["`a\\` T-12 `", "`a\\`", ["T-12"]],
    ["`a`` T-12", null, ["T-12"]],
    ["\\\\`x` T-12", "`x`", ["T-12"]],
    ["`a``b`", "`a``b`", []],
    ["``a`b``", "``a`b``", []],
  ];
  for (const [text, span, refs] of commonmark) {
    it(`pairs backtick runs as CommonMark does: ${text}`, () => {
      const at = span === null ? -1 : text.indexOf(span);
      const expected =
        span === null
          ? text
          : text.slice(0, at) +
            " ".repeat(span.length) +
            text.slice(at + span.length);
      const masked = maskMarkdownCode(text);
      expect(masked).toBe(expected);
      expect(
        scanReferenceTokens(masked, { internalPrefix: "T" })
          .filter((token) => token.type !== "text")
          .map((token) => token.text),
      ).toEqual(refs);
    });
  }
});

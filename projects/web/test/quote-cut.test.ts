import { describe, expect, it } from "vitest";
import { cutMarkdown, quotedMarkdown } from "../src/lib/quote-cut.ts";

/** Quotes what is between two marks in `marked`, `«` and `»`. */
function quoted(marked: string): string {
  const from = marked.indexOf("«");
  const to = marked.indexOf("»") - 1;
  return cutMarkdown(marked.replace(/[«»]/g, ""), { from, to });
}

const lines = (...all: string[]) => all.join("\n");

describe("some words of a paragraph", () => {
  it.each([
    ["are quoted alone", "one «two three» four", "two three"],
    ["in Chinese as well", "先把«这几个字，»引用出来", "这几个字，"],
    ["without the spaces at their ends", "one« two »three", "two"],
    ["out of a bold one, bold", "a **bold «word» here**", "**word**"],
    ["from the middle of a mark", "a **bo«ld** and» then", "**ld** and"],
    ["to the middle of a mark", "«and *it»alic*", "and *it*"],
    ["out of two marks", "**a *b «c» d* e**", "***c***"],
    ["struck out", "~~some «gone» words~~", "~~gone~~"],
    ["out of a code span", "run `pnpm «test» now`", "`test`"],
    ["with a backtick in them", "``a `«b` c» d``", "``b` c``"],
    [
      "out of a link, with its address",
      'see [the «long» text](https://example.com/a "T")',
      '[long](https://example.com/a "T")',
    ],
    [
      "with all of an address that is written out",
      "at https://exam«ple.com/a_b, then» more",
      "https://example.com/a_b, then",
    ],
    [
      "with all of a reference",
      "see [T-1«2](/projects/2/issues/12) an»d on",
      "[T-12](/projects/2/issues/12) an",
    ],
    [
      "with all of a mention",
      "«ask [@bo»t-one](/users/3) first",
      "ask [@bot-one](/users/3)",
    ],
    ["with an escape as it was", "a «\\*star\\* b» c", "\\*star\\* b"],
    ["with an entity as it was", "a «R&amp;D» b", "R&amp;D"],
    ["over a line break", "one «two\nthree» four", "two\nthree"],
  ])("%s", (_, marked, wanted) => {
    expect(quoted(marked)).toBe(wanted);
  });

  it("are the whole paragraph where it cannot be told what is where", () => {
    // The parser gives no place for this address, nor for the words round it.
    const body = "看，www.example.com 这里\n\n再看";
    expect(cutMarkdown(body, { from: 19, to: 20 })).toBe(
      "看，www.example.com 这里",
    );
    const table = `| a | b |\n|---|---|\n| ${body.slice(0, 20)} | c |`;
    const at = table.indexOf("这");
    expect(cutMarkdown(table, { from: at, to: at + 1 })).toBe(table);
  });

  it("come with the address of a reference link", () => {
    expect(
      quoted(
        'see [the «text][r] and ![a pic][p] th»en\n\n[r]: /a "T"\n[p]: </b c.png>',
      ),
    ).toBe('[text](/a "T") and ![a pic](</b c.png>) th');
  });

  it("come with the footnote they refer to", () => {
    expect(quoted("a «claim[^1] he»re, b[^2]\n\n[^1]: Why.\n[^2]: Not.")).toBe(
      "claim[^1] he\n\n[^1]: Why.",
    );
  });

  it.each([
    ["a list", "as in «1. first» he said", "1\\. first"],
    ["a bullet", "a «- b» c", "\\- b"],
    ["a heading", "see «# 5» there", "\\# 5"],
    ["a quotation", "x «> y» z", "\\> y"],
    ["a rule", "x «---» z", "\\---"],
    ["emphasis", "in x«_y_»z", "\\_y\\_"],
    ["a fold", "a «<details>b</details>» c", "\\<details>b\\</details>"],
  ])("do not turn into %s", (_, marked, wanted) => {
    expect(quoted(marked)).toBe(wanted);
  });
});

describe("blocks", () => {
  it("quotes the ends of two paragraphs in part and what is between whole", () => {
    expect(quoted("one «two\n\n**all**  of it\n\nthree» four")).toBe(
      "two\n\n**all**  of it\n\nthree",
    );
  });

  it("has a heading go on being one", () => {
    expect(quoted("## The «long» title\n\ntext")).toBe("## long");
    expect(quoted("The «long» title\n===")).toBe("long\n===");
  });

  it("has words in a quotation go on being quoted", () => {
    expect(quoted("> one\n> «two\n>\n> > three» four")).toBe(
      "> two\n>\n> > three",
    );
  });

  it("goes by the words where a line leaves its `>` out", () => {
    expect(quoted("> one «two\nthree» four")).toBe("> two\n> three");
  });

  it("fences lines of code again, in the same language", () => {
    const body = lines(
      '```ts title="a.ts"',
      "one();",
      "  t«wo();",
      "thr»ee();",
      "```",
    );
    expect(quoted(body)).toBe(
      lines('```ts title="a.ts"', "wo();", "thr", "```"),
    );
  });

  it("keeps the indent of a line of code picked from its start", () => {
    expect(quoted("```\nif\n«  then»\nfi\n```")).toBe("```\n  then\n```");
  });

  it("fences code that was only indented", () => {
    expect(quoted("a\n\n    one\n    «two»")).toBe("```\ntwo\n```");
  });

  it("quotes a diagram whole", () => {
    const body = "a\n\n```mermaid\ngraph TD; «A-->B»\n```";
    expect(quoted(body)).toBe("```mermaid\ngraph TD; A-->B\n```");
  });

  it("quotes the frontmatter as code, as it is none in a quotation", () => {
    const body = "---\ntitle: One\nowner: bot-one\n---\n\n";
    expect(quoted("---\ntitle: «One\nowner: bot-one\n---\n\nSome» text")).toBe(
      "```yaml\ntitle: One\nowner: bot-one\n```\n\nSome",
    );
    expect(cutMarkdown(`${body}Text`, { from: 11, to: 14 })).toBe("One");
  });
});

describe("lists", () => {
  it("has words of an item go on being an item", () => {
    expect(quoted("- one\n- two «three» four")).toBe("- three");
  });

  it("goes on with the numbers the reader saw", () => {
    expect(quoted("3. a\n3. b «c\n3. d» e")).toBe("4. c\n5. d");
  });

  it("indents what is in an item by its new number", () => {
    const body = lines(
      ...Array.from({ length: 9 }, () => "1. x"),
      "1. «ten",
      "",
      "   more» of it",
    );
    expect(quoted(body)).toBe("10. ten\n\n    more");
  });

  it("keeps the boxes of tasks", () => {
    expect(quoted("- [x] all **«done**\n- [ ] op»en")).toBe(
      "- [x] **done**\n- [ ] op",
    );
  });

  it("has an item under another take its place, as on GitHub", () => {
    expect(quoted("- one\n  - two «three\n- four» five")).toBe(
      "- three\n- four",
    );
    expect(quoted("- one\n  - two\n    - «three»")).toBe("- three");
  });

  it("does not count on from the numbers of a deeper list", () => {
    expect(quoted("1. one\n\n   3. «two\n2. three» four")).toBe(
      "3. two\n\n2) three",
    );
  });

  it("keeps an item under one whose own words are quoted", () => {
    expect(quoted("- one «two\n    - three\n    - fo»ur\n- five")).toBe(
      "- two\n  - three\n  - fo",
    );
  });
});

describe("tables", () => {
  const table = lines(
    "| a | b |",
    "|---|:-:|",
    "| c1 | c2 \\| c3 |",
    "| d1 | **d2** x |",
    "| e1 | e2 |",
  );
  const from = (words: string) => table.indexOf(words);
  const to = (words: string) => from(words) + words.length;

  it("quotes words of one cell as words", () => {
    expect(cutMarkdown(table, { from: from("d2"), to: to("d2** x") })).toBe(
      "**d2** x",
    );
    expect(cutMarkdown(table, { from: from("c2"), to: to("c3") })).toBe(
      "c2 | c3",
    );
  });

  it("quotes rows whole and under the head of the table", () => {
    expect(cutMarkdown(table, { from: from("d2"), to: to("e1") })).toBe(
      lines("| a | b |", "|---|:-:|", "| d1 | **d2** x |", "| e1 | e2 |"),
    );
  });

  it("writes the address of a reference link into the row", () => {
    expect(quoted("| «a | b» |\n|---|---|\n| [x][r] | y |\n\n[r]: /u")).toBe(
      "| a | b |\n|---|---|",
    );
    expect(quoted("| a | b |\n|---|---|\n| [«x][r] | y» |\n\n[r]: /u")).toBe(
      "| a | b |\n|---|---|\n| [x](/u) | y |",
    );
  });
});

describe("folds", () => {
  const fold = (body: string) =>
    `Before.\n\n<details><summary>The title</summary>\n\n${body}\n\n</details>\n\nAfter.`;

  it("quotes words in one without it", () => {
    expect(quoted(fold("Some «words» here.\n\nMore."))).toBe("words");
  });

  it("keeps the fold whole around a part that starts over it", () => {
    expect(quoted(`«${fold("Some words» here.\n\nMore.")}`)).toBe(
      "Before.\n\n<details><summary>The title</summary>\n\nSome words\n\n</details>",
    );
  });

  it("leaves its end out where only the words after the title are picked", () => {
    expect(quoted(fold("Some «words.").replace("Af", "Af»"))).toBe(
      "words.\n\nAf",
    );
  });

  it("quotes words of the title as words", () => {
    expect(quoted(fold("Text.").replace("The title", "The «title»"))).toBe(
      "title",
    );
  });
});

describe("tags, which a reader sees as they are written", () => {
  it("never quotes a part of one as a tag", () => {
    expect(quoted("<div onclick=x>«hi <b>y»ou</b></div>")).toBe("hi \\<b>y");
    expect(quoted("<«img src=x onerror=y>»")).toBe("img src=x onerror=y>");
  });

  it("does not take the escape off one", () => {
    expect(quoted("a «\\<details>» b")).toBe("\\<details>");
    expect(quoted("a `«<details>» b`")).toBe("`<details>`");
  });
});

describe("what is not a part", () => {
  const body = "\n# One\n\n**two**\n\n[r]: /u\n";

  it("quotes a body whole, as it stands, once all that is drawn is picked", () => {
    expect(
      cutMarkdown(body, {
        from: body.indexOf("One"),
        to: body.indexOf("o**") + 1,
      }),
    ).toBe(body);
  });

  it("falls back on all of it for a span that has nothing in it", () => {
    for (const span of [
      null,
      { from: 0, to: 0 },
      { from: 6, to: 8 },
      { from: 9_000, to: 9_999 },
      { from: body.indexOf("[r]"), to: body.length },
    ]) {
      expect(quotedMarkdown(body, span)).toBe(body);
    }
  });
});

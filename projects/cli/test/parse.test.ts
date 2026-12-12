import { describe, expect, it } from "vitest";
import {
  parseColor,
  parseCommentId,
  parseIssueRef,
  parsePositiveInt,
  parseSeconds,
  splitCommaList,
} from "../src/parse.ts";

describe("parseIssueRef", () => {
  it("parses a bare number", () => {
    expect(parseIssueRef("16", "issue number")).toEqual({ number: 16 });
  });

  it("strips a leading hash", () => {
    expect(parseIssueRef("#16", "issue number")).toEqual({ number: 16 });
  });

  it("parses project/number", () => {
    expect(parseIssueRef("todou/16", "issue number")).toEqual({
      project: "todou",
      number: 16,
    });
  });

  it("accepts a hash after the slash", () => {
    expect(parseIssueRef("todou/#16", "issue number")).toEqual({
      project: "todou",
      number: 16,
    });
  });

  it("parses the prose form project#number", () => {
    expect(parseIssueRef("todou#16", "issue number")).toEqual({
      project: "todou",
      number: 16,
    });
  });

  it("keeps a bare hash from being read as a slug", () => {
    expect(parseIssueRef("#16", "issue number")).toEqual({ number: 16 });
  });

  it("treats an all-digit prefix as a project slug", () => {
    expect(parseIssueRef("42/16", "issue number")).toEqual({
      project: "42",
      number: 16,
    });
  });

  it.each(["a/b/16", "todou/"])('rejects the malformed shape "%s"', (value) => {
    expect(() => parseIssueRef(value, "issue number")).toThrow(
      /must be <number> or <project>\/<number>/,
    );
  });

  it.each(["/16", "/", "/projects/todou/16"])(
    'rejects the malformed address "%s"',
    (value) => {
      expect(() => parseIssueRef(value, "issue number")).toThrow(
        /is not an issue address/,
      );
    },
  );

  it("parses the address a stored reference is written with", () => {
    // What `[#12](/projects/7/issues/12)` holds, copied out of a body: the
    // point of storing an address is being able to hand it back (T-266).
    expect(parseIssueRef("/projects/7/issues/12", "issue number")).toEqual({
      project: "7",
      number: 12,
    });
    expect(parseIssueRef("/projects/todou/issues/12/", "issue number")).toEqual(
      { project: "todou", number: 12 },
    );
    expect(
      parseIssueRef("/projects/7/issues/12#comment-34", "issue number"),
    ).toEqual({ project: "7", number: 12, commentId: 34 });
  });

  it("rejects an invalid slug with a hint", () => {
    expect(() => parseIssueRef("TODOU/16", "issue number")).toThrow(
      /invalid project slug/,
    );
  });

  it("rejects a non-numeric number part", () => {
    expect(() => parseIssueRef("todou/abc", "issue number")).toThrow(
      /positive integer/,
    );
  });

  it("parses an issue URL, keeping the comment it anchors at", () => {
    // No origin on the result (T-311): which server a URL addresses is
    // decided by `resolveIssueRef` before it gets here, against the active
    // base, its aliases, and the origin the server declares — none of which
    // a pure parser can see.
    expect(
      parseIssueRef(
        "https://todou.example/projects/todou/issues/16/#comment-3",
        "issue number",
      ),
    ).toEqual({
      project: "todou",
      number: 16,
      commentId: 3,
    });
    expect(
      parseIssueRef(
        "https://todou.example/projects/9/issues/16/",
        "issue number",
      ),
    ).toEqual({
      project: "9",
      number: 16,
    });
  });

  it("parses the address of a card opened from a collection (T-936)", () => {
    expect(
      parseIssueRef(
        "https://todou.example/projects/todou/issues/108?from=inbox",
        "issue number",
      ),
    ).toEqual({ project: "todou", number: 108 });
  });

  it("rejects a URL that is not an issue URL", () => {
    expect(() =>
      parseIssueRef("https://todou.example/todou/16", "issue number"),
    ).toThrow(/not an issue URL/);
  });
});

describe("parseIssueRef prefixed forms (T-80)", () => {
  // The prefix rides along rather than being dropped: with no project named,
  // it is the only thing that says which one the card is in (T-214).
  it("parses PREFIX-N and keeps the prefix", () => {
    expect(parseIssueRef("T-76", "issue number")).toEqual({
      number: 76,
      prefix: "T",
    });
    expect(parseIssueRef("FOOBAR-8", "issue number")).toEqual({
      number: 8,
      prefix: "FOOBAR",
    });
    expect(parseIssueRef("A_2X-9", "issue number")).toEqual({
      number: 9,
      prefix: "A_2X",
    });
  });

  it("parses project/PREFIX-N", () => {
    expect(parseIssueRef("todou/T-76", "issue number")).toEqual({
      project: "todou",
      number: 76,
      prefix: "T",
    });
  });

  it("rejects shapes that are not references", () => {
    // Lowercase or leading-digit prefixes are not the documented form.
    expect(() => parseIssueRef("t-76", "issue number")).toThrow(
      /positive integer/,
    );
    expect(() => parseIssueRef("2T-76", "issue number")).toThrow(
      /positive integer/,
    );
    expect(() => parseIssueRef("T-", "issue number")).toThrow(
      /positive integer/,
    );
    expect(() => parseIssueRef("T-1234567890", "issue number")).toThrow(
      /positive integer/,
    );
  });
});

describe("splitCommaList", () => {
  it("splits, trims, and drops the empties", () => {
    expect(splitCommaList(["area:cli, kind:bug", "needs-brainstorm"])).toEqual([
      "area:cli",
      "kind:bug",
      "needs-brainstorm",
    ]);
    expect(splitCommaList([" ", "a,,b,"])).toEqual(["a", "b"]);
    expect(splitCommaList([])).toEqual([]);
  });
});

describe("parseColor", () => {
  it("accepts every spelling anyone reaches for", () => {
    expect(parseColor("#3B82F6", "--color")).toBe("#3b82f6");
    expect(parseColor("3b82f6", "--color")).toBe("#3b82f6");
    expect(parseColor("#f00", "--color")).toBe("#ff0000");
    expect(parseColor("f00", "--color")).toBe("#ff0000");
  });

  it("names the accepted forms when it rejects one", () => {
    expect(() => parseColor("red", "--color")).toThrow(/must be a hex color/);
    expect(() => parseColor("#12345", "--color")).toThrow(/must be a hex/);
  });
});

describe("parseSeconds", () => {
  it("rejects zero and below by default", () => {
    expect(parseSeconds("0.5", "--interval")).toBe(0.5);
    expect(() => parseSeconds("0", "--interval")).toThrow(/positive number/);
    expect(() => parseSeconds("-1", "--interval")).toThrow(/positive number/);
    expect(() => parseSeconds("soon", "--interval")).toThrow(/positive number/);
  });

  it("admits zero where it names a real setting", () => {
    expect(parseSeconds("0", "--debounce", { zero: true })).toBe(0);
    expect(() => parseSeconds("-1", "--debounce", { zero: true })).toThrow(
      /non-negative/,
    );
  });
});

describe("parsePositiveInt", () => {
  it("rejects zero and below by default", () => {
    expect(parsePositiveInt("7", "--last")).toBe(7);
    expect(() => parsePositiveInt("0", "--last")).toThrow(/positive integer/);
    expect(() => parsePositiveInt("-1", "--last")).toThrow(/positive integer/);
  });

  it("admits zero where it names a real setting", () => {
    expect(parsePositiveInt("0", "--summary", { zero: true })).toBe(0);
    expect(() => parsePositiveInt("-1", "--summary", { zero: true })).toThrow(
      /non-negative/,
    );
  });
});

/**
 * One parser behind every command that takes a comment id, so the string a
 * renderer prints pastes back into any of them (T-283).
 */
describe("parseCommentId", () => {
  it("takes every spelling a reader can end up holding", () => {
    expect(parseCommentId("123")).toBe(123);
    expect(parseCommentId("#123")).toBe(123);
    expect(parseCommentId("comment-123")).toBe(123);
    expect(parseCommentId("#comment-123")).toBe(123);
  });

  it("refuses what is not an id", () => {
    expect(() => parseCommentId("0")).toThrow(/comment id/);
    expect(() => parseCommentId("#comment-abc")).toThrow(/comment id/);
    expect(() => parseCommentId("")).toThrow(/comment id/);
  });
});

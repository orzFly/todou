import type { IssueMetadataEntry } from "@todou/shared";
import { describe, expect, it } from "vitest";
import {
  parseBulk,
  pickHeredocMark,
  scanBulkEntries,
  serializeBulk,
} from "../src/lib/metadata-bulk.ts";
import { precheck } from "../src/lib/metadata-diff.ts";
import { METADATA_VALUE_CASES } from "./metadata-value-cases.ts";

let clock = 0;
/** A minimal entry with throwaway provenance; the syntax layer never reads it. */
const entry = (
  namespace: string,
  key: string,
  value: string,
): IssueMetadataEntry => ({
  namespace,
  key,
  value,
  updated_at: new Date(1_700_000_000_000 + clock++ * 1_000).toISOString(),
  updated_by: {
    id: 1,
    login: "ci-bridge",
    display_name: "ci-bridge",
    kind: "machine",
    avatar_url: null,
    owner: null,
  },
});

describe("parseBulk", () => {
  it("parses one plain line", () => {
    // Falsifies by: parser returning an empty map unconditionally.
    const result = parseBulk("ci/status = passing\n");
    expect(result).toEqual({
      ok: true,
      entries: new Map([["ci/status", "passing"]]),
    });
  });

  it("keeps `=` inside a value by splitting on the first one", () => {
    // Falsifies by: splitting with lastIndexOf("=").
    const result = parseBulk("ci/cmd = a=b");
    expect(result).toMatchObject({
      ok: true,
      entries: new Map([["ci/cmd", "a=b"]]),
    });
  });

  it("treats a mid-line `#` as value content and a leading one as a comment", () => {
    // Falsifies by: comment test using line.includes("#").
    const result = parseBulk("# note\nci/note = a # b");
    expect(result).toEqual({
      ok: true,
      entries: new Map([["ci/note", "a # b"]]),
    });
  });

  it("accepts any heredoc mark, not just EOF", () => {
    // Falsifies by: end-mark regex pinned to ^EOF$.
    for (const mark of ["EOF", "ANYMARK", "X-1"]) {
      const result = parseBulk(`ci/out = <<${mark}\nbody\n${mark}`);
      expect(result).toEqual({
        ok: true,
        entries: new Map([["ci/out", "body"]]),
      });
    }
  });

  it("keeps `#` lines inside a heredoc body verbatim", () => {
    // Falsifies by: comment stripping applied inside heredoc bodies.
    const result = parseBulk("ci/out = <<EOF\n# kept\nEOF");
    expect(result).toEqual({
      ok: true,
      entries: new Map([["ci/out", "# kept"]]),
    });
  });

  it("ends a heredoc only on a line that is exactly the mark", () => {
    // Falsifies by: comparing with line.trim() === mark.
    const result = parseBulk("ci/out = <<EOF\n  EOF\nEOF \nEOF");
    expect(result).toEqual({
      ok: true,
      entries: new Map([["ci/out", "  EOF\nEOF "]]),
    });
  });

  it("reports an unterminated heredoc at its opening line, naming the mark", () => {
    // Falsifies by: ending silently at end of file.
    const result = parseBulk("ci/x = 1\nci/out = <<WAITING\nbody");
    expect(result).toEqual({
      ok: false,
      errors: [
        {
          line: 2,
          message: expect.stringContaining("WAITING"),
        },
      ],
    });
  });

  it("reports each invalid name on its own line", () => {
    // Falsifies by: skipping ns and key validation.
    const result = parseBulk("CI/x = 1\nci/X = 2\nci.x = 3");
    expect(result).toMatchObject({
      ok: false,
      errors: [
        { line: 1, message: expect.stringContaining("CI") },
        { line: 2, message: expect.stringContaining("X") },
        { line: 3, message: expect.stringContaining("/") },
      ],
    });
  });

  it("says which name is missing rather than quoting an empty one (T-865)", () => {
    // Falsifies by: quoting the empty name, which leaves a bare `` that no
    // code span can hold.
    const result = parseBulk("= 1\n/k = 2\nci/ = 3");
    expect(result).toEqual({
      ok: false,
      errors: [
        { line: 1, message: "expected `namespace/key` on the left of `=`" },
        { line: 2, message: "the namespace is empty" },
        { line: 3, message: "the key is empty" },
      ],
    });
  });

  it("quotes a name holding a backtick so the quote still closes (T-865)", () => {
    const result = parseBulk("a`b/c = 1\nx`y = 2");
    expect(result).toEqual({
      ok: false,
      errors: [
        { line: 1, message: "``a`b`` is not a valid namespace" },
        {
          line: 2,
          message: "expected `namespace/key` on the left of `=`, got ``x`y``",
        },
      ],
    });
  });

  it("refuses a key set twice, citing both lines", () => {
    // Falsifies by: removing the duplicate check.
    const result = parseBulk("ci/x = 1\nci/y = 2\nci/x = 3");
    expect(result).toMatchObject({
      ok: false,
      errors: [{ line: 3, message: expect.stringContaining("line 1") }],
    });
  });
  it("detects a duplicate across a heredoc entry in both directions", () => {
    // Falsifies by: letting the heredoc branch skip the shared `seen`
    // check (the post-refactor bug): heredoc→plain, plain→heredoc and
    // heredoc→heredoc all parse ok and the loser's value is silently
    // replaced — exactly what the Save gate must refuse.
    const heredocFirst = parseBulk("ci/x = <<EOF\na\nEOF\nci/x = 2");
    expect(heredocFirst).toMatchObject({
      ok: false,
      errors: [{ line: 4, message: expect.stringContaining("line 1") }],
    });
    const plainFirst = parseBulk("ci/x = 1\nci/x = <<EOF\na\nEOF");
    expect(plainFirst).toMatchObject({
      ok: false,
      errors: [{ line: 2, message: expect.stringContaining("line 1") }],
    });
    const heredocTwice = parseBulk(
      "ci/x = <<EOF\na\nEOF\nci/x = <<EOF\nb\nEOF",
    );
    expect(heredocTwice).toMatchObject({
      ok: false,
      errors: [{ line: 4, message: expect.stringContaining("line 1") }],
    });
  });

  it("cites line 1 for every re-set after a heredoc first assignment", () => {
    // Falsifies by: the same skipped `seen` registration — a triple with a
    // heredoc re-set then loses the second error and, worse, the heredoc
    // re-set slips through as ok.
    const result = parseBulk("ci/x = 1\nci/x = 2\nci/x = <<EOF\na\nEOF");
    expect(result).toMatchObject({
      ok: false,
      errors: [
        { line: 2, message: expect.stringContaining("line 1") },
        { line: 3, message: expect.stringContaining("line 1") },
      ],
    });
  });

  it("reads an empty value as the empty string, not a deletion", () => {
    // Falsifies by: treating an empty value as absent.
    const result = parseBulk("ci/x =");
    expect(result).toEqual({ ok: true, entries: new Map([["ci/x", ""]]) });
  });
});

describe("serializeBulk / parseBulk round trip", () => {
  /**
   * B12: the one invariant the whole layer rests on. Both directions must
   * hold for the round trip to fail — fixing only the serializer cannot
   * resurrect a broken parser, which is what makes this test hard to fool.
   */
  for (const [name, value] of METADATA_VALUE_CASES) {
    it(`round-trips ${name}`, () => {
      // Falsifies by: serializer not using a heredoc for `"`-leading values.
      const text = serializeBulk([entry("ci", "k", value)]);
      const result = parseBulk(text);
      expect(result).toEqual({
        ok: true,
        entries: new Map([["ci/k", value]]),
      });
    });
  }

  it("picks EOF2 when the value itself contains an EOF line", () => {
    // Falsifies by: pickHeredocMark always returning EOF.
    expect(pickHeredocMark("body\nEOF\nmore")).toBe("EOF2");
  });

  /**
   * The three texts the round trip above cannot judge. A round trip only
   * sees values that come back changed, so it is blind in one direction:
   * routing extra values through a heredoc still reads back verbatim, and
   * the table stays green while the plain judgement quietly narrows.
   */
  it("writes a value shaped like an end mark plainly", () => {
    // Falsifies by: narrowing the plain judgement — excluding mark-shaped
    // values sends this one through a heredoc. Every round-trip case,
    // including the exhaustive scan below, stays green when that happens.
    expect(serializeBulk([entry("ci", "k", "EOF")])).toBe("ci/k = EOF");
  });

  it("wraps a `<<`-leading value in a heredoc marked EOF", () => {
    // Falsifies by: the missing `<<` exclusion — the text comes out as the
    // single line `ci/k = <<EOF`. It also pins the mark: the body's only
    // line is `<<EOF`, so `EOF` is free and is what gets picked.
    expect(serializeBulk([entry("ci", "k", "<<EOF")])).toBe(
      "ci/k = <<EOF\n<<EOF\nEOF",
    );
  });

  it("steps the mark past an EOF line inside a `<<`-leading value", () => {
    // Falsifies by: mark avoidance going away — the mark returns to `EOF`
    // and the heredoc closes on the body's second line. This is the one
    // correct text once the `<<` exclusion and mark avoidance both apply.
    expect(serializeBulk([entry("ci", "k", "<<EOF\nEOF")])).toBe(
      "ci/k = <<EOF2\n<<EOF\nEOF\nEOF2",
    );
  });

  /**
   * What this holds: the serializer's plain judgement and the parser's
   * per-line classification stay one rule. A new prefix branch in
   * `walkBulk` that nobody excludes on the write side reddens it.
   *
   * What it cannot see: the plain judgement narrowing instead of widening —
   * extra values routed through a heredoc still read back verbatim, so the
   * three whole-string assertions above carry that half; and the shortcut
   * that renders a `<<`-leading value with a hardcoded mark, which only the
   * `heredoc-intro-with-mark-line` case reddens.
   *
   * Exhaustive and deterministic rather than random: a fuzz failure CI
   * cannot reproduce is not a signal. `O` earns its place in the alphabet
   * because without it the corpus cannot spell an `EOF` line at all — but
   * only `"EOF"`, `"\nEOF"` and `"EOF\n"` reach mark avoidance here, and of
   * those only the latter two are rendered as heredocs. Anyone reshaping
   * the alphabet should know the coverage of that path is that thin.
   */
  it("round-trips every value over a small alphabet, exhaustively", () => {
    const alphabet = ["<", '"', "\n", " ", "E", "O", "F"];
    const values = [""];
    let level = [""];
    for (let length = 1; length <= 4; length++) {
      const next: string[] = [];
      for (const prefix of level) {
        for (const character of alphabet) next.push(prefix + character);
      }
      values.push(...next);
      level = next;
    }
    expect(values.length).toBe(2801);

    const failures: string[] = [];
    for (const value of values) {
      const result = parseBulk(serializeBulk([entry("ci", "k", value)]));
      // The defect being scanned for reports `ok: false` rather than
      // throwing, so the assertion has to read `ok` and the entry itself.
      if (
        !result.ok ||
        result.entries.size !== 1 ||
        result.entries.get("ci/k") !== value
      ) {
        failures.push(JSON.stringify(value));
      }
    }
    expect(
      failures,
      `${failures.length} of ${values.length} values did not round-trip: ${failures.slice(0, 20).join(", ")}`,
    ).toEqual([]);
  });

  it("writes groups in server order with a blank line between namespaces", () => {
    const text = serializeBulk([
      entry("ci", "status", "passing"),
      entry("deploy", "host", "todou"),
    ]);
    expect(text).toBe("ci/status = passing\n\ndeploy/host = todou");
  });
});

describe("precheck", () => {
  it("measures the value limit in UTF-8 bytes, not characters", () => {
    // B10. Falsifies by: measuring with value.length — 1366 CJK characters
    // are 1366 long but 4098 bytes, one past the ceiling.
    const cjk = "鈴".repeat(1366);
    const errors = precheck(new Map([["ci/big", cjk]]));
    expect(errors).toEqual([
      expect.objectContaining({ message: expect.stringContaining("4098") }),
    ]);
  });

  it("reports the namespace and per-namespace key ceilings", () => {
    // B14. Falsifies by: removing the limits precheck.
    const nine: Array<[string, string]> = [];
    for (let ns = 1; ns <= 9; ns++) {
      nine.push([`ns${ns}/k`, "v"]);
    }
    expect(precheck(new Map(nine)).map((e) => e.message)).toEqual([
      expect.stringContaining("8 namespaces"),
    ]);

    const thirtyThree: Array<[string, string]> = [];
    for (let k = 1; k <= 33; k++) {
      thirtyThree.push([`ci/k${k}`, "v"]);
    }
    expect(precheck(new Map(thirtyThree)).map((e) => e.message)).toEqual([
      expect.stringContaining("ci] would carry 33"),
    ]);
  });
});

describe("heredoc mark choice", () => {
  it("stays with EOF for values without one", () => {
    expect(pickHeredocMark("plain value")).toBe("EOF");
  });
});

describe("scanBulkEntries", () => {
  it("gives consecutive single-line entries their exact lines", () => {
    // S1. Falsifies by: writing endLine as 0-based (one less than the
    // truth) — every endLine assertion below then misses by one.
    const spans = scanBulkEntries(
      "ci/status = passing\nci/cmd = a=b\ndeploy/host = todou",
    );
    expect(spans).toEqual([
      { namespace: "ci", key: "status", startLine: 1, endLine: 1 },
      { namespace: "ci", key: "cmd", startLine: 2, endLine: 2 },
      { namespace: "deploy", key: "host", startLine: 3, endLine: 3 },
    ]);
  });

  it("spans a heredoc entry through its end-mark line", () => {
    // S2. Falsifies by: treating the heredoc entry like a single-line one
    // (endLine = startLine) — the span then ends on the `<<MARK` intro
    // line and both assertions below fail.
    const spans = scanBulkEntries("ci/out = <<EOF\nbody line\nEOF\nci/x = 1");
    expect(spans).toEqual([
      { namespace: "ci", key: "out", startLine: 1, endLine: 3 },
      { namespace: "ci", key: "x", startLine: 4, endLine: 4 },
    ]);
  });

  it("does not emit spans for heredoc body lines", () => {
    // S3. Falsifies by: dropping the heredoc state from the scan so the
    // body line below is re-read as an entry — the extra
    // `{ ci, fake, … }` span makes the toEqual fail. The heredoc closes on
    // the first bare `EOF` (line 4's span starts a real entry whose value
    // is `EOF`); a second bare `EOF` would be a stray line the parser
    // rejects, so the body may not contain one.
    const spans = scanBulkEntries(
      "ci/out = <<EOF\nbody one\nbody two\nEOF\nci/x = 2",
    );
    expect(spans).toEqual([
      { namespace: "ci", key: "out", startLine: 1, endLine: 4 },
      { namespace: "ci", key: "x", startLine: 5, endLine: 5 },
    ]);
  });

  it("does not treat a lookalike entry inside the body as an entry", () => {
    // S3b. The body line `ci/fake = 1` sits between the intro line and the
    // end mark. Falsifies by: dropping the heredoc state — the fake line
    // then yields a span between `out` and `x` and the toEqual fails.
    const spans = scanBulkEntries("ci/out = <<EOF\nci/fake = 1\nEOF\nci/x = 2");
    expect(spans).toEqual([
      { namespace: "ci", key: "out", startLine: 1, endLine: 3 },
      { namespace: "ci", key: "x", startLine: 4, endLine: 4 },
    ]);
  });

  it("keeps original line numbers across blank and comment lines", () => {
    // S4. Falsifies by: filtering blank/comment lines out before walking —
    // `ci/x`'s span would then read startLine 2 instead of 4.
    const spans = scanBulkEntries(
      "# header\n\nci/status = passing\n\n# note\nci/x = 1",
    );
    expect(spans).toEqual([
      { namespace: "ci", key: "status", startLine: 3, endLine: 3 },
      { namespace: "ci", key: "x", startLine: 6, endLine: 6 },
    ]);
  });

  it("stops at an unterminated heredoc, keeping only earlier spans", () => {
    // S5. Falsifies by: scanning past an unclosed heredoc — the body's
    // `ci/x = 1` line would appear as a span after `ci/out`'s. The scan
    // yields nothing at all here because `ci/out` itself never closes.
    const spans = scanBulkEntries("ci/x = 0\nci/out = <<WAITING\nci/fake = 1");
    expect(spans).toEqual([
      { namespace: "ci", key: "x", startLine: 1, endLine: 1 },
    ]);
  });

  it("does not emit spans for rows whose namespace or key is invalid", () => {
    // S6. Falsifies by: removing the two safeParse checks — the invalid
    // `CI/X` row becomes a span between the two valid ones and the
    // toEqual fails.
    const spans = scanBulkEntries("ci/y = 2\nCI/X = 1\nci/z = 3");
    expect(spans).toEqual([
      { namespace: "ci", key: "y", startLine: 1, endLine: 1 },
      { namespace: "ci", key: "z", startLine: 3, endLine: 3 },
    ]);
  });

  it("still yields spans for a duplicate id, which only the parser rejects", () => {
    // S7. Falsifies by: reusing parseBulk's duplicate rejection inside the
    // scan — the second `ci/x`'s span vanishes and the editor loses the
    // group's real end.
    const spans = scanBulkEntries("ci/x = 1\nci/y = 2\nci/x = 3");
    expect(spans).toEqual([
      { namespace: "ci", key: "x", startLine: 1, endLine: 1 },
      { namespace: "ci", key: "y", startLine: 2, endLine: 2 },
      { namespace: "ci", key: "x", startLine: 3, endLine: 3 },
    ]);
  });
});

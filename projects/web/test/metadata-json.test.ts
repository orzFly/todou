import type { IssueMetadataEntry } from "@todou/shared";
import { describe, expect, it } from "vitest";
import { parseJsonDoc, serializeJsonDoc } from "../src/lib/metadata-json.ts";
import { METADATA_VALUE_CASES } from "./metadata-value-cases.ts";

let clock = 0;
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

describe("parseJsonDoc", () => {
  it("parses one namespaced key", () => {
    // J1. Falsifies by: parser returning an empty map unconditionally.
    const result = parseJsonDoc('{"ci": {"status": "passing"}}');
    expect(result).toEqual({
      ok: true,
      entries: new Map([["ci/status", "passing"]]),
    });
  });

  it("reports a non-string member at its own line", () => {
    // J3. Falsifies by: skipping member type checks, or hard-coding line 1 —
    // the member sits on line 3 of this formatted document, and the line
    // assertion is what fails when the position drifts back to the head.
    const result = parseJsonDoc('{\n  "ci": {\n    "n": 1\n  }\n}');
    expect(result).toMatchObject({
      ok: false,
      errors: [{ line: 3, message: expect.stringContaining("ci/n") }],
    });
  });

  it("reports a non-object root and a non-object namespace", () => {
    // J4. Falsifies by: skipping shape validation.
    expect(parseJsonDoc("[1, 2]")).toMatchObject({
      ok: false,
      errors: [{ message: expect.stringContaining("object") }],
    });
    // Each namespace offence is located at its own line, not the head —
    // both namespaces here hold non-objects, on lines 2 and 3.
    const result = parseJsonDoc('{\n  "alpha": 1,\n  "ci": "text"\n}');
    expect(result).toMatchObject({
      ok: false,
      errors: [
        { line: 2, message: expect.stringContaining("alpha") },
        { line: 3, message: expect.stringContaining("ci") },
      ],
    });
  });

  it("says which name is missing rather than quoting an empty one (T-865)", () => {
    // Falsifies by: quoting the empty name, which leaves a bare `` that no
    // code span can hold.
    expect(parseJsonDoc('{"": {"k": "v"}}')).toEqual({
      ok: false,
      errors: [{ line: 1, message: "the namespace is empty" }],
    });
    expect(parseJsonDoc('{"ci": {"": "v"}}')).toEqual({
      ok: false,
      errors: [{ line: 1, message: "a key in `ci` is empty" }],
    });
  });

  it("reports invalid JSON with a line number", () => {
    const result = parseJsonDoc('{"ci": {\n  "broken": }');
    expect(result).toMatchObject({
      ok: false,
      errors: [{ line: expect.any(Number), message: expect.any(String) }],
    });
  });
});

describe("serializeJsonDoc", () => {
  it("writes two-space indented JSON in input order", () => {
    // J2. Falsifies by: serializing with plain JSON.stringify (no indent).
    const text = serializeJsonDoc([
      entry("ci", "status", "passing"),
      entry("ci", "note", "first"),
    ]);
    expect(text).toBe(
      '{\n  "ci": {\n    "status": "passing",\n    "note": "first"\n  }\n}\n',
    );
  });
});

describe("JSON round trip", () => {
  /**
   * J5: the same boundary table the Bulk layer round-trips, through the JSON
   * encoding instead. Falsifies by: serializing without escaping newlines —
   * every multi-line case then fails to parse.
   */
  for (const [name, value] of METADATA_VALUE_CASES) {
    it(`round-trips ${name}`, () => {
      const text = serializeJsonDoc([entry("ci", "k", value)]);
      expect(parseJsonDoc(text)).toEqual({
        ok: true,
        entries: new Map([["ci/k", value]]),
      });
    });
  }
});

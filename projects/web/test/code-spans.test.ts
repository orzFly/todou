import { describe, expect, it } from "vitest";
import { code, codeSpans } from "../src/lib/code-spans.ts";

const prose = (text: string) => ({ code: false, text });
const span = (text: string) => ({ code: true, text });

describe("codeSpans (T-865)", () => {
  it("reads a pair of single backticks as one span", () => {
    expect(codeSpans("expected `namespace/key = value`")).toEqual([
      prose("expected "),
      span("namespace/key = value"),
    ]);
    expect(codeSpans("left of `=`, got `nope`")).toEqual([
      prose("left of "),
      span("="),
      prose(", got "),
      span("nope"),
    ]);
  });

  it("closes a run only with a run of the same length", () => {
    expect(codeSpans("``a`b`` is not valid")).toEqual([
      span("a`b"),
      prose(" is not valid"),
    ]);
  });

  it("leaves a run with no partner as text", () => {
    expect(codeSpans("a ` stray")).toEqual([prose("a ` stray")]);
    expect(codeSpans("``x` y")).toEqual([prose("``x` y")]);
    expect(codeSpans("plain")).toEqual([prose("plain")]);
  });

  it("takes one space off each end, unless the span is only spaces", () => {
    expect(codeSpans("`` `a ``")).toEqual([span("`a")]);
    expect(codeSpans("`  a  `")).toEqual([span(" a ")]);
    expect(codeSpans("` a`")).toEqual([span(" a")]);
    expect(codeSpans("`  `")).toEqual([span("  ")]);
  });
});

describe("code (T-865)", () => {
  it.each(["a", "a`b", "`a", "a`", "``", " a ", "  ", "x```y"])(
    "comes back from codeSpans as exactly %j",
    (text) => {
      expect(codeSpans(code(text))).toEqual([span(text)]);
      expect(codeSpans(`got ${code(text)} here`)).toEqual([
        prose("got "),
        span(text),
        prose(" here"),
      ]);
    },
  );
});

import { describe, expect, it } from "vitest";
import { sortLabels, splitLabelName } from "../src/label-order.ts";

const sorted = (names: string[]) =>
  sortLabels(names.map((name) => ({ name }))).map((l) => l.name);

describe("sortLabels", () => {
  it("puts a label without a scope before a scoped one", () => {
    expect(sorted(["area:alpha", "urgent"])).toEqual(["urgent", "area:alpha"]);
  });

  it("orders a mixed set: unscoped by name, then scoped by scope and value", () => {
    expect(
      sorted([
        "kind:feature",
        "area:web",
        "urgent",
        "area:cli",
        "needs-brainstorm",
      ]),
    ).toEqual([
      "needs-brainstorm",
      "urgent",
      "area:cli",
      "area:web",
      "kind:feature",
    ]);
  });

  it("compares the scope before the value", () => {
    expect(sorted(["b:a", "a:z"])).toEqual(["a:z", "b:a"]);
  });

  it("puts the shorter scope first when one scope prefixes another", () => {
    expect(sorted(["area-x:a", "area:web"])).toEqual(["area:web", "area-x:a"]);
    expect(sorted(["ab:c", "a:z", "a:b"])).toEqual(["a:b", "a:z", "ab:c"]);
  });

  it("ignores case, and puts upper case first when only case differs", () => {
    expect(sorted(["crash", "bug", "alpha", "Bug"])).toEqual([
      "alpha",
      "Bug",
      "bug",
      "crash",
    ]);
  });

  it("treats a leading colon as no scope", () => {
    expect(sorted(["area:web", ":odd"])).toEqual([":odd", "area:web"]);
  });

  it("treats a trailing colon as a scope with an empty value", () => {
    expect(sorted(["area:x", "area:"])).toEqual(["area:", "area:x"]);
  });

  it("returns a new array and leaves its input in place", () => {
    const input = [{ name: "area:web" }, { name: "urgent" }];
    const out = sortLabels(input);
    expect(out).not.toBe(input);
    expect(input.map((l) => l.name)).toEqual(["area:web", "urgent"]);
  });
});

describe("splitLabelName", () => {
  it("splits at the first colon", () => {
    expect(splitLabelName("area:web")).toEqual({
      prefix: "area:",
      value: "web",
    });
  });

  it("keeps a leading colon whole", () => {
    expect(splitLabelName(":odd")).toEqual({ prefix: null, value: ":odd" });
  });
});

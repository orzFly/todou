import { parseDiffFromFile } from "@pierre/diffs";
import { describe, expect, it } from "vitest";
import { fileDiffOf } from "../src/lib/file-diff.ts";

/** Whether `FileDiff` draws the two exactly as `MultiFileDiff` would have. */
function expectSameAsPierre(
  before: string,
  after: string,
  oldName = "plan.md",
  newName = oldName,
) {
  const oldFile = { name: oldName, contents: before };
  const newFile = { name: newName, contents: after };
  expect(fileDiffOf(oldFile, newFile), JSON.stringify([before, after])).toEqual(
    parseDiffFromFile(oldFile, newFile),
  );
}

const numbered = (count: number) =>
  Array.from({ length: count }, (_, i) => `line ${i}\n`);

describe("fileDiffOf", () => {
  it("is what pierre makes of a file that came or went", () => {
    expectSameAsPierre("", "a\nb\n");
    expectSameAsPierre("a\nb\n", "");
  });

  it("is what pierre makes of a last line without its newline", () => {
    expectSameAsPierre("a\nb", "a\nb\n");
    expectSameAsPierre("a\nb\n", "a\nc");
    expectSameAsPierre("a\nb", "a\nc");
  });

  it("is what pierre makes of a renamed file and of names it quotes", () => {
    expectSameAsPierre("a\n", "b\n", "old.md", "docs/new.md");
    expectSameAsPierre("a\n", "b\n", 'a "b".md', "文档/新 名.md");
  });

  it("is what pierre makes of lines that read like a patch", () => {
    expectSameAsPierre("a\n--- x\n@@ -1 +1 @@\n", "a\n+++ y\n- z\n\\ No\n");
  });

  // Eight unchanged lines between two edits make one hunk, nine make two.
  it("cuts the hunks where pierre does", () => {
    for (const gap of [7, 8, 9, 10]) {
      const before = numbered(40);
      const after = [...before];
      after[10] = "changed\n";
      after[11 + gap] = "changed too\n";
      expectSameAsPierre(before.join(""), after.join(""));
    }
  });

  it("is what pierre makes of three hundred random edits", () => {
    let seed = 1030;
    const below = (n: number) => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return Math.floor((seed / 4294967296) * n);
    };
    for (let round = 0; round < 300; round++) {
      const before = numbered(60).map((line) => (below(4) === 0 ? "\n" : line));
      const after = [...before];
      for (let edit = 1 + below(5); edit > 0; edit--) {
        after.splice(
          below(after.length),
          below(4),
          ...Array.from({ length: 1 + below(3) }, () => `new ${below(99)}\n`),
        );
      }
      if (before.join("") === after.join("")) continue;
      expectSameAsPierre(before.join(""), after.join(""));
    }
  });
});

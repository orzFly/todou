import { describe, expect, it } from "vitest";
import { canonicalForDiff } from "../src/lib/spec-canonical.ts";
import { parsedDocument } from "../src/lib/spec-parse.ts";
import { buildSegmentIndex } from "../src/lib/spec-source-index.ts";

const DOCUMENT = `---
name: x
---

# Heading with \`code\`

1. one
2. two  
   and a break

| a | b |
| --- | :-: |
| 1 | ![alt](/x.png) |

> quoted *words*

\`\`\`ts
const a = 1;
\`\`\`

<div>raw</div>
`;

function freeze(value: unknown): void {
  if (typeof value !== "object" || value === null || Object.isFrozen(value))
    return;
  Object.freeze(value);
  for (const inner of Object.values(value)) freeze(inner);
}

describe("parsedDocument", () => {
  it("parses the two documents of a comparison once each", () => {
    const [before, after] = ["# before\n", "# after\n"];
    const trees = [parsedDocument(before), parsedDocument(after)];
    expect(parsedDocument(before)).toBe(trees[0]);
    expect(parsedDocument(after)).toBe(trees[1]);
  });

  // The passes are handed the same tree, so one that edited it would change
  // what the next one reads.
  it("is only read by the passes that share it", () => {
    const canonical = canonicalForDiff(DOCUMENT);
    const index = buildSegmentIndex(DOCUMENT);
    freeze(parsedDocument(DOCUMENT));
    expect(canonicalForDiff(DOCUMENT)).toBe(canonical);
    expect(buildSegmentIndex(DOCUMENT)).toEqual(index);
  });
});

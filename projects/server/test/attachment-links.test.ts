import { describe, expect, it } from "vitest";
import { linkedAttachmentIds } from "../src/services/attachment-links.ts";

const owners = new Set(["2", "alpha"]);

describe("linkedAttachmentIds", () => {
  it("finds attachment links and images addressed to the project", () => {
    const text = [
      "![shot](/api/projects/alpha/attachments/7/view/shot.png)",
      "[log](/api/projects/2/attachments/9/download)",
      "[other](/api/projects/beta/attachments/11/download)",
    ].join("\n");
    expect([...linkedAttachmentIds(text, owners)].sort()).toEqual([7, 9]);
  });

  it("reads an escaped bracket as part of the link text", () => {
    const text = "[a \\] b](/api/projects/alpha/attachments/5/view)";
    expect([...linkedAttachmentIds(text, owners)]).toEqual([5]);
  });

  // An escaped paste of a chat log once held the server for hours: each `\x`
  // could be split two ways, and every failed `[` retried all of them.
  it("answers at once on escaped text with no link in it", () => {
    const line = (i: number) =>
      `\\[12:${String(i).padStart(2, "0")}\\] user: hi \\*there\\* \\_x\\_ \\- \\#tag`;
    const text = Array.from({ length: 400 }, (_, i) => line(i)).join("\n");
    const started = performance.now();
    expect(linkedAttachmentIds(text, owners).size).toBe(0);
    expect(performance.now() - started).toBeLessThan(1000);
  });
});

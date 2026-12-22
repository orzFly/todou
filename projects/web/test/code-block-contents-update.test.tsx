import { waitFor } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { MarkdownView } from "../src/components/shared/markdown-view.tsx";
import { renderWithClient } from "./render.tsx";

// Real pierre, not a mock: what regressed is pierre's own reconciliation of a
// controlled CodeView, which a stand-in would only restate (T-787).

/**
 * The text pierre drew, which lives in shadow roots. The plain text a block
 * shows until pierre has drawn sits outside them, so it cannot pass for it.
 */
function drawnText(root: Element | DocumentFragment): string {
  const parts: string[] = [];
  for (const el of root.querySelectorAll("*")) {
    if (el.shadowRoot !== null) {
      parts.push(el.shadowRoot.textContent ?? "", drawnText(el.shadowRoot));
    }
  }
  return parts.join("\n");
}

async function drawn(container: HTMLElement, text: string) {
  await waitFor(() => expect(drawnText(container)).toContain(text));
}

const fence = (lang: string, body: string) =>
  `\`\`\`${lang}\n${body}\n\`\`\`\n`;

describe("a comment's code fence after an edit", () => {
  it("drops a line removed from the fence", async () => {
    const { container, rerender } = renderWithClient(
      <MarkdownView source={null}>{fence("txt", "alpha\nstale")}</MarkdownView>,
    );
    await drawn(container, "stale");
    rerender(
      <MarkdownView source={null}>{fence("txt", "alpha")}</MarkdownView>,
    );
    await waitFor(() => expect(drawnText(container)).not.toContain("stale"));
    expect(drawnText(container)).toContain("alpha");
  });
});

function patchOf(added: string): string {
  return [
    "diff --git a/f.txt b/f.txt",
    "--- a/f.txt",
    "+++ b/f.txt",
    "@@ -1 +1,2 @@",
    " keep",
    `+${added}`,
  ].join("\n");
}

describe("a comment's patch fence after an edit", () => {
  it("draws the edited patch rather than the one first shown", async () => {
    const { container, rerender } = renderWithClient(
      <MarkdownView source={null}>
        {fence("diff", patchOf("first-addition"))}
      </MarkdownView>,
    );
    await drawn(container, "first-addition");
    rerender(
      <MarkdownView source={null}>
        {fence("diff", patchOf("second-addition"))}
      </MarkdownView>,
    );
    await drawn(container, "second-addition");
  });
});

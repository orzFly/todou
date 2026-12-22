import { waitFor } from "@testing-library/react";
import type { SpecCommentItem } from "@todou/shared";
import { describe, expect, it } from "vitest";
import {
  AnnotatedMarkdown,
  type DisplayedAnnotation,
} from "../src/components/spec/annotated-markdown.tsx";
import { partOf } from "./orz-part.ts";
import { renderWithProviders } from "./render.tsx";

const AUTHOR = {
  id: 1,
  login: "alice",
  display_name: "Alice",
  kind: "human" as const,
  avatar_url: null,
  owner: null,
};

const BODY = "Alpha paragraph.\n\nBeta paragraph.\n\nGamma paragraph.\n";

function comment(
  id: number,
  line: number,
  resolved: SpecCommentItem["resolved"],
): DisplayedAnnotation {
  return {
    key: `c${id}`,
    kind: "comment",
    start: line,
    end: line,
    item: {
      comment_id: id,
      author: AUTHOR,
      created_at: "2026-08-12T00:00:00Z",
      body: `note ${id}`,
      anchor: {
        path: "design.md",
        version: 2,
        line_start: line,
        line_end: line,
        col_start: null,
        col_end: null,
        quote: "",
      },
      resolved,
      outdated: false,
      current_line_start: line,
      current_line_end: line,
    },
  };
}

const DRAFT: DisplayedAnnotation = {
  key: "d1",
  kind: "draft",
  start: 1,
  end: 1,
  draft: {
    id: "d1",
    anchor: {
      path: "design.md",
      version: 2,
      line_start: 1,
      line_end: 1,
      col_start: null,
      col_end: null,
    },
    quote: "Alpha paragraph.",
    body: "a draft",
  },
};

const RESOLVED = { by: AUTHOR, at: "2026-08-13T00:00:00Z" };

// A block's comment count is orz's Badge: warning while a comment there still
// wants the reader, quiet once every one is resolved, the accent while the
// reader's own draft sits there (T-910).
describe("the annotation count on a block", () => {
  it("draws each block's count by what it still asks of the reader", async () => {
    const view = renderWithProviders(
      <AnnotatedMarkdown
        source={null}
        slug="demo"
        issueNumber={1}
        body={BODY}
        annotations={[
          DRAFT,
          comment(10, 1, null),
          comment(11, 1, null),
          comment(12, 3, null),
          comment(13, 3, RESOLVED),
          comment(14, 5, RESOLVED),
        ]}
        onStage={() => {}}
        onEditDraft={() => {}}
        onRemoveDraft={() => {}}
        onResolve={() => {}}
      />,
    );
    const chips = await waitFor(() => {
      const found = [
        ...view.container.querySelectorAll<HTMLElement>(
          "[data-annotation-ui][data-slot=badge]",
        ),
      ];
      expect(found).toHaveLength(3);
      return found;
    });
    const look = (name: string) => {
      const chip = chips.find((c) => c.getAttribute("aria-label") === name);
      if (!chip) throw new Error(`no chip named ${name}`);
      const { variant, intent } = partOf(chip, "badge");
      return [variant, intent ?? null];
    };
    // Line 1: the reader's draft beside two open comments. Line 3: one open,
    // one resolved. Line 5: one resolved and nothing else.
    expect(look("3 comment(s) on this block")).toEqual(["marker", null]);
    expect(look("2 comment(s) on this block")).toEqual(["default", "warning"]);
    expect(look("1 comment(s) on this block")).toEqual(["outline", null]);
  });
});

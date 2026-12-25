import { fireEvent, waitFor } from "@testing-library/react";
import type { TimelineComment } from "@todou/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "../src/api/queries.ts";
import {
  CommentItem,
  canEditComment,
} from "../src/components/timeline/comment-item.tsx";
import { cmGetValue, cmSetValue } from "./cm.ts";
import { discardGuardCases } from "./discard-guard-cases.tsx";
import { renderWithProviders } from "./render.tsx";

const author = {
  id: 2,
  login: "alice",
  display_name: "Alice",
  kind: "human" as const,
  avatar_url: null,
  owner: null,
};

const COMMENT: TimelineComment = {
  type: "comment",
  id: 1234,
  author,
  body: "the first draft",
  component: null,
  created_at: "2026-08-11T00:00:00Z",
  edited_at: null,
  resolved_at: null,
  hidden_at: null,
  agent_context: null,
};

afterEach(() => {
  vi.restoreAllMocks();
});

describe("canEditComment", () => {
  it("allows the author", () => {
    expect(canEditComment({ id: 2, role: "reporter" }, 2)).toBe(true);
    expect(canEditComment({ id: 2, role: "guest" }, 2)).toBe(true);
  });

  it("denies an author who has since become a reader, or left (T-1090)", () => {
    expect(canEditComment({ id: 2, role: "reader" }, 2)).toBe(false);
    expect(canEditComment({ id: 2, role: null }, 2)).toBe(false);
  });

  it("allows project admins on any comment", () => {
    expect(canEditComment({ id: 1, role: "admin" }, 2)).toBe(true);
  });

  it("denies other members and anonymous viewers", () => {
    expect(canEditComment({ id: 3, role: "writer" }, 2)).toBe(false);
    expect(canEditComment(null, 2)).toBe(false);
    expect(canEditComment(undefined, 2)).toBe(false);
  });
});

describe("a note on a spec in the timeline", () => {
  const NOTE: TimelineComment = {
    ...COMMENT,
    component: {
      type: "spec_comment",
      anchor: {
        path: "design.md",
        version: 1,
        line_start: null,
        line_end: null,
        col_start: null,
        col_end: null,
        quote: "",
      },
    },
  };

  // Not its author's as such: resolving is a writer's (T-1090).
  it.each([
    ["writer", true],
    ["reporter", false],
    ["reader", false],
  ] as const)(
    "offers a %s Resolve only where the server would take it",
    async (role, offered) => {
      const view = renderWithProviders(
        <CommentItem
          slug="todou"
          issueNumber={7}
          comment={NOTE}
          viewer={{ id: author.id, role }}
        />,
      );
      await view.findByText("the first draft");
      expect(view.queryByRole("button", { name: "Resolve" }) !== null).toBe(
        offered,
      );
    },
  );
});

describe("the comment editor", () => {
  it("trims trailing whitespace without rewriting leading whitespace", async () => {
    const updateComment = vi
      .spyOn(api, "updateComment")
      .mockResolvedValue(COMMENT);
    const view = renderWithProviders(
      <CommentItem
        slug="todou"
        issueNumber={7}
        comment={COMMENT}
        viewer={{ id: author.id, role: "reporter" }}
      />,
    );

    fireEvent.click(await view.findByLabelText("edit comment"));
    await waitFor(() =>
      expect(cmGetValue(view.container)).toBe("the first draft"),
    );
    cmSetValue(view.container, "  the second draft \t\n");
    fireEvent.click(view.getByText("Save"));

    await waitFor(() => expect(updateComment).toHaveBeenCalledOnce());
    const patchedBody = updateComment.mock.calls[0]?.[3];
    expect(patchedBody).toBe("  the second draft");
    expect(patchedBody).not.toMatch(/\s$/);
  });

  it("takes the focus as it opens", async () => {
    const view = await openCommentEditor();
    await waitFor(() =>
      expect(
        document.activeElement?.closest('[data-slot="markdown-editor"]'),
      ).not.toBeNull(),
    );
    expect(view.getByText("Cancel")).toBeTruthy();
  });
});

/** The comment with its editor open, the way the pencil opens it. */
async function openCommentEditor() {
  const view = renderWithProviders(
    <CommentItem
      slug="todou"
      issueNumber={7}
      comment={COMMENT}
      viewer={{ id: author.id, role: "reporter" }}
    />,
  );
  fireEvent.click(await view.findByLabelText("edit comment"));
  await waitFor(() =>
    expect(cmGetValue(view.container)).toBe("the first draft"),
  );
  return view;
}

describe("closing an edited comment (T-805)", () => {
  discardGuardCases({
    open: openCommentEditor,
    pencil: "edit comment",
    original: "the first draft",
  });
});

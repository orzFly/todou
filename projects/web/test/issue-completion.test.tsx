import { closeCompletion, completionStatus } from "@codemirror/autocomplete";
import { QueryClient } from "@tanstack/react-query";
import { act, render, waitFor } from "@testing-library/react";
import type {
  IssueListItem,
  IssueListPage,
  Project,
  ReferenceConfig,
  ReferenceDirectory,
} from "@todou/shared";
import { describe, expect, it } from "vitest";
import { issueCompletionQuery } from "../src/api/issues.ts";
import { projectsQuery } from "../src/api/queries.ts";
import {
  referenceConfigQuery,
  referenceDirectoryQuery,
} from "../src/api/references.ts";
import { issueTitleText } from "../src/components/shared/issue-title.tsx";
import { MarkdownEditor } from "../src/components/shared/markdown-editor.tsx";
import {
  editorCompletion,
  refCompletionSource,
} from "../src/lib/editor/ref-completion.ts";
import { cmType, cmView } from "./cm.ts";

/**
 * A card's row in a real editor's panel (T-747): the parts in the order the
 * reference picker draws them, which `ref-completion.test.ts` cannot see
 * because it calls each part on its own.
 */

const item = (
  number: number,
  title: string,
  bodyPreview: string | null = null,
): IssueListItem => ({
  number,
  id: number,
  title,
  body_preview: bodyPreview,
  status: {
    id: 2,
    name: "In Progress",
    category: "open",
    color: "#3b82f6",
    position: 0,
    is_default: false,
    remind_once: false,
  },
  author: {
    id: 1,
    login: "alice",
    display_name: "Alice",
    kind: "human",
    avatar_url: null,
    owner: null,
  },
  assignees: [],
  labels: [],
  created_at: "2026-01-01T00:00:00.000Z",
  updated_at: "2026-01-01T00:00:00.000Z",
  body_edited_at: null,
  open_questions: 0,
  spec_version: null,
  spec_review_status: null,
  spec_unresolved_comments: 0,
  deleted_at: null,
  deleted_by: null,
  unread: false,
  unread_comments: 0,
  unblocked: false,
  spec_review_reminded: false,
  questions_reminded: false,
  muted: null,
  blocked_by: [],
  blocks: [],
  moves: [],
});

const UNTITLED = item(2, "", "Only a body");

function seededClient(
  items: IssueListItem[] = [item(1, "First"), UNTITLED],
): QueryClient {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const config: ReferenceConfig = {
    format: { prefix: null, history: [] },
    autolinks: [],
  };
  const directory: ReferenceDirectory = { entries: [], contested: [] };
  client.setQueryData(referenceConfigQuery("todou").queryKey, config);
  client.setQueryData(issueCompletionQuery("todou").queryKey, {
    items,
    next_cursor: null,
  } satisfies IssueListPage);
  client.setQueryData(referenceDirectoryQuery.queryKey, directory);
  client.setQueryData(projectsQuery.queryKey, [
    {
      id: 1,
      slug: "todou",
      name: "The todou project",
      description: "",
      created_at: "2026-01-01T00:00:00.000Z",
    },
  ] satisfies Project[]);
  return client;
}

async function openPanel(items?: IssueListItem[]): Promise<HTMLLIElement[]> {
  const client = seededClient(items);
  const view = render(
    <MarkdownEditor
      ariaLabel="Body"
      extensions={editorCompletion(
        [refCompletionSource("todou", client)],
        client,
      )}
    />,
  );
  act(() => cmType(view.container, "see #"));
  await waitFor(() =>
    expect(completionStatus(cmView(view.container).state)).toBe("active"),
  );
  let rows: HTMLLIElement[] = [];
  await waitFor(() => {
    rows = [
      ...view.container.querySelectorAll<HTMLLIElement>(
        ".cm-tooltip-autocomplete li",
      ),
    ];
    expect(rows).toHaveLength(2);
    expect(rows[0]?.querySelector(".cm-completionStatus")?.textContent).toBe(
      "In Progress",
    );
  });
  return rows;
}

describe("a card's row in the editor's panel (T-747)", () => {
  it("draws the icon, the ref, the title and the status, in that order", async () => {
    const [first] = await openPanel();
    expect(first?.className.split(" ")).toContain("cm-completion-issue");
    const parts = [...(first?.children ?? [])]
      .map((child) =>
        [
          "cm-completionIssueIcon",
          "cm-completionLabel",
          "cm-completionDetail",
          "cm-completionStatus",
        ].find((name) => child.classList.contains(name)),
      )
      .filter((name) => name !== undefined);
    expect(parts).toEqual([
      "cm-completionIssueIcon",
      "cm-completionLabel",
      "cm-completionDetail",
      "cm-completionStatus",
    ]);
    expect(first?.querySelector(".cm-completionIssueIcon svg")).not.toBeNull();
    const text = (name: string) =>
      first?.querySelector(`.${name}`)?.textContent;
    expect([
      text("cm-completionLabel"),
      text("cm-completionDetail"),
      text("cm-completionStatus"),
    ]).toEqual(["#1", "First", "In Progress"]);
  });

  it("keeps an untitled card's stand-in apart", async () => {
    const [first, untitled] = await openPanel();
    expect(first?.className.split(" ")).not.toContain("cm-completion-untitled");
    expect(untitled?.className.split(" ")).toContain("cm-completion-untitled");
    expect(untitled?.querySelector(".cm-completionDetail")?.textContent).toBe(
      issueTitleText(UNTITLED),
    );
  });

  it("gives every card's ref the longest one's width while the panel is open (T-879)", async () => {
    const rows = await openPanel([item(12, "Twelve"), item(9, "Nine")]);
    expect(
      rows.map((row) => row.querySelector(".cm-completionLabel")?.textContent),
    ).toEqual(["#12", "#9"]);
    // The rows inherit the column from the editor the panel sits inside.
    const editor = rows[0]?.closest<HTMLElement>(".cm-editor");
    const column = () =>
      editor?.style.getPropertyValue("--completion-ref-column");
    expect(column()).toBe("3ch");
    const view = cmView(document.body);
    act(() => {
      closeCompletion(view);
    });
    expect(completionStatus(view.state)).toBeNull();
    expect(column()).toBe("");
  });
});

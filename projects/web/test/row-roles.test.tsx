import { screen } from "@testing-library/react";
import {
  can,
  type IssueListItem,
  type Label,
  MEMBER_ROLES,
  type Project,
  type Status,
} from "@todou/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  api,
  labelsQuery,
  membersQuery,
  projectQuery,
} from "../src/api/queries.ts";
import { ProjectIssueRows } from "../src/pages/issue-list.tsx";
import { renderWithProviders, testQueryClient } from "./render.tsx";

/**
 * A row of the project list offers what the reader's role may change and
 * nothing the server would refuse (T-1090). The author is no exception:
 * status, labels and assignees are triage on anybody's card.
 */

const STATUS: Status = {
  id: 1,
  name: "Todo",
  category: "open",
  color: "#6b7280",
  position: 1,
  is_default: true,
  remind_once: false,
};
const LABEL: Label = { id: 1, name: "kind:bug", color: "#ef4444" };
const ME = {
  id: 1,
  login: "user",
  display_name: "User",
  kind: "human" as const,
  avatar_url: null,
  owner: null,
};
const ITEM: IssueListItem = {
  id: 10,
  number: 1,
  title: "a card of the reader's own",
  body_preview: null,
  status: STATUS,
  author: ME,
  assignees: [ME],
  labels: [LABEL],
  created_at: "2026-10-22T00:00:00Z",
  updated_at: "2026-10-22T00:00:00Z",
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
};

afterEach(() => vi.restoreAllMocks());

describe("a row of the project list, by what the reader is", () => {
  it.each(MEMBER_ROLES)(
    "gives a %s the controls their role holds",
    async (role) => {
      vi.spyOn(api, "getReferenceConfig").mockResolvedValue({
        format: { prefix: "T", history: [] },
        autolinks: [],
      });
      vi.spyOn(api, "projectWatchers").mockResolvedValue({
        issues: {},
      } as never);
      const client = testQueryClient();
      client.setQueryData(projectQuery("p").queryKey, {
        id: 1,
        slug: "p",
        name: "P",
        description: "",
        created_at: "2026-01-01T00:00:00Z",
        viewer_role: role,
      } satisfies Project);
      client.setQueryData(labelsQuery("p").queryKey, [LABEL]);
      client.setQueryData(membersQuery("p").queryKey, []);
      renderWithProviders(
        <ul>
          <ProjectIssueRows
            slug="p"
            items={[ITEM]}
            statuses={[STATUS]}
            allLabels={[LABEL]}
          />
        </ul>,
        client,
      );
      await screen.findByText(ITEM.title);
      const triage = can(role, "issue.triage");
      for (const name of ["Todo", "Edit labels", "Edit assignees"]) {
        expect(screen.queryByRole("button", { name }) !== null, name).toBe(
          triage,
        );
      }
      // What the row says stays, whoever may change it.
      expect(screen.getByText("Todo")).toBeTruthy();
      expect(screen.getByTitle("kind:bug")).toBeTruthy();
      expect(screen.getByRole("link", { name: /User/ })).toBeTruthy();
    },
  );
});

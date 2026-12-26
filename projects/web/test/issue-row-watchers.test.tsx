import {
  type IssueListItem,
  MePrefs,
  type Status,
  type UserRef,
  type Watcher,
} from "@todou/shared";
import { describe, expect, it } from "vitest";
import { prefsQuery } from "../src/api/prefs.ts";
import { IssueRowAssignees } from "../src/components/issue/issue-row.tsx";
import { BoardCardContent } from "../src/pages/board.tsx";
import { renderWithProviders, testQueryClient } from "./render.tsx";
import { todouLook } from "./todou-look.ts";
import { BOT, CLAUDE, watcher } from "./watcher-fixtures.ts";

const look = await todouLook();

const status: Status = {
  id: 1,
  name: "Todo",
  category: "open",
  color: "#000000",
  position: 1,
  is_default: false,
  remind_once: false,
};

const HUMAN: UserRef = {
  id: 1,
  login: "user",
  display_name: "User",
  kind: "human",
  avatar_url: null,
  owner: null,
};

const issue = (assignees: UserRef[]): IssueListItem => ({
  id: 10,
  number: 4,
  title: "issue 4",
  body_preview: null,
  status,
  author: HUMAN,
  assignees,
  labels: [],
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
});

/**
 * The avatars in order, each with whether it carries the live dot, and the
 * eye where it sits — read off the DOM in document order. The eye is found by
 * lucide's identity class, matched whole.
 */
function arrangement(root: ParentNode): string[] {
  const out: string[] = [];
  for (const node of root.querySelectorAll("a[href^='/users/'], svg")) {
    if (node.tagName.toLowerCase() === "svg") {
      if ([...node.classList].includes("lucide-eye")) out.push("eye");
      continue;
    }
    const login = (node.getAttribute("href") ?? "").replace("/users/", "");
    out.push(node.querySelector("[data-live-dot]") ? `${login}•` : login);
  }
  return out;
}

const renderRow = (assignees: UserRef[], watchers: Watcher[]) =>
  renderWithProviders(
    <div>
      <IssueRowAssignees issue={issue(assignees)} watchers={watchers} />
    </div>,
  );

describe("IssueRowAssignees watchers (T-540)", () => {
  it("puts the live dot on a watching assignee and no eye", async () => {
    const view = renderRow([CLAUDE, HUMAN], [watcher(CLAUDE), watcher(CLAUDE)]);
    await view.findByLabelText("Claude Agent · watching");
    expect(arrangement(view.container)).toEqual(["claude-agent•", "user"]);
  });

  it("puts an unassigned watcher behind the eye", async () => {
    const view = renderRow([CLAUDE, HUMAN], [watcher(CLAUDE), watcher(BOT)]);
    await view.findByLabelText("Bot One · watching");
    expect(arrangement(view.container)).toEqual([
      "claude-agent•",
      "user",
      "eye",
      "bot-one•",
    ]);
  });

  it("leads with the eye when nobody is assigned", async () => {
    const view = renderRow([], [watcher(BOT)]);
    await view.findByLabelText("Bot One · watching");
    expect(arrangement(view.container)).toEqual(["eye", "bot-one•"]);
  });

  it("draws a watching assignee as the watcher list has it (T-571)", async () => {
    const renamed: UserRef = {
      ...CLAUDE,
      display_name: "Renamed Agent",
      avatar_url: "/api/users/2/avatar?v=abcdef12",
    };
    const view = renderRow([CLAUDE, HUMAN], [watcher(renamed)]);
    await view.findByLabelText("Renamed Agent · watching");
    expect(view.queryByLabelText("Claude Agent · watching")).toBeNull();
    expect(arrangement(view.container)).toEqual(["claude-agent•", "user"]);
  });

  it("is unchanged without watchers", async () => {
    const view = renderRow([HUMAN], []);
    await view.findByLabelText("User");
    expect(arrangement(view.container)).toEqual(["user"]);
  });
});

describe("BoardCardContent watchers (T-540)", () => {
  /** Off `after`, whose ref would hold the meta row open by itself. */
  const ownLine = () => {
    const client = testQueryClient();
    client.setQueryData(prefsQuery.queryKey, {
      ...MePrefs.parse({}),
      ref_placement_board: "own_line",
    });
    return client;
  };

  it("puts the watchers at the end of the ref's line where it has one (T-1085)", async () => {
    const view = renderWithProviders(
      <BoardCardContent slug="p" issue={issue([])} watchers={[watcher(BOT)]} />,
      ownLine(),
    );
    await view.findByLabelText("Bot One · watching");
    const head = view.container.querySelector(
      ".todou-board-card-head--opens-with-ref",
    ) as Element;
    expect(arrangement(head)).toEqual(["eye", "bot-one•"]);
    expect(view.container.querySelector("[data-card-meta]")).toBeNull();
  });

  it("keeps a meta row for a card whose only content is a watcher, padded for the dot", async () => {
    const client = ownLine();
    client.setQueryData(prefsQuery.queryKey, {
      ...MePrefs.parse({}),
      ref_placement_board: "before",
    });
    const view = renderWithProviders(
      <BoardCardContent slug="p" issue={issue([])} watchers={[watcher(BOT)]} />,
      client,
    );
    await view.findByLabelText("Bot One · watching");
    const meta = view.container.querySelector("[data-card-meta]") as Element;
    expect(arrangement(meta)).toEqual(["eye", "bot-one•"]);
    // The row clips, and the dot with its ring reaches 4px over the avatar.
    expect(look.on(meta)).toMatchObject(look.words("pt-1"));
  });

  it("drops the meta row again with no watchers", async () => {
    const view = renderWithProviders(
      <BoardCardContent slug="p" issue={issue([])} watchers={[]} />,
      ownLine(),
    );
    await view.findByText("issue 4");
    expect(view.container.querySelector("[data-card-meta]")).toBeNull();
  });
});

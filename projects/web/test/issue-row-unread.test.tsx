import { fireEvent, waitFor, within } from "@testing-library/react";
import type { IssueListItem, MemberRole, Status } from "@todou/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "../src/api/queries.ts";
import { IssueRow } from "../src/components/issue/issue-row.tsx";
import { partOf } from "./orz-part.ts";
import { renderWithProviders, testQueryClient } from "./render.tsx";
import { NO_BORDER, todouLook } from "./todou-look.ts";

const look = await todouLook();

afterEach(() => vi.restoreAllMocks());

const status: Status = {
  id: 1,
  name: "Todo",
  category: "open",
  color: "#000000",
  position: 1,
  is_default: false,
  remind_once: false,
};

const issue = (unread: boolean, unreadComments = 0): IssueListItem => ({
  id: 10,
  number: 1,
  title: "issue 1",
  body_preview: null,
  status,
  author: {
    id: 1,
    login: "user",
    display_name: "User",
    kind: "human",
    avatar_url: null,
    owner: null,
  },
  assignees: [],
  labels: [],
  created_at: "2026-08-12T00:00:00Z",
  updated_at: "2026-08-12T00:00:00Z",
  body_edited_at: null,
  open_questions: 0,
  spec_version: null,
  spec_review_status: null,
  spec_unresolved_comments: 0,
  deleted_at: null,
  deleted_by: null,
  unread,
  unread_comments: unreadComments,
  unblocked: false,
  spec_review_reminded: false,
  questions_reminded: false,
  muted: null,
  blocked_by: [],
  blocks: [],
  moves: [],
});

const renderRow = (unread: boolean, unreadComments = 0) =>
  renderWithProviders(
    <ul>
      <IssueRow slug="p" issue={issue(unread, unreadComments)} />
    </ul>,
  );

/**
 * The cluster at the end of the title's first line (T-935), floated ahead of
 * the title link (T-954).
 */
const clusterOf = (view: ReturnType<typeof renderRow>) =>
  view.getByText("issue 1").closest("a")?.previousElementSibling as HTMLElement;

describe("IssueRow unread marker (T-46, T-77)", () => {
  it("shows the dot in the cluster for event-only activity", async () => {
    const view = renderRow(true);
    await view.findByText("issue 1");
    const dot = view.getByTitle("new activity since you last viewed");
    expect(clusterOf(view).contains(dot)).toBe(true);
    // Filled, in the count's colour: no ring (T-935).
    expect(look.on(dot)).toMatchObject(look.words("bg-primary"));
    expect(look.on(dot)).toMatchObject(NO_BORDER);
  });

  it("puts nothing in the cluster once read", async () => {
    const view = renderRow(false);
    await view.findByText("issue 1");
    expect(view.queryByTitle("new activity since you last viewed")).toBeNull();
    expect(clusterOf(view).childElementCount).toBe(0);
  });

  it("swaps the dot for the Inbox button's badge when comments are waiting", async () => {
    const view = renderRow(true, 12);
    await view.findByText("issue 1");
    const badge = view.getByTitle("12 new comments since you last viewed");
    expect(badge.textContent).toBe("12");
    expect(badge.getAttribute("data-slot")).toBe("badge");
    expect(view.queryByTitle("new activity since you last viewed")).toBeNull();
  });

  it("draws a muted card's count as a secondary badge (T-372, T-935)", async () => {
    const view = renderWithProviders(
      <ul>
        <IssueRow slug="p" issue={{ ...issue(true, 4), muted: "forever" }} />
      </ul>,
    );
    await view.findByText("issue 1");
    const badge = view.getByTitle(
      "4 new comments since you last viewed — this card is muted",
    );
    expect(partOf(badge, "badge").variant).toBe("secondary");
  });

  it("draws the unblocked button from the issue's own flag, without the dot (T-935)", async () => {
    const view = renderWithProviders(
      <ul>
        <IssueRow slug="p" issue={{ ...issue(true), unblocked: true }} />
      </ul>,
    );
    await view.findByText("issue 1");
    expect(
      within(clusterOf(view)).getByRole("button", {
        name: "unblocked — mark as read",
      }),
    ).toBeTruthy();
    expect(view.queryByTitle("new activity since you last viewed")).toBeNull();
  });

  it("caps the badge at 99+ but keeps the exact count in the tooltip", async () => {
    const view = renderRow(true, 127);
    await view.findByText("issue 1");
    const badge = view.getByTitle("127 new comments since you last viewed");
    expect(badge.textContent).toBe("99+");
  });

  it("uses the singular for a single new comment", async () => {
    const view = renderRow(true, 1);
    await view.findByText("issue 1");
    expect(
      view.getByTitle("1 new comment since you last viewed").textContent,
    ).toBe("1");
  });

  it("clears the marker in place from the mark-read button (T-81)", async () => {
    const spy = vi.spyOn(api, "markIssueRead").mockResolvedValue(undefined);
    const view = renderRow(true, 3);
    await view.findByText("issue 1");
    fireEvent.click(view.getByRole("button", { name: /mark as read/i }));
    await waitFor(() =>
      expect(
        view.queryByTitle("3 new comments since you last viewed"),
      ).toBeNull(),
    );
    expect(spy).toHaveBeenCalledWith("p", 1, {});
  });
});

describe("IssueRow in a status that reminds once (T-1001)", () => {
  const backlog: Status = {
    ...status,
    id: 2,
    name: "Backlog",
    position: 0,
    remind_once: true,
  };
  const waiting = (reminded: boolean): IssueListItem => ({
    ...issue(true),
    status: backlog,
    open_questions: 1,
    spec_version: 2,
    spec_review_status: "unreviewed",
    spec_review_reminded: reminded,
    questions_reminded: reminded,
  });
  const badgesOf = async (view: ReturnType<typeof renderRow>) => [
    await view.findByRole("link", { name: "1 unanswered question(s)" }),
    view.getByRole("link", { name: "spec" }),
  ];

  it("draws the question and the spec secondary once they have reminded", async () => {
    const view = renderWithProviders(
      <ul>
        <IssueRow slug="p" issue={waiting(true)} />
      </ul>,
    );
    for (const badge of await badgesOf(view)) {
      expect(partOf(badge, "badge").variant).toBe("secondary");
      expect(partOf(badge, "badge").intent).toBeUndefined();
    }
  });

  it("keeps them warning until they have", async () => {
    const view = renderWithProviders(
      <ul>
        <IssueRow slug="p" issue={waiting(false)} />
      </ul>,
    );
    for (const badge of await badgesOf(view)) {
      expect(partOf(badge, "badge").intent).toBe("warning");
    }
  });

  it("offers the dot with weak unread hidden only while a reminder is due", async () => {
    const client = testQueryClient();
    client.setQueryData(["me-prefs"], { show_weak_unread: false });
    const view = renderWithProviders(
      <ul>
        <IssueRow slug="p" issue={{ ...waiting(false), number: 1 }} />
        <IssueRow
          slug="p"
          issue={{ ...waiting(true), id: 11, number: 2, title: "issue 2" }}
        />
      </ul>,
      client,
    );
    await view.findByText("issue 2");
    const buttons = view.getAllByRole("button", {
      name: "new activity — mark as read",
    });
    expect(buttons).toHaveLength(1);
    expect(clusterOf(view).contains(buttons[0] as HTMLElement)).toBe(true);
  });
});

describe("IssueRow by what the reader may do (T-1094)", () => {
  const item: IssueListItem = {
    ...issue(true),
    status: { ...status, remind_once: true },
    open_questions: 1,
    spec_version: 2,
    spec_review_status: "unreviewed",
  };
  const rowFor = async (viewerRole?: MemberRole) => {
    const client = testQueryClient();
    client.setQueryData(["me-prefs"], { show_weak_unread: false });
    const view = renderWithProviders(
      <ul>
        <IssueRow slug="p" issue={item} viewerRole={viewerRole} />
      </ul>,
      client,
    );
    const question = await view.findByRole("link", {
      name: "1 unanswered question(s)",
    });
    return { view, question, spec: view.getByRole("link", { name: "spec" }) };
  };

  it.each(["guest", "reader", "reporter"] as const)(
    "draws both secondary for a %s, still links, and no reminder",
    async (role) => {
      const { view, question, spec } = await rowFor(role);
      for (const badge of [question, spec]) {
        expect(partOf(badge, "badge").variant).toBe("secondary");
        expect(partOf(badge, "badge").intent).toBeUndefined();
      }
      expect(question.getAttribute("href")).toBe(
        "/projects/p/issues/1#unanswered-questions",
      );
      expect(spec.getAttribute("href")).toBe("/projects/p/issues/1/spec");
      // Weak unread is hidden, and reading the card retires nothing of theirs.
      expect(view.queryByRole("button", { name: /mark as read/ })).toBeNull();
    },
  );

  it.each(["writer", "admin", undefined] as const)(
    "keeps both warning, with the reminder, for %s",
    async (role) => {
      const { view, question, spec } = await rowFor(role);
      for (const badge of [question, spec]) {
        expect(partOf(badge, "badge").intent).toBe("warning");
      }
      expect(
        view.getByRole("button", { name: "new activity — mark as read" }),
      ).toBeTruthy();
    },
  );
});

describe("IssueRow current (T-904)", () => {
  it("marks the title link as the page on screen and the row as the open item", async () => {
    const view = renderWithProviders(
      <ul>
        <IssueRow slug="p" issue={issue(false)} current />
      </ul>,
    );
    const link = await view.findByRole("link", { name: "issue 1" });
    expect(link.getAttribute("aria-current")).toBe("page");
    expect(link.closest("li")?.hasAttribute("data-current")).toBe(true);
  });

  it("marks nothing on a row that is not open", async () => {
    const view = renderRow(false);
    const link = await view.findByRole("link", { name: "issue 1" });
    expect(link.hasAttribute("aria-current")).toBe(false);
    expect(link.closest("li")?.hasAttribute("data-current")).toBe(false);
  });
});

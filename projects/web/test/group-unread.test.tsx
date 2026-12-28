import type { QueryClient } from "@tanstack/react-query";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import {
  type InboxItem,
  type InboxPage,
  type IssueListItem,
  type IssuesUnread,
  MePrefs,
  type Status,
} from "@todou/shared";
import type { ReactNode } from "react";
import type { Action } from "sonner";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { inboxCards, inboxUnread } from "../src/api/inbox.ts";
import { type IssueSearch, useIssueStatusMutation } from "../src/api/issues.ts";
import { api } from "../src/api/queries.ts";
import {
  clearInboxUnread,
  readInboxCards,
  readInboxIssues,
} from "../src/api/reads.ts";
import { sumUnread } from "../src/api/unread-totals.ts";
import {
  entryWantsRefetch,
  type IssueListVerdict,
} from "../src/api/useUserEvents.ts";
import { InboxPanel } from "../src/components/inbox/inbox-panel.tsx";
import { GroupedIssueList } from "../src/pages/issue-list.tsx";
import { renderWithProviders, testQueryClient } from "./render.tsx";
import { todouLook } from "./todou-look.ts";

vi.mock("sonner", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  toast: { success: vi.fn(), error: vi.fn() },
}));
const { toast } = await import("sonner");

const status = (id: number, name: string): Status => ({
  id,
  name,
  category: "open",
  color: "#123456",
  position: id,
  is_default: id === 1,
  remind_once: false,
});
const todo = status(1, "Todo");
const ship = status(2, "Shipped");

const card = (
  number: number,
  of: Status,
  unread_comments: number,
  over: Partial<IssueListItem> = {},
): IssueListItem => ({
  id: number * 10,
  number,
  title: `card ${number}`,
  body_preview: null,
  status: of,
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
  created_at: "2026-08-11T00:00:00Z",
  updated_at: "2026-08-11T00:00:00Z",
  body_edited_at: null,
  open_questions: 0,
  spec_version: null,
  spec_review_status: null,
  spec_unresolved_comments: 0,
  deleted_at: null,
  deleted_by: null,
  unread: unread_comments > 0,
  unread_comments,
  unblocked: false,
  spec_review_reminded: false,
  questions_reminded: false,
  muted: null,
  blocked_by: [],
  blocks: [],
  moves: [],
  ...over,
});
/** Something happened on it, and nobody said anything. */
const activity = (number: number, of: Status) =>
  card(number, of, 0, { unread: true });

const totals = (
  of: Status,
  issues: number,
  comments: number,
): IssuesUnread => ({
  by_status: issues ? { [of.id]: { issues, comments, muted: false } } : {},
});

let prefs: Partial<MePrefs> = {};
beforeEach(() => {
  prefs = {};
  vi.spyOn(api, "getMyPrefs").mockImplementation(async () => ({
    ...MePrefs.parse({}),
    ...prefs,
  }));
  vi.spyOn(api, "listMembers").mockResolvedValue([]);
  vi.spyOn(api, "projectWatchers").mockResolvedValue({
    project: [],
    issues: {},
  });
  vi.spyOn(api, "getReferenceDirectory").mockResolvedValue({
    entries: [],
    contested: [],
  });
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.mocked(toast.success).mockClear();
  vi.mocked(toast.error).mockClear();
});

const head = (name: string) =>
  screen
    .getByRole("heading", { level: 2, name })
    .closest("[data-header-follow]") as HTMLElement;
const badge = (name: string, tab = "") =>
  within(head(name)).queryByRole("button", {
    name: `Mark ${tab === "" ? "" : `${tab} in `}${name} as read`,
  });
const saysOf = (name: string, tab?: string) =>
  badge(name, tab)?.textContent ?? null;

/** The list of these cards, a status with a cursor having more to load. */
function list(
  cards: readonly IssueListItem[],
  {
    search = {},
    typed = "",
    more = [],
    counts = {},
    client,
    beside,
    asOf,
  }: {
    /** When the server says it read a page. */
    asOf?: string;
    search?: IssueSearch;
    typed?: string;
    more?: Status[];
    counts?: Record<string, number>;
    client?: QueryClient;
    beside?: ReactNode;
  } = {},
) {
  const held = new Map(cards.map((each) => [each.number, each]));
  vi.spyOn(api, "listIssues").mockImplementation((async (
    _slug: string,
    query?: { status?: number[] },
  ) => ({
    items: [...held.values()].filter(
      (each) => each.status.id === query?.status?.[0],
    ),
    next_cursor: more.some(({ id }) => id === query?.status?.[0]) ? "c" : null,
    ...(asOf && { as_of: asOf }),
  })) as typeof api.listIssues);
  const view = renderWithProviders(
    <>
      {beside}
      <GroupedIssueList
        slug="p"
        statuses={[todo, ship]}
        counts={{
          open: cards.length,
          closed: 0,
          by_status: { 1: 1, 2: 1, ...counts },
        }}
        allLabels={[]}
        search={search}
        typed={typed}
      />
    </>,
    client,
  );
  return { ...view, held };
}

describe("sumUnread", () => {
  it("adds comments up, and counts a card with activity alone without them", () => {
    expect(
      sumUnread([card(1, todo, 2), activity(2, todo), card(3, todo, 0)]),
    ).toEqual({ issues: 2, comments: 2, muted: false });
    expect(sumUnread([])).toEqual({ issues: 0, comments: 0, muted: false });
  });

  it("is muted only where every unread card is", () => {
    const quiet = card(1, todo, 1, { muted: "forever" });
    expect(sumUnread([quiet, card(2, todo, 0)]).muted).toBe(true);
    expect(sumUnread([quiet, card(2, todo, 1)]).muted).toBe(false);
  });
});

describe("a list group's merged badge (T-1140)", () => {
  it("adds its rows' badges up, without asking the server where every row is here", async () => {
    const ask = vi.spyOn(api, "getIssuesUnread");
    list([card(1, ship, 2), card(2, ship, 1), activity(3, todo)]);
    await screen.findByText("card 1");
    await screen.findByText("card 3");
    expect(saysOf("Shipped")).toBe("3");
    // Only activity: the dot that its row has.
    expect(saysOf("Todo")).toBe("");
    expect(badge("Todo")?.querySelector(".todou-unread-marker")).not.toBeNull();
    expect(ask).not.toHaveBeenCalled();
  });

  it("is not there with nothing unread, nor for activity a reader has hidden", async () => {
    prefs = { show_weak_unread: false };
    list([card(1, ship, 0), activity(2, todo)]);
    await screen.findByText("card 1");
    await screen.findByText("card 2");
    await waitFor(() => expect(badge("Todo")).toBeNull());
    expect(badge("Shipped")).toBeNull();
  });

  it("reads its own cards at once when pressed, by the filters the list is under, and says so with an Undo", async () => {
    let answer: (result: { undo: string }) => void = () => {};
    const sweep = vi.spyOn(api, "markAllRead").mockReturnValue(
      new Promise((resolve) => {
        answer = resolve;
      }),
    );
    const undo = vi.spyOn(api, "undoMarkAllRead").mockResolvedValue();
    const { held } = list(
      [card(1, ship, 2), card(2, ship, 1), card(3, todo, 4)],
      { search: { label: "7,8", assignee: 9, q: "card" }, typed: "card" },
    );
    await screen.findByText("card 1");
    await screen.findByText("card 3");
    const marks = () =>
      screen.queryAllByRole("button", { name: /new comments? — mark as read/ })
        .length;
    expect(marks()).toBe(3);

    fireEvent.click(badge("Shipped") as HTMLElement);
    // Not waiting for the answer.
    await waitFor(() => expect(badge("Shipped")).toBeNull());
    expect(marks()).toBe(1);
    expect(saysOf("Todo")).toBe("4");
    expect(sweep).toHaveBeenCalledWith({
      projects: ["p"],
      matching: { status: [2], label: [7, 8], assignee: 9, q: "card" },
    });

    for (const number of [1, 2]) held.set(number, card(number, ship, 0));
    answer({ undo: "token" });
    await waitFor(() => expect(toast.success).toHaveBeenCalledOnce());
    const [says, options] = vi.mocked(toast.success).mock.calls[0] ?? [];
    expect(says).toBe("Marked Shipped as read");
    const action = options?.action as Action;
    expect(action.label).toBe("Undo");

    held.set(1, card(1, ship, 2));
    action.onClick({} as never);
    expect(undo).toHaveBeenCalledWith({ undo: "token" });
    await waitFor(() => expect(saysOf("Shipped")).toBe("2"));
  });

  it("reads what its number says, by name and up to when the rows were read (T-1158)", async () => {
    const sweep = vi
      .spyOn(api, "markAllRead")
      .mockReturnValue(new Promise(() => {}));
    list([card(1, ship, 2), card(2, ship, 0), activity(3, ship)], {
      asOf: "2026-12-28T00:00:00.123456Z",
    });
    await screen.findByText("card 1");
    fireEvent.click(badge("Shipped") as HTMLElement);
    await waitFor(() =>
      expect(sweep).toHaveBeenCalledWith({
        projects: ["p"],
        up_to: "2026-12-28T00:00:00.123456Z",
        matching: { numbers: [1, 3] },
      }),
    );
  });

  it("reads a group with more to load up to when its count was made", async () => {
    vi.spyOn(api, "getIssuesUnread").mockResolvedValue({
      ...totals(ship, 9, 40),
      as_of: "2026-12-28T00:00:01.5Z",
    });
    const sweep = vi
      .spyOn(api, "markAllRead")
      .mockReturnValue(new Promise(() => {}));
    list([card(1, ship, 2)], {
      more: [ship],
      counts: { 2: 80 },
      asOf: "2026-12-28T00:00:00.123456Z",
    });
    await waitFor(() => expect(saysOf("Shipped")).toBe("40"));
    fireEvent.click(badge("Shipped") as HTMLElement);
    await waitFor(() =>
      expect(sweep).toHaveBeenCalledWith({
        projects: ["p"],
        up_to: "2026-12-28T00:00:01.5Z",
        matching: { status: [2] },
      }),
    );
  });

  it("reads a row's card up to when the rows were read, and marks what is said after (T-1158)", async () => {
    const read = vi.spyOn(api, "markIssueRead").mockResolvedValue(undefined);
    const { held } = list([card(1, ship, 2)], {
      asOf: "2026-12-28T00:00:00.123456Z",
    });
    fireEvent.click(
      await screen.findByRole("button", { name: /^2 new comments/ }),
    );
    held.set(1, card(1, ship, 3));
    await waitFor(() =>
      expect(read).toHaveBeenCalledWith("p", 1, {
        up_to: "2026-12-28T00:00:00.123456Z",
      }),
    );
    expect(
      await screen.findByRole("button", { name: /^3 new comments/ }),
    ).toBeTruthy();
  });

  it("comes back with its rows' when the server refuses", async () => {
    vi.spyOn(api, "markAllRead").mockRejectedValue(new Error("no"));
    list([card(1, ship, 2), card(3, todo, 4)]);
    await screen.findByText("card 1");
    fireEvent.click(badge("Shipped") as HTMLElement);
    await waitFor(() =>
      expect(vi.mocked(toast.error).mock.calls[0]?.[0]).toBe(
        "Couldn't mark Shipped as read",
      ),
    );
    expect(saysOf("Shipped")).toBe("2");
    expect(toast.success).not.toHaveBeenCalled();
  });

  it("has the server's count for a group with more to load, and keeps it in step with what is read", async () => {
    const ask = vi
      .spyOn(api, "getIssuesUnread")
      .mockResolvedValue(totals(ship, 9, 40));
    vi.spyOn(api, "markIssueRead").mockReturnValue(new Promise(() => {}));
    vi.spyOn(api, "markAllRead").mockReturnValue(new Promise(() => {}));
    list([card(1, ship, 2), card(2, ship, 1), card(3, todo, 4)], {
      more: [ship],
      counts: { 2: 80 },
      search: { q: "card" },
      typed: "card",
    });
    await waitFor(() => expect(saysOf("Shipped")).toBe("40"));
    expect(ask.mock.calls).toEqual([
      ["p", { status: [2], label: undefined, assignee: undefined, q: "card" }],
    ]);
    const [first] = screen.getAllByRole("button", {
      name: "2 new comments — mark as read",
    });
    fireEvent.click(first as HTMLElement);
    await waitFor(() => expect(saysOf("Shipped")).toBe("38"));

    fireEvent.click(badge("Shipped") as HTMLElement);
    await waitFor(() => expect(badge("Shipped")).toBeNull());
    expect(saysOf("Todo")).toBe("4");
  });

  it("is not there while the rows are only narrowed by the word being typed", async () => {
    list([card(1, ship, 2)], { typed: "card" });
    await screen.findByText("card 1");
    expect(badge("Shipped")).toBeNull();
  });

  it("goes with a card moved from one long group to another", async () => {
    vi.spyOn(api, "getIssuesUnread").mockImplementation((async (
      _slug: string,
      query?: { status?: number[] },
    ) =>
      query?.status?.[0] === ship.id
        ? totals(ship, 9, 40)
        : totals(todo, 3, 7)) as typeof api.getIssuesUnread);
    vi.spyOn(api, "updateIssue").mockReturnValue(new Promise(() => {}));
    const client = testQueryClient();
    function Move() {
      const { mutate } = useIssueStatusMutation();
      return (
        <button
          type="button"
          onClick={() => mutate({ slug: "p", issueNumber: 1, status: todo })}
        >
          move it
        </button>
      );
    }
    list([card(1, ship, 2), card(2, ship, 1), card(3, todo, 4)], {
      more: [ship, todo],
      counts: { 1: 90, 2: 80 },
      client,
      beside: <Move />,
    });
    await waitFor(() => expect(saysOf("Shipped")).toBe("40"));
    await waitFor(() => expect(saysOf("Todo")).toBe("7"));
    fireEvent.click(screen.getByRole("button", { name: "move it" }));
    await waitFor(() => expect(saysOf("Shipped")).toBe("38"));
    expect(saysOf("Todo")).toBe("9");
  });

  it("is a finger wide where a finger points", async () => {
    const look = await todouLook();
    list([card(1, ship, 2)]);
    await screen.findByText("card 1");
    const reach = look.on(
      badge("Shipped") as HTMLElement,
      { touch: true },
      "::after",
    );
    expect(reach).toMatchObject({ position: "absolute", top: "-0.375rem" });
  });

  it("stands back behind its rows' badges, and has their grey where every card is muted", async () => {
    const look = await todouLook({ orz: ["badge"] });
    const quiet = { muted: "forever" as const };
    list([card(1, ship, 2), card(3, todo, 4, quiet)]);
    await screen.findByText("card 1");
    await screen.findByText("card 3");
    const pill = (name: string) =>
      badge(name)?.querySelector(".todou-unread-badge") as Element;
    expect(look.on(pill("Shipped"))).toMatchObject(
      look.words("bg-tone-3/85 text-foreground"),
    );
    expect(look.on(pill("Todo"))["background-color"]).toBe(
      "var(--orz-badge-fill)",
    );
  });
});

describe("the server's count of a long group", () => {
  it("is asked for again after any news of a card in its status, and no other", () => {
    const held = [card(1, ship, 1), card(2, todo, 1)];
    const wants = (verdict: IssueListVerdict, filter = {}) =>
      entryWantsRefetch(
        verdict,
        { kind: "unread", filter: { status: [ship.id], ...filter } },
        totals(ship, 9, 40),
        {
          cached: (number) => held.find((each) => each.number === number),
          categoryOf: () => "open",
        },
      );
    for (const verdict of ["contains", "read", "activity"] as const) {
      expect(wants({ verdict, number: 1 })).toBe(true);
      expect(wants({ verdict, number: 2 })).toBe(false);
      // Past what is loaded: it may be in here.
      expect(wants({ verdict, number: 3 })).toBe(true);
      // A word is looked for in the card's text, which a row has not.
      expect(wants({ verdict, number: 2 }, { q: "card" })).toBe(true);
    }
    // The cached row may already be where the card went.
    expect(wants({ verdict: "gone", number: 2 })).toBe(true);
    expect(
      wants({
        verdict: "fields",
        number: 2,
        row: { kind: "fields", status_id: todo.id },
      }),
    ).toBe(true);
  });
});

const inboxCard = (
  slug: string,
  number: number,
  unread_comments: number,
  over: Partial<InboxItem> = {},
): InboxItem => ({
  ...card(number, todo, unread_comments),
  id: number * 100 + slug.length,
  project: {
    id: slug.length,
    slug,
    name: `Project ${slug}`,
    viewer_role: "admin",
  },
  last_activity_at: "2026-09-01T00:00:00Z",
  pending_spec_review: false,
  mentions_you: false,
  unblocked: false,
  ...over,
});
const inbox = (
  items: InboxItem[],
  counts: Record<string, number>,
  comments?: Record<string, number>,
): InboxPage => ({
  items,
  truncated: false,
  unread_counts: counts,
  ...(comments && { unread_comment_counts: comments }),
});

describe("an inbox project's merged badge (T-1140)", () => {
  const rows = [
    inboxCard("alpha", 1, 2),
    inboxCard("alpha", 2, 1, { open_questions: 1 }),
    inboxCard("be", 3, 0, { open_questions: 1 }),
    inboxCard("be", 4, 4, { open_questions: 2 }),
  ];
  /** Two projects, each read by a clock of its own. */
  const page: InboxPage = {
    ...inbox(rows, { alpha: 2, be: 2 }),
    unread_comments_by_reason: {},
    as_of: {
      alpha: "2026-12-28T00:00:00.000001Z",
      be: "2026-12-28T00:00:00.000002Z",
    },
  };
  const drawn = async (from: InboxPage, tab: "mentions" | "questions") => {
    vi.spyOn(api, "getInbox").mockResolvedValue(from);
    renderWithProviders(<InboxPanel tab={tab} />);
    if (tab === "questions") await screen.findByText("card 2");
    else await screen.findByText("No mentions");
  };
  const undos = () =>
    vi.spyOn(api, "undoMarkAllRead").mockResolvedValue(undefined);

  it("adds up the cards of the tab on screen, and reads those (T-1177)", async () => {
    const sweep = vi
      .spyOn(api, "markAllRead")
      .mockReturnValue(new Promise(() => {}));
    await drawn(page, "questions");
    expect(screen.queryByText("card 1")).toBeNull();
    expect(saysOf("Project alpha", "Questions")).toBe("1");
    expect(saysOf("Project be", "Questions")).toBe("4");

    fireEvent.click(badge("Project alpha", "Questions") as HTMLElement);
    await waitFor(() => expect(badge("Project alpha", "Questions")).toBeNull());
    // The question still waits there, and the other project's is as it was.
    expect(screen.getByText("card 2")).toBeTruthy();
    expect(saysOf("Project be", "Questions")).toBe("4");
    expect(sweep.mock.calls).toEqual([
      [
        {
          projects: ["alpha"],
          up_to: page.as_of?.alpha,
          matching: { numbers: [2] },
        },
      ],
    ]);
  });

  it("reads the tab in every project from the bar, and one Undo puts all of it back", async () => {
    const sweep = vi
      .spyOn(api, "markAllRead")
      .mockImplementation(async (input) => ({ undo: `of ${input?.projects}` }));
    const undo = undos();
    const said = vi.spyOn(toast, "success");
    await drawn(page, "questions");
    fireEvent.click(
      screen.getByRole("button", { name: "Mark all read in Questions" }),
    );
    await waitFor(() => expect(said).toHaveBeenCalledOnce());
    expect(sweep.mock.calls.map(([input]) => input)).toEqual([
      {
        projects: ["alpha"],
        up_to: page.as_of?.alpha,
        matching: { numbers: [2] },
      },
      {
        projects: ["be"],
        up_to: page.as_of?.be,
        // Not the card that waits with nothing unread on it.
        matching: { numbers: [4] },
      },
    ]);
    expect(said).toHaveBeenCalledWith(
      "Marked Questions as read",
      expect.anything(),
    );
    (said.mock.calls[0]?.[1]?.action as Action | undefined)?.onClick(
      {} as never,
    );
    await waitFor(() =>
      expect(undo.mock.calls).toEqual([
        [{ undo: "of alpha" }],
        [{ undo: "of be" }],
      ]),
    );
  });

  it("reads nothing at all from an empty tab, and offers nothing to undo", async () => {
    const sweep = vi.spyOn(api, "markAllRead");
    const said = vi.spyOn(toast, "success");
    await drawn(page, "mentions");
    fireEvent.click(
      screen.getByRole("button", { name: "Mark all read in Mentions" }),
    );
    await waitFor(() =>
      expect(said).toHaveBeenCalledWith("Marked Mentions as read", undefined),
    );
    expect(sweep).not.toHaveBeenCalled();
  });

  it("reads all of the projects or none, where one of them refuses", async () => {
    vi.spyOn(api, "markAllRead").mockImplementation(async (input) => {
      if (input?.projects?.[0] === "be") throw new Error("away");
      return { undo: "of alpha" };
    });
    const undo = undos();
    const failed = vi.spyOn(toast, "error");
    await drawn(page, "questions");
    fireEvent.click(
      screen.getByRole("button", { name: "Mark all read in Questions" }),
    );
    await waitFor(() => expect(failed).toHaveBeenCalledOnce());
    expect(failed.mock.calls[0]?.[0]).toBe("Couldn't mark Questions as read");
    expect(undo.mock.calls).toEqual([[{ undo: "of alpha" }]]);
    await waitFor(() => expect(saysOf("Project alpha", "Questions")).toBe("1"));
    expect(saysOf("Project be", "Questions")).toBe("4");
  });

  it("leaves it to the server which cards, where it left some out", () => {
    const cut: InboxPage = {
      ...page,
      truncated: true,
      unread_counts: { alpha: 70, be: 2 },
      unread_comments_by_reason: {
        alpha: { mentions: 0, comments: 200, specs: 0, questions: 90 },
      },
    };
    // All of the project in All, whatever its cards are there for.
    expect(inboxUnread(page).get("alpha")?.comments).toBe(3);
    expect(inboxUnread(cut, "questions").get("alpha")?.comments).toBe(90);
    expect(inboxUnread(cut, "questions").get("be")?.comments).toBe(4);
    expect(inboxCards(cut, "questions").get("alpha")).toEqual({
      slug: "alpha",
      upTo: page.as_of?.alpha,
      picked: { inbox: "questions" },
      numbers: [2],
    });
    // Nothing of it on the page is a mention; past the page there may be.
    expect([...inboxCards(cut, "mentions").keys()]).toEqual(["alpha"]);
    const read = readInboxCards(cut, [{ slug: "alpha", numbers: [2] }]);
    expect(read.unread_comments_by_reason).toEqual({
      alpha: { mentions: 0, comments: 199, specs: 0, questions: 89 },
    });
    expect(clearInboxUnread(cut, "alpha").unread_comments_by_reason).toEqual(
      {},
    );

    // An older server neither counts by reason nor reads by it: by name, then,
    // what is here.
    const { unread_comments_by_reason: _, ...older } = cut;
    expect(inboxUnread(older, "questions").get("alpha")?.comments).toBe(1);
    expect(inboxCards(older, "questions").get("alpha")?.picked).toEqual({
      numbers: [2],
    });
  });

  it("has the server's count for a project with more rows than it sent", () => {
    const rows = [inboxCard("alpha", 1, 2), inboxCard("alpha", 2, 1)];
    const says = (page: InboxPage) => inboxUnread(page).get("alpha")?.comments;
    expect(says(inbox(rows, { alpha: 2 }, { alpha: 3 }))).toBe(3);
    const cut = inbox(rows, { alpha: 70 }, { alpha: 200, be: 5 });
    expect(says(cut)).toBe(200);
    expect(says(readInboxIssues(cut, "alpha", [1]))).toBe(198);
    // An older server says nothing: what is here, then.
    expect(says(inbox(rows, { alpha: 70 }))).toBe(3);
    expect(clearInboxUnread(cut, "alpha").unread_comment_counts).toEqual({
      be: 5,
    });
    expect(clearInboxUnread(cut).unread_comment_counts).toEqual({});
  });
});

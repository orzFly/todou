import { formatTimestamp } from "@orz/ui/components/timestamp";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type {
  InboxItem,
  InboxPage as InboxPageData,
  Label,
  Member,
  Status,
  Watcher,
} from "@todou/shared";
import { toast } from "sonner";
import { afterEach, describe, expect, it, vi } from "vitest";
import { inboxQuery } from "../src/api/inbox.ts";
import { api } from "../src/api/queries.ts";
import { InboxPanel as InboxPage } from "../src/components/inbox/inbox-panel.tsx";
import { partOf } from "./orz-part.ts";
import { render, renderWithProviders, testQueryClient } from "./render.tsx";
import { todouLook } from "./todou-look.ts";
import { BOT, CLAUDE, watcher } from "./watcher-fixtures.ts";

const look = await todouLook();

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function makeItem(
  slug: string,
  number: number,
  overrides: Partial<InboxItem> = {},
): InboxItem {
  return {
    id: number,
    number,
    title: `issue ${number}`,
    body_preview: null,
    status: {
      id: 1,
      name: "Todo",
      category: "open",
      color: "#000000",
      position: 1,
      is_default: false,
      remind_once: false,
    },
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
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
    body_edited_at: null,
    open_questions: 0,
    spec_version: null,
    spec_review_status: null,
    spec_unresolved_comments: 0,
    deleted_at: null,
    deleted_by: null,
    unread: true,
    unread_comments: 1,
    muted: null,
    blocked_by: [],
    blocks: [],
    moves: [],
    project: { id: slug.length, slug, name: `Project ${slug}` },
    last_activity_at: "2026-01-02T00:00:00Z",
    pending_spec_review: false,
    mentions_you: false,
    unblocked: false,
    spec_review_reminded: false,
    questions_reminded: false,
    ...overrides,
  };
}

type InboxFixture = Omit<InboxPageData, "unread_counts"> &
  Partial<Pick<InboxPageData, "unread_counts">>;

function inboxFixture(fixture: InboxFixture): InboxPageData {
  return { ...fixture, unread_counts: fixture.unread_counts ?? {} };
}

function mockInbox(fixture: InboxFixture): InboxPageData {
  const page = inboxFixture(fixture);
  vi.spyOn(api, "getMutes").mockResolvedValue({ issues: [], projects: [] });
  vi.spyOn(api, "getInbox").mockResolvedValue(page);
  vi.spyOn(api, "getReferenceDirectory").mockResolvedValue({
    entries: [
      {
        prefix: "GH",
        slug: "greenhouse",
        from: "2020-01-01T00:00:00.000Z",
        to: null,
      },
    ],
    contested: [],
  });
  vi.spyOn(api, "getMyPrefs").mockResolvedValue({
    show_weak_unread: true,
    ref_placement_list: "after",
    ref_placement_board: "own_line",
    ref_placement_detail: "before",
    ref_placement_reference: "before",
    boxed_ref_links: true,
    truncate_ref_title: true,
    show_repeated_ref_title: false,
    open_external_links_in_new_tab: false,
    project_icon_fallback: "colorful_text",
    user_avatar_fallback: "monochrome_text",
    load_external_images: false,
    html_network_access: false,
  });
  return page;
}

// Home, where the inbox is the page on a narrow window (T-904).
function renderInbox(initialEntry = "/") {
  const client = testQueryClient();
  const rootRoute = createRootRoute();
  const routes = ["/"].map((path) =>
    createRoute({
      getParentRoute: () => rootRoute,
      path,
      component: InboxPage,
    }),
  );
  const router = createRouter({
    routeTree: rootRoute.addChildren(routes),
    history: createMemoryHistory({ initialEntries: [initialEntry] }),
  });
  return {
    ...render(
      <QueryClientProvider client={client}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    ),
    router,
    client,
  };
}

function reasonItems(): InboxItem[] {
  const only = { unread: false, unread_comments: 0 };
  return [
    makeItem("b", 9, { ...only, mentions_you: true }),
    makeItem("a", 8, { unread_comments: 2 }),
    makeItem("b", 7, { ...only, pending_spec_review: true }),
    makeItem("a", 6, { ...only, open_questions: 1 }),
    makeItem("b", 5, { unread_comments: 3 }),
    makeItem("a", 4, { ...only, pending_spec_review: true }),
    makeItem("b", 3, { ...only, open_questions: 2 }),
    makeItem("a", 2, { ...only, mentions_you: true }),
    makeItem("b", 1, { ...only, mentions_you: true }),
  ];
}

/** A project's rows in a groove, the project cut into its top (T-1085). */
function visibleGroups(container: HTMLElement) {
  return [...container.querySelectorAll<HTMLElement>("[data-slot=list]")].map(
    (section) => [
      within(section)
        .getByRole("link", { name: /Project / })
        .getAttribute("href"),
      within(section)
        .getAllByText(/^issue \d+$/)
        .map((row) => row.textContent),
    ],
  );
}

describe("InboxPage", () => {
  it("shows the potato empty state", async () => {
    mockInbox({ items: [], truncated: false });
    const view = renderWithProviders(<InboxPage />);
    expect(await view.findByText("Inbox all dug out 🥔")).toBeTruthy();
    expect(view.queryByText(/clean dirt/)).toBeNull();
    // orz's empty state, not a dashed box (T-797).
    expect(document.querySelector(".border-dashed")).toBeNull();
  });

  it("renders groups with reason badges and row details", async () => {
    mockInbox({
      items: [
        makeItem("greenhouse", 42, {
          open_questions: 1,
          unread_comments: 3,
          muted: null,
          blocked_by: [],
          blocks: [],
        }),
        makeItem("potato-field", 18, {
          unread: false,
          unread_comments: 0,
          muted: null,
          blocked_by: [],
          blocks: [],
          pending_spec_review: true,
          spec_version: 2,
          spec_review_status: "unreviewed",
        }),
      ],
      truncated: false,
    });
    const view = renderWithProviders(<InboxPage />);

    expect(await view.findByText("Project greenhouse")).toBeTruthy();
    expect(await view.findByText("Project potato-field")).toBeTruthy();
    expect(await view.findByText("issue 42")).toBeTruthy();
    // Written as the timeline writes a time, to the minute, rather than with
    // `toLocaleString()` seconds (T-756).
    expect(
      Array.from(view.container.querySelectorAll("time"), (t) => t.textContent),
    ).toEqual(Array(2).fill(formatTimestamp("2026-01-02T00:00:00Z")));
    // The same badges the issue row and the board card wear, addressed the
    // same way board-card.test does — not an inbox-only vocabulary (T-116).
    expect(await view.findByTitle("1 unanswered question(s)")).toBeTruthy();
    expect(await view.findByTitle("spec v2 is awaiting review")).toBeTruthy();
    // The strong-unread row carries the T-81 button with its count.
    expect(
      await view.findByRole("button", {
        name: "3 new comments — mark as read",
      }),
    ).toBeTruthy();
  });

  it("names what waits on somebody else, quietly, to a reader who cannot act (T-1094)", async () => {
    const reader = (number: number, over: Partial<InboxItem> = {}) => {
      const base = makeItem("greenhouse", number, {
        open_questions: 1,
        spec_version: 2,
        spec_review_status: "unreviewed",
        // What the server says of a spec this reader cannot review.
        pending_spec_review: false,
        ...over,
      });
      return { ...base, project: { ...base.project, viewer_role: "reader" } };
    };
    const open = reader(1);
    const closed = reader(2, {
      open_questions: 0,
      status: { ...open.status, id: 9, name: "Done", category: "closed" },
    });
    mockInbox({ items: [open, closed] as InboxItem[], truncated: false });
    const view = renderWithProviders(<InboxPage />);

    const row = (await view.findByText("issue 1")).closest("li") as HTMLElement;
    for (const title of [
      "1 unanswered question(s)",
      "spec v2 is awaiting review",
    ]) {
      const badge = partOf(within(row).getByTitle(title), "badge");
      expect(badge.variant).toBe("secondary");
      expect(badge.intent).toBeUndefined();
    }
    // A closed card waits for nobody.
    const done = view.getByText("issue 2").closest("li") as HTMLElement;
    expect(within(done).queryByTitle(/awaiting review/)).toBeNull();
  });

  it("C4 links question badges per project and row without fetching questions (T-436)", async () => {
    const questions = vi
      .spyOn(api, "getIssueQuestions")
      .mockResolvedValue({ items: [], open: 0 });
    mockInbox({
      items: [
        makeItem("greenhouse", 42, { open_questions: 2 }),
        makeItem("potato-field", 18, { open_questions: 3 }),
        makeItem("greenhouse", 7),
      ],
      truncated: false,
    });
    const view = renderWithProviders(<InboxPage />);

    for (const [slug, number, count] of [
      ["greenhouse", 42, 2],
      ["potato-field", 18, 3],
      ["greenhouse", 7, 0],
    ] as const) {
      const title = await view.findByRole("link", { name: `issue ${number}` });
      const row = title.closest("li") as HTMLElement;
      // The title goes where the badge does (T-1177).
      expect(title.getAttribute("href")).toBe(
        `/projects/${slug}/issues/${number}${count === 0 ? "" : "#unanswered-questions"}`,
      );
      if (count === 0) {
        expect(
          within(row).queryByRole("link", { name: /unanswered question/ }),
        ).toBeNull();
        expect(within(row).queryByTitle(/unanswered question/)).toBeNull();
        continue;
      }
      const badge = within(row).getByRole("link", {
        name: `${count} unanswered question(s)`,
      });
      expect(badge.getAttribute("href")).toBe(
        `/projects/${slug}/issues/${number}#unanswered-questions`,
      );
      expect(badge.textContent).toBe(String(count));
      expect(badge.closest('[aria-hidden="true"]')).toBeNull();
      expect(badge.parentElement?.closest("a")).toBeNull();
      expect(title.contains(badge)).toBe(false);
      await act(async () => {
        fireEvent.mouseEnter(badge);
        fireEvent.focusIn(badge);
      });
    }
    expect(
      view.getAllByRole("link", { name: /unanswered question/ }),
    ).toHaveLength(2);
    expect(view.container.querySelectorAll("a a")).toHaveLength(0);
    expect(questions).not.toHaveBeenCalled();
  });

  it("draws the project's uploaded icon in the group header", async () => {
    class LoadedImage extends EventTarget {
      complete = true;
      naturalWidth = 20;
      crossOrigin: string | null = null;
      referrerPolicy = "";
      src = "";
    }
    vi.stubGlobal("Image", LoadedImage);
    const iconUrl = "/api/projects/1/icon?v=inbox";
    mockInbox({
      items: [
        makeItem("greenhouse", 42, {
          project: {
            id: 1,
            slug: "greenhouse",
            name: "Project greenhouse",
            icon_url: iconUrl,
          },
        }),
      ],
      truncated: false,
    });
    const view = renderWithProviders(<InboxPage />);

    const name = await view.findByText("Project greenhouse");
    expect(name.closest("a")?.querySelector("img")?.getAttribute("src")).toBe(
      iconUrl,
    );
  });

  it("falls back to the project's REF prefix in the group header", async () => {
    mockInbox({
      items: [makeItem("greenhouse", 42)],
      truncated: false,
    });
    const view = renderWithProviders(<InboxPage />);

    const name = await view.findByText("Project greenhouse");
    expect(name.closest("a")?.textContent).toContain("GH");
  });

  it("heads each project with the list's group head and count (T-755)", async () => {
    mockInbox({
      items: [makeItem("greenhouse", 42), makeItem("greenhouse", 43)],
      truncated: false,
    });
    const view = renderWithProviders(<InboxPage />);

    const name = await view.findByText("Project greenhouse");
    const head = name.closest("[data-slot=group-header]");
    expect(head).not.toBeNull();
    expect(head?.querySelector(".todou-group-count")?.textContent).toBe("2");
  });

  it("keeps the reason badges out of the desktop-only meta group", async () => {
    mockInbox({
      items: [
        makeItem("a", 7, {
          open_questions: 2,
          pending_spec_review: true,
          spec_version: 4,
          spec_review_status: "unreviewed",
        }),
      ],
      truncated: false,
    });
    const view = renderWithProviders(<InboxPage />);

    // The status/time group is hidden below sm; a reason badge parked inside
    // it would vanish on the phone, where this page is mostly read (T-116).
    for (const title of [
      "2 unanswered question(s)",
      "spec v4 is awaiting review",
    ]) {
      const badge = await view.findByTitle(title);
      expect(badge.closest(".max-sm\\:hidden")).toBeNull();
    }
    expect(view.getByText("issue 7")).toBeTruthy();
  });

  it("filters by tab", async () => {
    mockInbox({
      items: [
        makeItem("a", 1, { unread_comments: 2 }),
        makeItem("a", 2, {
          unread: false,
          unread_comments: 0,
          pending_spec_review: true,
          spec_version: 1,
          spec_review_status: "unreviewed",
        }),
      ],
      truncated: false,
    });
    const view = renderInbox();
    expect(await view.findByText("issue 1")).toBeTruthy();
    expect(view.queryByText("issue 2")).toBeTruthy();

    fireEvent.click(view.getByRole("button", { name: "Specs" }));
    await waitFor(() => expect(view.queryByText("issue 1")).toBeNull());
    expect(view.queryByText("issue 2")).toBeTruthy();

    fireEvent.click(view.getByRole("button", { name: "Comments" }));
    await waitFor(() => expect(view.queryByText("issue 2")).toBeNull());
    expect(view.queryByText("issue 1")).toBeTruthy();
  });

  it.each(["/?tab=mentions"])(
    "selects Mentions from %s, the tabs one segmented control (T-754)",
    async (initialEntry) => {
      mockInbox({ items: reasonItems(), truncated: false });
      const view = renderInbox(initialEntry);
      await view.findByText("issue 9");
      expect(visibleGroups(view.container)).toEqual([
        ["/projects/b", ["issue 9", "issue 1"]],
        ["/projects/a", ["issue 2"]],
      ]);
      // A filter of this page's own list, written into its own URL: buttons
      // that say which is pressed, not links (T-797).
      const tabs = within(
        view.getByRole("group", { name: "Show" }),
      ).getAllByRole("button");
      expect(
        tabs.map((tab) => [
          tab.textContent,
          tab.tagName,
          tab.getAttribute("aria-pressed"),
        ]),
      ).toEqual([
        ["All", "BUTTON", "false"],
        ["Mentions", "BUTTON", "true"],
        ["Comments", "BUTTON", "false"],
        ["Specs", "BUTTON", "false"],
        ["Questions", "BUTTON", "false"],
      ]);
      expect(view.router.state.location.href).toBe(initialEntry);
    },
  );

  it("navigates every reason tab, preserving grouping, row order and the inbox cache", async () => {
    const page = mockInbox({
      items: reasonItems(),
      truncated: true,
      unread_counts: { a: 73, b: 105 },
    });
    const original = structuredClone(page);
    const view = renderInbox();
    await view.findByText("issue 9");
    for (const [name, href, groups] of [
      [
        "Mentions",
        "/?tab=mentions",
        [
          ["/projects/b", ["issue 9", "issue 1"]],
          ["/projects/a", ["issue 2"]],
        ],
      ],
      [
        "Comments",
        "/?tab=comments",
        [
          ["/projects/a", ["issue 8"]],
          ["/projects/b", ["issue 5"]],
        ],
      ],
      [
        "Specs",
        "/?tab=specs",
        [
          ["/projects/b", ["issue 7"]],
          ["/projects/a", ["issue 4"]],
        ],
      ],
      [
        "Questions",
        "/?tab=questions",
        [
          ["/projects/a", ["issue 6"]],
          ["/projects/b", ["issue 3"]],
        ],
      ],
      [
        "All",
        "/",
        [
          [
            "/projects/b",
            ["issue 9", "issue 7", "issue 5", "issue 3", "issue 1"],
          ],
          ["/projects/a", ["issue 8", "issue 6", "issue 4", "issue 2"]],
        ],
      ],
    ] as const) {
      fireEvent.click(view.getByRole("button", { name }));
      await waitFor(() => {
        expect(view.router.state.location.href).toBe(href);
        expect(
          view.getByRole("button", { name }).getAttribute("aria-pressed"),
        ).toBe("true");
        expect(visibleGroups(view.container)).toEqual(groups);
      });
      expect(api.getInbox).toHaveBeenCalledTimes(1);
      expect(view.client.getQueryData(inboxQuery.queryKey)).toEqual(original);
      expect(page).toEqual(original);
    }
    expect(view.router.state.location.search).not.toHaveProperty("tab");
  });

  it.each(["/?tab=bogus", "/?tab=all"])(
    "shows every row for %s without rewriting the original URL",
    async (initialEntry) => {
      mockInbox({ items: reasonItems(), truncated: false });
      const view = renderInbox(initialEntry);
      await view.findByText("issue 9");
      expect(visibleGroups(view.container)).toEqual([
        [
          "/projects/b",
          ["issue 9", "issue 7", "issue 5", "issue 3", "issue 1"],
        ],
        ["/projects/a", ["issue 8", "issue 6", "issue 4", "issue 2"]],
      ]);
      expect(
        view.getByRole("button", { name: "All" }).getAttribute("aria-pressed"),
      ).toBe("true");
      expect(view.router.state.location.href).toBe(initialEntry);
    },
  );

  it("keeps truncation and original counts when Mentions filters a nonempty inbox to nothing", async () => {
    const page = mockInbox({
      items: [makeItem("a", 1)],
      truncated: true,
      unread_counts: { a: 101 },
    });
    const original = structuredClone(page);
    const view = renderInbox();
    await view.findByText("issue 1");
    fireEvent.click(view.getByRole("button", { name: "Mentions" }));
    await view.findByText("No mentions");
    expect(view.queryByText("Inbox all dug out 🥔")).toBeNull();
    expect(view.queryByText("issue 1")).toBeNull();
    expect(view.getByText(/more unread than shown/)).toBeTruthy();
    expect(view.router.state.location.href).toBe("/?tab=mentions");
    expect(api.getInbox).toHaveBeenCalledTimes(1);
    expect(view.client.getQueryData(inboxQuery.queryKey)).toEqual(original);
    expect(page).toEqual(original);
  });

  it("does not infer truncation from rows hidden by the selected tab", async () => {
    mockInbox({
      items: [
        makeItem("a", 1, { mentions_you: true, unread_comments: 0 }),
        makeItem("a", 2),
      ],
      unread_counts: { a: 2 },
      truncated: false,
    });
    const view = renderInbox("/?tab=mentions");
    await view.findByText("issue 1");
    expect(view.queryByText("issue 2")).toBeNull();
    expect(view.queryByText(/more unread than shown/)).toBeNull();
  });

  it("opens a card on its question only where that waits for the reader (T-1177)", async () => {
    const asked = { open_questions: 1 };
    const project = makeItem("a", 1).project;
    mockInbox({
      items: [
        makeItem("a", 1, asked),
        makeItem("a", 2, { ...asked, questions_reminded: true }),
        makeItem("a", 3, {
          ...asked,
          project: { ...project, viewer_role: "reporter" },
        }),
        makeItem("a", 4, {
          ...asked,
          status: { ...makeItem("a", 4).status, category: "closed" },
        }),
      ],
      truncated: false,
    });
    const view = renderInbox();
    await view.findByText("issue 1");
    const opens = (number: number) =>
      view
        .getByRole("link", { name: `issue ${number}` })
        .getAttribute("href")
        ?.split("#")[1];
    expect([1, 2, 3, 4].map(opens)).toEqual([
      "unanswered-questions",
      undefined,
      undefined,
      undefined,
    ]);
  });

  it("clears Mentions after Mark all read refetches, retaining other reasons in All", async () => {
    const item = makeItem("a", 1, { mentions_you: true, open_questions: 1 });
    mockInbox({ items: [item], truncated: false, unread_counts: { a: 1 } });
    const mark = vi
      .spyOn(api, "markAllRead")
      .mockResolvedValue({ undo: "tok" });
    const view = renderInbox("/?tab=mentions");
    await view.findByText("issue 1");
    vi.mocked(api.getInbox).mockResolvedValue(
      inboxFixture({
        items: [
          { ...item, mentions_you: false, unread: false, unread_comments: 0 },
        ],
        truncated: false,
        unread_counts: { a: 1 },
      }),
    );
    fireEvent.click(
      view.getByRole("button", { name: "Mark all read in Mentions" }),
    );
    await view.findByText("No mentions");
    expect(mark).toHaveBeenCalledWith({
      projects: ["a"],
      up_to: undefined,
      matching: { numbers: [1] },
    });
    expect(api.getInbox).toHaveBeenCalledTimes(2);
    expect(view.queryByText("issue 1")).toBeNull();
    fireEvent.click(view.getByRole("button", { name: "All" }));
    await view.findByText("issue 1");
    expect(view.getByTitle("1 unanswered question(s)")).toBeTruthy();
  });

  it("reads one project up to when its rows were read, and a card likewise (T-1158)", async () => {
    mockInbox({
      items: [
        makeItem("a", 1, { unread: true, unread_comments: 1 }),
        makeItem("b", 2, { unread: true, unread_comments: 1 }),
      ],
      truncated: false,
      unread_counts: { a: 1, b: 1 },
      as_of: {
        a: "2026-12-28T00:00:00.000001Z",
        b: "2026-12-28T00:00:00.000002Z",
      },
    });
    const sweep = vi
      .spyOn(api, "markAllRead")
      .mockReturnValue(new Promise(() => {}));
    const read = vi
      .spyOn(api, "markIssueRead")
      .mockReturnValue(new Promise(() => {}));
    const view = renderInbox();
    await view.findByText("issue 1");
    fireEvent.click(
      view.getByRole("button", { name: "Mark Project b as read" }),
    );
    await waitFor(() =>
      expect(sweep).toHaveBeenCalledWith({
        projects: ["b"],
        up_to: "2026-12-28T00:00:00.000002Z",
        matching: undefined,
      }),
    );
    fireEvent.click(view.getByRole("button", { name: /^1 new comment/ }));
    await waitFor(() =>
      expect(read).toHaveBeenCalledWith("a", 1, {
        up_to: "2026-12-28T00:00:00.000001Z",
      }),
    );
  });

  it("toasts a group header's sweep with Undo after the group has gone (T-814)", async () => {
    mockInbox({
      items: [makeItem("a", 1)],
      truncated: false,
      unread_counts: { a: 1 },
    });
    const success = vi.spyOn(toast, "success");
    let release: (result: { undo: string }) => void = () => {};
    vi.spyOn(api, "markAllRead").mockReturnValue(
      new Promise((resolve) => {
        release = resolve;
      }),
    );
    const view = renderInbox();
    await view.findByText("issue 1");
    vi.mocked(api.getInbox).mockResolvedValue(
      inboxFixture({ items: [], truncated: false }),
    );
    const name = "Mark Project a as read";
    fireEvent.click(view.getByRole("button", { name }));
    // The optimistic clear empties the group, and its header's button goes
    // with it, before the request is back.
    await waitFor(() =>
      expect(view.queryByRole("button", { name })).toBeNull(),
    );
    release({ undo: "tok" });
    await waitFor(() => expect(success).toHaveBeenCalled());
    expect(success).toHaveBeenCalledWith(
      "Marked Project a as read",
      expect.objectContaining({
        action: expect.objectContaining({ label: "Undo" }),
      }),
    );
  });

  it("shows only the full empty state when opening Mentions on an empty inbox", async () => {
    mockInbox({ items: [], truncated: false });
    const view = renderInbox("/?tab=mentions");
    await view.findByText("Inbox all dug out 🥔");
    expect(view.queryByText("No mentions")).toBeNull();
    expect(
      view
        .getByRole("button", { name: "Mentions" })
        .getAttribute("aria-pressed"),
    ).toBe("true");
  });

  it("removes a row from Mentions when the shared inbox cache clears its mention", async () => {
    const item = makeItem("a", 1, { mentions_you: true, unread_comments: 2 });
    mockInbox({ items: [item], truncated: false });
    const view = renderInbox("/?tab=mentions");
    await view.findByText("issue 1");
    // Existing read/SSE refreshes replace the shared payload; another reason
    // can keep the issue in Inbox after its unread mention has been cleared.
    const updated = inboxFixture({
      items: [{ ...item, mentions_you: false }],
      truncated: false,
      unread_counts: { a: 1 },
    });
    await act(async () => {
      view.client.setQueryData(inboxQuery.queryKey, updated);
    });
    await view.findByText("No mentions");
    expect(view.queryByText("issue 1")).toBeNull();
    expect(view.queryByText("Inbox all dug out 🥔")).toBeNull();
    expect(view.router.state.location.href).toBe("/?tab=mentions");
    fireEvent.click(view.getByRole("button", { name: "All" }));
    await view.findByText("issue 1");
    expect(view.client.getQueryData(inboxQuery.queryKey)).toEqual(updated);
    expect(api.getInbox).toHaveBeenCalledTimes(1);
  });

  it("mentions truncation when a project was capped", async () => {
    mockInbox({ items: [makeItem("a", 1)], truncated: true });
    const view = renderWithProviders(<InboxPage />);
    expect(await view.findByText(/more unread than shown/)).toBeTruthy();
  });

  it("marks mentioned rows with an @, and only those", async () => {
    mockInbox({
      items: [makeItem("a", 1, { mentions_you: true }), makeItem("a", 2)],
      truncated: false,
    });
    const view = renderWithProviders(<InboxPage />);
    expect(await view.findByText("issue 1")).toBeTruthy();
    const badges = view.container.querySelectorAll("svg.lucide-at-sign");
    expect(badges).toHaveLength(1);
    const badge = badges[0] as SVGElement;
    // The badge sits on the mentioned row, not the other one.
    expect(badge.closest("li")?.textContent).toContain("issue 1");
  });

  // With weak unread off, the server keeps an event-only row only for a
  // card whose blockers have all cleared (T-377, T-935); without its marker
  // the row showed no reason.
  it("marks the unblocked row when weak unread is off (T-604, T-935)", async () => {
    const eventOnly = { unread_comments: 0 };
    mockInbox({
      items: [
        makeItem("a", 1, { ...eventOnly, unblocked: true }),
        makeItem("a", 2, { ...eventOnly, open_questions: 1 }),
      ],
      truncated: false,
    });
    const prefs = await api.getMyPrefs();
    vi.mocked(api.getMyPrefs).mockResolvedValue({
      ...prefs,
      show_weak_unread: false,
    });
    const view = renderWithProviders(<InboxPage />);
    const unblocked = await view.findByRole("button", {
      name: "unblocked — mark as read",
    });
    expect(unblocked.closest("li")?.textContent).toContain("issue 1");
    // Once the preference is in, the other row's dot goes.
    await waitFor(() =>
      expect(
        view.getAllByRole("button", { name: /mark as read/ }),
      ).toHaveLength(1),
    );
  });

  it("leaves Muted to home's left column, its bar ending on the inbox-wide sweep (T-904)", async () => {
    mockInbox({ items: [], truncated: false });
    const view = renderWithProviders(<InboxPage />);
    const bar = await view.findByRole("toolbar", { name: "Inbox" });
    await view.findByText(/Inbox all dug out/);
    expect(view.container.querySelector('a[href="/inbox/muted"]')).toBeNull();
    expect(
      within(bar).getByRole("button", { name: "Mark all read in the inbox" }),
    ).toBeTruthy();
  });
});

describe("InboxPage · in the list's own frame (T-1141)", () => {
  it("pins its bar, and under it the head of each project", async () => {
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
      function (this: HTMLElement) {
        const height = this.contains(
          document.querySelector('[role="toolbar"][aria-label="Inbox"]'),
        )
          ? 50
          : 0;
        return { top: 0, bottom: height, height } as DOMRect;
      },
    );
    mockInbox({
      items: [makeItem("greenhouse", 1), makeItem("a", 2)],
      truncated: false,
    });
    const view = renderWithProviders(<InboxPage />);
    await view.findByText("issue 1");
    const bar = view.getByRole("toolbar", { name: "Inbox" })
      .parentElement as HTMLElement;
    // The header's height until it is measured, less the pixel tucked under it.
    expect(bar.className.split(" ")).toContain("sm:sticky");
    expect(bar.style.top).toBe("55px");
    const root = bar.parentElement as HTMLElement;
    expect(root.style.getPropertyValue("--group-sticky-top")).toBe("105px");

    for (const name of ["Project greenhouse", "Project a"]) {
      const group = view.getByRole("region", { name });
      const head = view
        .getByRole("heading", { level: 2, name })
        .closest("[data-header-follow]") as HTMLElement;
      expect(group.contains(head)).toBe(true);
      expect(head.className.split(" ")).toContain("sticky");
      expect(
        within(head).getByRole("button", { name: `Mark ${name} as read` }),
      ).toBeTruthy();
    }
  });

  // The head of the project swept has come down over its rows by this much.
  it.each([
    ["from its pinned head", 900, "Mark Project greenhouse as read", 600],
    ["from its head at rest", 0, "Mark Project greenhouse as read", null],
    ["and the whole inbox from its bar", 900, "Mark all read in the inbox", 0],
  ])(
    "goes back to where the rows that a sweep took began, %s",
    async (_, down, name, top) => {
      mockInbox({
        items: [makeItem("a", 2), makeItem("greenhouse", 1)],
        truncated: false,
      });
      vi.spyOn(api, "markAllRead").mockReturnValue(new Promise(() => {}));
      const scrollTo = vi.spyOn(window, "scrollTo").mockReturnValue();
      vi.spyOn(window, "scrollY", "get").mockReturnValue(1_500);
      const view = renderWithProviders(<InboxPage />);
      await view.findByText("issue 1");
      const group = view.getByRole("region", { name: "Project greenhouse" });
      const head = group.querySelector("[data-header-follow]") as HTMLElement;
      vi.spyOn(group, "getBoundingClientRect").mockReturnValue({
        top: 100 - down,
      } as DOMRect);
      vi.spyOn(head, "getBoundingClientRect").mockReturnValue({
        top: 100,
      } as DOMRect);

      // The router's own, for the page it opened on.
      scrollTo.mockClear();
      fireEvent.click(view.getByRole("button", { name }));
      // Not before the rows are gone.
      expect(scrollTo).not.toHaveBeenCalled();
      await waitFor(() => expect(view.queryByText("issue 1")).toBeNull());
      expect(scrollTo.mock.calls).toEqual(top === null ? [] : [[{ top }]]);
    },
  );

  it("stays where it is after a sweep that every row outlives", async () => {
    const waits = makeItem("a", 3, { open_questions: 1 });
    // On the tab of what waits; the card that goes is not on it.
    const page = mockInbox({
      items: [makeItem("a", 5), waits],
      truncated: false,
    });
    vi.spyOn(api, "markAllRead").mockResolvedValue({ undo: "u" } as never);
    const scrollTo = vi.spyOn(window, "scrollTo").mockReturnValue();
    vi.spyOn(window, "scrollY", "get").mockReturnValue(1_500);
    const view = renderInbox("/?tab=questions");
    await view.findByText("issue 3");
    scrollTo.mockClear();
    fireEvent.click(
      view.getByRole("button", { name: "Mark all read in Questions" }),
    );
    // Rows that come and go later are not the sweep's.
    vi.mocked(api.getInbox).mockResolvedValue({
      ...page,
      items: [waits, makeItem("a", 4, { open_questions: 1 })],
    });
    await view.findByText("issue 4");
    expect(scrollTo).not.toHaveBeenCalled();
  });

  it("keeps its bar over a failed first read, in the same place", async () => {
    mockInbox({ items: [], truncated: false });
    vi.mocked(api.getInbox).mockRejectedValue(
      Object.assign(new Error("feed unavailable"), { status: 500 }),
    );
    const view = renderWithProviders(<InboxPage />);
    await view.findByText("Couldn't load the inbox");
    expect(
      view
        .getByRole("toolbar", { name: "Inbox" })
        .closest(".todou-issue-list-bar"),
    ).not.toBeNull();
  });
});

describe("InboxPage · saved data (T-415)", () => {
  it("keeps an inbox issue on a failed refresh and Retry fetches new content", async () => {
    const cached = mockInbox({
      items: [makeItem("a", 42)],
      truncated: false,
    });
    const get = vi.mocked(api.getInbox);
    const client = testQueryClient();
    client.setQueryData(inboxQuery.queryKey, cached);
    const view = renderWithProviders(<InboxPage />, client);
    await view.findByText("issue 42");

    get.mockRejectedValue(
      Object.assign(new Error("feed unavailable"), { status: 500 }),
    );
    await act(async () => {
      await client.refetchQueries({ queryKey: inboxQuery.queryKey });
    });
    await view.findByText(/Couldn't refresh the inbox/);
    expect(view.getByText("issue 42")).toBeTruthy();

    get.mockResolvedValue(
      inboxFixture({ items: [makeItem("a", 43)], truncated: false }),
    );
    fireEvent.click(view.getByRole("button", { name: "Retry" }));
    await view.findByText("issue 43");
    expect(view.queryByText(/Couldn't refresh the inbox/)).toBeNull();
  });

  it("keeps the cold failure and its message visible during Retry, then clears it", async () => {
    mockInbox({ items: [], truncated: false });
    const get = vi.mocked(api.getInbox);
    get.mockRejectedValue(
      Object.assign(new Error("cold inbox unavailable"), { status: 500 }),
    );
    const view = renderWithProviders(<InboxPage />);
    // The title names what failed, the server's words stand below it (T-758).
    await view.findByText("Couldn't load the inbox");
    expect(view.getByText("cold inbox unavailable")).toBeTruthy();

    let finish: (data: InboxPageData) => void = () => undefined;
    const retry = new Promise<InboxPageData>((resolve) => {
      finish = resolve;
    });
    get.mockReturnValue(retry);
    fireEvent.click(view.getByRole("button", { name: "Retry" }));
    await waitFor(() =>
      expect(
        (view.getByRole("button", { name: "Retry" }) as HTMLButtonElement)
          .disabled,
      ).toBe(true),
    );
    expect(view.getByText("Couldn't load the inbox")).toBeTruthy();
    expect(view.getByText("cold inbox unavailable")).toBeTruthy();
    await act(async () => {
      finish(inboxFixture({ items: [makeItem("a", 44)], truncated: false }));
    });
    await view.findByText("issue 44");
    expect(view.queryByText(/Couldn't load the inbox/)).toBeNull();
  });
});

describe("InboxPage · load failure (T-376)", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("collects the retry into the unified control and recovers", async () => {
    const get = vi
      .spyOn(api, "getInbox")
      .mockRejectedValueOnce(new Error("inbox feed gone"));
    vi.spyOn(api, "getMyPrefs").mockResolvedValue({
      show_weak_unread: true,
      ref_placement_list: "before",
      ref_placement_board: "own_line",
      ref_placement_detail: "before",
      ref_placement_reference: "before",
      boxed_ref_links: true,
      truncate_ref_title: true,
      show_repeated_ref_title: false,
      open_external_links_in_new_tab: false,
      project_icon_fallback: "colorful_text",
      user_avatar_fallback: "monochrome_text",
      load_external_images: false,
      html_network_access: false,
    });
    const view = renderWithProviders(<InboxPage />);

    expect(await view.findByText(/Couldn't load the inbox/)).toBeTruthy();
    expect(view.getByRole("button", { name: "Retry" })).toBeTruthy();
    // The old control was underlined text; its label is gone for good.
    expect(view.queryByText("Try again")).toBeNull();

    get.mockResolvedValueOnce(inboxFixture({ items: [], truncated: false }));
    fireEvent.click(view.getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(get).toHaveBeenCalledTimes(2));
    await view.findByText("Inbox all dug out 🥔");
  });
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe("InboxPage · row controls (T-561)", () => {
  const STATUSES: Status[] = [
    {
      id: 1,
      name: "Todo",
      category: "open",
      color: "#000000",
      position: 1,
      is_default: false,
      remind_once: false,
    },
    {
      id: 2,
      name: "Done",
      category: "closed",
      color: "#22c55e",
      position: 2,
      is_default: false,
      remind_once: false,
    },
  ];

  /** One `greenhouse` row, the viewer holding `role` there. */
  function setup(
    role: "writer" | "reporter",
    {
      item = makeItem("greenhouse", 42),
      watchers = {},
    }: { item?: InboxItem; watchers?: Record<string, Watcher[]> } = {},
  ) {
    mockInbox({ items: [item], truncated: false });
    vi.spyOn(api, "getProject").mockResolvedValue({
      id: 7,
      slug: "greenhouse",
      name: "Project greenhouse",
      description: "",
      created_at: "2026-09-01T00:00:00Z",
      viewer_role: role,
    } as Awaited<ReturnType<typeof api.getProject>>);
    const statuses = vi.spyOn(api, "listStatuses").mockResolvedValue(STATUSES);
    const projectWatchers = vi
      .spyOn(api, "projectWatchers")
      .mockResolvedValue({ project: [], issues: watchers });
    const view = renderWithProviders(<InboxPage />);
    return { view, statuses, projectWatchers };
  }

  const rowOf = async (view: ReturnType<typeof renderWithProviders>) =>
    (await view.findByText("issue 42")).closest("li") as HTMLElement;

  /** Radix opens on pointerdown, not on click. */
  async function openStatusMenu(view: ReturnType<typeof renderWithProviders>) {
    const trigger = await view.findByRole("button", { name: "Todo" });
    fireEvent.pointerDown(trigger, { button: 0, pointerType: "mouse" });
    await waitFor(() => expect(screen.getByRole("menu")).toBeTruthy());
    return trigger;
  }

  it("moves the card from its row ahead of the server, outside the title link", async () => {
    const write = deferred<never>();
    const update = vi.spyOn(api, "updateIssue").mockReturnValue(write.promise);
    const { view } = setup("writer");

    // The row stays a link; the control sits beside it, not inside it.
    expect(await view.findByRole("link", { name: "issue 42" })).toBeTruthy();
    const trigger = await openStatusMenu(view);
    expect(trigger.closest("a")).toBeNull();

    fireEvent.click(screen.getByRole("menuitemradio", { name: /Done/ }));
    await waitFor(() =>
      expect(update).toHaveBeenCalledWith("greenhouse", 42, { status_id: 2 }),
    );
    // The pill reads Done while the write is still in flight.
    const row = await rowOf(view);
    expect(within(row).getByText("Done")).toBeTruthy();
    expect(within(row).queryByText("Todo")).toBeNull();
  });

  it("puts the old status back when the server refuses the move", async () => {
    const write = deferred<never>();
    vi.spyOn(api, "updateIssue").mockReturnValue(write.promise);
    const { view } = setup("writer");

    await openStatusMenu(view);
    // The refetch after the failure never answers, so only the rollback can
    // put Todo back.
    vi.mocked(api.getInbox).mockReturnValue(new Promise(() => {}));
    fireEvent.click(screen.getByRole("menuitemradio", { name: /Done/ }));
    const row = await rowOf(view);
    await waitFor(() => expect(within(row).getByText("Done")).toBeTruthy());
    await act(async () => write.reject(new Error("nope")));
    await waitFor(() => expect(within(row).getByText("Todo")).toBeTruthy());
    expect(within(row).queryByText("Done")).toBeNull();
  });

  it("gives a reporter the pill without a menu, and never loads the statuses", async () => {
    const { view, statuses } = setup("reporter");

    const row = await rowOf(view);
    await waitFor(() => expect(api.getProject).toHaveBeenCalled());
    expect(within(row).getByText("Todo")).toBeTruthy();
    expect(within(row).queryByRole("button", { name: "Todo" })).toBeNull();
    expect(statuses).not.toHaveBeenCalled();
  });

  // T-1088: a control that came later than its row made the row taller, and
  // the rows below it moved. The controls' presence stands for the height
  // here, where nothing is laid out.
  describe("before the project has answered", () => {
    /** `setup`, the inbox naming `known` and the project's reads held. */
    function early(known: "writer" | "reporter", role = known) {
      const base = makeItem("greenhouse", 42);
      const made = setup(role, {
        item: { ...base, project: { ...base.project, viewer_role: known } },
      });
      const project = deferred<Awaited<ReturnType<typeof api.getProject>>>();
      const answer = {
        id: 7,
        slug: "greenhouse",
        name: "Project greenhouse",
        description: "",
        created_at: "2026-09-01T00:00:00Z",
        viewer_role: role,
      };
      vi.mocked(api.getProject).mockReturnValue(project.promise);
      const list = deferred<Status[]>();
      made.statuses.mockReturnValue(list.promise);
      return { ...made, answer: () => project.resolve(answer), list };
    }

    it("draws a writer's row with its status menu and its assignees' picker", async () => {
      const { view, answer, list } = early("writer");
      const row = await rowOf(view);
      const trigger = within(row).getByRole("button", { name: "Todo" });
      const picker = within(row).getByRole("button", {
        name: "Edit assignees",
      });

      await act(async () => {
        answer();
        list.resolve(STATUSES);
      });
      expect(within(row).getByRole("button", { name: "Todo" })).toBe(trigger);
      expect(within(row).getByRole("button", { name: "Edit assignees" })).toBe(
        picker,
      );
    });

    it("opens that menu on the current status, and fills it when the statuses arrive", async () => {
      const { view, list } = early("writer");
      await openStatusMenu(view);
      const names = () =>
        screen.getAllByRole("menuitemradio").map((el) => el.textContent);
      expect(names()).toEqual(["Todo"]);

      await act(async () => list.resolve(STATUSES));
      await waitFor(() => expect(names()).toEqual(["Todo", "Done"]));
    });

    it("writes the number as it stays, whatever has not answered yet (T-1091)", async () => {
      const base = makeItem("greenhouse", 42);
      const { view } = setup("writer", {
        item: { ...base, project: { ...base.project, ref_prefix: "GH" } },
      });
      vi.mocked(api.getProject).mockReturnValue(new Promise(() => {}));
      vi.spyOn(api, "getReferenceConfig").mockReturnValue(
        new Promise(() => {}),
      );
      const row = await rowOf(view);
      expect(within(row).getByText("GH-42")).toBeTruthy();
      expect(within(row).queryByText("#42")).toBeNull();
      // As wide as the numbers are, from the same frame.
      expect(
        row.closest("ul")?.style.getPropertyValue("--issue-ref-width"),
      ).toBe("5ch");
    });

    it("draws a reporter's row with the bare status, and leaves it so", async () => {
      const { view, answer, statuses } = early("reporter");
      const row = await rowOf(view);
      const bare = () => {
        expect(within(row).getByText("Todo")).toBeTruthy();
        expect(within(row).queryByRole("button", { name: "Todo" })).toBeNull();
        expect(
          within(row).queryByRole("button", { name: "Edit assignees" }),
        ).toBeNull();
      };
      bare();
      await act(async () => answer());
      bare();
      expect(statuses).not.toHaveBeenCalled();
    });

    it("goes by the project's answer once it is here", async () => {
      const { view, answer } = early("writer", "reporter");
      const row = await rowOf(view);
      expect(within(row).getByRole("button", { name: "Todo" })).toBeTruthy();
      await act(async () => answer());
      await waitFor(() =>
        expect(within(row).queryByRole("button", { name: "Todo" })).toBeNull(),
      );
    });
  });

  it("shows the assignees and the card's live watchers, read once per project", async () => {
    const assignee = makeItem("greenhouse", 42).author;
    const { view, projectWatchers } = setup("reporter", {
      item: makeItem("greenhouse", 42, { assignees: [assignee] }),
      watchers: { "42": [watcher(CLAUDE)], "7": [watcher(BOT)] },
    });

    const row = await rowOf(view);
    await waitFor(() =>
      expect(
        within(row).getByRole("link", { name: "Claude Agent · watching" }),
      ).toBeTruthy(),
    );
    const assigned = within(row).getByRole("link", { name: "User" });
    // The byline has a line of its own, so the avatars stay on a phone too
    // (T-935).
    expect(assigned.closest(".max-sm\\:hidden")).toBeNull();
    // At the byline's far edge, as on the list: the avatars, and the time
    // last of all (T-962). The status is behind the ref (T-981).
    const byline = row.lastElementChild as HTMLElement;
    const group = byline.lastElementChild as HTMLElement;
    expect(look.on(group)).toMatchObject(look.words("ml-auto"));
    const children = [...group.children];
    expect(group.contains(assigned)).toBe(true);
    expect(children.at(-2)).toBe(
      within(row).getByRole("link", { name: "Claude Agent · watching" }),
    );
    expect(children.at(-1)?.tagName).toBe("TIME");
    const status = within(row).getByText("Todo");
    expect(group.contains(status)).toBe(false);
    expect(byline.children[1]?.contains(status)).toBe(true);
    expect(status.closest(".max-sm\\:hidden")).toBeNull();
    // Another card's watcher stays on that card.
    expect(within(row).queryByRole("link", { name: /Bot One/ })).toBeNull();
    expect(projectWatchers).toHaveBeenCalledTimes(1);
    expect(projectWatchers).toHaveBeenCalledWith("greenhouse");
  });
});

describe("InboxPage · labels and assignees, as on the list (T-962)", () => {
  const LABELS: Label[] = [
    { id: 1, name: "area:web", color: "#3b82f6" },
    { id: 2, name: "kind:bug", color: "#ef4444" },
  ];
  const NEWCOMER: Member = {
    user: {
      id: 3,
      login: "newcomer",
      display_name: "newcomer",
      kind: "human",
      avatar_url: null,
      owner: null,
    },
    role: "writer",
    created_at: "2026-10-22T00:00:00Z",
  };

  /** One `greenhouse` row, the viewer holding `role` there. */
  function setup(
    role: "writer" | "reporter",
    item = makeItem("greenhouse", 42),
  ) {
    mockInbox({ items: [item], truncated: false });
    vi.spyOn(api, "getProject").mockResolvedValue({
      id: 7,
      slug: "greenhouse",
      name: "Project greenhouse",
      description: "",
      created_at: "2026-09-01T00:00:00Z",
      viewer_role: role,
    } as Awaited<ReturnType<typeof api.getProject>>);
    vi.spyOn(api, "listStatuses").mockResolvedValue([item.status]);
    vi.spyOn(api, "listLabels").mockResolvedValue(LABELS);
    vi.spyOn(api, "listMembers").mockResolvedValue([NEWCOMER]);
    vi.spyOn(api, "projectWatchers").mockResolvedValue({
      project: [],
      issues: {},
    });
    return renderWithProviders(<InboxPage />);
  }

  const rowOf = async (view: ReturnType<typeof renderWithProviders>) =>
    (await view.findByText("issue 42")).closest("li") as HTMLElement;

  /** The picker opens on pointerdown; the click is what a mouse sends next. */
  async function openLabels(view: ReturnType<typeof renderWithProviders>) {
    const button = await within(await rowOf(view)).findByRole("button", {
      name: "Edit labels",
    });
    fireEvent.pointerDown(button, { button: 0, pointerType: "mouse" });
    fireEvent.click(button);
    await view.findByRole("option", { name: /web/ });
  }

  /** The labels the row wears, by the chips' titles. */
  const chips = (row: HTMLElement) =>
    LABELS.map((label) => label.name).filter(
      (name) => within(row).queryByTitle(name) !== null,
    );

  it("shows a card's labels and the picker to change them", async () => {
    const view = setup(
      "writer",
      makeItem("greenhouse", 42, { labels: [LABELS[1]] }),
    );
    const row = await rowOf(view);
    expect(within(row).getByTitle("kind:bug")).toBeTruthy();
    const edit = await within(row).findByRole("button", {
      name: "Edit labels",
    });
    // Beside the title, not inside its link.
    expect(edit.closest("a")).toBeNull();
  });

  it("shows a reporter a card's labels, and nothing to change them (T-1090)", async () => {
    const view = setup(
      "reporter",
      makeItem("greenhouse", 42, { labels: [LABELS[1]] }),
    );
    const row = await rowOf(view);
    await waitFor(() => expect(api.getProject).toHaveBeenCalled());
    expect(within(row).getByTitle("kind:bug")).toBeTruthy();
    expect(
      within(row).queryByRole("button", { name: "Edit labels" }),
    ).toBeNull();
  });

  it("offers the assignees' picker to triage, and not to a reporter", async () => {
    const writer = setup("writer");
    const row = await rowOf(writer);
    await waitFor(() =>
      expect(
        within(row).getByRole("button", { name: "Edit assignees" }),
      ).toBeTruthy(),
    );
    writer.unmount();

    const reporter = setup("reporter");
    const other = await rowOf(reporter);
    await waitFor(() => expect(api.getProject).toHaveBeenCalled());
    expect(
      within(other).queryByRole("button", { name: "Edit assignees" }),
    ).toBeNull();
  });

  it("puts a ticked label on the row ahead of the server, and takes it off when refused", async () => {
    const write = deferred<never>();
    const update = vi
      .spyOn(api, "bulkIssueCommands")
      .mockReturnValue(write.promise);
    const view = setup("writer");
    await openLabels(view);
    // The refetch after the failure never answers, so only the rollback can
    // take the label back off.
    vi.mocked(api.getInbox).mockReturnValue(new Promise(() => {}));
    fireEvent.click(view.getByRole("option", { name: /web/ }));
    await waitFor(() =>
      expect(update).toHaveBeenCalledWith("greenhouse", {
        numbers: [42],
        commands: [{ type: "label_add", label_id: 1 }],
      }),
    );
    const row = await rowOf(view);
    await waitFor(() => expect(chips(row)).toEqual(["area:web"]));
    await act(async () => write.reject(new Error("nope")));
    await waitFor(() => expect(chips(row)).toEqual([]));
  });

  it("keeps both of two labels ticked before the first answer (T-533)", async () => {
    const writes: ReturnType<typeof deferred<never>>[] = [];
    const update = vi.spyOn(api, "bulkIssueCommands").mockImplementation(() => {
      const write = deferred<never>();
      writes.push(write);
      return write.promise;
    });
    const view = setup("writer");
    await openLabels(view);
    fireEvent.click(view.getByRole("option", { name: /web/ }));
    await waitFor(() => expect(update).toHaveBeenCalledTimes(1));
    fireEvent.click(view.getByRole("option", { name: /bug/ }));
    await waitFor(() => expect(update).toHaveBeenCalledTimes(2));
    // The second write names its own label alone, so neither can undo the
    // other (T-1120).
    expect(update).toHaveBeenLastCalledWith("greenhouse", {
      numbers: [42],
      commands: [{ type: "label_add", label_id: 2 }],
    });
    const row = await rowOf(view);
    // The first answer's refetch would paint the row back to one label.
    await act(async () => writes[0]?.resolve(undefined as never));
    expect(chips(row)).toEqual(["area:web", "kind:bug"]);
  });
});

describe("InboxPage · a tab with nothing in it (T-797)", () => {
  it.each([
    ["mentions", "No mentions"],
    ["comments", "No unread comments"],
    ["specs", "No specs to review"],
    ["questions", "No open questions"],
  ])("says what %s holds none of, and offers the rest", async (tab, title) => {
    mockInbox({
      items: [
        makeItem("a", 1, {
          mentions_you: false,
          unread_comments: 0,
          open_questions: 0,
          pending_spec_review: false,
        }),
      ],
      truncated: false,
    });
    const view = renderInbox(`/?tab=${tab}`);
    expect(await view.findByText(title)).toBeTruthy();
    const all = view.getByRole("link", { name: "Show all" });
    expect(all.getAttribute("href")).toBe("/");
    expect(view.queryByText("Inbox all dug out 🥔")).toBeNull();
  });

  it("writes the picked tab into the URL, and All as none", async () => {
    mockInbox({ items: reasonItems(), truncated: false });
    const view = renderInbox("/");
    await view.findByText("issue 9");
    fireEvent.click(view.getByRole("button", { name: "Questions" }));
    await waitFor(() =>
      expect(view.router.state.location.href).toBe("/?tab=questions"),
    );
    fireEvent.click(view.getByRole("button", { name: "All" }));
    await waitFor(() => expect(view.router.state.location.href).toBe("/"));
  });

  it("keeps only what the page cannot show of a cut-short inbox", async () => {
    mockInbox({ items: [makeItem("a", 1)], truncated: true });
    const view = renderInbox("/");
    expect(
      await view.findByText("Some projects have more unread than shown."),
    ).toBeTruthy();
    expect(view.queryByText(/consider marking/)).toBeNull();
  });

  it("stands a vertical failure in place of the list, with no dashed box", async () => {
    vi.spyOn(api, "getInbox").mockRejectedValue(new Error("inbox gone"));
    const view = renderInbox("/");
    const title = await view.findByText("Couldn't load the inbox");
    expect(
      partOf(title.closest("[data-slot=empty-state]"), "empty-state")
        .orientation,
    ).toBe("vertical");
    expect(document.querySelector(".border-dashed")).toBeNull();
    vi.restoreAllMocks();
  });
});

describe("InboxPage · marking a row read (T-953)", () => {
  /** The read is held open, and every later inbox read returns this page. */
  async function setup() {
    const page = mockInbox({
      items: [
        makeItem("a", 3, { unread_comments: 1 }),
        makeItem("a", 2, { unread_comments: 3, open_questions: 1 }),
        makeItem("a", 1, { unread_comments: 2 }),
      ],
      truncated: false,
      unread_counts: { a: 3 },
    });
    const write = deferred<void>();
    const mark = vi.spyOn(api, "markIssueRead").mockReturnValue(write.promise);
    const view = renderInbox();
    await view.findByText("issue 3");
    return { view, page, write, mark };
  }

  const rowOf = (view: ReturnType<typeof renderInbox>, number: number) =>
    view.getByText(`issue ${number}`).closest("li") as HTMLElement;

  it("takes the row out before the server answers", async () => {
    const { view, mark } = await setup();
    fireEvent.click(
      view.getByRole("button", { name: "1 new comment — mark as read" }),
    );
    await waitFor(() => expect(view.queryByText("issue 3")).toBeNull());
    await waitFor(() => expect(mark).toHaveBeenCalledTimes(1));
    expect(mark).toHaveBeenCalledWith("a", 3, {});
    expect(view.getByText("issue 2")).toBeTruthy();
    expect(view.getByText("issue 1")).toBeTruthy();
    expect(api.getInbox).toHaveBeenCalledTimes(1);
    expect(
      view.client.getQueryData<InboxPageData>(inboxQuery.queryKey)
        ?.unread_counts,
    ).toEqual({ a: 2 });
  });

  it("keeps a row with an open question, without its marker", async () => {
    const { view, mark } = await setup();
    fireEvent.click(
      view.getByRole("button", { name: "3 new comments — mark as read" }),
    );
    await waitFor(() => expect(mark).toHaveBeenCalledWith("a", 2, {}));
    const row = rowOf(view, 2);
    expect(
      within(row).queryByRole("button", { name: /mark as read/ }),
    ).toBeNull();
    expect(within(row).getByTitle("1 unanswered question(s)")).toBeTruthy();
  });

  it("puts the row back and says so when the server refuses", async () => {
    const failure = vi.spyOn(toast, "error");
    const { view, write } = await setup();
    fireEvent.click(
      view.getByRole("button", { name: "1 new comment — mark as read" }),
    );
    await waitFor(() => expect(view.queryByText("issue 3")).toBeNull());
    // The refetch after the failure never answers, so only the rollback can
    // put the row back.
    vi.mocked(api.getInbox).mockReturnValue(new Promise(() => {}));
    await act(async () => write.reject(new Error("boom")));
    await view.findByText("issue 3");
    expect(
      within(rowOf(view, 3)).getByRole("button", {
        name: "1 new comment — mark as read",
      }),
    ).toBeTruthy();
    expect(failure).toHaveBeenCalledWith("Couldn't mark the issue as read", {
      description: "boom",
    });
  });

  it("keeps the row out when a refetch already on its way lands after the click", async () => {
    const { view, page } = await setup();
    const late = deferred<InboxPageData>();
    vi.mocked(api.getInbox).mockReturnValueOnce(late.promise);
    await act(async () => {
      void view.client.invalidateQueries({ queryKey: inboxQuery.queryKey });
    });
    await waitFor(() => expect(api.getInbox).toHaveBeenCalledTimes(2));
    fireEvent.click(
      view.getByRole("button", { name: "1 new comment — mark as read" }),
    );
    await waitFor(() => expect(view.queryByText("issue 3")).toBeNull());
    await act(async () => {
      late.resolve(page);
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(
      view.client
        .getQueryData<InboxPageData>(inboxQuery.queryKey)
        ?.items.map((item) => item.number),
    ).toEqual([2, 1]);
    expect(view.queryByText("issue 3")).toBeNull();
  });
});

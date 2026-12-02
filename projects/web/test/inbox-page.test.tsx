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
  Status,
  Watcher,
} from "@todou/shared";
import { toast } from "sonner";
import { afterEach, describe, expect, it, vi } from "vitest";
import { inboxQuery } from "../src/api/inbox.ts";
import { mutesQuery } from "../src/api/mutes.ts";
import { api } from "../src/api/queries.ts";
import { InboxPage } from "../src/pages/inbox.tsx";
import { render, renderWithProviders, testQueryClient } from "./render.tsx";
import { BOT, CLAUDE, watcher } from "./watcher-fixtures.ts";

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
  });
  return page;
}

// Exercise the page on both its production path and the shim's index path.
function renderInbox(initialEntry = "/inbox") {
  const client = testQueryClient();
  const rootRoute = createRootRoute();
  const routes = ["/", "/inbox"].map((path) =>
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

function visibleGroups(container: HTMLElement) {
  return [...container.querySelectorAll<HTMLElement>("[data-slot=card]")].map(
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
      expect(title.getAttribute("href")).toBe(
        `/projects/${slug}/issues/${number}`,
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
    expect(head?.querySelector(".tabular-nums")?.textContent).toBe("2");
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

  it.each(["/?tab=mentions", "/inbox?tab=mentions"])(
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
        "/inbox?tab=mentions",
        [
          ["/projects/b", ["issue 9", "issue 1"]],
          ["/projects/a", ["issue 2"]],
        ],
      ],
      [
        "Comments",
        "/inbox?tab=comments",
        [
          ["/projects/a", ["issue 8"]],
          ["/projects/b", ["issue 5"]],
        ],
      ],
      [
        "Specs",
        "/inbox?tab=specs",
        [
          ["/projects/b", ["issue 7"]],
          ["/projects/a", ["issue 4"]],
        ],
      ],
      [
        "Questions",
        "/inbox?tab=questions",
        [
          ["/projects/a", ["issue 6"]],
          ["/projects/b", ["issue 3"]],
        ],
      ],
      [
        "All",
        "/inbox",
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

  it.each(["/inbox?tab=bogus", "/inbox?tab=all"])(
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
    expect(view.router.state.location.href).toBe("/inbox?tab=mentions");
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
    const view = renderInbox("/inbox?tab=mentions");
    await view.findByText("issue 1");
    expect(view.queryByText("issue 2")).toBeNull();
    expect(view.queryByText(/more unread than shown/)).toBeNull();
  });

  it("clears Mentions after Mark all read refetches, retaining other reasons in All", async () => {
    const item = makeItem("a", 1, { mentions_you: true, open_questions: 1 });
    mockInbox({ items: [item], truncated: false, unread_counts: { a: 1 } });
    const mark = vi
      .spyOn(api, "markAllRead")
      .mockResolvedValue({ undo: "tok" });
    const view = renderInbox("/inbox?tab=mentions");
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
      view.getByRole("button", { name: "Mark the inbox as read" }),
    );
    await view.findByText("No mentions");
    expect(mark).toHaveBeenCalledWith({});
    expect(api.getInbox).toHaveBeenCalledTimes(2);
    expect(view.queryByText("issue 1")).toBeNull();
    fireEvent.click(view.getByRole("button", { name: "All" }));
    await view.findByText("issue 1");
    expect(view.getByTitle("1 unanswered question(s)")).toBeTruthy();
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
    const view = renderInbox("/inbox?tab=mentions");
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
    const view = renderInbox("/inbox?tab=mentions");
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
    expect(view.router.state.location.href).toBe("/inbox?tab=mentions");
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
  // cleared blocker (T-377); without its ring the row showed no reason.
  it("rings the unblocked row when weak unread is off (T-604)", async () => {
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
    const ring = await view.findByRole("button", {
      name: "new activity — mark as read",
    });
    expect(ring.closest("li")?.textContent).toContain("issue 1");
    expect(view.getAllByRole("button", { name: /mark as read/ })).toHaveLength(
      1,
    );
  });

  it("keeps the Muted link outside the reason tabs when the list is empty", async () => {
    mockInbox({ items: [], truncated: false });
    const view = renderWithProviders(<InboxPage />);
    const link = await view.findByRole("link", { name: "Muted" });
    expect(link.getAttribute("href")).toBe("/inbox/muted");
    expect(link.closest('[role="tablist"]')).toBeNull();
    expect(link.querySelector("span")).toBeNull();
    expect(view.queryByRole("tab", { name: /Muted/ })).toBeNull();
    // After the spacer, with the inbox-wide sweep: the bar's far end (T-797).
    const bar = link.closest("[role=toolbar]") as HTMLElement;
    const markAll = within(bar).getByRole("button", {
      name: "Mark the inbox as read",
    });
    expect(
      link.compareDocumentPosition(markAll) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("counts projects and issues with plain text, and updates with the shared cache", async () => {
    mockInbox({ items: [], truncated: false });
    const client = testQueryClient();
    const issue = {
      project: { slug: "p", name: "Project" },
      number: 7,
      title: "quiet",
      body_preview: null,
      mode: "forever" as const,
      muted_at: "2026-01-01T00:00:00Z",
    };
    const mutes = {
      issues: [issue, { ...issue, number: 8 }],
      projects: [
        { slug: "q", name: "Quiet", icon_url: null, muted_at: issue.muted_at },
      ],
    };
    vi.mocked(api.getMutes).mockResolvedValue(mutes);
    client.setQueryData(mutesQuery.queryKey, mutes);
    const view = renderWithProviders(<InboxPage />, client);
    const link = await view.findByRole("link", { name: "Muted 3" });
    expect(link.getAttribute("href")).toBe("/inbox/muted");
    expect(link.closest('[role="tablist"]')).toBeNull();
    expect(view.queryByRole("tab", { name: /Muted/ })).toBeNull();
    const count = link.querySelector("span");
    expect(count?.className).toBe(
      "text-ui-xs text-muted-foreground tabular-nums",
    );
    expect(count?.getAttribute("title")).toBeNull();
    await act(async () => {
      client.setQueryData(mutesQuery.queryKey, {
        issues: [issue],
        projects: [],
      });
    });
    await view.findByRole("link", { name: "Muted 1" });
    await act(async () => {
      client.setQueryData(mutesQuery.queryKey, { issues: [], projects: [] });
    });
    expect(
      (await view.findByRole("link", { name: "Muted" })).querySelector("span"),
    ).toBeNull();
  });

  it.each(["pending", "failed"] as const)(
    "keeps the Muted link without a count when mutes are %s",
    async (state) => {
      mockInbox({ items: [], truncated: false });
      const get = vi.mocked(api.getMutes);
      if (state === "pending") {
        get.mockReturnValue(Promise.race([]));
      } else {
        get.mockRejectedValue(new Error("mutes unavailable"));
      }
      const client = testQueryClient();
      const view = renderWithProviders(<InboxPage />, client);
      const link = await view.findByRole("link", { name: "Muted" });
      if (state === "failed") {
        await waitFor(() =>
          expect(client.getQueryState(mutesQuery.queryKey)?.status).toBe(
            "error",
          ),
        );
      }
      expect(link.getAttribute("href")).toBe("/inbox/muted");
      expect(link.closest('[role="tablist"]')).toBeNull();
      expect(view.queryByRole("tab", { name: /Muted/ })).toBeNull();
      expect(link.querySelector("span")).toBeNull();
      expect(view.queryByRole("button", { name: "Retry" })).toBeNull();
      expect(view.queryByText(/mutes unavailable/)).toBeNull();
    },
  );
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
    },
    {
      id: 2,
      name: "Done",
      category: "closed",
      color: "#22c55e",
      position: 2,
      is_default: false,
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
    // On a phone the avatars give way; the status is the one that stays.
    expect(assigned.closest(".max-sm\\:hidden")).not.toBeNull();
    expect(
      within(row).getByText("Todo").closest(".max-sm\\:hidden"),
    ).toBeNull();
    // Another card's watcher stays on that card.
    expect(within(row).queryByRole("link", { name: /Bot One/ })).toBeNull();
    expect(projectWatchers).toHaveBeenCalledTimes(1);
    expect(projectWatchers).toHaveBeenCalledWith("greenhouse");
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
    const view = renderInbox(`/inbox?tab=${tab}`);
    expect(await view.findByText(title)).toBeTruthy();
    const all = view.getByRole("link", { name: "Show all" });
    expect(all.getAttribute("href")).toBe("/inbox");
    expect(view.queryByText("Inbox all dug out 🥔")).toBeNull();
  });

  it("writes the picked tab into the URL, and All as none", async () => {
    mockInbox({ items: reasonItems(), truncated: false });
    const view = renderInbox("/inbox");
    await view.findByText("issue 9");
    fireEvent.click(view.getByRole("button", { name: "Questions" }));
    await waitFor(() =>
      expect(view.router.state.location.href).toBe("/inbox?tab=questions"),
    );
    fireEvent.click(view.getByRole("button", { name: "All" }));
    await waitFor(() => expect(view.router.state.location.href).toBe("/inbox"));
  });

  it("keeps only what the page cannot show of a cut-short inbox", async () => {
    mockInbox({ items: [makeItem("a", 1)], truncated: true });
    const view = renderInbox("/inbox");
    expect(
      await view.findByText("Some projects have more unread than shown."),
    ).toBeTruthy();
    expect(view.queryByText(/consider marking/)).toBeNull();
  });

  it("stands a vertical failure in place of the list, with no dashed box", async () => {
    vi.spyOn(api, "getInbox").mockRejectedValue(new Error("inbox gone"));
    const view = renderInbox("/inbox");
    const title = await view.findByText("Couldn't load the inbox");
    expect(
      title
        .closest("[data-slot=empty-state]")
        ?.getAttribute("data-orientation"),
    ).toBe("vertical");
    expect(document.querySelector(".border-dashed")).toBeNull();
    vi.restoreAllMocks();
  });
});

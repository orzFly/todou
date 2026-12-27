import { fireEvent, waitFor } from "@testing-library/react";
import type {
  IssueCounts,
  IssueListItem,
  IssueListPage as IssueListPageData,
  Status,
} from "@todou/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import { GroupedIssueList, groupStatuses } from "../src/pages/issue-list.tsx";
import { renderWithProviders } from "./render.tsx";
import { ONE_LINE, TWO_BANDS, todouLook } from "./todou-look.ts";

const look = await todouLook({ orz: ["load-failure"] });

const backlog: Status = {
  id: 1,
  name: "Backlog",
  category: "open",
  color: "#666666",
  position: 0,
  is_default: false,
  remind_once: false,
};
const todo: Status = {
  id: 2,
  name: "Todo",
  category: "open",
  color: "#123456",
  position: 1,
  is_default: true,
  remind_once: false,
};
const ship: Status = {
  id: 5,
  name: "Ready to Ship",
  category: "open",
  color: "#f59e0b",
  position: 4,
  is_default: false,
  remind_once: false,
};
const done: Status = {
  id: 9,
  name: "Done",
  category: "closed",
  color: "#22c55e",
  position: 6,
  is_default: false,
  remind_once: false,
};
const statuses = [backlog, todo, ship, done];

function item(id: number, title: string, status: Status): IssueListItem {
  return {
    id,
    number: id,
    title,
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
    created_at: "2026-08-11T00:00:00Z",
    updated_at: "2026-08-11T00:00:00Z",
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
}

/** Serve GET /issues from a (status, cursor) → page map; the rest 404s. */
function fakeGroupServer(
  pages: Record<string, Record<string, IssueListPageData>>,
) {
  return vi.fn(async (input: RequestInfo | URL) => {
    const url = new URL(String(input), "http://test");
    const status = url.searchParams.get("status") ?? "";
    const cursor = url.searchParams.get("cursor") ?? "";
    const page = pages[status]?.[cursor];
    if (!url.pathname.endsWith("/issues") || !page) {
      return new Response("{}", { status: 404 });
    }
    return new Response(JSON.stringify(page), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("groupStatuses", () => {
  const counts: IssueCounts = {
    open: 4,
    closed: 3,
    by_status: { "1": 0, "2": 1, "5": 3, "9": 3 },
  };

  it("keeps only open statuses with matches, later stages first", () => {
    expect(groupStatuses(statuses, counts, undefined)).toEqual([ship, todo]);
  });

  it("narrows to the URL's multi-status selection", () => {
    expect(groupStatuses(statuses, counts, [todo.id, done.id])).toEqual([todo]);
  });
});

describe("GroupedIssueList", () => {
  const counts: IssueCounts = {
    open: 3,
    closed: 1,
    by_status: { "2": 1, "5": 2, "9": 1 },
  };

  it("renders one section per non-empty open group and paginates within it", async () => {
    vi.stubGlobal(
      "fetch",
      fakeGroupServer({
        "5": {
          "": { items: [item(51, "ship one", ship)], next_cursor: "c5" },
          c5: { items: [item(52, "ship two", ship)], next_cursor: null },
        },
        "2": { "": { items: [item(21, "todo one", todo)], next_cursor: null } },
      }),
    );

    const { container, findByText, queryByText } = renderWithProviders(
      <GroupedIssueList
        slug="p"
        statuses={statuses}
        counts={counts}
        allLabels={[]}
        search={{}}
      />,
    );

    await findByText("ship one");
    await findByText("todo one");
    // Later pipeline stages first; Backlog (0 matches) and Done (closed)
    // never render as groups.
    // Each named by its heading, which a screen reader jumps between (T-797).
    const sections = [...container.querySelectorAll("section")].map((s) => {
      const heading = document.getElementById(
        s.getAttribute("aria-labelledby") ?? "",
      );
      return [heading?.tagName, heading?.textContent];
    });
    expect(sections).toEqual([
      ["H2", "Ready to Ship"],
      ["H2", "Todo"],
    ]);
    expect(queryByText("Backlog")).toBeNull();
    expect(queryByText("Done")).toBeNull();

    // orz's Load more, with how many are left beside it (T-797).
    expect(await findByText("1 more")).toBeTruthy();
    fireEvent.click(await findByText("Load more"));
    await findByText("ship two");
    await waitFor(() => {
      expect(queryByText("Load more")).toBeNull();
    });
    expect(queryByText(/\d+ more$/)).toBeNull();
  });

  it("keeps loaded group rows and replaces Show more after an append failure", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = new URL(String(input), "http://test");
        if (!url.pathname.endsWith("/issues")) {
          return new Response("{}", { status: 404 });
        }
        const status = url.searchParams.get("status");
        const cursor = url.searchParams.get("cursor");
        if (status === "5" && cursor === "c5") {
          return new Response("{}", { status: 500 });
        }
        if (status === "5" && cursor === null) {
          return new Response(
            JSON.stringify({
              items: [item(51, "ship one", ship)],
              next_cursor: "c5",
            }),
            {
              status: 200,
              headers: { "content-type": "application/json" },
            },
          );
        }
        return new Response("{}", { status: 404 });
      }),
    );

    const view = renderWithProviders(
      <GroupedIssueList
        slug="p"
        statuses={statuses}
        counts={{ open: 2, closed: 0, by_status: { "5": 2 } }}
        allLabels={[]}
        search={{}}
      />,
    );

    expect(await view.findByText("ship one")).toBeTruthy();
    fireEvent.click(view.getByText("Load more"));

    // The loaded row must stay visible; hiding the group would turn this
    // append failure into the separate cold-load behavior.
    expect(await view.findByText(/Couldn't load more/)).toBeTruthy();
    expect(view.getByText("ship one")).toBeTruthy();
    expect(view.queryByText("Load more")).toBeNull();
    expect(view.queryByText("1 more")).toBeNull();
  });

  it("shows the empty state when every group is empty", async () => {
    vi.stubGlobal("fetch", fakeGroupServer({}));
    const { findByText } = renderWithProviders(
      <GroupedIssueList
        slug="p"
        statuses={statuses}
        counts={{ open: 0, closed: 0, by_status: {} }}
        allLabels={[]}
        search={{}}
      />,
    );
    expect(await findByText(/Nothing but clean dirt/)).toBeTruthy();
  });

  it("says which category has nothing, and offers no way out of a filter it does not have (T-797)", async () => {
    vi.stubGlobal("fetch", fakeGroupServer({}));
    const view = renderWithProviders(
      <GroupedIssueList
        slug="p"
        statuses={statuses}
        counts={{ open: 0, closed: 0, by_status: {} }}
        allLabels={[]}
        search={{ sort: "number", order: "asc" }}
      />,
    );
    expect(await view.findByText("No open issues")).toBeTruthy();
    expect(view.getByText("Nothing but clean dirt 🥔")).toBeTruthy();
    expect(view.queryByRole("link", { name: "Clear filters" })).toBeNull();
    // No dashed box any more: the empty state is orz's.
    expect(document.querySelector(".border-dashed")).toBeNull();
  });

  it("offers to clear a filter that emptied it, keeping the view (T-797)", async () => {
    vi.stubGlobal("fetch", fakeGroupServer({}));
    const view = renderWithProviders(
      <GroupedIssueList
        slug="p"
        statuses={statuses}
        counts={{ open: 0, closed: 0, by_status: {} }}
        allLabels={[]}
        search={{ q: "dirt", label: "7", assignee: 2, sort: "created" }}
      />,
    );
    expect(await view.findByText("No issues match")).toBeTruthy();
    expect(view.queryByText(/clean dirt/)).toBeNull();
    const clear = view.getByRole("link", { name: "Clear filters" });
    expect(clear.getAttribute("href")).toBe("/projects/p?sort=created");
  });

  it("draws the group's head as the one group head and count (T-755)", async () => {
    vi.stubGlobal(
      "fetch",
      fakeGroupServer({
        "2": { "": { items: [item(21, "todo one", todo)], next_cursor: null } },
      }),
    );
    const view = renderWithProviders(
      <GroupedIssueList
        slug="p"
        statuses={statuses}
        counts={{ open: 1, closed: 0, by_status: { "2": 1 } }}
        allLabels={[]}
        search={{}}
      />,
    );
    const heading = await view.findByRole("heading", { name: "Todo" });
    expect(heading.closest("[data-slot=group-header]")).not.toBeNull();
    const count = heading.parentElement?.querySelector(".todou-group-count");
    expect(look.on(count as Element)).toMatchObject(
      look.words("text-ui-sm text-muted-foreground tabular-nums"),
    );
  });
});

describe("GroupedIssueList · a group still loading (T-762)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("draws one list row in the real rows' own boxes, whichever form they take (T-935, T-1085)", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = new URL(String(input), "http://test");
        if (url.pathname.endsWith("/references/config")) {
          return new Response("{}", { status: 404 });
        }
        // Ship's page never comes; Todo's does.
        if (url.searchParams.get("status") === "5")
          return new Promise(() => {});
        const page: IssueListPageData = {
          items: [item(21, "todo one", todo)],
          next_cursor: null,
        };
        return new Response(JSON.stringify(page), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }),
    );
    const view = renderWithProviders(
      <GroupedIssueList
        slug="p"
        statuses={statuses}
        counts={{ open: 2, closed: 0, by_status: { "2": 1, "5": 1 } }}
        allLabels={[]}
        search={{}}
      />,
    );
    await view.findByText("todo one");
    const rows = view.getAllByTestId("issue-list-row-skeleton");
    expect(rows).toHaveLength(1);
    const row = rows[0] as HTMLElement;
    const real = view.getByText("todo one").closest("li") as HTMLElement;
    // The boxes that set a row's height are the real row's, by class, so the
    // two cannot part: the row, the title's band, the byline.
    expect([...row.classList]).toContain("todou-issue-row");
    const [band, byline] = [...row.children] as HTMLElement[];
    const [realBand, realByline] = [...real.children].slice(-2);
    for (const [bar, box] of [
      [band, realBand],
      [byline, realByline],
    ] as const) {
      const own = [...bar.classList].filter((name) => /^todou-/.test(name));
      expect(own).not.toEqual([]);
      for (const name of own) expect([...box.classList]).toContain(name);
    }
    for (const container of [ONE_LINE, TWO_BANDS]) {
      const at = { container };
      expect(look.on(row, at)["min-height"]).toBe(
        look.on(real, at)["min-height"],
      );
      expect(look.on(byline, at).display).toBe(
        look.on(realByline as Element, at).display,
      );
    }
    // What stands in them: the title a line high, and the byline opened by the
    // ref (T-952), as high as the status menu that makes a real one's height.
    const two = { container: TWO_BANDS };
    expect(look.on(band.firstElementChild as Element, two)).toMatchObject(
      look.words("h-5.5"),
    );
    expect(look.on(byline.firstElementChild as Element, two)).toMatchObject(
      look.words("h-6"),
    );
    expect(byline.firstElementChild?.classList).toContain(
      "todou-issue-row-ref",
    );
    // That menu is higher under a finger, the title's line is not (T-1114).
    const touch = { ...two, touch: true };
    expect(look.on(band.firstElementChild as Element, touch)).toMatchObject(
      look.words("h-5.5"),
    );
    expect(look.on(byline.firstElementChild as Element, touch)).toMatchObject(
      look.words("h-8"),
    );
    expect(row.closest("ul")?.textContent).toBe("");
  });
});

describe("GroupedIssueList · group load failure (T-376)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("writes a failure on a block, not in red on the group's floor (T-1085)", () => {
    // On a floor with a status's colour in it the red falls to 4.2:1 in
    // several light themes, measured in a browser.
    for (const failure of [
      "li.todou-issue-list-failure",
      ".todou-issue-list-more .orz-load-failure",
    ]) {
      expect(look.of(failure)).toMatchObject(
        look.words("rounded-surface bg-card"),
      );
    }
  });

  it("retries only the group that failed", async () => {
    // Ship's first page 500s; Todo serves. Retry must re-issue exactly
    // the Ship query — the paired Todo request count proves the other
    // group's query was not refetched with it.
    const gets: string[] = [];
    let shipFailing = true;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        const url = new URL(String(input), "http://test");
        gets.push(url.searchParams.get("status") ?? "");
        if (url.searchParams.get("status") === "5" && shipFailing) {
          return new Response("{}", { status: 500 });
        }
        const cursor = url.searchParams.get("cursor") ?? "";
        const pages: Record<string, Record<string, IssueListPageData>> = {
          "5": {
            "": { items: [item(51, "ship one", ship)], next_cursor: null },
          },
          "2": {
            "": { items: [item(21, "todo one", todo)], next_cursor: null },
          },
        };
        const page = pages[url.searchParams.get("status") ?? ""]?.[cursor];
        return page
          ? new Response(JSON.stringify(page), {
              status: 200,
              headers: { "content-type": "application/json" },
            })
          : new Response("{}", { status: 404 });
      }),
    );

    const view = renderWithProviders(
      <GroupedIssueList
        slug="p"
        statuses={statuses}
        counts={{ open: 3, closed: 1, by_status: { "2": 1, "5": 2 } }}
        allLabels={[]}
        search={{}}
      />,
    );
    await view.findByText(/Couldn't load this group/);
    await view.findByText("todo one");
    const todoCallsBefore = gets.filter((s) => s === "2").length;

    shipFailing = false;
    fireEvent.click(view.getByRole("button", { name: "Retry" }));
    await view.findByText("ship one");
    // The failed group's query re-issued; the healthy group's did not.
    expect(gets.filter((s) => s === "5").length).toBe(2);
    expect(gets.filter((s) => s === "2")).toHaveLength(todoCallsBefore);
  });
});

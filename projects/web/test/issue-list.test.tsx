import type { QueryClient } from "@tanstack/react-query";
import {
  act,
  fireEvent,
  render,
  waitFor,
  within,
} from "@testing-library/react";
import type { IssueListPage, Status } from "@todou/shared";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  csvToIds,
  effectiveCategory,
  effectiveSort,
  idsToCsv,
  issueSearchSchema,
  issuesQuery,
  listParams,
  patchIssueStatus,
  toggleId,
} from "../src/api/issues.ts";
import { api } from "../src/api/queries.ts";
import { groupStickyTop } from "../src/components/issue/issue-list-frame.tsx";
import { LabelChip, LabelChips } from "../src/components/issue/label-chip.tsx";
import { StatusPill } from "../src/components/issue/status-pill.tsx";
import { splitLabelName } from "../src/lib/labels.ts";
import { FlatIssueList } from "../src/pages/issue-list.tsx";
import { partOf } from "./orz-part.ts";
import { renderWithProviders, testQueryClient } from "./render.tsx";
import { NO_BORDER, todouLook } from "./todou-look.ts";

const look = await todouLook();

afterEach(() => {
  vi.restoreAllMocks();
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
describe("issueSearchSchema (filter state ↔ URL)", () => {
  it("accepts an empty search", () => {
    expect(issueSearchSchema.parse({})).toEqual({});
  });

  it("keeps csv id lists and coerces assignee", () => {
    const parsed = issueSearchSchema.parse({
      status: "1,2",
      label: "3",
      assignee: "7",
      category: "open",
      sort: "number",
      order: "asc",
      q: "potato",
    });
    expect(parsed.status).toBe("1,2");
    expect(parsed.assignee).toBe(7);
  });

  it("rejects malformed csv", () => {
    expect(issueSearchSchema.safeParse({ status: "1,x" }).success).toBe(false);
  });

  it("survives params the router already read as numbers", () => {
    // `?q=1`, `?status=3`, `?label=5` reach validateSearch as numbers, and a
    // bare z.string() there throws the whole route away (T-189).
    expect(issueSearchSchema.parse({ q: 1 }).q).toBe("1");
    expect(issueSearchSchema.parse({ status: 3 }).status).toBe("3");
    expect(issueSearchSchema.parse({ label: 5 }).label).toBe("5");
  });

  it("accepts the explicit 'all' category", () => {
    expect(issueSearchSchema.parse({ category: "all" }).category).toBe("all");
  });
});

describe("list defaults (open, recently updated)", () => {
  it("defaults to the open category and updated-desc sort", () => {
    expect(effectiveCategory({})).toBe("open");
    expect(effectiveSort({})).toEqual({ sort: "updated", order: "desc" });
    expect(listParams({})).toMatchObject({
      category: "open",
      sort: "updated",
      order: "desc",
    });
  });

  it("keeps explicit choices and maps 'all' to no category param", () => {
    expect(effectiveCategory({ category: "closed" })).toBe("closed");
    expect(listParams({ category: "all" }).category).toBeUndefined();
    expect(listParams({ sort: "number", order: "asc" })).toMatchObject({
      sort: "number",
      order: "asc",
    });
  });
});

describe("csv helpers", () => {
  it("round-trips ids", () => {
    expect(csvToIds("1,2,3")).toEqual([1, 2, 3]);
    expect(csvToIds(undefined)).toBeUndefined();
    expect(idsToCsv([1, 2])).toBe("1,2");
    expect(idsToCsv([])).toBeUndefined();
  });

  it("toggles membership", () => {
    expect(toggleId([1, 2], 2)).toEqual([1]);
    expect(toggleId([1], 3)).toEqual([1, 3]);
  });
});

describe("patchIssueStatus (optimistic cache update)", () => {
  const status = (id: number, name: string): Status => ({
    id,
    name,
    category: "open",
    color: "#123456",
    position: 0,
    is_default: false,
    remind_once: false,
  });

  const page: IssueListPage = {
    items: [
      {
        id: 10,
        number: 1,
        title: "a",
        body_preview: null,
        status: status(1, "Todo"),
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
      },
    ],
    next_cursor: null,
  };

  it("replaces only the targeted issue's status", () => {
    const next = patchIssueStatus(page, 1, status(2, "Done"));
    expect(next.items[0]?.status.name).toBe("Done");
    // Original page is untouched (rollback keeps the snapshot valid).
    expect(page.items[0]?.status.name).toBe("Todo");
  });

  it("leaves other issues alone", () => {
    const next = patchIssueStatus(page, 99, status(2, "Done"));
    expect(next.items[0]?.status.name).toBe("Todo");
  });
});

describe("presentational chips", () => {
  it("renders status name with its glyph", () => {
    const { getByText } = render(
      <StatusPill
        status={{ name: "In Progress", color: "#3b82f6", category: "open" }}
      />,
    );
    expect(getByText("In Progress")).toBeTruthy();
  });

  it("renders label chips with the full name reachable", () => {
    const { getByText } = render(
      <LabelChip label={{ id: 1, name: "bug", color: "#ff0000" }} />,
    );
    expect(getByText("bug")).toBeTruthy();
  });

  it("tints the chip with the label color instead of showing a dot (T-90)", () => {
    const chip = render(
      <LabelChip label={{ id: 1, name: "bug", color: "#ff0000" }} />,
    ).getByTitle("bug");
    // orz's marker draws the colour from the theme's tag colours (T-812).
    expect(partOf(chip, "badge").variant).toBe("marker");
    expect(chip.style.getPropertyValue("--orz-tag-ink")).not.toBe("");
    // A dot would be an element of its own beside the name.
    expect([...chip.querySelectorAll("*")].map((el) => el.textContent)).toEqual(
      ["bug"],
    );
  });

  it("puts a single label's prefix outside the chip, full name in the title (T-715)", () => {
    const { container, getByTitle } = render(
      <LabelChip label={{ id: 1, name: "area:web", color: "#3b82f6" }} />,
    );
    expect(getByTitle("area:web").textContent).toBe("web");
    expect(container.textContent).toBe("area:web");
  });

  it("draws one label exactly as a list of one draws it (T-715)", () => {
    for (const label of [
      { id: 1, name: "area:web", color: "#3b82f6" },
      { id: 2, name: "needs-brainstorm", color: "#a855f7" },
    ]) {
      const one = render(<LabelChip label={label} />).container.innerHTML;
      const list = render(<LabelChips labels={[label]} />).container.innerHTML;
      expect(one).toBe(list);
    }
  });

  it("groups same-prefix labels behind one muted prefix (T-90)", () => {
    const { container, getByTitle, getByText } = render(
      <LabelChips
        labels={[
          { id: 1, name: "area:web", color: "#3b82f6" },
          { id: 2, name: "area:cli", color: "#0ea5e9" },
          { id: 3, name: "needs-brainstorm", color: "#8b5cf6" },
        ]}
      />,
    );
    // one shared "area:" text node, not one per label
    expect(
      [...container.querySelectorAll("span")].filter(
        (n) => n.textContent === "area:",
      ).length,
    ).toBe(1);
    expect(getByTitle("area:web").textContent).toBe("web");
    expect(getByTitle("area:cli").textContent).toBe("cli");
    expect(getByText("needs-brainstorm")).toBeTruthy();
  });

  it("draws labels without a scope before scoped ones (T-996)", () => {
    const { container } = render(
      <LabelChips
        labels={[
          { id: 1, name: "area:web", color: "#3b82f6" },
          { id: 2, name: "urgent", color: "#ef4444" },
          { id: 3, name: "kind:feature", color: "#22c55e" },
          { id: 4, name: "needs-brainstorm", color: "#8b5cf6" },
        ]}
      />,
    );
    expect(
      [...container.querySelectorAll("[title]")].map((n) =>
        n.getAttribute("title"),
      ),
    ).toEqual(["needs-brainstorm", "urgent", "area:web", "kind:feature"]);
  });

  it("draws a status as its glyph and name, with no box (T-798)", () => {
    const pill = render(
      <StatusPill
        status={{ name: "Todo", color: "#3b82f6", category: "open" }}
      />,
    ).container.firstElementChild as Element;
    const drawn = look.on(pill);
    expect(drawn).toMatchObject({
      ...NO_BORDER,
      "padding-left": "0",
      "padding-right": "0",
    });
    expect(drawn).not.toHaveProperty("border-top-left-radius");
    expect(drawn).not.toHaveProperty("background-color");
  });

  it("draws a label chip as orz's Badge that can still truncate (T-798)", () => {
    const chip = render(
      <LabelChip label={{ id: 1, name: "bug", color: "#ff0000" }} />,
    ).getByTitle("bug");
    expect(chip.dataset.slot).toBe("badge");
    const classes = chip.className.split(" ");
    expect(classes).toContain("min-w-0");
    expect(classes).toContain("overflow-clip");
    expect(classes).not.toContain("shrink-0");
    expect(classes).not.toContain("overflow-hidden");
    // The Badge's own text colour would otherwise outrank the label's hue.
    expect(classes).not.toContain("text-foreground");
  });
});

describe("splitLabelName (first-colon split)", () => {
  it("splits a structured name at the first colon", () => {
    expect(splitLabelName("area:web")).toEqual({
      prefix: "area:",
      value: "web",
    });
  });

  it("keeps colon-free names whole", () => {
    expect(splitLabelName("needs-brainstorm")).toEqual({
      prefix: null,
      value: "needs-brainstorm",
    });
  });

  it("only the first colon splits", () => {
    expect(splitLabelName("a:b:c")).toEqual({ prefix: "a:", value: "b:c" });
  });

  it("a leading colon is not a prefix", () => {
    expect(splitLabelName(":x")).toEqual({ prefix: null, value: ":x" });
  });
});

describe("groupStickyTop (offsets follow the measured header)", () => {
  it("stacks the floating toolbar on a one-row header", () => {
    // 1280 wide: header 57, filters on one line at 82.
    expect(groupStickyTop(57, 82, true)).toBe(139);
  });

  it("leaves the toolbar out while it scrolls with the list", () => {
    // Below sm the toolbar is not sticky, so only the header floats — and
    // that is also where the header carries its second row, at 97.
    expect(groupStickyTop(97, 118, false)).toBe(97);
  });

  it("reads the row count off the measurement, not off the breakpoint", () => {
    // T-232 moved the project row to `sm:hidden` and left the toolbar at
    // `sm:sticky`, so a two-row header with a floating toolbar is
    // unreachable at present — the two live on opposite sides of 640. The
    // property is still the one worth pinning: the offsets follow whatever
    // the header measures, so a header that regains a row above `sm` needs
    // no change here.
    expect(groupStickyTop(97, 118, true)).toBe(215);
  });
});

const flatStatus: Status = {
  id: 1,
  name: "Todo",
  category: "open",
  color: "#123456",
  position: 1,
  is_default: true,
  remind_once: false,
};

function flatPage(number: number, title: string): IssueListPage {
  return {
    items: [
      {
        id: number,
        number,
        title,
        body_preview: null,
        status: flatStatus,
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
      },
    ],
    next_cursor: null,
  };
}

function seedFlatRowContext(client: QueryClient) {
  client.setQueryData(["me-prefs"], {
    show_weak_unread: true,
    ref_placement_list: "before",
    ref_placement_board: "own_line",
    ref_placement_detail: "before",
    ref_placement_reference: "before",
    truncate_ref_title: true,
    show_repeated_ref_title: false,
    load_external_images: false,
    html_network_access: false,
  });
  client.setQueryData(["reference-config", "todou"], {
    format: { prefix: "T", history: [] },
    autolinks: [],
  });
}

const flatProps = {
  slug: "todou",
  statuses: [flatStatus],
  allLabels: [],
  search: { category: "all" as const, group: "none" as const },
  typed: "",
};

describe("FlatIssueList · read failures (T-415)", () => {
  it("keeps a cold transient failure through Retry, then replaces it with the list", async () => {
    const first = deferred<IssueListPage>();
    const list = vi.spyOn(api, "listIssues").mockReturnValue(first.promise);
    const client = testQueryClient();
    seedFlatRowContext(client);
    const view = renderWithProviders(<FlatIssueList {...flatProps} />, client);
    expect(await view.findByTestId("issue-list-body-skeleton")).toBeTruthy();
    await act(async () => {
      first.reject(
        Object.assign(new Error("issues unavailable"), { status: 500 }),
      );
    });
    // The title names what failed; the server's words are below it once
    // (T-758).
    const message = await view.findByText("Couldn't load the issues");
    expect(view.getByText("issues unavailable")).toBeTruthy();

    const retry = deferred<IssueListPage>();
    list.mockReturnValue(retry.promise);
    const failure = message.closest('[role="status"]');
    fireEvent.click(
      within(failure as HTMLElement).getByRole("button", { name: "Retry" }),
    );
    await waitFor(() =>
      expect(
        (
          within(failure as HTMLElement).getByRole("button", {
            name: "Retry",
          }) as HTMLButtonElement
        ).disabled,
      ).toBe(true),
    );
    expect(view.getByText(/Couldn't load the issues/)).toBeTruthy();

    await act(async () => {
      retry.resolve(flatPage(42, "Recovered issue"));
    });
    await view.findByText("Recovered issue");
    expect(view.queryByText(/Couldn't load the issues/)).toBeNull();
  });

  it("keeps a cached issue under a transient refresh notice, recovers, and refuses stale content", async () => {
    const search = flatProps.search;
    const cached = flatPage(42, "Cached issue");
    const client = testQueryClient();
    seedFlatRowContext(client);
    client.setQueryData(issuesQuery("todou", search).queryKey, cached);
    const list = vi.spyOn(api, "listIssues").mockResolvedValue(cached);
    const view = renderWithProviders(
      <FlatIssueList {...flatProps} search={search} />,
      client,
    );
    await view.findByText("Cached issue");

    list.mockRejectedValue(
      Object.assign(new Error("issue refresh failed"), { status: 500 }),
    );
    await act(async () => {
      await client.refetchQueries({
        queryKey: issuesQuery("todou", search).queryKey,
      });
    });
    const warning = await view.findByText(/Couldn't refresh the issues/);
    expect(view.getByText("Cached issue")).toBeTruthy();

    list.mockResolvedValue(flatPage(43, "Fresh issue"));
    const notice = warning.closest('[role="status"]');
    fireEvent.click(
      within(notice as HTMLElement).getByRole("button", { name: "Retry" }),
    );
    await view.findByText("Fresh issue");
    expect(view.queryByText(/Couldn't refresh the issues/)).toBeNull();

    list.mockRejectedValue(
      Object.assign(new Error("issues forbidden"), { status: 403 }),
    );
    await act(async () => {
      await client.refetchQueries({
        queryKey: issuesQuery("todou", search).queryKey,
      });
    });
    await view.findByText("Couldn't load the issues");
    expect(view.getByText("issues forbidden")).toBeTruthy();
    expect(view.queryByText("Fresh issue")).toBeNull();
  });

  it("does not show old-filter placeholder rows after the new filter fails", async () => {
    const oldSearch = flatProps.search;
    const nextSearch = { ...oldSearch, status: "2" };
    const client = testQueryClient();
    seedFlatRowContext(client);
    client.setQueryData(
      issuesQuery("todou", oldSearch).queryKey,
      flatPage(42, "Old filter issue"),
    );
    client.setQueryDefaults(issuesQuery("todou", oldSearch).queryKey, {
      staleTime: Infinity,
    });
    const request = deferred<IssueListPage>();
    const list = vi.spyOn(api, "listIssues").mockReturnValue(request.promise);

    function SwitchingList() {
      const [search, setSearch] = useState(oldSearch);
      return (
        <>
          <button type="button" onClick={() => setSearch(nextSearch)}>
            Change filter
          </button>
          <FlatIssueList {...flatProps} search={search} />
        </>
      );
    }
    const view = renderWithProviders(<SwitchingList />, client);
    await view.findByText("Old filter issue");
    fireEvent.click(view.getByRole("button", { name: "Change filter" }));
    await waitFor(() => expect(list).toHaveBeenCalledTimes(1));
    // Previous-filter data is only a loading placeholder, not an answer to
    // the new key. Query core removes it when the new filter fails.
    await act(async () => {
      request.reject(
        Object.assign(new Error("filtered issues unavailable"), {
          status: 500,
        }),
      );
    });
    await view.findByText("Couldn't load the issues");
    expect(view.getByText("filtered issues unavailable")).toBeTruthy();
    expect(view.queryByText("Old filter issue")).toBeNull();
    expect(view.queryByText(/Couldn't refresh the issues/)).toBeNull();
  });
});

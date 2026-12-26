import { formatTimestamp } from "@orz/ui/components/timestamp";
import { act, fireEvent, waitFor, within } from "@testing-library/react";
import {
  type ActivityCard,
  type ActivityDay,
  ActivitySelection,
  MePrefs,
} from "@todou/shared";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { prefsQuery } from "../src/api/prefs.ts";
import { referenceConfigQuery } from "../src/api/references.ts";
import { ActivityCalendar } from "../src/components/activity-calendar/activity-calendar.tsx";
import {
  ActivityCardList,
  type ActivityCardListProps,
} from "../src/components/activity-calendar/activity-card-list.tsx";
import { hasEmptyStateIcon } from "./empty-state.ts";
import { partOf } from "./orz-part.ts";
import { renderWithProviders, testQueryClient } from "./render.tsx";
import { ONE_LINE, TWO_BANDS, todouLook } from "./todou-look.ts";

const look = await todouLook();

/**
 * The server states each cell's instants; fixtures spell out plain UTC ones so
 * a test's own dates stay readable. Only the DST cases below vary them.
 */
function dayBounds(date: string): { start: string; end: string } {
  // Cases that feed deliberately malformed dates still need a parseable pair:
  // the assertion under test is about `date`, not about these.
  const parsed = Date.parse(`${date}T00:00:00Z`);
  if (!Number.isFinite(parsed))
    return {
      start: "2024-01-01T00:00:00.000Z",
      end: "2024-01-02T00:00:00.000Z",
    };
  const next = new Date(parsed + 86_400_000).toISOString().slice(0, 10);
  return { start: `${date}T00:00:00.000Z`, end: `${next}T00:00:00.000Z` };
}

/**
 * The shared row resolves a ref from the project's reference config, the way
 * every other issue list does, so the prefix is seeded per slug rather than
 * carried on each card.
 */
function seedPrefixes(
  client: ReturnType<typeof testQueryClient>,
  prefixes: Record<string, string | null>,
) {
  // The row reads the viewer's ref placement too; seeding it keeps these
  // assertions about the list rather than about an unseeded preferences fetch.
  client.setQueryData(prefsQuery.queryKey, MePrefs.parse({}));
  for (const [slug, prefix] of Object.entries(prefixes)) {
    client.setQueryData(referenceConfigQuery(slug).queryKey, {
      format: { prefix, history: [] },
      autolinks: [],
    });
  }
}

afterEach(() => vi.restoreAllMocks());

// Minimal DTOs: no IssueListItem author, labels, unread state or mutation metadata.
// IDs, issue numbers, project slugs and names deliberately differ.
const alpha: ActivityCard = {
  issue_id: 907,
  number: 42,
  title: "Repair the scheduler",
  body_preview: null,
  project: {
    id: 61,
    slug: "alpha-engine",
    name: "Alpha Engine",
    issue_prefix: "AX",
  },
  status: {
    id: 8,
    name: "In review",
    category: "open",
    color: "#8844cc",
    position: 2,
    is_default: false,
    remind_once: false,
  },
  url: "/projects/alpha-engine/issues/42",
  last_active_at: "2026-07-02T00:30:00Z",
};
const beta: ActivityCard = {
  issue_id: 907,
  number: 42,
  title: "Publish the package",
  body_preview: null,
  project: {
    id: 73,
    slug: "beta-tools",
    name: "Beta Tools",
    issue_prefix: null,
  },
  status: {
    id: 19,
    name: "Done",
    category: "closed",
    color: "#228844",
    position: 4,
    is_default: false,
    remind_once: false,
  },
  url: "/projects/beta-tools/issues/42",
  last_active_at: "2026-07-02T01:45:00Z",
};
const nextCard: ActivityCard = {
  ...alpha,
  issue_id: 155,
  number: 7,
  title: "Document the queue",
  url: "/projects/alpha-engine/issues/7",
};
const selection: ActivitySelection = {
  date: "2026-07-02",
  total: 17,
  items: [alpha, beta],
  next_cursor: "page-2",
  has_more: true,
};

// The real helper owns the router. A stateful child lets updates preserve that
// router and DOM, so identity assertions detect index/number keys and remounts.
function mount(
  overrides: Partial<ActivityCardListProps> = {},
  prefixes: Record<string, string | null> = {
    "alpha-engine": "AX",
    "beta-tools": null,
  },
) {
  const initial: ActivityCardListProps = {
    selection,
    timezone: "UTC",
    today: "2026-09-19",
    onLoadMore: vi.fn(),
    onRetry: vi.fn(),
    ...overrides,
  };
  let setProps: (props: ActivityCardListProps) => void;
  function Harness() {
    const [props, update] = useState(initial);
    setProps = update;
    return <ActivityCardList {...props} />;
  }
  const client = testQueryClient();
  seedPrefixes(client, prefixes);
  const view = renderWithProviders(<Harness />, client);
  return {
    ...view,
    client,
    update: (overrides: Partial<ActivityCardListProps>) =>
      act(() => setProps({ ...initial, ...overrides })),
  };
}

/** The day's total, which the group header draws right after the date. */
function dayTotal(scope: Pick<ReturnType<typeof within>, "getByRole">) {
  return scope.getByRole("heading").nextElementSibling?.textContent;
}

/** The placeholder bars, which no role query can reach. */
function skeletons(container: HTMLElement): HTMLElement[] {
  return Array.from(
    container.querySelectorAll<HTMLElement>('[data-slot="skeleton"]'),
  );
}

// Fixed local wall-clock instants, formatted in the runner's locale. Expectations
// below spell out the timezone conversion independently of the component. The
// time alone, since every row sits under its day's heading (T-864).
function wallTime(iso: string) {
  return formatTimestamp(iso, "time", { timeZone: "UTC" });
}

describe("ActivityCalendar and ActivityCardList shared selection", () => {
  it("agrees on three selected cards and preserves project-local identities on reorder", async () => {
    const shared: ActivitySelection = {
      date: "2026-07-02",
      total: 3,
      items: [alpha, beta, nextCard],
      has_more: false,
      next_cursor: null,
    };
    const days: ActivityDay[] = Array.from({ length: 365 }, (_, index) => {
      const date = new Date(Date.UTC(2026, 0, index + 1))
        .toISOString()
        .slice(0, 10);
      return {
        date,
        ...dayBounds(date),
        state: "recorded",
        count: date === "2026-07-02" ? 3 : 0,
      };
    });
    let updateSelection: (value: ActivitySelection) => void;
    function Combined() {
      const [current, update] = useState(shared);
      updateSelection = update;
      return (
        <>
          <ActivityCalendar
            from="2026-01-01"
            to="2027-01-01"
            days={days}
            selection={current}
            today="2026-09-19"
            onDayChange={vi.fn()}
            onRetry={vi.fn()}
          />
          <ActivityCardList
            selection={current}
            timezone="UTC"
            today="2026-09-19"
            onLoadMore={vi.fn()}
            onRetry={vi.fn()}
          />
        </>
      );
    }
    const view = renderWithProviders(<Combined />);
    const tile = await view.findByRole("button", {
      name: "Jul 2: 3 active cards",
    });
    expect(tile.getAttribute("aria-pressed")).toBe("true");
    // Every active day here has the same count, so there is one level to show
    // and it is the darkest one.
    expect(tile.getAttribute("data-level")).toBe("1");
    expect(look.on(tile)).toMatchObject(look.words("bg-chart-1"));
    const list = within(
      view.getByRole("region", { name: "Selected day activity" }),
    );
    expect(dayTotal(list)).toBe("3");
    expect(list.getAllByRole("listitem")).toHaveLength(3);
    const links = list.getAllByRole("link");
    expect(links.map((link) => link.getAttribute("href"))).toEqual([
      "/projects/alpha-engine/issues/42",
      "/projects/beta-tools/issues/42",
      "/projects/alpha-engine/issues/7",
    ]);
    expect(list.getAllByText("Alpha Engine")).toHaveLength(2);
    expect(list.getAllByText("Beta Tools")).toHaveLength(1);
    act(() => updateSelection({ ...shared, items: [beta, nextCard, alpha] }));
    const reordered = list.getAllByRole("link");
    expect(reordered).toHaveLength(3);
    expect(reordered[0]).toBe(links[1]);
    expect(reordered[1]).toBe(links[2]);
    expect(reordered[2]).toBe(links[0]);
    expect(tile.getAttribute("aria-label")).toBe("Jul 2: 3 active cards");
    expect(
      view.queryByText(/annual|year total|history quality|incomplete/i),
    ).toBeNull();
  });
});

describe("ActivityCardList cards", () => {
  it("renders the minimal DTO in input order with the selected-day total and no invented metadata", async () => {
    expect(ActivitySelection.safeParse(selection).success).toBe(true);
    const fetch = vi.spyOn(globalThis, "fetch");
    const view = mount();
    await view.findByRole("link", { name: alpha.title });
    const cards = view.getAllByRole("listitem");
    expect(cards).toHaveLength(2);
    expect(view.getAllByRole("link").map((link) => link.textContent)).toEqual([
      "Repair the scheduler",
      "Publish the package",
    ]);
    expect(view.getByRole("heading").textContent).toBe("Jul 2");
    // The day is a card, headed by its name and count (T-755), and its rows
    // lie in a groove of their own in it, as the other card lists' (T-1085).
    const header = view
      .getByRole("heading")
      .closest("[data-slot=card-header]") as HTMLElement;
    expect(header.closest("[data-slot=card]")).not.toBeNull();
    const rows = cards[0].closest("[data-slot=list]") as HTMLElement;
    partOf(rows, "list");
    expect(rows.hasAttribute("data-framed")).toBe(true);
    expect(header.closest("[data-slot=card]")?.contains(rows)).toBe(true);
    expect(rows.contains(header)).toBe(false);
    expect(dayTotal(view)).toBe("17");

    // The title, then the byline: the ref, the status, the project icon's
    // glyphs beside its name, then the time — the byline the user page's own
    // card list wears, so that picking a day swaps the rows' contents and not
    // their shape (T-935). A project with no prefix falls back to its
    // initials in the icon.
    expect(cards[0].textContent).toBe(
      `Repair the schedulerAX-42In reviewAXAlpha Engine${wallTime("2026-07-02T00:30:00Z")}`,
    );
    expect(cards[1].textContent).toBe(
      `Publish the package#42DoneBTBeta Tools${wallTime("2026-07-02T01:45:00Z")}`,
    );
    // Both projects' refs measured together: AX-42 is the widest.
    await waitFor(() =>
      expect(
        view.getByRole("list").style.getPropertyValue("--issue-ref-width"),
      ).toBe("5ch"),
    );
    // On a phone the time leaves with the project, so the title keeps the
    // room "Their cards" gives it there; elsewhere every row's time is as
    // wide as the widest this locale writes, so the project stands in one
    // place from row to row (T-864).
    for (const card of cards) {
      const box = card.querySelector("time")?.parentElement;
      expect(box?.classList).toContain("max-sm:hidden");
      expect(
        within(card).getByText(/Engine|Tools/).parentElement?.classList,
      ).toContain("max-sm:hidden");
      expect([box?.dataset.widestAm, box?.dataset.widestPm]).toEqual([
        wallTime("2000-01-01T10:58:00Z"),
        wallTime("2000-01-01T22:58:00Z"),
      ]);
    }
    for (const card of cards) {
      const row = within(card);
      expect(row.getAllByRole("link")).toHaveLength(1);
      expect(row.queryByRole("button")).toBeNull();
      expect(row.queryByRole("checkbox")).toBeNull();
      expect(row.queryByRole("combobox")).toBeNull();
      expect(
        card.querySelector("img, input, select, [draggable=true]"),
      ).toBeNull();
    }
    expect(
      view.queryByText(
        /unread|mark as read|assignee|labels|comments|questions|blocked|spec review/i,
      ),
    ).toBeNull();
    expect(
      view.queryByText(
        /annual|yearly|contributions|history|coverage|completeness/i,
      ),
    ).toBeNull();
    fireEvent.mouseEnter(view.getByRole("link", { name: alpha.title }));
    fireEvent.focus(view.getByRole("link", { name: alpha.title }));
    expect(fetch).not.toHaveBeenCalled();
    // The shared row reads two list-wide things — the viewer's ref placement
    // and each project's ref config — and nothing per card. It looks at each
    // project as well, for the prefix where a page has read it, and never
    // asks (T-1091). Anything else in the cache would mean a row started
    // fetching on its own behalf.
    expect(
      view.client
        .getQueryCache()
        .getAll()
        .map((query) => JSON.stringify(query.queryKey))
        .sort(),
    ).toEqual(
      [
        '["me-prefs"]',
        '["project","alpha-engine"]',
        '["project","beta-tools"]',
        '["reference-config","alpha-engine"]',
        '["reference-config","beta-tools"]',
      ].sort(),
    );
  });

  it("puts the status behind the ref, apart from the project and the time (T-981)", async () => {
    const view = mount();
    await view.findByRole("link", { name: alpha.title });
    for (const [card, ref, name] of [
      [view.getAllByRole("listitem")[0], "AX-42", "In review"],
      [view.getAllByRole("listitem")[1], "#42", "Done"],
    ] as const) {
      const byline = card.lastElementChild as HTMLElement;
      const status = within(card).getByText(name);
      const trailing = card
        .querySelector("time")
        ?.closest(".todou-issue-row-project") as HTMLElement;
      expect(byline.firstElementChild?.textContent).toBe(ref);
      expect(byline.children[1]?.contains(status)).toBe(true);
      // Grey, as the project and the time are: this list only reports.
      for (const container of [ONE_LINE, TWO_BANDS]) {
        expect(look.on(byline.children[1], { container })).toMatchObject(
          look.words("text-muted-foreground"),
        );
      }
      // At the far edge, pushed there on two bands and last on the one line.
      expect(look.on(trailing, { container: TWO_BANDS })).toMatchObject(
        look.words("ml-auto"),
      );
      expect(look.on(trailing, { container: ONE_LINE })).toMatchObject(
        look.words("order-6 shrink-0"),
      );
      expect(trailing.contains(status)).toBe(false);
    }
  });

  it("uses each card's current project identity, prefix and status", async () => {
    const view = mount();
    await view.findByRole("link", { name: alpha.title });
    const [first, second] = view.getAllByRole("listitem");
    expect(within(first).getByText("Alpha Engine")).not.toBeNull();
    expect(within(first).getByText("AX-42")).not.toBeNull();
    expect(within(first).queryByText("Beta Tools")).toBeNull();
    expect(within(first).queryByText("#42")).toBeNull();
    expect(within(second).getByText("Beta Tools")).not.toBeNull();
    expect(within(second).getByText("#42")).not.toBeNull();
    expect(within(second).queryByText("AX-42")).toBeNull();
    // The status's colour is its stake's, drawn in the pill beside its name
    // (T-952).
    const dotOf = (name: HTMLElement) =>
      (name.previousElementSibling as HTMLElement).style.backgroundColor;
    expect(dotOf(within(first).getByText("In review"))).toBe("#8844cc");
    expect(dotOf(within(second).getByText("Done"))).toBe("#228844");
    expect(within(first).queryByText("Done")).toBeNull();
    expect(within(second).queryByText("In review")).toBeNull();

    const moved: ActivityCard = {
      ...alpha,
      number: 9,
      project: { ...beta.project, id: alpha.project.id },
      status: beta.status,
      url: "/projects/beta-tools/issues/9",
    };
    view.update({ selection: { ...selection, items: [moved, beta] } });
    expect(view.getAllByRole("listitem")[0]).toBe(first);
    expect(within(first).getByRole("link").getAttribute("href")).toBe(
      "/projects/beta-tools/issues/9",
    );
    expect(within(first).getByText("Beta Tools")).not.toBeNull();
    // beta-tools has no prefix of its own, so the moved card wears `#`.
    expect(within(first).getByText("#9")).not.toBeNull();
    expect(within(first).getByText("Done")).not.toBeNull();
    expect(within(first).queryByText("Alpha Engine")).toBeNull();
    expect(within(first).queryByText("AX-42")).toBeNull();
    expect(within(first).queryByText("In review")).toBeNull();
  });

  it("preserves issue DOM identity across reordering and appends, even for equal issue numbers", async () => {
    const view = mount();
    const first = await view.findByRole("link", { name: alpha.title });
    const second = view.getByRole("link", { name: beta.title });
    view.update({
      selection: { ...selection, items: [beta, alpha, nextCard] },
    });
    const links = view.getAllByRole("link");
    expect(links).toHaveLength(3);
    expect(links[0]).toBe(second);
    expect(links[1]).toBe(first);
    expect(links[2].textContent).toBe("Document the queue");
    expect(dayTotal(view)).toBe("17");
  });
});

describe("ActivityCardList native navigation", () => {
  it("exposes canonical native hrefs using project slug and issue number", async () => {
    const view = mount();
    const first = await view.findByRole("link", { name: alpha.title });
    const second = view.getByRole("link", { name: beta.title });
    expect(first.tagName).toBe("A");
    expect(first.getAttribute("href")).toBe("/projects/alpha-engine/issues/42");
    expect(second.getAttribute("href")).toBe("/projects/beta-tools/issues/42");
    expect(first.getAttribute("href")).not.toBe("/projects/61/issues/907");
    expect(first.getAttribute("href")).not.toBe(second.getAttribute("href"));
    expect(first.getAttribute("target")).toBeNull();
    expect(first.getAttribute("download")).toBeNull();
  });

  it.each([
    ["Repair the scheduler", "/projects/alpha-engine/issues/42"],
    ["Publish the package", "/projects/beta-tools/issues/42"],
  ])("navigates on ordinary activation of %s", async (title, path) => {
    const view = mount();
    const link = await view.findByRole("link", { name: title });
    expect(view.router.state.location.pathname).toBe("/");
    fireEvent.click(link);
    await waitFor(() => expect(view.router.state.location.pathname).toBe(path));
    expect(view.router.state.location.pathname).not.toBe("/");
  });

  it.each([
    ["Control", "click", { ctrlKey: true }],
    ["Command", "click", { metaKey: true }],
    ["Shift", "click", { shiftKey: true }],
    ["Alt", "click", { altKey: true }],
    ["middle click", "click", { button: 1 }],
    ["auxiliary click", "auxclick", { button: 1 }],
  ] as const)(
    "leaves %s activation to the browser",
    async (_name, type, init) => {
      const view = mount();
      const link = await view.findByRole("link", { name: beta.title });
      const event = new MouseEvent(type, {
        bubbles: true,
        cancelable: true,
        ...init,
      });
      fireEvent(link, event);
      expect(event.defaultPrevented).toBe(false);
      expect(view.router.state.location.pathname).toBe("/");
      expect(link.getAttribute("href")).toBe("/projects/beta-tools/issues/42");
      expect(view.getAllByRole("listitem")).toHaveLength(2);
    },
  );
});

describe("ActivityCardList timestamps", () => {
  it.each([
    ["America/Los_Angeles", "2026-07-02T00:30:00Z", "2026-07-01T17:30:00Z"],
    ["America/Los_Angeles", "2026-01-02T00:30:00Z", "2026-01-01T16:30:00Z"],
    ["Asia/Tokyo", "2026-07-02T00:30:00Z", "2026-07-02T09:30:00Z"],
  ])(
    "displays %s local time for %s and preserves the machine timestamp",
    async (timezone, instant, local) => {
      const view = mount({
        timezone,
        selection: {
          ...selection,
          items: [{ ...alpha, last_active_at: instant }],
        },
      });
      await view.findByRole("link", { name: alpha.title });
      const times = view.container.querySelectorAll("time");
      expect(times).toHaveLength(1);
      expect(times[0].getAttribute("datetime")).toBe(
        new Date(instant).toISOString(),
      );
      expect(times[0].textContent).toBe(wallTime(local));
      expect(times[0].textContent).not.toBe(wallTime(instant));
      expect(times[0].textContent).not.toBe("2026-07-02");
    },
  );

  it("updates the timezone display without changing the stored timestamp or card identity", async () => {
    const view = mount();
    const link = await view.findByRole("link", { name: alpha.title });
    const time = view.getAllByRole("listitem")[0].querySelector("time");
    expect(time?.textContent).toBe(wallTime("2026-07-02T00:30:00Z"));
    view.update({ timezone: "America/Los_Angeles" });
    expect(view.getByRole("link", { name: alpha.title })).toBe(link);
    expect(time?.textContent).toBe(wallTime("2026-07-01T17:30:00Z"));
    expect(time?.textContent).not.toBe(wallTime("2026-07-02T00:30:00Z"));
    expect(time?.getAttribute("datetime")).toBe(
      new Date("2026-07-02T00:30:00Z").toISOString(),
    );
  });
});

describe("ActivityCardList selection and request states", () => {
  it("distinguishes no selection from a recorded empty day", async () => {
    const view = mount({ selection: null });
    await view.findByText("Select a day.");
    expect(view.queryByRole("heading")).toBeNull();
    expect(view.queryByRole("list")).toBeNull();
    expect(view.queryByText("No active cards on Jul 2")).toBeNull();
    view.update({
      selection: {
        ...selection,
        total: 0,
        items: [],
        has_more: false,
        next_cursor: null,
      },
    });
    const empty = view.getByText("No active cards on Jul 2");
    expect(hasEmptyStateIcon(empty)).toBe(true);
    expect(
      partOf(empty.closest("[data-slot=empty-state]"), "empty-state")
        .orientation,
    ).toBe("horizontal");
    expect(dayTotal(view)).toBe("0");
    expect(view.queryByText("Select a day.")).toBeNull();
    expect(view.queryByRole("list")).toBeNull();
    expect(view.queryByRole("button")).toBeNull();
  });

  it("shows initial loading without an empty state or an actionable retry", async () => {
    const onRetry = vi.fn();
    const view = mount({ selection: null, loading: true, onRetry });
    expect((await view.findByRole("status")).textContent).toBe(
      "Loading activity…",
    );
    expect(view.getByRole("region").getAttribute("aria-busy")).toBe("true");
    expect(view.queryByText("Select a day.")).toBeNull();
    expect(view.queryByText("No active cards on Jul 2")).toBeNull();
    expect(view.queryByRole("list")).toBeNull();
    expect(view.queryByRole("button")).toBeNull();
    expect(onRetry).not.toHaveBeenCalled();
    // The group the cards are coming to, drawn in outline. Out of the
    // accessibility tree — it is not a list, and the status line above has
    // already said that something is loading.
    expect(skeletons(view.container).length).toBeGreaterThan(0);
    for (const bar of skeletons(view.container)) {
      expect(bar.closest("[aria-hidden='true']")).not.toBeNull();
    }
    // Its header is the real one's band, so the day lands where it stood, and
    // the rows are in the real rows' groove.
    expect(
      view.container.querySelector(
        "[aria-hidden='true'] > [data-slot=card-header]",
      ),
    ).not.toBeNull();
    expect(
      view.container.querySelectorAll(
        "[aria-hidden='true'] .todou-issue-rows li.todou-issue-row",
      ).length,
    ).toBeGreaterThan(0);
  });

  it("drops the outline rather than the cards it already has", async () => {
    const view = mount();
    const link = await view.findByRole("link", { name: alpha.title });
    expect(skeletons(view.container)).toHaveLength(0);
    // A refresh over cards already on screen keeps them: swapping a list the
    // reader is pointing at for bars is worse than saying nothing.
    view.update({ loading: true });
    expect(view.getByRole("link", { name: alpha.title })).toBe(link);
    expect(skeletons(view.container)).toHaveLength(0);
  });

  it("shows initial failure and calls only the retry callback", async () => {
    const onRetry = vi.fn();
    const onLoadMore = vi.fn();
    const view = mount({
      selection: null,
      error: "Request failed",
      onRetry,
      onLoadMore,
    });
    expect(
      (await view.findByText("Couldn't load activity.")).getAttribute("title"),
    ).toBe("Request failed");
    expect(view.queryByRole("list")).toBeNull();
    expect(view.queryByText("Loading activity…")).toBeNull();
    expect(view.queryByText("Select a day.")).toBeNull();
    expect(view.queryByText("No active cards on Jul 2")).toBeNull();
    expect(onRetry).not.toHaveBeenCalled();
    fireEvent.click(view.getByRole("button", { name: "Retry" }));
    expect(onRetry.mock.calls).toEqual([[]]);
    expect(onLoadMore).not.toHaveBeenCalled();
  });

  it.each(["loading", "loadingMore"] as const)(
    "disables Retry during %s and hides Load more while an error is present",
    async (pending) => {
      const onRetry = vi.fn();
      const onLoadMore = vi.fn();
      const view = mount({
        error: "Request failed",
        [pending]: true,
        onRetry,
        onLoadMore,
      });
      const retry = (await view.findByRole("button", {
        name: "Retry",
      })) as HTMLButtonElement;
      expect(retry.disabled).toBe(true);
      expect(view.queryByRole("button", { name: "Load more" })).toBeNull();
      expect(view.getAllByRole("listitem")).toHaveLength(2);
      expect(view.getByRole("region").getAttribute("aria-busy")).toBe("true");
      fireEvent.click(retry);
      expect(onRetry).not.toHaveBeenCalled();
      expect(onLoadMore).not.toHaveBeenCalled();
    },
  );

  it("keeps existing cards and totals through refresh loading and failure", async () => {
    const view = mount();
    const link = await view.findByRole("link", { name: alpha.title });
    view.update({ loading: true });
    expect(view.getByRole("link", { name: alpha.title })).toBe(link);
    expect(view.getAllByRole("listitem")).toHaveLength(2);
    expect(dayTotal(view)).toBe("17");
    // The shared footer reports progress in its label, not by disabling.
    expect(view.queryByRole("button", { name: "Load more" })).toBeNull();
    expect(view.getByRole("button", { name: "Loading…" })).not.toBeNull();
    view.update({ error: "Refresh failed" });
    expect(
      view.getByText("Couldn't load activity.").getAttribute("title"),
    ).toBe("Refresh failed");
    expect(view.getByRole("link", { name: alpha.title })).toBe(link);
    expect(view.getAllByRole("listitem")).toHaveLength(2);
    expect(dayTotal(view)).toBe("17");
    expect(view.queryByText("Loading activity…")).toBeNull();
    expect(view.queryByRole("button", { name: "Load more" })).toBeNull();
  });

  it("constrains long project names, references and titles to the available width", async () => {
    const title = "LongTitle".repeat(30);
    const name = "LongProject".repeat(30);
    const prefix = "LONG".repeat(30);
    const view = mount(
      {
        selection: {
          ...selection,
          items: [{ ...alpha, title, project: { ...alpha.project, name } }],
        },
      },
      { "alpha-engine": prefix },
    );
    const link = await view.findByRole("link", { name: title });
    const region = view.getByRole("region");
    expect(region.className).toContain("min-w-0");
    expect(region.className).toContain("max-w-full");
    // happy-dom has no layout engine; assert the CSS constraints themselves.
    // The shared row's title is a block in a band that clamps at two lines
    // and breaks a word with no break point anywhere (T-935, T-954); the
    // byline wraps.
    const band = link.parentElement?.parentElement as HTMLElement;
    const two = { container: TWO_BANDS };
    expect(look.on(band, two)).toMatchObject({
      ...look.words("line-clamp-2 wrap-anywhere"),
      ...look.words("overflow-visible"),
    });
    expect(look.on(link, two)).toMatchObject(look.words("block"));
    const byline = link.closest("li")?.lastElementChild as Element;
    expect(look.on(byline, two)).toMatchObject(look.words("flex flex-wrap"));
    // On one line the title clamps itself, and gives way to what follows it.
    const one = { container: ONE_LINE };
    expect(look.on(link, one)).toMatchObject(
      look.words("line-clamp-2 min-w-0"),
    );
    expect(look.on(band, one)).toMatchObject(look.words("wrap-anywhere"));
    // The project is capped rather than shrunk. A trailing group that gave way
    // with the title divided the flexible track between them in proportion,
    // and on a long title that cut `Refract Engine` down to `F`. No `min-w-0`
    // on the name itself: `truncate` brings `overflow-hidden`, which already
    // resolves a flex item's `min-width: auto` to 0.
    const project = view.getByText(name);
    expect(project.className).toContain("truncate");
    expect(project.parentElement?.className).toMatch(/\bmax-w-/);
    expect(project.parentElement?.parentElement?.className).toContain(
      "shrink-0",
    );
    // The ref keeps its own width instead of wrapping; the title gives way.
    expect(view.getByText(`${prefix}-42`).className).toContain(
      "whitespace-nowrap",
    );
  });
});

describe("ActivityCardList pagination", () => {
  it("loads more, retains cards through append loading/error, delegates retry, and appends in order", async () => {
    const onLoadMore = vi.fn();
    const onRetry = vi.fn();
    const view = mount({ onLoadMore, onRetry });
    const first = await view.findByRole("link", { name: alpha.title });
    const second = view.getByRole("link", { name: beta.title });
    expect(onLoadMore).not.toHaveBeenCalled();
    fireEvent.click(view.getByRole("button", { name: "Load more" }));
    expect(onLoadMore.mock.calls).toEqual([[]]);

    view.update({ loadingMore: true });
    expect(view.getByRole("status").textContent).toBe("Loading more activity…");
    expect(view.getByRole("region").getAttribute("aria-busy")).toBe("true");
    expect(view.getAllByRole("link")).toEqual([first, second]);
    expect(dayTotal(view)).toBe("17");
    const pending = view.getByRole("button", { name: "Loading…" });
    // Clickable, but a second request is refused while one is in flight.
    fireEvent.click(pending);
    expect(onLoadMore).toHaveBeenCalledTimes(1);

    view.update({ error: "Page unavailable" });
    expect(
      view.getByText("Couldn't load activity.").getAttribute("title"),
    ).toBe("Page unavailable");
    expect(view.queryByText("Loading more activity…")).toBeNull();
    expect(view.getByRole("region").getAttribute("aria-busy")).toBe("false");
    expect(view.getAllByRole("link")).toEqual([first, second]);
    expect(dayTotal(view)).toBe("17");
    expect(view.queryByText("No active cards on Jul 2")).toBeNull();
    expect(view.queryByRole("button", { name: "Load more" })).toBeNull();
    const retry = view.getByRole("button", {
      name: "Retry",
    }) as HTMLButtonElement;
    expect(retry.disabled).toBe(false);
    fireEvent.click(retry);
    expect(onRetry.mock.calls).toEqual([[]]);
    expect(onLoadMore).toHaveBeenCalledTimes(1);

    view.update({ loadingMore: true, error: "Page unavailable" });
    expect(
      (view.getByRole("button", { name: "Retry" }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
    expect(view.queryByRole("button", { name: "Load more" })).toBeNull();
    expect(view.getAllByRole("link")).toEqual([first, second]);
    view.update({
      selection: {
        ...selection,
        items: [alpha, beta, nextCard],
        has_more: false,
        next_cursor: null,
      },
    });
    const links = view.getAllByRole("link");
    expect(links).toHaveLength(3);
    expect(links[0]).toBe(first);
    expect(links[1]).toBe(second);
    expect(links[2].getAttribute("href")).toBe(
      "/projects/alpha-engine/issues/7",
    );
    expect(dayTotal(view)).toBe("17");
    expect(view.queryByRole("button")).toBeNull();
    expect(view.queryByText("Couldn't load activity.")).toBeNull();
    expect(view.queryByRole("status")).toBeNull();
    expect(onLoadMore).toHaveBeenCalledTimes(1);
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it("offers no pagination when the server says the selection is complete", async () => {
    const onLoadMore = vi.fn();
    const view = mount({
      selection: { ...selection, has_more: false, next_cursor: null },
      onLoadMore,
    });
    await view.findByRole("link", { name: alpha.title });
    expect(view.getAllByRole("listitem")).toHaveLength(2);
    expect(view.queryByRole("button")).toBeNull();
    expect(onLoadMore).not.toHaveBeenCalled();
  });
});
it("announces a refresh without taking a line from the cards", async () => {
  const selection = {
    date: "2026-07-02",
    total: 1,
    items: [alpha],
    has_more: false,
    next_cursor: null,
  };
  const view = renderWithProviders(
    <ActivityCardList
      selection={selection}
      timezone="UTC"
      today="2026-09-19"
      loading
      onLoadMore={vi.fn()}
      onRetry={vi.fn()}
    />,
  );
  await view.findByRole("link", { name: alpha.title });
  // The progress report belongs to the screen reader; a visible line would
  // push the row the reader is pointing at down the page on every refresh.
  expect(view.getByRole("status").className).toContain("sr-only");
});

import { formatTimestamp } from "@orz/ui/components/timestamp";
import { fireEvent, waitFor, within } from "@testing-library/react";
import type {
  AgentContext,
  TimelineComment,
  TimelineEvent,
  TimelineItem,
  TimelinePage,
  UserRef,
} from "@todou/shared";
import { DEFAULT_REFERENCE_CONFIG } from "@todou/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Timeline } from "../src/components/timeline/timeline.tsx";
import { renderWithProviders, testQueryClient } from "./render.tsx";

/**
 * One head for what an author did in a row (T-1161), as the timeline draws
 * it: who names the author, what each item says of the time, and that being
 * in a run is nothing an item is mounted anew for.
 */

const person = (id: number, name: string, kind: UserRef["kind"]): UserRef => ({
  id,
  login: name.toLowerCase(),
  display_name: name,
  kind,
  avatar_url: null,
  owner: null,
});
const alice = person(1, "Alice", "human");
const bot = person(2, "Bot", "machine");
const session: AgentContext = {
  agent: "claude-code",
  model: "claude-opus-5-6",
  session_id: "s-1",
};
const at = (time: string) => `2026-12-28T${time}:00.000Z`;

const says = (id: number, author: UserRef, time: string, more = {}) =>
  ({
    type: "comment",
    id,
    author,
    body: `words ${id}`,
    component: null,
    agent_context: author === bot ? session : null,
    created_at: at(time),
    edited_at: null,
    resolved_at: null,
    hidden_at: null,
    ...more,
  }) as TimelineComment;
const does = (
  id: number,
  actor: UserRef,
  time: string,
  event_type: TimelineEvent["event_type"],
  payload = {},
) =>
  ({
    type: "event",
    id,
    event_type,
    actor,
    payload,
    agent_context: actor === bot ? session : null,
    created_at: at(time),
  }) as TimelineEvent;

/** Alice asks; the bot takes the card, says so twice; Alice thanks it. */
const EXCHANGE: TimelineItem[] = [
  says(1, alice, "01:00"),
  does(1, bot, "01:02", "title_changed", { from: "a", to: "b" }),
  says(2, bot, "01:09", { kind: "action", body: "is reading." }),
  says(3, bot, "01:20"),
  says(4, bot, "01:21"),
  says(5, alice, "01:22"),
];

function open(items: TimelineItem[], width = 1024) {
  const page: TimelinePage = {
    items,
    prev_cursor: null,
    next_cursor: null,
    total_count: items.length,
  };
  vi.stubGlobal("fetch", async (input: string | URL | Request) => {
    const url = String(input instanceof Request ? input.url : input);
    if (url.includes("/references/config")) {
      return Response.json(DEFAULT_REFERENCE_CONFIG);
    }
    if (url.includes("/questions")) {
      return Response.json({ items: [], open: 0 });
    }
    return Response.json(url.includes("/timeline") ? page : []);
  });
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: width >= Number(/min-width: (\d+)px/.exec(query)?.[1] ?? Infinity),
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
  }));
  const client = testQueryClient();
  const view = renderWithProviders(
    <Timeline
      slug="p"
      issueNumber={19}
      pendingComments={[]}
      viewer={{ id: 1, role: "admin" }}
    />,
    client,
  );
  const list = () => view.getByTestId("timeline-scroll");
  const ready = async () => {
    await view.findByTestId("timeline-scroll");
    await waitFor(() =>
      expect(list().querySelector("[data-unfilled]")).toBeNull(),
    );
  };
  return {
    ...view,
    client,
    page,
    ready,
    list,
    heads: () => [...list().querySelectorAll<HTMLElement>("[data-run-head]")],
    unit: (key: string) => {
      const unit = list().querySelector<HTMLElement>(`[data-unit="${key}"]`);
      if (!unit) throw new Error(`no unit ${key}`);
      return unit;
    },
  };
}

const times = (el: HTMLElement) =>
  [...el.querySelectorAll("time")].map((t) => t.textContent);
const long = (time: string) => formatTimestamp(at(time));
const short = (time: string) => formatTimestamp(at(time), "time");

afterEach(() => vi.unstubAllGlobals());

describe("the head of a run, beside a groove", () => {
  it("stands once for each run, over the rows the run takes", async () => {
    const page = open(EXCHANGE);
    await page.ready();
    expect(page.list().dataset.form).toBe("groove");
    // A row to each item, and no box round the ones of a run.
    expect(page.list().style.gridTemplateRows).toBe("repeat(6, auto)");
    expect(page.heads().map((head) => head.style.gridRow)).toEqual([
      "1 / 2",
      "2 / 6",
      "6 / 7",
    ]);
    // Before what it is the head of.
    const [, second] = page.heads();
    expect(second?.nextElementSibling).toBe(page.unit("event-1"));
  });

  it("comes to a point for an agent, and is round for a person", async () => {
    const page = open(EXCHANGE);
    await page.ready();
    expect(
      page
        .heads()
        .map(
          (head) =>
            head.querySelector(".todou-timeline-run-groove--shape-hexagon") !==
            null,
        ),
    ).toEqual([false, true, false]);
  });

  it("leaves the name to the first item, and the day with it", async () => {
    const page = open(EXCHANGE);
    await page.ready();
    const name = (key: string) =>
      page.unit(key).querySelector(".todou-user-chip-name")?.textContent;
    expect(
      ["event-1", "comment-2", "comment-3", "comment-4"].map(name),
    ).toEqual(["Bot", undefined, undefined, undefined]);
    expect(
      within(page.unit("event-1")).getByTestId("agent-context-badge"),
    ).toBeTruthy();
    expect(times(page.unit("event-1"))).toEqual([long("01:02")]);
    expect(times(page.unit("comment-2"))).toEqual([short("01:09")]);
    expect(times(page.unit("comment-4"))).toEqual([short("01:21")]);
    // The avatar is the groove's.
    expect(page.unit("event-1").querySelector(".orz-avatar")).toBeNull();
    expect(page.unit("comment-1").querySelector(".orz-avatar")).toBeNull();
  });

  it("says the day again on what follows midnight, and there alone", async () => {
    // The reader's own midnight, wherever the tests run.
    const midnight = new Date(2026, 11, 28).getTime();
    const near = (id: number, minutes: number) =>
      says(id, alice, "00:00", {
        created_at: new Date(midnight + minutes * 60_000).toISOString(),
      });
    const page = open([near(1, -20), near(2, -10), near(3, 5), near(4, 6)]);
    await page.ready();
    expect(page.heads()).toHaveLength(1);
    const written = (
      id: number,
      minutes: number,
      format: "time" | "datetime",
    ) =>
      expect(times(page.unit(`comment-${id}`))).toEqual([
        formatTimestamp(midnight + minutes * 60_000, format),
      ]);
    written(2, -10, "time");
    written(3, 5, "datetime");
    written(4, 6, "time");
  });

  it("keeps what a comment without a head may be asked", async () => {
    const page = open(EXCHANGE);
    await page.ready();
    const item = page.unit("comment-4");
    const reach = within(item).getByTestId("comment-reach");
    expect(
      within(reach).getByText("#comment-4").closest("a")?.getAttribute("href"),
    ).toContain("/projects/p/issues/19#comment-4");
    // Alice's own by role: the pencil comes out with the id.
    expect(within(reach).getByLabelText("edit comment")).toBeTruthy();
    const corner = within(item).getByTestId("comment-corner");
    expect(corner.querySelector("time")?.closest("a")).not.toBeNull();
    fireEvent.keyDown(within(corner).getByLabelText("comment actions"), {
      key: "Enter",
    });
    // Shown at every width: out of a pointer's reach the menu has it alone.
    const edit = await page.findByRole("menuitem", { name: "Edit" });
    expect(edit.className).not.toContain("sm:hidden");
  });

  it("does not mount an item anew as its run is cut in two and joined", async () => {
    const page = open(EXCHANGE);
    await page.ready();
    const kept = page.unit("comment-4");
    const key = ["timeline", "p", 19];
    const hide = (hidden: boolean) => {
      page.page.items = EXCHANGE.map((item) =>
        item.type === "comment" && item.id === 3
          ? { ...item, hidden_at: hidden ? at("02:00") : null }
          : item,
      );
      return page.client.invalidateQueries({ queryKey: key });
    };
    await hide(true);
    await waitFor(() => expect(page.heads()).toHaveLength(4));
    // It is the first of its run now, and says whose it is.
    expect(kept.querySelector(".todou-user-chip-name")?.textContent).toBe(
      "Bot",
    );
    expect(page.unit("comment-4")).toBe(kept);
    await hide(false);
    await waitFor(() => expect(page.heads()).toHaveLength(3));
    expect(page.unit("comment-4")).toBe(kept);
    expect(kept.querySelector(".todou-user-chip-name")).toBeNull();
  });
});

describe("the head of a run, as a strip", () => {
  it("has the author and how long the run took, and no item names them", async () => {
    const page = open(EXCHANGE, 390);
    await page.ready();
    expect(page.list().dataset.form).toBe("strip");
    const [, strip] = page.heads();
    expect(strip?.querySelector(".todou-user-chip-name")?.textContent).toBe(
      "Bot",
    );
    expect(
      within(strip as HTMLElement).getByTestId("agent-context-badge"),
    ).toBeTruthy();
    const span = strip?.querySelector(".todou-timeline-run-span");
    expect(
      [...(span?.querySelectorAll("time") ?? [])].map((t) =>
        t.getAttribute("datetime"),
      ),
    ).toEqual([at("01:02"), at("01:21")]);
    for (const key of ["event-1", "comment-2", "comment-3", "comment-4"]) {
      expect(page.unit(key).querySelector(".todou-user-chip")).toBeNull();
    }
    // Not even the first: the strip has the day.
    expect(times(page.unit("event-1"))).toEqual([short("01:02")]);
  });

  it("writes one time where a run began and ended in the same minute", async () => {
    const page = open([says(1, alice, "01:00")], 390);
    await page.ready();
    const span = page.heads()[0]?.querySelector(".todou-timeline-run-span");
    expect(span?.textContent).toBe(long("01:00"));
  });
});

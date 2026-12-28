import { formatTimestamp } from "@orz/ui/components/timestamp";
import {
  act,
  fireEvent,
  render,
  waitFor,
  within,
} from "@testing-library/react";
import type {
  AgentContext,
  TimelineComment,
  TimelineEvent,
  TimelineItem,
  TimelinePage,
  UserRef,
} from "@todou/shared";
import { DEFAULT_REFERENCE_CONFIG } from "@todou/shared";
import { useRef } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Timeline } from "../src/components/timeline/timeline.tsx";
import {
  standing,
  useRunHeads,
} from "../src/components/timeline/use-run-heads.ts";
import { renderWithProviders, testQueryClient } from "./render.tsx";

/**
 * One head for what an author did in a row (T-1161), as the timeline draws
 * it: who names the author, what each item says of the time, the line that
 * joins them, and that being in a run is nothing an item is mounted anew for.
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

function open(items: TimelineItem[]) {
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
    heads: () => [
      ...list().querySelectorAll<HTMLElement>(
        "[data-run-head]:not([data-stand-in])",
      ),
    ],
    standIns: () => [
      ...list().querySelectorAll<HTMLElement>("[data-run-head][data-stand-in]"),
    ],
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

const nameIn = (el: Element | undefined) =>
  el?.querySelector(".todou-user-chip-name")?.textContent;

describe("the head of a run", () => {
  it("stands over a run that starts with a row, as long as the run is", async () => {
    const page = open(EXCHANGE);
    await page.ready();
    // A row to each item, and no box round the ones of a run.
    expect(page.list().style.gridTemplateRows).toBe("repeat(6, auto)");
    const heads = page.heads();
    expect(heads.map((head) => head.style.gridRow)).toEqual(["2 / 6"]);
    // Before what it is the head of.
    expect(heads[0]?.nextElementSibling).toBe(page.unit("event-1"));
  });

  it("has the author and how long the run took, and no item names them", async () => {
    const page = open(EXCHANGE);
    await page.ready();
    const [strip] = page.heads();
    expect(nameIn(strip)).toBe("Bot");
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
    // Not even the first says the day: the strip does.
    expect(times(page.unit("event-1"))).toEqual([short("01:02")]);
    expect(times(page.unit("comment-4"))).toEqual([short("01:21")]);
  });

  it("writes one time where a run began and ended in the same minute", async () => {
    const page = open([
      does(1, alice, "01:00", "title_changed", { from: "a", to: "b" }),
      says(1, alice, "01:00"),
    ]);
    await page.ready();
    const span = page.heads()[0]?.querySelector(".todou-timeline-run-span");
    expect(span?.textContent).toBe(long("01:00"));
  });

  it("leaves a run that starts with a comment the head that comment has", async () => {
    const page = open([
      says(1, alice, "01:00"),
      does(1, alice, "01:01", "title_changed", { from: "a", to: "b" }),
      says(2, alice, "01:02"),
    ]);
    await page.ready();
    expect(page.heads()).toEqual([]);
    expect(
      ["comment-1", "event-1", "comment-2"].map(page.unit).map(nameIn),
    ).toEqual(["Alice", undefined, undefined]);
    expect(times(page.unit("comment-1"))).toEqual([long("01:00")]);
    expect(times(page.unit("event-1"))).toEqual([short("01:01")]);
    // They go on from the card, without the room a strip takes over them.
    expect(page.unit("event-1").dataset.runMark).toBe("icon");
    expect(page.unit("comment-1").dataset.runStarts).toBeUndefined();
  });

  it("stands in for a comment's own head, over all that comes after it", async () => {
    const page = open([
      says(1, alice, "01:00"),
      does(1, alice, "01:01", "title_changed", { from: "a", to: "b" }),
      says(2, bot, "01:02"),
      does(2, alice, "01:03", "title_changed", { from: "b", to: "c" }),
    ]);
    await page.ready();
    const standIns = page.standIns();
    // A comment alone has one as well; a row of one line has nothing to follow.
    expect(standIns.map((head) => head.style.gridRow)).toEqual([
      "1 / 3",
      "3 / 4",
    ]);
    const [first, second] = standIns as [HTMLElement, HTMLElement];
    expect(nameIn(first)).toBe("Alice");
    expect(nameIn(second)).toBe("Bot");
    for (const head of standIns) {
      // A copy: the card has the same, for a screen reader and the keyboard.
      expect(head.getAttribute("aria-hidden")).toBe("true");
      const stops = [...head.querySelectorAll<HTMLElement>("a, button")];
      expect(stops.length).toBeGreaterThan(0);
      expect(stops.every((el) => el.tabIndex === -1)).toBe(true);
    }
    // What a strip may stand over lands clear of it: all but the card itself.
    expect(page.unit("comment-1").dataset.runHeaded).toBeUndefined();
    expect(page.unit("event-1").dataset.runHeaded).toBe("");
  });

  it("is not drawn for one thing alone, which says it all itself", async () => {
    const page = open([
      does(1, alice, "01:00", "title_changed", { from: "a", to: "b" }),
      does(2, bot, "01:01", "title_changed", { from: "b", to: "c" }),
      says(3, alice, "01:02"),
      says(4, bot, "01:03", { kind: "action", body: "is reading." }),
    ]);
    await page.ready();
    expect(page.heads()).toEqual([]);
    const units = ["event-1", "event-2", "comment-3", "comment-4"].map(
      page.unit,
    );
    expect(units.map(nameIn)).toEqual(["Alice", "Bot", "Alice", "Bot"]);
    for (const unit of units) {
      expect(unit.querySelector(".orz-avatar")).not.toBeNull();
      // No line where there is nothing to join.
      expect(unit.dataset.runMark).toBeUndefined();
    }
    expect(times(page.unit("event-2"))).toEqual([long("01:01")]);
    expect(
      within(page.unit("event-2")).getByTestId("agent-context-badge"),
    ).toBeTruthy();
    // Rows of one line stand as a list; a card keeps its distance.
    expect(units.map((unit) => "close" in unit.dataset)).toEqual([
      true,
      false,
      false,
      false,
    ]);
  });

  it("says the day again on what follows midnight, and there alone", async () => {
    // The reader's own midnight, wherever the tests run.
    const midnight = new Date(2026, 11, 28).getTime();
    const moment = (minutes: number) =>
      new Date(midnight + minutes * 60_000).toISOString();
    const near = (id: number, minutes: number) =>
      says(id, alice, "00:00", { created_at: moment(minutes) });
    const page = open([
      {
        ...does(1, alice, "00:00", "title_changed", { from: "a", to: "b" }),
        created_at: moment(-20),
      },
      near(2, -10),
      near(3, 5),
      near(4, 6),
    ]);
    await page.ready();
    expect(page.heads()).toHaveLength(1);
    const written = (
      key: string,
      minutes: number,
      format: "time" | "datetime",
    ) =>
      expect(times(page.unit(key))).toEqual([
        formatTimestamp(midnight + minutes * 60_000, format),
      ]);
    written("event-1", -20, "time");
    written("comment-2", -10, "time");
    written("comment-3", 5, "datetime");
    written("comment-4", 6, "time");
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
    await waitFor(() => expect(nameIn(kept)).toBe("Bot"));
    expect(page.unit("comment-4")).toBe(kept);
    expect(page.heads().map((head) => head.style.gridRow)).toEqual(["2 / 4"]);
    await hide(false);
    await waitFor(() => expect(nameIn(kept)).toBeUndefined());
    expect(page.unit("comment-4")).toBe(kept);
    expect(page.heads().map((head) => head.style.gridRow)).toEqual(["2 / 6"]);
  });
});

describe("the strips that are past where they start", () => {
  /** A run `long`, whose strip a title `line` down the window holds. */
  const run = (top: number, long: number, line: number) => {
    const place = document.createElement("div");
    const strip = document.createElement("div");
    place.append(strip);
    const height = 32;
    const held = Math.min(Math.max(top, line), top + long - height);
    place.getBoundingClientRect = () => new DOMRect(0, top, 100, long);
    strip.getBoundingClientRect = () => new DOMRect(0, held, 100, height);
    return place;
  };

  it("are those of the runs above the title's foot", () => {
    const line = 90;
    const at = (...tops: number[]) =>
      standing(tops.map((top) => run(top, 200, line)));
    expect(at()).toBe(0);
    // At the title and not under it, a card's own head is there to be read.
    expect(at(90, 300, 510)).toBe(0);
    expect(at(89, 299, 509)).toBe(1);
    // Long gone by, each stands at the foot of its run.
    expect(at(-900, -600, -300, -100, 150)).toBe(4);
  });
});

describe("the fade under what is pinned", () => {
  const LINE = 90;
  const LONG = 200;
  /** Two runs, 300px and 520px down the page, the second of a comment's. */
  const TOPS = [300, 520];
  let down = 0;

  function Page() {
    const list = useRef<HTMLDivElement>(null);
    const title = useRef<HTMLDivElement>(null);
    useRunHeads(list, title);
    return (
      <>
        <div ref={title} data-testid="title" data-at={LINE} />
        <div ref={list}>
          {TOPS.map((top, i) => (
            <div
              key={top}
              data-run-head=""
              data-stand-in={i === 1 ? "" : undefined}
              data-top={top}
            >
              <div data-strip={top}>
                <span />
                <div data-testid={`strip-${i}`} />
              </div>
            </div>
          ))}
        </div>
      </>
    );
  }

  const open = () => {
    down = 0;
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(
      function (this: Element) {
        const { at, top, strip } = (this as HTMLElement).dataset;
        if (at !== undefined) return new DOMRect(0, Number(at), 100, 0);
        if (top !== undefined)
          return new DOMRect(0, Number(top) - down, 100, LONG);
        const own = Number(strip ?? 0) - down;
        return new DOMRect(
          0,
          Math.min(Math.max(own, LINE), own + LONG - 32),
          100,
          32,
        );
      },
    );
    vi.stubGlobal("requestAnimationFrame", (run: () => void) => {
      run();
      return 1;
    });
    const view = render(<Page />);
    const strength = (id: string) => Number(view.getByTestId(id).style.opacity);
    return {
      to: (y: number) => {
        down = y;
        act(() => {
          window.dispatchEvent(new Event("scroll"));
        });
        return ["title", "strip-0", "strip-1"].map(strength);
      },
    };
  };
  afterEach(() => vi.restoreAllMocks());

  it("comes with what goes under a strip, and is none where nothing does", () => {
    const page = open();
    // The first strip at its place, right under the title: nothing under it.
    expect(page.to(300 - LINE)).toEqual([1, 0, 0]);
    expect(page.to(300 - LINE + 5)).toEqual([1, 0.25, 0]);
    expect(page.to(300 - LINE + 20)).toEqual([1, 1, 0]);
    expect(page.to(300 - LINE + 90)).toEqual([1, 1, 0]);
    expect(page.to(0)).toEqual([1, 0, 0]);
  });

  it("leaves a card's own head as it is while the strip takes its place", () => {
    const page = open();
    const near = (by: number) => page.to(520 - LINE - by);
    expect(near(40)[0]).toBe(1);
    expect(near(10)[0]).toBe(0.5);
    // At one place, neither is over the name.
    expect(near(0)).toEqual([0, 1, 0]);
    expect(near(-1)).toEqual([1, 1, 0.05]);
    expect(near(-20)).toEqual([1, 1, 1]);
  });
});

import { act, fireEvent, render, screen, within } from "@testing-library/react";
import type { ActivityDay, ActivitySelection } from "@todou/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ActivityCalendar,
  type ActivityCalendarProps,
} from "../src/components/activity-calendar/activity-calendar.tsx";
import { ActivityCalendarSkeleton } from "../src/components/page-skeleton.tsx";
import { activityDateLabel } from "../src/lib/activity-calendar-search.ts";
import type { InsightsLink } from "../src/lib/insights-selection.ts";
import { hasEmptyStateIcon } from "./empty-state.ts";
import { partOf } from "./orz-part.ts";
import { todouLook } from "./todou-look.ts";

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

// Fixture generation uses UTC Date; the component uses integer Gregorian
// geometry. Explicit weekday/leap/count oracles below do not copy its formula.
// Omit over a union has to distribute, or every variant collapses into one
// object whose `state` is the union and whose `count` is `number | null`.
type WithoutBounds<T> = T extends unknown ? Omit<T, "start" | "end"> : never;
type DayOverride = WithoutBounds<ActivityDay>;

function daysFor(year = 2024, overrides: DayOverride[] = []): ActivityDay[] {
  const date = new Date(`${String(year).padStart(4, "0")}-01-01T00:00:00Z`);
  const days: ActivityDay[] = [];
  while (date.getUTCFullYear() === year) {
    const key = date.toISOString().slice(0, 10);
    const day: DayOverride = overrides.find((entry) => entry.date === key) ?? {
      date: key,
      state: "recorded",
      count: 0,
    };
    days.push({ ...day, ...dayBounds(key) } as ActivityDay);
    date.setUTCDate(date.getUTCDate() + 1);
  }
  return days;
}

function selected(date: string): ActivitySelection {
  return { date, total: 876543, items: [], has_more: false, next_cursor: null };
}

/** A calendar year is just one window the component can be handed. */
function windowOf(year: number): { from: string; to: string } {
  const pad = (value: number) => String(value).padStart(4, "0");
  return { from: `${pad(year)}-01-01`, to: `${pad(year + 1)}-01-01` };
}

function props(
  overrides: Partial<ActivityCalendarProps> = {},
): ActivityCalendarProps {
  return {
    ...windowOf(2024),
    days: daysFor(),
    selection: selected("2024-01-10"),
    today: "2026-09-18",
    onDayChange: vi.fn(),
    onRetry: vi.fn(),
    ...overrides,
  };
}

/** The section owns no focusable control besides its dates any more. */
function Outside({ ...rest }: ActivityCalendarProps) {
  return (
    <>
      <ActivityCalendar {...rest} />
      <button type="button">elsewhere</button>
    </>
  );
}

/** A date's cell, found by its date: its name is written for people ("Jan 10, 2024"). */
function tile(date: string): HTMLButtonElement {
  const cell = document.querySelector<HTMLButtonElement>(
    `button[data-date="${date}"]`,
  );
  if (!cell) throw new Error(`no cell for ${date}`);
  return cell;
}

function focus(date: string) {
  act(() => tile(date).focus());
}

function tabStops(container: HTMLElement) {
  return Array.from(
    container.querySelectorAll<HTMLButtonElement>("button[data-date]"),
  )
    .filter((button) => button.tabIndex === 0)
    .map((button) => button.dataset.date);
}

describe("ActivityCalendar dates and counts", () => {
  it.each([
    [2024, 366, true],
    [2025, 365, false],
    [1900, 365, false],
    [2000, 366, true],
    [1, 365, false],
  ])(
    "renders exactly year %i (%i days), including Gregorian leap rules",
    (year, count, leap) => {
      const prefix = String(year).padStart(4, "0");
      const { container } = render(
        <ActivityCalendar
          {...props({
            ...windowOf(year),
            days: daysFor(year),
            selection: null,
          })}
        />,
      );
      const buttons = container.querySelectorAll("button[data-date]");
      expect(buttons.length).toBe(count);
      expect(buttons[0]?.getAttribute("data-date")).toBe(`${prefix}-01-01`);
      expect(buttons[count - 1]?.getAttribute("data-date")).toBe(
        `${prefix}-12-31`,
      );
      expect(
        container.querySelector(`[data-date="${prefix}-02-29"]`) !== null,
      ).toBe(leap);
      expect(
        container.querySelector(`[data-date="${year + 1}-01-01"]`),
      ).toBeNull();
    },
  );

  it("places Monday first, weeks in columns, and month labels over the right week", () => {
    render(
      <ActivityCalendar
        {...props({ ...windowOf(2026), days: daysFor(2026), selection: null })}
      />,
    );
    // January 1, 2026 is Thursday, January 5 is the next Monday.
    expect(tile("2026-01-01").parentElement?.style.gridRow).toBe("5");
    expect(tile("2026-01-01").parentElement?.style.gridColumn).toBe("2");
    expect(tile("2026-01-04").parentElement?.style.gridRow).toBe("8");
    expect(tile("2026-01-05").parentElement?.style.gridRow).toBe("2");
    expect(tile("2026-01-05").parentElement?.style.gridColumn).toBe("3");
    expect(screen.getByText("Jan").style.gridColumn).toBe("2 / span 3");
    expect(screen.getByText("Feb").style.gridColumn).toBe("6 / span 3");
    const group = screen.getByRole("group", {
      name: "Activity dates Jan 1 to Dec 31",
    });
    // Fluid week columns over a floor, and rows that follow the square cells.
    expect(group.style.gridTemplateColumns).toBe(
      "2.5rem repeat(53, minmax(var(--activity-cell-min), 1fr))",
    );
    expect(group.style.gridTemplateRows).toBe("1rem repeat(7, auto)");
  });

  it("spreads levels and the legend from zero to the largest count on screen", () => {
    const counts = [0, 1, 2, 3, 4, 5, 6, 7, 8];
    const days = daysFor(
      2024,
      counts.map((count, index) => ({
        date: `2024-01-0${index + 1}`,
        state: "recorded",
        count,
      })),
    );
    const { container } = render(<ActivityCalendar {...props({ days })} />);
    const expected = ["0", "1", "1", "2", "2", "3", "3", "4", "4"];
    counts.forEach((count, index) => {
      const button = tile(`2024-01-0${index + 1}`);
      expect(button.dataset.level).toBe(expected[index]);
      expect(button.getAttribute("aria-label")).toBe(
        `Jan ${index + 1}, 2024: ${count} active ${count === 1 ? "card" : "cards"}`,
      );
    });
    expect(tile("2024-01-08").className).toBe(tile("2024-01-09").className);
    expect(tile("2024-01-03").className).not.toBe(tile("2024-01-04").className);
    expect(
      within(screen.getByRole("list", { name: "Active cards per day" }))
        .getAllByRole("listitem")
        .map((item) => item.textContent),
    ).toEqual(["0", "1–2", "3–4", "5–6", "7–8"]);
    expect(container.textContent).not.toMatch(
      /876543|annual|year total|incomplete|history quality/i,
    );
  });

  it("cuts the ramp at quartiles of the counts, not of the range", () => {
    // One loud day against a run of quiet ones. Cutting 0..40 into four would
    // put every count below 10 — all seven ordinary days — in one bucket.
    const counts = [1, 1, 1, 1, 2, 3, 10, 40];
    const days = daysFor(
      2024,
      counts.map((count, index) => ({
        date: `2024-01-0${index + 1}`,
        state: "recorded" as const,
        count,
      })),
    );
    render(<ActivityCalendar {...props({ days })} />);
    expect(
      within(screen.getByRole("list", { name: "Active cards per day" }))
        .getAllByRole("listitem")
        .map((item) => item.textContent),
    ).toEqual(["0", "1", "2–3", "4–40"]);
    // The quiet days keep the lightest swatch, and the two loud ones separate
    // from them instead of sharing it.
    expect(tile("2024-01-01").dataset.level).toBe("1");
    expect(tile("2024-01-05").dataset.level).toBe("2");
    expect(tile("2024-01-06").dataset.level).toBe("2");
    expect(tile("2024-01-07").dataset.level).toBe("3");
    expect(tile("2024-01-08").dataset.level).toBe("3");
  });

  it("reaches the darkest swatch on a quiet project instead of stopping at a fixed 10+", () => {
    const days = daysFor(
      2024,
      [0, 1, 2].map((count, index) => ({
        date: `2024-01-0${index + 1}`,
        state: "recorded" as const,
        count,
      })),
    );
    render(<ActivityCalendar {...props({ days })} />);
    expect(
      within(screen.getByRole("list", { name: "Active cards per day" }))
        .getAllByRole("listitem")
        .map((item) => item.textContent),
    ).toEqual(["0", "1", "2"]);
    expect(look.on(tile("2024-01-03"))).toMatchObject(look.words("bg-chart-1"));
  });

  it("leaves future and not_applicable disabled without a fake zero or a level", () => {
    const p = props({
      days: daysFor(2024, [
        { date: "2024-01-01", state: "not_applicable", count: null },
        { date: "2024-01-02", state: "future", count: null },
      ]),
    });
    render(<ActivityCalendar {...p} />);
    for (const date of ["2024-01-01", "2024-01-02"]) {
      expect(tile(date).disabled).toBe(true);
      expect(tile(date).tabIndex).toBe(-1);
      expect(tile(date).hasAttribute("data-level")).toBe(false);
      expect(tile(date).getAttribute("aria-label")).not.toMatch(/0 active/);
      fireEvent.click(tile(date));
    }
    expect(tile("2024-01-01").getAttribute("aria-label")).toBe(
      "Jan 1, 2024: Not applicable",
    );
    expect(tile("2024-01-02").getAttribute("aria-label")).toBe(
      "Jan 2, 2024: Future date",
    );
    // The outline of a day to come, without the ground of a day that was.
    expect(look.on(tile("2024-01-02"))).toMatchObject(
      look.words("border border-hairline bg-transparent opacity-50"),
    );
    expect(look.on(tile("2024-01-01"))).not.toEqual(
      look.on(tile("2024-01-02")),
    );
    expect(tile("2024-01-03").disabled).toBe(false);
    fireEvent.click(tile("2024-01-03"));
    expect(p.onDayChange).toHaveBeenCalledExactlyOnceWith("2024-01-03");
  });

  it("marks today for assistive technology only, leaving selection the sole outline", () => {
    render(<ActivityCalendar {...props({ today: "2024-01-11" })} />);
    expect(tile("2024-01-11").getAttribute("aria-current")).toBe("date");
    const plain = look.on(tile("2024-01-12"));
    expect(look.on(tile("2024-01-11"))).toEqual(plain);
    expect(plain).not.toHaveProperty("box-shadow");
    expect(plain).not.toHaveProperty("outline-width");
    expect(tile("2024-01-11").getAttribute("aria-pressed")).toBe("false");
    expect(tile("2024-01-10").getAttribute("aria-pressed")).toBe("true");
    expect(look.on(tile("2024-01-10"))).toEqual({
      ...plain,
      ...look.words("outline-2 outline-offset-2 outline-primary"),
    });
    expect(tile("2024-01-10").hasAttribute("aria-current")).toBe(false);
  });

  it("gives the keyboard's outline to the day it is on, picked or not", () => {
    render(<ActivityCalendar {...props()} />);
    const focused = { state: ":focus:focus-visible" };
    for (const date of ["2024-01-10", "2024-01-12"]) {
      expect(look.on(tile(date), focused)).toEqual({
        ...look.on(tile(date)),
        ...look.words("outline-2 outline-offset-2 outline-ring"),
      });
    }
  });

  it.each(["2024-03-10", "2024-11-03", "2024-02-29"])(
    "selects the exact DTO date %s without browser timezone bucketing",
    (date) => {
      const p = props({
        days: daysFor(2024, [{ date, state: "recorded", count: 8 }]),
      });
      render(<ActivityCalendar {...p} />);
      fireEvent.click(tile(date));
      expect(p.onDayChange).toHaveBeenCalledExactlyOnceWith(date);
      expect(screen.getByRole("tooltip").textContent).toBe(
        `${activityDateLabel(date, "2026-09-18")}: 8 active cards`,
      );
    },
  );

  it("preserves the skipped civil date from the server as unavailable", () => {
    const p = props({
      ...windowOf(2011),
      days: daysFor(2011, [
        { date: "2011-12-30", state: "not_applicable", count: null },
      ]),
      selection: selected("2011-12-29"),
    });
    render(<ActivityCalendar {...p} />);
    focus("2011-12-29");
    fireEvent.keyDown(tile("2011-12-29"), { key: "ArrowDown" });
    expect(document.activeElement).toBe(tile("2011-12-31"));
    expect(tile("2011-12-30").disabled).toBe(true);
    expect(p.onDayChange).not.toHaveBeenCalled();
  });
});

describe("ActivityCalendar keyboard and inspection", () => {
  it.each([
    ["ArrowUp", "2024-01-09"],
    ["ArrowDown", "2024-01-11"],
    ["ArrowLeft", "2024-01-03"],
    ["ArrowRight", "2024-01-17"],
    ["Home", "2024-01-08"],
    ["End", "2024-01-14"],
  ])(
    "%s moves focus to %s but never selects or changes the year",
    (key, target) => {
      const p = props();
      const { container } = render(<ActivityCalendar {...p} />);
      expect(tabStops(container)).toEqual(["2024-01-10"]);
      focus("2024-01-10");
      expect(fireEvent.keyDown(tile("2024-01-10"), { key })).toBe(false);
      expect(document.activeElement).toBe(tile(target));
      expect(tabStops(container)).toEqual([target]);
      expect(tile("2024-01-10").getAttribute("aria-pressed")).toBe("true");
      expect(tile(target).getAttribute("aria-pressed")).toBe("false");
      expect(p.onDayChange).not.toHaveBeenCalled();
      expect(screen.getByRole("tooltip").textContent).toBe(
        `${activityDateLabel(target, "2026-09-18")}: 0 active cards`,
      );
    },
  );

  it.each([
    ["ArrowUp", ["2024-01-09", "2024-01-08"], "2024-01-07"],
    ["ArrowDown", ["2024-01-11", "2024-01-12"], "2024-01-13"],
    ["ArrowLeft", ["2024-01-10", "2024-01-03"], "2024-01-17"],
    ["ArrowRight", ["2024-01-24", "2024-01-31"], "2024-02-07"],
  ])(
    "%s skips disabled dates along its day/week direction",
    (key, disabled, target) => {
      const start =
        key === "ArrowLeft" || key === "ArrowRight"
          ? "2024-01-17"
          : "2024-01-10";
      const p = props({
        selection: selected(start),
        days: daysFor(
          2024,
          disabled.map((date, index) => ({
            date,
            state: index === 0 ? "not_applicable" : "future",
            count: null,
          })),
        ),
      });
      render(<ActivityCalendar {...p} />);
      focus(start);
      fireEvent.keyDown(tile(start), { key });
      expect(document.activeElement).toBe(tile(target));
      expect(p.onDayChange).not.toHaveBeenCalled();
    },
  );

  it("Home/End stay within the week and skip disabled endpoints", () => {
    const p = props({
      days: daysFor(2024, [
        { date: "2024-01-08", state: "not_applicable", count: null },
        { date: "2024-01-14", state: "future", count: null },
      ]),
    });
    render(<ActivityCalendar {...p} />);
    focus("2024-01-10");
    fireEvent.keyDown(tile("2024-01-10"), { key: "Home" });
    expect(document.activeElement).toBe(tile("2024-01-09"));
    fireEvent.keyDown(tile("2024-01-09"), { key: "End" });
    expect(document.activeElement).toBe(tile("2024-01-13"));
    expect(p.onDayChange).not.toHaveBeenCalled();
  });

  it("handles partial first/last weeks and never wraps across year boundaries", () => {
    const p = props({
      ...windowOf(2026),
      days: daysFor(2026),
      selection: null,
    });
    render(<ActivityCalendar {...p} />);
    focus("2026-01-02");
    fireEvent.keyDown(tile("2026-01-02"), { key: "Home" });
    expect(document.activeElement).toBe(tile("2026-01-01"));
    for (const key of ["ArrowUp", "ArrowLeft"]) {
      fireEvent.keyDown(tile("2026-01-01"), { key });
      expect(document.activeElement).toBe(tile("2026-01-01"));
    }
    focus("2026-12-29");
    fireEvent.keyDown(tile("2026-12-29"), { key: "End" });
    expect(document.activeElement).toBe(tile("2026-12-31"));
    for (const key of ["ArrowDown", "ArrowRight"]) {
      fireEvent.keyDown(tile("2026-12-31"), { key });
      expect(document.activeElement).toBe(tile("2026-12-31"));
    }
    expect(p.onDayChange).not.toHaveBeenCalled();
  });

  it.each(["Enter", " "])(
    "%s alone selects the focused date, without a duplicate on keyup or repeat",
    (key) => {
      const p = props();
      render(<ActivityCalendar {...p} />);
      focus("2024-01-10");
      fireEvent.keyDown(tile("2024-01-10"), { key: "ArrowDown" });
      fireEvent.keyDown(tile("2024-01-11"), { key });
      fireEvent.keyUp(tile("2024-01-11"), { key });
      fireEvent.keyDown(tile("2024-01-11"), { key, repeat: true });
      expect(p.onDayChange).toHaveBeenCalledExactlyOnceWith("2024-01-11");
      // The parent must supply a new selection before the selected outline moves.
      expect(tile("2024-01-10").getAttribute("aria-pressed")).toBe("true");
    },
  );

  it("leaves unknown native keys and browser-modified arrows alone", () => {
    const p = props();
    const { container } = render(<ActivityCalendar {...p} />);
    focus("2024-01-10");
    for (const event of [
      { key: "Tab" },
      { key: "Escape" },
      { key: "a" },
      { key: "Unidentified" },
      { key: "future_key" },
      // React normalizes prototype names before the component sees event.key.
      // These exercise native dispatch, not literal prototype-string lookup.
      // The enum source guard detects a return to bare ARROW_STEPS indexing.
      { key: "constructor" },
      { key: "__proto__" },
      { key: "toString" },
      { key: "ArrowLeft", altKey: true },
      { key: "ArrowRight", metaKey: true },
      { key: "ArrowUp", ctrlKey: true },
    ]) {
      expect(fireEvent.keyDown(tile("2024-01-10"), event)).toBe(true);
      expect(document.activeElement).toBe(tile("2024-01-10"));
      expect(tabStops(container)).toEqual(["2024-01-10"]);
    }
    expect(p.onDayChange).not.toHaveBeenCalled();
    // A handler that ignores every key must still fail this regression.
    expect(fireEvent.keyDown(tile("2024-01-10"), { key: "ArrowDown" })).toBe(
      false,
    );
    expect(document.activeElement).toBe(tile("2024-01-11"));
    expect(tabStops(container)).toEqual(["2024-01-11"]);
    expect(p.onDayChange).not.toHaveBeenCalled();
  });

  it("ignores non-string keys produced by React native-key normalization without reporting errors", () => {
    const p = props();
    const { container } = render(<ActivityCalendar {...p} />);
    const errors: unknown[] = [];
    const onError = (event: ErrorEvent) => {
      errors.push(event.error);
      event.preventDefault();
    };
    window.addEventListener("error", onError);
    try {
      focus("2024-01-10");
      for (const key of ["constructor", "toString", "valueOf", "__proto__"]) {
        // Dispatch real native events: React itself turns these keys into
        // inherited functions/objects; do not overwrite the synthetic key.
        expect(fireEvent.keyDown(tile("2024-01-10"), { key })).toBe(true);
        expect(errors, key).toEqual([]);
        expect(document.activeElement).toBe(tile("2024-01-10"));
        expect(tabStops(container)).toEqual(["2024-01-10"]);
      }
      expect(p.onDayChange).not.toHaveBeenCalled();
      fireEvent.keyDown(tile("2024-01-10"), { key: "ArrowDown" });
      expect(document.activeElement).toBe(tile("2024-01-11"));
      fireEvent.keyDown(tile("2024-01-11"), { key: "Home" });
      expect(document.activeElement).toBe(tile("2024-01-08"));
      fireEvent.keyDown(tile("2024-01-08"), { key: "Enter" });
      expect(p.onDayChange).toHaveBeenCalledExactlyOnceWith("2024-01-08");
      expect(errors).toEqual([]);
    } finally {
      window.removeEventListener("error", onError);
    }
  });

  it("exposes exact labels on focus, hover and touch, including disabled dates", () => {
    const p = props({
      days: daysFor(2024, [
        { date: "2024-01-11", state: "recorded", count: 42 },
        { date: "2024-01-12", state: "future", count: null },
      ]),
    });
    render(<ActivityCalendar {...p} />);
    focus("2024-01-11");
    expect(screen.getByRole("tooltip").textContent).toBe(
      "Jan 11, 2024: 42 active cards",
    );
    expect(tile("2024-01-11").getAttribute("aria-describedby")).toBe(
      screen.getByRole("tooltip").id,
    );
    fireEvent.pointerEnter(tile("2024-01-12").parentElement as HTMLElement);
    expect(screen.getByRole("tooltip").textContent).toBe(
      "Jan 12, 2024: Future date",
    );
    fireEvent.pointerLeave(tile("2024-01-12").parentElement as HTMLElement);
    expect(screen.getByRole("tooltip").textContent).toBe(
      "Jan 11, 2024: 42 active cards",
    );
    fireEvent.pointerDown(tile("2024-01-12").parentElement as HTMLElement, {
      pointerType: "touch",
    });
    expect(screen.getByRole("tooltip").textContent).toBe(
      "Jan 12, 2024: Future date",
    );
    expect(p.onDayChange).not.toHaveBeenCalled();
    fireEvent.pointerUp(tile("2024-01-12").parentElement as HTMLElement, {
      pointerType: "touch",
    });
    fireEvent.pointerLeave(tile("2024-01-12").parentElement as HTMLElement, {
      pointerType: "touch",
    });
    expect(screen.getByRole("tooltip").textContent).toBe(
      "Jan 12, 2024: Future date",
    );
    fireEvent.pointerDown(tile("2024-01-11"), { pointerType: "touch" });
    fireEvent.click(tile("2024-01-11"));
    expect(screen.getByRole("tooltip").textContent).toBe(
      "Jan 11, 2024: 42 active cards",
    );
    expect(p.onDayChange).toHaveBeenCalledExactlyOnceWith("2024-01-11");
  });
});

describe("ActivityCalendar controlled state and recovery", () => {
  it("uses today then the final recorded date as the initial tab stop, without auto-selecting", () => {
    const p = props({ today: "2024-01-12", selection: null });
    const { container, rerender } = render(<ActivityCalendar {...p} />);
    expect(tabStops(container)).toEqual(["2024-01-12"]);
    rerender(<ActivityCalendar {...p} today="2026-09-18" />);
    expect(tabStops(container)).toEqual(["2024-12-31"]);
    expect(p.onDayChange).not.toHaveBeenCalled();
  });

  it("follows controlled selection changes, retaining one tab stop and moving focus within the calendar", () => {
    const p = props();
    const { container, rerender } = render(<ActivityCalendar {...p} />);
    focus("2024-01-10");
    fireEvent.keyDown(tile("2024-01-10"), { key: "ArrowRight" });
    rerender(<ActivityCalendar {...p} selection={selected("2024-02-29")} />);
    expect(tabStops(container)).toEqual(["2024-02-29"]);
    expect(document.activeElement).toBe(tile("2024-02-29"));
    expect(tile("2024-01-10").getAttribute("aria-pressed")).toBe("false");
    expect(tile("2024-02-29").getAttribute("aria-pressed")).toBe("true");
    expect(p.onDayChange).not.toHaveBeenCalled();
  });

  it("restores date focus after replacing the entire window, but never steals it back", () => {
    const p = props();
    const { container, rerender } = render(<Outside {...p} />);
    focus("2024-01-10");
    rerender(
      <Outside
        {...p}
        {...windowOf(2025)}
        days={daysFor(2025)}
        selection={selected("2025-03-04")}
      />,
    );
    expect(document.activeElement).toBe(tile("2025-03-04"));
    expect(tabStops(container)).toEqual(["2025-03-04"]);
    const outside = screen.getByRole("button", { name: "elsewhere" });
    act(() => outside.focus());
    rerender(
      <Outside
        {...p}
        {...windowOf(2026)}
        days={daysFor(2026)}
        selection={selected("2026-03-04")}
      />,
    );
    expect(document.activeElement).toBe(outside);
    expect(tabStops(container)).toEqual(["2026-03-04"]);
    expect(p.onDayChange).not.toHaveBeenCalled();
  });

  it.each([false, true])(
    "retains pending focus through window loading, unless focus moved outside: %s",
    (moveOutside) => {
      const p = props();
      const { rerender } = render(<Outside {...p} />);
      focus("2024-01-10");
      rerender(
        <Outside
          {...p}
          {...windowOf(2025)}
          days={[]}
          selection={null}
          loading
        />,
      );
      const outside = screen.getByRole("button", { name: "elsewhere" });
      if (moveOutside) act(() => outside.focus());
      rerender(
        <Outside
          {...p}
          {...windowOf(2025)}
          days={daysFor(2025)}
          selection={selected("2025-03-04")}
        />,
      );
      expect(document.activeElement).toBe(
        moveOutside ? outside : tile("2025-03-04"),
      );
      expect(p.onDayChange).not.toHaveBeenCalled();
    },
  );

  it("keeps a roving date through loading/error changes and recovers if it becomes disabled", () => {
    const p = props();
    const { container, rerender } = render(<ActivityCalendar {...p} />);
    focus("2024-01-10");
    fireEvent.keyDown(tile("2024-01-10"), { key: "ArrowDown" });
    rerender(<ActivityCalendar {...p} loading />);
    expect(document.activeElement).toBe(tile("2024-01-11"));
    rerender(<ActivityCalendar {...p} error="Refresh failed." />);
    expect(document.activeElement).toBe(tile("2024-01-11"));
    const days = daysFor(2024, [
      { date: "2024-01-11", state: "not_applicable", count: null },
    ]);
    rerender(<ActivityCalendar {...p} days={days} />);
    expect(document.activeElement).toBe(tile("2024-01-10"));
    expect(tabStops(container)).toEqual(["2024-01-10"]);
    expect(p.onDayChange).not.toHaveBeenCalled();
  });

  it("keeps a non-today focused date when selection clears for the next request", () => {
    const p = props({ today: "2024-01-12" });
    const { container, rerender } = render(<ActivityCalendar {...p} />);
    focus("2024-01-10");
    fireEvent.keyDown(tile("2024-01-10"), { key: "ArrowDown" });
    fireEvent.keyDown(tile("2024-01-11"), { key: "Enter" });
    rerender(<ActivityCalendar {...p} selection={null} loading />);
    expect(document.activeElement).toBe(tile("2024-01-11"));
    expect(tabStops(container)).toEqual(["2024-01-11"]);
    expect(tile("2024-01-10").getAttribute("aria-pressed")).toBe("false");
    rerender(<ActivityCalendar {...p} selection={selected("2024-01-11")} />);
    expect(document.activeElement).toBe(tile("2024-01-11"));
    expect(tile("2024-01-11").getAttribute("aria-pressed")).toBe("true");
    expect(p.onDayChange).toHaveBeenCalledExactlyOnceWith("2024-01-11");
  });

  it("drops every tab stop when the entire window is not applicable", () => {
    const p = props();
    const { container, rerender } = render(<ActivityCalendar {...p} />);
    focus("2024-01-10");
    const days: ActivityDay[] = daysFor().map(({ date }) => ({
      date,
      ...dayBounds(date),
      state: "not_applicable",
      count: null,
    }));
    rerender(<ActivityCalendar {...p} days={days} selection={null} />);
    expect(tabStops(container)).toEqual([]);
    expect(screen.queryByRole("spinbutton")).toBeNull();
    // Disabling every cell blurs the focused one without unmounting it, which
    // is the quietest of the three ways to strand a keyboard reader on <body>.
    expect(document.activeElement).toBe(
      screen.getByRole("heading", { name: "Activity" }),
    );
    const empty = screen.getByText("No available dates in this range");
    expect(hasEmptyStateIcon(empty)).toBe(true);
    expect(
      partOf(empty.closest("[data-slot=empty-state]"), "empty-state")
        .orientation,
    ).toBe("horizontal");
    // The readout keeps its place, with nothing in it.
    expect(screen.getByRole("tooltip").textContent).toBe("");
    expect(screen.queryByRole("button", { name: /0 active cards/ })).toBeNull();
    expect(p.onDayChange).not.toHaveBeenCalled();
  });

  it.each([false, true])(
    "an emptied window lands focus on the heading unless it moved outside: %s",
    (moveOutside) => {
      const p = props();
      const tree = (loading: boolean) => (
        <>
          <input aria-label="Outside calendar" />
          <ActivityCalendar
            {...p}
            {...windowOf(2025)}
            days={[]}
            selection={null}
            loading={loading}
          />
        </>
      );
      const { rerender } = render(
        <>
          <input aria-label="Outside calendar" />
          <ActivityCalendar {...p} />
        </>,
      );
      focus("2024-01-10");
      rerender(tree(true));
      if (moveOutside)
        act(() =>
          screen.getByRole("textbox", { name: "Outside calendar" }).focus(),
        );
      rerender(tree(false));
      expect(
        screen.getByText("No available dates in this range"),
      ).not.toBeNull();
      // Removing the dates unmounts the focused cell. The heading survives every
      // window, so it is where the reader lands -- but never by stealing focus
      // back from somewhere they deliberately moved it.
      expect(document.activeElement).toBe(
        moveOutside
          ? screen.getByRole("textbox", { name: "Outside calendar" })
          : screen.getByRole("heading", { name: "Activity" }),
      );
    },
  );

  it("lands focus on the heading when a replacement window has no dates at all", () => {
    const p = props();
    const { rerender } = render(<ActivityCalendar {...p} />);
    focus("2024-01-10");
    const notApplicable = daysFor(2025).map(({ date }) => ({
      date,
      ...dayBounds(date),
      state: "not_applicable" as const,
      count: null,
    }));
    rerender(
      <ActivityCalendar
        {...p}
        {...windowOf(2025)}
        days={notApplicable}
        selection={null}
      />,
    );
    expect(document.activeElement).toBe(
      screen.getByRole("heading", { name: "Activity" }),
    );
  });

  it("offers no year, timezone or project-metadata control of its own", () => {
    const p = props();
    const { container } = render(<ActivityCalendar {...p} />);
    expect(screen.queryByRole("spinbutton")).toBeNull();
    expect(screen.queryByRole("combobox")).toBeNull();
    expect(p.onDayChange).not.toHaveBeenCalled();
    expect(container.textContent).not.toMatch(
      /Year|timezone|project created|earliest contribution/,
    );
  });

  it("separates initial loading, request error, retry and no available dates", () => {
    const p = props({ days: [], selection: null, loading: true });
    const { rerender } = render(<ActivityCalendar {...p} />);
    expect(screen.getByRole("status").textContent).toBe("Loading activity…");
    expect(screen.queryByText(/No available dates/)).toBeNull();
    expect(screen.queryByRole("button", { name: /active cards/ })).toBeNull();
    rerender(
      <ActivityCalendar
        {...p}
        loading={false}
        error="Activity could not be loaded."
      />,
    );
    expect(screen.queryByText("Loading activity…")).toBeNull();
    expect(
      screen.getByText("Couldn't load activity.").getAttribute("title"),
    ).toBe("Activity could not be loaded.");
    expect(screen.queryByText(/No available dates/)).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(p.onRetry).toHaveBeenCalledOnce();
    rerender(<ActivityCalendar {...p} error="Activity could not be loaded." />);
    expect(
      (screen.getByRole("button", { name: "Retry" }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    expect(p.onRetry).toHaveBeenCalledOnce();
    rerender(<ActivityCalendar {...p} loading={false} />);
    expect(screen.getByText("No available dates in this range")).not.toBeNull();
    expect(screen.queryByRole("spinbutton")).toBeNull();
  });

  it("preserves real counts while refreshing or showing a failed refresh", () => {
    const p = props({
      days: daysFor(2024, [
        { date: "2024-01-10", state: "recorded", count: 17 },
      ]),
    });
    const { rerender } = render(<ActivityCalendar {...p} loading />);
    expect(tile("2024-01-10").getAttribute("aria-label")).toBe(
      "Jan 10, 2024: 17 active cards",
    );
    expect(
      screen
        .getByRole("region", { name: "Activity" })
        .getAttribute("aria-busy"),
    ).toBe("true");
    rerender(<ActivityCalendar {...p} error="Refresh failed." />);
    expect(tile("2024-01-10").getAttribute("aria-label")).toBe(
      "Jan 10, 2024: 17 active cards",
    );
    expect(
      screen.getByText("Couldn't load activity.").getAttribute("title"),
    ).toBe("Refresh failed.");
    expect(screen.queryByText(/No available dates/)).toBeNull();
  });

  it("never turns a missing date or a previous year's snapshot into zero", () => {
    const p = props({
      days: [
        {
          date: "2024-01-10",
          ...dayBounds("2024-01-10"),
          state: "recorded",
          count: 3,
        },
      ],
    });
    const { rerender } = render(<ActivityCalendar {...p} />);
    expect(tile("2024-01-11").disabled).toBe(true);
    expect(tile("2024-01-11").getAttribute("aria-label")).toBe(
      "Jan 11, 2024: No data",
    );
    expect(tile("2024-01-11").hasAttribute("data-level")).toBe(false);
    rerender(<ActivityCalendar {...p} {...windowOf(2025)} loading />);
    expect(screen.queryByRole("button", { name: /, 2024:/ })).toBeNull();
    expect(tile("2025-01-10").getAttribute("aria-label")).toBe(
      "Jan 10, 2025: No data",
    );
    expect(tile("2025-01-10").disabled).toBe(true);
  });

  it("keeps the grid at its size through a refresh with no snapshot", () => {
    const p = props();
    const { container, rerender } = render(<ActivityCalendar {...p} />);
    const cells = container.querySelectorAll("button[data-date]").length;
    expect(cells).toBe(366);
    // The window, not the response, decides the geometry. A refresh that has
    // withdrawn its days must not collapse the grid or swap a differently
    // sized placeholder in for it.
    rerender(<ActivityCalendar {...p} days={[]} selection={null} loading />);
    expect(container.querySelectorAll("button[data-date]").length).toBe(cells);
    expect(container.querySelector(".animate-pulse")).toBeNull();
    expect(screen.getByRole("status").className).toContain("sr-only");
  });

  it("fills the width it is given, scrolling only under the cells' floor", () => {
    const { container } = render(
      <div style={{ width: 390 }}>
        <ActivityCalendar {...props()} />
      </div>,
    );
    const scroller = container.querySelector("[data-activity-scroll]");
    expect(scroller?.className).toContain("overflow-x-auto");
    expect(scroller?.className).toContain("max-w-full");
    expect(scroller?.className).toContain("min-w-0");
    // orz's Card, which may be narrower than what it holds.
    partOf(screen.getByRole("region", { name: "Activity" }), "card");
    const group = screen.getByRole("group");
    expect(group.parentElement).toBe(scroller);
    // The grid takes at least the container's width, so a year of cells no
    // longer forces a scrollbar at every size; the floor in the column track
    // is what still allows one when the cells get too small, and then the
    // grid grows to its weeks rather than spilling out of its own box, which
    // is what lets the weekday labels stay pinned across all of them.
    const classes = group.className.split(" ");
    expect(classes).toContain("min-w-full");
    expect(classes).toContain("w-max");
    expect(classes).not.toContain("w-full");
    // Scrolled to the newest weeks, the days still have their names: the
    // labels stick to the left edge over the weeks passing under them, and a
    // cell the keyboard reaches stops clear of them.
    const monday = screen.getByText("Mon");
    expect(look.on(monday)).toMatchObject(
      look.words("sticky left-0 bg-card leading-none"),
    );
    expect(monday.style.gridColumn).toBe("1 / -1");
    expect(scroller?.className).toContain("scroll-ps-12");
    expect(group.style.gridTemplateColumns).toContain(
      "minmax(var(--activity-cell-min), 1fr)",
    );
    // happy-dom has no layout engine; the cells' squareness is a CSS contract.
    expect(tile("2024-01-10").className).toContain("aspect-square");
    expect(tile("2024-01-10").className).toContain("w-full");
  });
});

describe("ActivityCalendar insights link", () => {
  function linkProps(overrides: Partial<InsightsLink> = {}): InsightsLink {
    return {
      hover: null,
      selection: null,
      onHover: vi.fn(),
      onSelect: vi.fn(),
      ...overrides,
    };
  }

  function at(iso: string): number {
    return Date.parse(iso);
  }

  /** The pointer handlers sit on the wrapper, so disabled cells report too. */
  function cell(date: string): HTMLElement {
    return tile(date).parentElement as HTMLElement;
  }

  function mark(date: string, kind: string): HTMLElement {
    const node = tile(date).querySelector<HTMLElement>(`[data-mark="${kind}"]`);
    if (!node) throw new Error(`${date} carries no ${kind} mark`);
    return node;
  }

  function marks(kind: string): string[] {
    return Array.from(
      document.querySelectorAll<HTMLElement>(`[data-mark="${kind}"]`),
    ).map((node) => node.closest("button")?.dataset.date ?? "");
  }

  /** A day the server states as 23 hours long; no local midnight is derived. */
  function shortened(days: ActivityDay[], date: string): ActivityDay[] {
    return days.map((day) =>
      day.date === date
        ? {
            ...day,
            start: "2024-03-10T05:00:00.000Z",
            end: "2024-03-11T04:00:00.000Z",
          }
        : day,
    );
  }

  it("outlines the cell holding a chart's instant and nothing beside it", () => {
    const { rerender } = render(
      <ActivityCalendar
        {...props({
          link: linkProps({ hover: { at: at("2024-03-10T13:45:00Z") } }),
        })}
      />,
    );
    expect(marks("hover")).toEqual(["2024-03-10"]);
    // A day's end instant belongs to the next cell, never to both.
    rerender(
      <ActivityCalendar
        {...props({
          link: linkProps({ hover: { at: at("2024-03-11T00:00:00Z") } }),
        })}
      />,
    );
    expect(marks("hover")).toEqual(["2024-03-11"]);
    rerender(
      <ActivityCalendar
        {...props({
          link: linkProps({ hover: { at: at("2019-05-04T10:00:00Z") } }),
        })}
      />,
    );
    expect(marks("hover")).toEqual([]);
    // A hover that carries a span came from a cell of this grid.
    rerender(
      <ActivityCalendar
        {...props({
          link: linkProps({
            hover: {
              at: at("2024-03-10T13:45:00Z"),
              span: {
                start: at("2024-03-10T00:00:00Z"),
                end: at("2024-03-11T00:00:00Z"),
              },
            },
          }),
        })}
      />,
    );
    expect(marks("hover")).toEqual([]);
  });

  it("reports the day's own instants while the pointer is on a cell", () => {
    const onHover = vi.fn();
    render(<ActivityCalendar {...props({ link: linkProps({ onHover }) })} />);
    fireEvent.pointerEnter(cell("2024-03-10"));
    expect(onHover).toHaveBeenLastCalledWith({
      at: at("2024-03-10T00:00:00Z"),
      span: {
        start: at("2024-03-10T00:00:00Z"),
        end: at("2024-03-11T00:00:00Z"),
      },
    });
    fireEvent.pointerLeave(cell("2024-03-10"));
    expect(onHover).toHaveBeenLastCalledWith(null);
  });

  it("fills every day the selection covers whole, and no day outside it", () => {
    render(
      <ActivityCalendar
        {...props({
          link: linkProps({
            selection: {
              start: at("2024-03-10T00:00:00Z"),
              end: at("2024-03-12T00:00:00Z"),
            },
          }),
        })}
      />,
    );
    expect(marks("selection")).toEqual(["2024-03-10", "2024-03-11"]);
    for (const date of ["2024-03-10", "2024-03-11"]) {
      expect(mark(date, "selection").style.top).toBe("0%");
      expect(mark(date, "selection").style.height).toBe("100%");
    }
  });

  it("bands a partly covered day down its own hours, not down a fixed 24", () => {
    const { rerender } = render(
      <ActivityCalendar
        {...props({
          link: linkProps({
            selection: {
              start: at("2024-03-10T08:00:00Z"),
              end: at("2024-03-10T20:00:00Z"),
            },
          }),
        })}
      />,
    );
    const band = mark("2024-03-10", "selection");
    expect(Number.parseFloat(band.style.top)).toBeCloseTo((8 / 24) * 100, 6);
    expect(Number.parseFloat(band.style.height)).toBeCloseTo(
      (12 / 24) * 100,
      6,
    );
    // The band is clipped at the bottom of one cell and at the top of the next.
    rerender(
      <ActivityCalendar
        {...props({
          link: linkProps({
            selection: {
              start: at("2024-03-10T18:00:00Z"),
              end: at("2024-03-11T06:00:00Z"),
            },
          }),
        })}
      />,
    );
    expect(Number.parseFloat(mark("2024-03-10", "selection").style.top)).toBe(
      75,
    );
    expect(mark("2024-03-10", "selection").style.height).toBe("25%");
    expect(mark("2024-03-11", "selection").style.top).toBe("0%");
    expect(mark("2024-03-11", "selection").style.height).toBe("25%");
    // The DTO's own bounds set the divisor: 12 of this day's 23 hours.
    rerender(
      <ActivityCalendar
        {...props({
          days: shortened(daysFor(), "2024-03-10"),
          link: linkProps({
            selection: {
              start: at("2024-03-10T05:00:00Z"),
              end: at("2024-03-10T17:00:00Z"),
            },
          }),
        })}
      />,
    );
    expect(mark("2024-03-10", "selection").style.top).toBe("0%");
    expect(
      Number.parseFloat(mark("2024-03-10", "selection").style.height),
    ).toBeCloseTo((12 / 23) * 100, 6);
  });

  it("selects one day on click and a normalised range across a drag", () => {
    const onSelect = vi.fn();
    render(<ActivityCalendar {...props({ link: linkProps({ onSelect }) })} />);
    fireEvent.click(tile("2024-03-10"));
    expect(onSelect).toHaveBeenLastCalledWith({
      start: at("2024-03-10T00:00:00Z"),
      end: at("2024-03-11T00:00:00Z"),
    });
    // The drag starts on the 12th and moves backwards; the range still runs
    // forward.
    fireEvent.pointerDown(cell("2024-03-12"));
    fireEvent.pointerEnter(cell("2024-03-11"));
    expect(onSelect).toHaveBeenLastCalledWith({
      start: at("2024-03-11T00:00:00Z"),
      end: at("2024-03-13T00:00:00Z"),
    });
    fireEvent.pointerEnter(cell("2024-03-10"));
    expect(onSelect).toHaveBeenLastCalledWith({
      start: at("2024-03-10T00:00:00Z"),
      end: at("2024-03-13T00:00:00Z"),
    });
    const calls = onSelect.mock.calls.length;
    fireEvent.pointerUp(document.body);
    fireEvent.pointerEnter(cell("2024-03-09"));
    expect(onSelect.mock.calls.length).toBe(calls);
  });

  it("keeps every cell inert for callers that pass no link", () => {
    const p = props();
    render(<ActivityCalendar {...p} />);
    fireEvent.pointerDown(cell("2024-03-10"));
    fireEvent.pointerEnter(cell("2024-03-11"));
    fireEvent.click(tile("2024-03-11"));
    expect(p.onDayChange).toHaveBeenCalledExactlyOnceWith("2024-03-11");
    expect(marks("selection")).toEqual([]);
    expect(marks("hover")).toEqual([]);
  });

  describe("clearing a selection", () => {
    const clear = () => screen.queryByRole("button", { name: /clear/i });

    it("stands there disabled until something is selected", () => {
      const onClear = vi.fn();
      const link = linkProps();
      render(
        <ActivityCalendar {...props({ selection: null, onClear, link })} />,
      );
      expect((clear() as HTMLButtonElement).disabled).toBe(true);
      // A disabled button swallows the click, but the assertion has to be
      // about the callbacks: a control that dropped a selection nobody made
      // would still pass a test that only read the attribute.
      fireEvent.click(clear() as HTMLElement);
      expect(onClear).not.toHaveBeenCalled();
      expect(link.onSelect).not.toHaveBeenCalled();
    });

    it("stays disabled where the caller cannot drop the day it selected", () => {
      // A day with no `onClear` behind it: pressing this would do nothing,
      // so it says so rather than looking like the way out.
      render(
        <ActivityCalendar {...props({ selection: selected("2024-01-10") })} />,
      );
      expect((clear() as HTMLButtonElement).disabled).toBe(true);
    });

    it("drops the day and the charts' span together", () => {
      const onClear = vi.fn();
      const link = linkProps({
        selection: {
          start: at("2024-03-10T00:00:00Z"),
          end: at("2024-03-13T00:00:00Z"),
        },
      });
      render(
        <ActivityCalendar
          {...props({ selection: selected("2024-01-10"), onClear, link })}
        />,
      );
      fireEvent.click(clear() as HTMLElement);
      expect(onClear).toHaveBeenCalledExactlyOnceWith();
      expect(link.onSelect).toHaveBeenCalledExactlyOnceWith(null);
      expect(link.onHover).toHaveBeenCalledExactlyOnceWith(null);
    });

    it("clears a span the reader dragged out with no day picked", () => {
      // The insights case: the charts are drawn against a range that never
      // reached the URL, and before this the only way back was Escape on a
      // focused cell.
      const link = linkProps({
        selection: {
          start: at("2024-03-10T00:00:00Z"),
          end: at("2024-03-13T00:00:00Z"),
        },
      });
      render(<ActivityCalendar {...props({ selection: null, link })} />);
      fireEvent.click(clear() as HTMLElement);
      expect(link.onSelect).toHaveBeenCalledExactlyOnceWith(null);
    });
  });
});

describe("ActivityCalendar as an orz card", () => {
  it("is a card named Activity, Clear selection in its header", () => {
    render(<ActivityCalendar {...props({ onClear: vi.fn() })} />);
    const region = screen.getByRole("region", { name: "Activity" });
    expect(region.dataset.slot).toBe("card");
    expect(
      screen.getByRole("heading", { name: "Activity" }).parentElement?.dataset
        .slot,
    ).toBe("card-title");
    expect(
      screen.getByRole("button", { name: "Clear selection" }).parentElement
        ?.dataset.slot,
    ).toBe("card-action");
  });

  it("steps active days through chart-1, gives an empty one a faint ground and draws nothing before the project", () => {
    const days = daysFor(2024, [
      { date: "2024-01-01", state: "not_applicable", count: null },
      { date: "2024-01-02", state: "recorded", count: 0 },
      { date: "2024-01-03", state: "recorded", count: 1 },
      { date: "2024-01-04", state: "recorded", count: 2 },
      { date: "2024-01-05", state: "recorded", count: 3 },
      { date: "2024-01-06", state: "recorded", count: 4 },
    ]);
    render(<ActivityCalendar {...props({ days, selection: null })} />);
    const steps: [string, string][] = [
      ["2024-01-03", "bg-chart-1/25"],
      ["2024-01-04", "bg-chart-1/45"],
      ["2024-01-05", "bg-chart-1/70"],
      ["2024-01-06", "bg-chart-1"],
    ];
    for (const [date, fill] of steps) {
      // Filled edge to edge: the cell's outline gives way to the fill.
      expect(look.on(tile(date))).toMatchObject(
        look.words(`border border-transparent ${fill}`),
      );
    }
    expect(look.on(tile("2024-01-02"))).toMatchObject(
      look.words("border border-hairline bg-tone-1"),
    );
    expect(look.on(tile("2024-01-01"))).toMatchObject(
      look.words("border border-transparent bg-transparent"),
    );
    // The legend draws each step as its cells are drawn.
    const swatches = within(
      screen.getByRole("list", { name: "Active cards per day" }),
    )
      .getAllByRole("listitem")
      .map((item) => look.on(item.querySelector("span")!));
    expect(swatches).toHaveLength(5);
    expect(swatches[0]).toMatchObject(
      look.words("size-3 rounded-xs border border-hairline bg-tone-1"),
    );
    steps.forEach(([, fill], index) => {
      expect(swatches[index + 1]).toMatchObject(
        look.words(`size-3 rounded-xs border border-transparent ${fill}`),
      );
    });
  });

  it("names a day as orz writes a date, with the year only outside today's", () => {
    const days = daysFor(2024, [
      { date: "2024-09-18", state: "recorded", count: 1 },
    ]);
    const { rerender } = render(
      <ActivityCalendar {...props({ days, today: "2024-09-19" })} />,
    );
    expect(tile("2024-09-18").getAttribute("aria-label")).toBe(
      "Sep 18: 1 active card",
    );
    expect(screen.getByRole("group").getAttribute("aria-label")).toBe(
      "Activity dates Jan 1 to Dec 31",
    );
    rerender(<ActivityCalendar {...props({ days, today: "2025-01-02" })} />);
    expect(tile("2024-09-18").getAttribute("aria-label")).toBe(
      "Sep 18, 2024: 1 active card",
    );
  });

  it("draws only the failure when a read fails with nothing to keep", () => {
    const { container, rerender } = render(
      <ActivityCalendar
        {...props({ days: [], selection: null, error: "Boom" })}
      />,
    );
    expect(screen.getByText("Couldn't load activity.")).not.toBeNull();
    expect(container.querySelector("fieldset")).toBeNull();
    expect(container.querySelector("[data-activity-scroll]")).toBeNull();
    expect(
      screen.queryByRole("list", { name: "Active cards per day" }),
    ).toBeNull();
    expect(screen.queryByRole("tooltip")).toBeNull();
    // With a snapshot to keep, the grid stays under the failure.
    rerender(<ActivityCalendar {...props({ error: "Boom" })} />);
    expect(screen.getByText("Couldn't load activity.")).not.toBeNull();
    expect(container.querySelector("fieldset")).not.toBeNull();
  });

  it("shows the pointed or focused cell's name beside the legend, and nothing otherwise", () => {
    const days = daysFor(2024, [
      { date: "2024-09-17", state: "recorded", count: 8 },
      { date: "2024-09-18", state: "recorded", count: 2 },
    ]);
    render(
      <>
        <ActivityCalendar
          {...props({ days, selection: null, today: "2024-09-19" })}
        />
        <button type="button">elsewhere</button>
      </>,
    );
    const readout = screen.getByRole("tooltip");
    expect(readout.className).not.toContain("sr-only");
    expect(readout.textContent).toBe("");
    // Beside the legend, in a row that keeps a line for it either way.
    expect(readout.parentElement).toBe(
      screen.getByRole("list", { name: "Active cards per day" }).parentElement,
    );
    expect(readout.className).toContain("min-h-[1lh]");
    fireEvent.pointerEnter(tile("2024-09-17").parentElement as HTMLElement);
    expect(readout.textContent).toBe("Sep 17: 8 active cards");
    fireEvent.pointerLeave(tile("2024-09-17").parentElement as HTMLElement);
    expect(readout.textContent).toBe("");
    act(() => tile("2024-09-18").focus());
    expect(readout.textContent).toBe("Sep 18: 2 active cards");
    act(() => screen.getByRole("button", { name: "elsewhere" }).focus());
    expect(readout.textContent).toBe("");
  });
});

/**
 * Before the counts are in the legend has one level and after them up to five,
 * so a readout that went under the legend where it no longer fitted beside it
 * pushed down whatever stands under the calendar (T-1093).
 */
describe("ActivityCalendar's foot", () => {
  it("gives the readout a line of its own by the card's width, not the legend's", () => {
    render(<ActivityCalendar {...props({ days: [], loading: true })} />);
    const foot = screen.getByRole("tooltip").parentElement as HTMLElement;
    const classes = foot.className.split(" ");
    expect(classes).toContain("flex-col");
    expect(classes).toContain("@lg:flex-row");
    expect(classes).not.toContain("flex-wrap");
    expect(foot.closest('[class~="@container"]')).not.toBeNull();
  });

  it("has a placeholder with the same line under the legend, at the same width", () => {
    render(<ActivityCalendarSkeleton />);
    const legend = screen
      .getByTestId("activity-calendar-skeleton")
      .querySelector('[class~="@lg:h-4.5"]') as HTMLElement;
    // Two lines of 18px and the 4px between them.
    expect(legend.className.split(" ")).toContain("h-10");
    expect(legend.closest('[class~="@container"]')).not.toBeNull();
  });
});

describe("ActivityCalendar on a narrow screen", () => {
  // happy-dom lays nothing out, so the scroller and its cells are given a
  // phone's geometry: a 400px box over 2000px of weeks, each day 20px wide in
  // its week's column.
  const SCROLL_WIDTH = 2000;
  const CLIENT_WIDTH = 400;
  const CELL = 20;
  let scrollLeft = new WeakMap<Element, number>();

  function column(date: string): number {
    const start = Date.parse(`${date.slice(0, 4)}-01-01T00:00:00Z`);
    return Math.floor((Date.parse(`${date}T00:00:00Z`) - start) / 604_800_000);
  }

  // Each of these lives on whichever prototype happy-dom put it on.
  function prototypeOf(name: string): HTMLElement {
    let prototype: object | null = HTMLDivElement.prototype;
    while (prototype && !Object.getOwnPropertyDescriptor(prototype, name))
      prototype = Object.getPrototypeOf(prototype);
    if (!prototype) throw new Error(`no ${name} to stand in for`);
    return prototype as HTMLElement;
  }

  function measure(
    name: "scrollWidth" | "clientWidth" | "offsetLeft" | "offsetWidth",
    value: (element: HTMLElement) => number,
  ) {
    vi.spyOn(prototypeOf(name), name, "get").mockImplementation(function (
      this: HTMLElement,
    ) {
      return value(this);
    });
  }

  function layOut(wide: boolean) {
    scrollLeft = new WeakMap();
    const isScroller = (element: HTMLElement) =>
      element.hasAttribute("data-activity-scroll");
    measure("scrollWidth", (element) =>
      isScroller(element) ? SCROLL_WIDTH : 0,
    );
    measure("clientWidth", (element) =>
      isScroller(element) ? (wide ? SCROLL_WIDTH : CLIENT_WIDTH) : 0,
    );
    measure("offsetLeft", (element) => {
      const date = element.dataset.date;
      return date ? 40 + column(date) * (CELL + 4) : 0;
    });
    measure("offsetWidth", (element) => (element.dataset.date ? CELL : 0));
    const scroll = prototypeOf("scrollLeft");
    vi.spyOn(scroll, "scrollLeft", "get").mockImplementation(function (
      this: HTMLElement,
    ) {
      return scrollLeft.get(this) ?? 0;
    });
    vi.spyOn(scroll, "scrollLeft", "set").mockImplementation(function (
      this: HTMLElement,
      value: number,
    ) {
      scrollLeft.set(this, value);
    });
  }

  function scroller(container: HTMLElement): HTMLElement {
    return container.querySelector("[data-activity-scroll]") as HTMLElement;
  }

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("opens on the newest end, and moves only its own scroller", () => {
    layOut(false);
    const scrollTo = vi.spyOn(window, "scrollTo").mockImplementation(() => {});
    const { container } = render(
      <ActivityCalendar {...props({ selection: null })} />,
    );
    expect(scroller(container).scrollLeft).toBe(SCROLL_WIDTH);
    expect(scrollTo).not.toHaveBeenCalled();
  });

  it("opens with a picked day in the middle", () => {
    layOut(false);
    const { container } = render(
      <ActivityCalendar {...props({ selection: selected("2024-03-10") })} />,
    );
    expect(scroller(container).scrollLeft).toBe(
      tile("2024-03-10").offsetLeft - (CLIENT_WIDTH - CELL) / 2,
    );
  });

  it("places itself again for a new window, never for a day picked within one", () => {
    layOut(false);
    const p = props({ selection: null });
    const { container, rerender } = render(<ActivityCalendar {...p} />);
    // The reader scrolls back, and picks a day they can see.
    scroller(container).scrollLeft = 200;
    rerender(<ActivityCalendar {...p} selection={selected("2024-03-10")} />);
    expect(scroller(container).scrollLeft).toBe(200);
    // Another window opens on its newest end again.
    rerender(
      <ActivityCalendar
        {...p}
        {...windowOf(2025)}
        days={daysFor(2025)}
        selection={null}
      />,
    );
    expect(scroller(container).scrollLeft).toBe(SCROLL_WIDTH);
  });

  it("brings in a picked day the response named after the grid had opened", () => {
    layOut(false);
    const p = props({ selection: null });
    const { container, rerender } = render(<ActivityCalendar {...p} />);
    expect(scroller(container).scrollLeft).toBe(SCROLL_WIDTH);
    rerender(<ActivityCalendar {...p} selection={selected("2024-03-10")} />);
    expect(scroller(container).scrollLeft).toBe(
      tile("2024-03-10").offsetLeft - (CLIENT_WIDTH - CELL) / 2,
    );
  });

  it("leaves a grid that fits alone", () => {
    layOut(true);
    const { container } = render(
      <ActivityCalendar {...props({ selection: null })} />,
    );
    expect(scroller(container).scrollLeft).toBe(0);
  });
});

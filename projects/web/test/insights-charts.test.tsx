import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  formatTimestamp,
  formatTimestampRange,
} from "@orz/ui/components/timestamp";
import { cleanup, fireEvent, render, within } from "@testing-library/react";
import type {
  ActivityDay,
  Bucket,
  BurnResponse,
  Flow,
  Measure,
  StockSnapshot,
} from "@todou/shared";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ActivityCalendar } from "../src/components/activity-calendar/activity-calendar.tsx";
import { BurnChart } from "../src/components/insights/burn-chart.tsx";
import {
  bucketX,
  CHART_HEIGHT,
  CHART_WIDTH,
  chartFontUnits,
  countScale,
  lineCountScale,
  PLOT_BOTTOM,
  PLOT_LEFT,
  PLOT_RIGHT,
  PLOT_TOP,
  readoutPlacement,
  readoutText,
  stepPath,
  timeScale,
  timeTickCount,
} from "../src/components/insights/chart-frame.tsx";
import { StatusFlowChart } from "../src/components/insights/status-flow-chart.tsx";
import type {
  InsightsHover,
  InsightsLink,
  TimeSpan,
} from "../src/lib/insights-selection.ts";
import { InsightsResults } from "../src/pages/insights.tsx";
import { readoutRows } from "./insights-readout.ts";
import { NO_BORDER, todouLook } from "./todou-look.ts";

const look = await todouLook();

// The burn chart has one axis, spanning the whole plot rectangle.
const burnScale = (max: number) => countScale(max, PLOT_TOP, PLOT_BOTTOM);

const exact = (value: number): Measure => ({ value, known: value, unknown: 0 });
const unknown = (known: number, count: number): Measure => ({
  value: null,
  known,
  unknown: count,
});

function flow(completed: number): Flow {
  return {
    completed: exact(completed),
    completed_cards: exact(3),
    reopened: exact(2),
    created_remaining: exact(4),
    created_completed: exact(1),
    moved_in_remaining: exact(5),
    moved_in_completed: exact(2),
    restored_remaining: exact(6),
    restored_completed: exact(3),
    reintroduced_remaining: exact(7),
    reintroduced_completed: exact(4),
    excluded_remaining: exact(8),
    excluded_completed: exact(5),
    deleted_remaining: exact(9),
    deleted_completed: exact(6),
    scope_added: exact(22),
    scope_removed: exact(11),
    open_entered: exact(12),
    open_exited: exact(13),
    category_closed: exact(11),
    category_reopened: exact(14),
    created_open: exact(15),
    moved_in_open: exact(16),
    restored_open: exact(17),
    deleted_open: exact(18),
    closed_by_status: [
      { status_id: 1, count: exact(99) },
      { status_id: 3, count: exact(2) },
      { status_id: 4, count: exact(4) },
      { status_id: 5, count: exact(5) },
    ],
  };
}

function stock(remaining: number): StockSnapshot {
  return {
    remaining: exact(remaining),
    scope: exact(30),
    open_total: exact(10),
    unknown_cards: 0,
    by_status: [
      { status_id: 1, count: 7 },
      { status_id: 2, count: 3 },
      { status_id: 3, count: 50 },
      { status_id: 4, count: 4 },
      { status_id: 5, count: 1 },
    ],
  };
}

function response(): BurnResponse {
  const buckets: Bucket[] = [10, 22, 2].map((remaining, index) => ({
    start: `2026-09-${String(index + 1).padStart(2, "0")}T00:00:00Z`,
    end: `2026-09-${String(index + 2).padStart(2, "0")}T00:00:00Z`,
    partial: index === 2,
    current: index === 2,
    quality: "exact",
    reasons: [],
    stock: stock(remaining),
    flow: flow(7 + index * 6),
  }));
  return {
    as_of: "2026-09-03T12:00:00Z",
    from: buckets[0]!.start,
    to: buckets[2]!.end,
    requested_grain: "auto",
    resolved_grain: "1d",
    timezone: "UTC",
    settings_version: "version-one",
    cohort: { mode: "current", count: 65 },
    history_coverage: {
      project_created_at: "2026-08-01T00:00:00Z",
      mode: "current_cohort",
      has_unknown: false,
      reasons: [],
    },
    statuses: [
      {
        status_id: 1,
        name: "Review",
        category: "open",
        role: "completed",
        color: "#2563eb",
        position: 1,
      },
      {
        status_id: 2,
        name: "Archived open",
        category: "open",
        role: "excluded",
        color: "#7c3aed",
        position: 2,
      },
      {
        status_id: 3,
        name: "Closed remaining",
        category: "closed",
        role: "remaining",
        color: "#16a34a",
        position: 3,
      },
      {
        status_id: 4,
        name: "Closed excluded",
        category: "closed",
        role: "excluded",
        color: "#dc2626",
        position: 4,
      },
      {
        status_id: 5,
        name: "Done",
        category: "closed",
        role: "completed",
        color: "#ca8a04",
        position: 5,
      },
    ],
    opening: stock(100),
    buckets,
  };
}

function SharedSelection({ data }: { data: BurnResponse }) {
  const [selectedIndex, onSelect] = useState(0);
  const props = { data, selectedIndex, onSelect };
  return (
    <>
      <BurnChart range="30d" {...props} />
      <StatusFlowChart range="30d" {...props} />
    </>
  );
}

function linkOf(overrides: Partial<InsightsLink> = {}): InsightsLink {
  return {
    hover: null,
    selection: null,
    onHover: vi.fn(),
    onSelect: vi.fn(),
    ...overrides,
  };
}

function LinkedCharts({
  data,
  link,
}: {
  data: BurnResponse;
  link: InsightsLink;
}) {
  const props = { data, selectedIndex: 0, onSelect: vi.fn(), link };
  return (
    <>
      <BurnChart range="30d" {...props} />
      <StatusFlowChart range="30d" {...props} />
    </>
  );
}

// The plot rectangle sits at its viewBox size, offset by 10, so a client x of
// `10 + x(time)` lands exactly on that instant.
const CLIENT_OFFSET = 10;
function layOut(svg: Element) {
  vi.spyOn(svg, "getBoundingClientRect").mockReturnValue({
    x: CLIENT_OFFSET,
    y: 0,
    left: CLIENT_OFFSET,
    right: CLIENT_OFFSET + CHART_WIDTH,
    top: 0,
    bottom: CHART_HEIGHT,
    width: CHART_WIDTH,
    height: CHART_HEIGHT,
    toJSON: () => ({}),
  });
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("insights charts", () => {
  it("draws scope and completed lines with remaining filled between them", () => {
    const data = response();
    const { container, getByRole } = render(
      <BurnChart
        range="30d"
        data={data}
        selectedIndex={1}
        onSelect={vi.fn()}
      />,
    );
    expect(
      within(getByRole("list", { name: "Burn chart legend" }))
        .getAllByRole("listitem")
        .map((item) => item.textContent),
    ).toEqual(["Scope", "Completed", "Remaining"]);
    expect(container.querySelector("rect[data-series]")).toBeNull();
    // Scope is 30 throughout, so remaining 10, 22, 2 leaves 20, 8, 28 completed.
    const x = timeScale(data.buckets);
    const y = burnScale(30).y;
    const [a, b, c, d] = [
      data.buckets[0]!.start,
      data.buckets[1]!.start,
      data.buckets[2]!.start,
      data.buckets[2]!.end,
    ].map((time) => x(Date.parse(time)));
    expect(
      container.querySelector('[data-series="scope"]')!.getAttribute("d"),
    ).toBe(
      `M${a},${y(30)} L${b},${y(30)} L${b},${y(30)} L${c},${y(30)} L${c},${y(30)} L${d},${y(30)}`,
    );
    expect(
      container.querySelector('[data-series="completed"]')!.getAttribute("d"),
    ).toBe(
      `M${a},${y(20)} L${b},${y(20)} L${b},${y(8)} L${c},${y(8)} L${c},${y(28)} L${d},${y(28)}`,
    );
    // Along scope left to right, then back along completed: the gap between
    // the two lines is the remaining count.
    expect(
      container.querySelector('[data-series="remaining"]')!.getAttribute("d"),
    ).toBe(
      `M${a},${y(30)} L${b},${y(30)} L${b},${y(30)} L${c},${y(30)} L${c},${y(30)} L${d},${y(30)} ` +
        `L${d},${y(28)} L${c},${y(28)} L${c},${y(8)} L${b},${y(8)} L${b},${y(20)} L${a},${y(20)} Z`,
    );
    expect(
      [...container.querySelectorAll('circle[data-series$="-point"]')]
        .filter((point) => point.getAttribute("r") !== "0")
        .map((point) => [
          point.getAttribute("data-series"),
          point.getAttribute("data-bucket-index"),
          point.getAttribute("data-value"),
        ]),
    ).toEqual([
      ["scope-point", "1", "30"],
      ["completed-point", "1", "8"],
    ]);
    fireEvent.focus(getByRole("group", { name: "Burn chart selection" }));
    expect(readoutRows(getByRole("tooltip"))).toBe(
      "Scope: 30 · Completed: 8 · Remaining: 22",
    );
  });

  // The reader's locale writes these, so the expectations come from orz itself
  // with the response's zone and `as_of`: what is under test is which format
  // each place asks for, and that none of it is hand-built any more.
  it("writes the inspected span and the axis in orz's formats, on the response's clock", () => {
    const data = response();
    data.timezone = "America/New_York";
    const options = { timeZone: data.timezone, now: data.as_of };
    const bucket = data.buckets[1]!;
    const { container, getByRole, rerender } = render(
      <BurnChart
        range="30d"
        data={data}
        selectedIndex={1}
        onSelect={vi.fn()}
      />,
    );
    fireEvent.focus(getByRole("group", { name: "Burn chart selection" }));
    const day = formatTimestamp(bucket.start, "date", options);
    expect(getByRole("tooltip").firstElementChild?.textContent).toBe(day);
    expect(
      container
        .querySelector('[aria-live="polite"]')
        ?.textContent?.startsWith(`${day}; Scope: `),
    ).toBe(true);
    const start = Date.parse(data.buckets[0]!.start);
    const end = Date.parse(data.buckets.at(-1)!.end);
    expect(
      [...container.querySelectorAll('[data-axis="time"] text')].map(
        (text) => text.textContent,
      ),
    ).toEqual(
      [0, 1, 2, 3, 4].map((tick) =>
        formatTimestamp(start + ((end - start) * tick) / 4, "date", options),
      ),
    );

    // A 24h window is read by the hour, whatever the buckets' grain.
    rerender(
      <BurnChart
        range="24h"
        data={data}
        selectedIndex={1}
        onSelect={vi.fn()}
      />,
    );
    const range = formatTimestampRange(
      bucket.start,
      bucket.end,
      "datetime",
      options,
    );
    expect(getByRole("tooltip").firstElementChild?.textContent).toBe(range);
    // Each end wraps whole, so a time never parts from its AM or PM.
    const dash = range.indexOf("–");
    expect(dash).toBeGreaterThan(0);
    expect(
      [...(getByRole("tooltip").firstElementChild?.children ?? [])].map(
        (end) => [end.className, end.textContent],
      ),
    ).toEqual([
      ["inline-block", range.slice(0, dash + 1)],
      ["inline-block", range.slice(dash + 1).trimStart()],
    ]);
  });

  it("frames each chart as an orz card named by its title", () => {
    const { getByRole } = render(
      <BurnChart
        range="30d"
        data={response()}
        selectedIndex={1}
        onSelect={vi.fn()}
      />,
    );
    const figure = getByRole("figure", { name: "Burn chart" });
    expect(figure.dataset.slot).toBe("card");
    expect(
      within(figure).getByRole("heading", { level: 2, name: "Burn chart" })
        .parentElement?.dataset.slot,
    ).toBe("card-title");
    expect(
      look.on(getByRole("list", { name: "Burn chart legend" })),
    ).toMatchObject(look.words("text-ui-sm text-muted-foreground"));
  });

  it("draws the burn chart's series in the theme's first two chart colours", () => {
    const { container, getByRole } = render(
      <BurnChart
        range="30d"
        data={response()}
        selectedIndex={1}
        onSelect={vi.fn()}
      />,
    );
    expect(
      container
        .querySelector('[data-series="remaining"]')!
        .getAttribute("fill"),
    ).toBe("var(--orz-chart-1)");
    expect(
      container
        .querySelector('[data-series="completed"]')!
        .getAttribute("stroke"),
    ).toBe("var(--orz-chart-2)");
    const swatches = within(getByRole("list", { name: "Burn chart legend" }))
      .getAllByRole("listitem")
      .map((item) => item.querySelector("span")!.style.backgroundColor);
    expect(swatches).toEqual([
      "var(--orz-muted-foreground)",
      "var(--orz-chart-2)",
      "var(--orz-chart-1)",
    ]);
  });

  it("writes no colour of its own: no hex value and no dark: variant", () => {
    for (const file of ["chart-frame.tsx", "burn-chart.tsx"]) {
      const source = readFileSync(
        resolve(process.cwd(), "src/components/insights", file),
        "utf8",
      );
      expect(source).not.toMatch(/#[0-9a-fA-F]{6}\b/);
      expect(source).not.toMatch(/\bdark:/);
    }
  });

  it("draws each status band opaque, in its legend swatch's colour, a hairline apart", () => {
    const data = response();
    const { container, getByRole } = render(
      <StatusFlowChart
        range="30d"
        data={data}
        selectedIndex={0}
        onSelect={vi.fn()}
      />,
    );
    const bands = [...container.querySelectorAll('[data-series="open-stock"]')];
    const swatches = within(
      getByRole("list", { name: "Status flow chart legend" }),
    )
      .getAllByRole("listitem")
      .map((item) => item.querySelector("span")!);
    expect(bands).toHaveLength(2);
    bands.forEach((band, index) => {
      expect(band.hasAttribute("fill-opacity")).toBe(false);
      expect(band.getAttribute("stroke")).toBe("var(--orz-card)");
      expect(band.getAttribute("vector-effect")).toBe("non-scaling-stroke");
      expect(swatches[index]!.style.opacity).toBe("");
      // happy-dom keeps a swatch's colour as written, so the two compare.
      expect(swatches[index]!.style.backgroundColor).toBe(
        band.getAttribute("fill"),
      );
    });
    // The axis title is grey like the ticks, never a series' colour.
    const title = container.querySelector('[data-axis="Open"] > text')!;
    expect(title.textContent).toBe("Open");
    expect(title.getAttribute("fill")).toBe("currentColor");
    expect(
      look.on(container.querySelector('[data-axis="Open"]')!),
    ).toMatchObject(look.words("text-muted-foreground"));
  });

  it("draws the readout on orz's overlay surface", () => {
    const { getByRole } = render(
      <BurnChart
        range="30d"
        data={response()}
        selectedIndex={1}
        onSelect={vi.fn()}
      />,
    );
    fireEvent.focus(getByRole("group", { name: "Burn chart selection" }));
    const readout = look.on(getByRole("tooltip"));
    expect(readout).toMatchObject(
      look.words(
        "rounded-overlay bg-popover text-ui-sm text-popover-foreground shadow-overlay",
      ),
    );
    // Its shadow is its edge, as every overlay's is (T-1085).
    expect(readout).toMatchObject(NO_BORDER);
  });

  it("sizes chart text in viewBox units that render at the legend's size", () => {
    expect(chartFontUnits(12, 560)).toBe(12);
    expect(chartFontUnits(12, 280)).toBe(24);
    expect(chartFontUnits(12, 1120)).toBe(6);
    // Before the svg has a width, as in happy-dom.
    expect(chartFontUnits(12, 0)).toBe(10);
  });

  it("labels as many quarter points as fit, ends hanging inwards", () => {
    const five = (width: number) => [width, width, width, width, width];
    expect(timeTickCount(five(60), 16)).toBe(5);
    expect(timeTickCount(five(150), 16)).toBe(3);
    expect(timeTickCount(five(300), 16)).toBe(2);
    // 122 units apart is room for two 100-wide labels centred on their
    // points, but the first hangs right from its point and would run 28
    // units into the second.
    expect(timeTickCount(five(100), 16)).toBe(3);
  });

  it("draws the remaining swatch as translucent as the band", () => {
    const { container, getByRole } = render(
      <BurnChart
        range="30d"
        data={response()}
        selectedIndex={1}
        onSelect={vi.fn()}
      />,
    );
    const item = within(getByRole("list", { name: "Burn chart legend" }))
      .getAllByRole("listitem")
      .find((entry) => entry.textContent === "Remaining")!;
    const swatch = item.querySelector("span")!;
    const band = container.querySelector('[data-series="remaining"]')!;
    expect(swatch.style.opacity).toBe("0.35");
    expect(band.getAttribute("fill-opacity")).toBe("0.35");
    expect(swatch.style.backgroundColor).toBe(band.getAttribute("fill"));
  });

  it("scales its one axis to scope and reads every mark off it", () => {
    const data = response();
    data.buckets[2]!.stock!.scope = exact(1_000);
    const { container } = render(
      <BurnChart
        range="30d"
        data={data}
        selectedIndex={2}
        onSelect={vi.fn()}
      />,
    );
    const scale = burnScale(1_000);
    const axis = container.querySelector('[data-axis="count"]')!;
    expect(
      [...axis.querySelectorAll(":scope > g > text")].map((text) =>
        Number(text.textContent),
      ),
    ).toEqual(scale.ticks);
    const x = timeScale(data.buckets);
    // The last interval now holds 998 completed under a scope of 1000.
    expect(
      container.querySelector('[data-series="completed"]')!.getAttribute("d"),
    ).toBe(stepPath(data.buckets, [20, 8, 998], x, scale.y));
    expect(
      container.querySelector('[data-series="scope"]')!.getAttribute("d"),
    ).toBe(stepPath(data.buckets, [30, 30, 1_000], x, scale.y));
    const band = container
      .querySelector('[data-series="remaining"]')!
      .getAttribute("d")!;
    const end = x(Date.parse(data.buckets[2]!.end));
    expect(band).toContain(`L${end},${scale.y(1_000)} L${end},${scale.y(998)}`);
    expect(
      container
        .querySelector(
          '[data-series="completed-point"][data-bucket-index="2"]',
        )!
        .getAttribute("cy"),
    ).toBe(String(scale.y(998)));
  });

  it("draws one axis on the left that owns the gridlines and has no title", () => {
    const { container, getByRole } = render(
      <BurnChart
        range="30d"
        data={response()}
        selectedIndex={1}
        onSelect={vi.fn()}
      />,
    );
    const svg = getByRole("img", { name: "Burn chart" });
    expect(
      [...svg.querySelectorAll("[data-axis]")].map((axis) =>
        axis.getAttribute("data-axis"),
      ),
    ).toEqual(["count", "time"]);
    const axis = svg.querySelector('[data-axis="count"]')!;
    expect(axis.querySelector(":scope > text")).toBeNull();
    const ticks = axis.querySelectorAll(":scope > g");
    expect(ticks.length).toBeGreaterThan(1);
    for (const tick of ticks) {
      const line = tick.querySelector("line")!;
      const text = tick.querySelector("text")!;
      expect(line.getAttribute("x1")).toBe(String(PLOT_LEFT));
      expect(line.getAttribute("x2")).toBe(String(PLOT_RIGHT));
      expect(text.getAttribute("x")).toBe(String(PLOT_LEFT - 10));
      expect(text.getAttribute("text-anchor")).toBe("end");
    }
    expect(container.querySelector("[data-side]")).toBeNull();
  });

  it("shows open status composition by category and omits closed statuses from series, legend and tooltip", () => {
    const data = response();
    const { container, getByRole } = render(
      <StatusFlowChart
        range="30d"
        data={data}
        selectedIndex={0}
        onSelect={vi.fn()}
      />,
    );
    expect(
      [...container.querySelectorAll("[data-series]")].map((path) => [
        path.getAttribute("data-series"),
        path.getAttribute("data-status-id"),
      ]),
    ).toEqual([
      ["open-stock", "1"],
      ["open-stock", "2"],
    ]);
    expect(
      within(getByRole("list", { name: "Status flow chart legend" }))
        .getAllByRole("listitem")
        .map((item) => item.textContent),
    ).toEqual(["Review", "Archived open"]);
    fireEvent.focus(
      getByRole("group", { name: "Status flow chart selection" }),
    );
    expect(readoutRows(getByRole("tooltip"))).toBe(
      "Review: 7 · Archived open: 3 · Open: 10",
    );
    const scale = countScale(10, PLOT_TOP, PLOT_BOTTOM);
    const x = timeScale(data.buckets);
    const firstEnd = x(Date.parse(data.buckets[0]!.end));
    const review = container.querySelector('[data-status-id="1"]')!;
    const archived = container.querySelector('[data-status-id="2"]')!;
    expect(review.getAttribute("d")).toContain(
      `M${PLOT_LEFT},${scale.y(7)} L${firstEnd},${scale.y(7)}`,
    );
    expect(archived.getAttribute("d")).toContain(
      `M${PLOT_LEFT},${scale.y(10)} L${firstEnd},${scale.y(10)}`,
    );
    expect(archived.getAttribute("d")).toContain(
      `L${firstEnd},${scale.y(7)} L${PLOT_LEFT},${scale.y(7)} Z`,
    );
  });

  it("shares keyboard selection between both charts and clamps at the first and last intervals", () => {
    const { container, getByRole } = render(
      <SharedSelection data={response()} />,
    );
    const burn = getByRole("group", { name: "Burn chart selection" });
    const status = getByRole("group", { name: "Status flow chart selection" });
    const expectSelection = (index: number) =>
      expect(
        [...container.querySelectorAll("[data-selected-bucket]")].map(
          (element) => element.getAttribute("data-selected-bucket"),
        ),
      ).toEqual([String(index), String(index)]);
    expect(burn.getAttribute("tabindex")).toBe("0");
    expect(status.getAttribute("tabindex")).toBe("0");
    expectSelection(0);
    fireEvent.keyDown(burn, { key: "ArrowRight" });
    expectSelection(1);
    expect(readoutRows(within(burn).getByRole("tooltip"))).toBe(
      "Scope: 30 · Completed: 8 · Remaining: 22",
    );
    fireEvent.keyDown(status, { key: "End" });
    expectSelection(2);
    fireEvent.keyDown(status, { key: "ArrowRight" });
    expectSelection(2);
    fireEvent.keyDown(status, { key: "ArrowUp" });
    expectSelection(1);
    fireEvent.keyDown(burn, { key: "Home" });
    expectSelection(0);
    fireEvent.keyDown(burn, { key: "ArrowLeft" });
    expectSelection(0);
    fireEvent.keyDown(burn, { key: "ArrowDown" });
    expectSelection(1);
    fireEvent.keyDown(burn, { key: "Escape" });
    expect(within(burn).queryByRole("tooltip")).toBeNull();
    expectSelection(1);
  });

  it.each([
    { Chart: BurnChart, title: "Burn chart" },
    { Chart: StatusFlowChart, title: "Status flow chart" },
  ])(
    "selects $title intervals by pointer, drag and touch in a 560-wide layout",
    ({ Chart, title }) => {
      const data = response();
      const onSelect = vi.fn();
      const { getByRole } = render(
        <Chart range="30d" data={data} selectedIndex={0} onSelect={onSelect} />,
      );
      const group = getByRole("group", { name: `${title} selection` });
      const svg = getByRole("img", { name: title });
      expect(svg.getAttribute("viewBox")).toBe("0 0 560 340");
      const bounds = vi.spyOn(svg, "getBoundingClientRect").mockReturnValue({
        x: 10,
        y: 0,
        left: 10,
        right: 570,
        top: 0,
        bottom: 340,
        width: 560,
        height: 340,
        toJSON: () => ({}),
      });
      const clientX = (index: number) =>
        10 + bucketX(data.buckets[index]!, timeScale(data.buckets));
      fireEvent.pointerDown(group, {
        clientX: clientX(2),
        pointerId: 1,
        buttons: 1,
      });
      expect(onSelect).toHaveBeenLastCalledWith(2);
      fireEvent.pointerMove(group, { clientX: clientX(1), buttons: 1 });
      expect(onSelect).toHaveBeenLastCalledWith(1);
      fireEvent.pointerDown(group, { clientX: -200, pointerId: 2 });
      expect(onSelect).toHaveBeenLastCalledWith(0);
      fireEvent.touchStart(group, { touches: [{ clientX: clientX(1) }] });
      expect(onSelect).toHaveBeenLastCalledWith(1);
      fireEvent.touchMove(group, { touches: [{ clientX: 900 }] });
      expect(onSelect).toHaveBeenLastCalledWith(2);
      fireEvent.click(group, { clientX: clientX(0) });
      expect(onSelect).toHaveBeenLastCalledWith(0);
      expect(getByRole("tooltip")).toBeTruthy();
      fireEvent.pointerLeave(group);
      expect(within(group).queryByRole("tooltip")).toBeNull();
      bounds.mockReturnValue({
        x: 10,
        y: 0,
        left: 10,
        right: 290,
        top: 0,
        bottom: 170,
        width: 280,
        height: 170,
        toJSON: () => ({}),
      });
      fireEvent.pointerDown(group, {
        clientX: 10 + (clientX(2) - 10) / 2,
        pointerId: 3,
      });
      expect(onSelect).toHaveBeenLastCalledWith(2);
      onSelect.mockClear();
      bounds.mockReturnValue({
        x: 10,
        y: 0,
        left: 10,
        right: 10,
        top: 0,
        bottom: 0,
        width: 0,
        height: 0,
        toJSON: () => ({}),
      });
      fireEvent.pointerDown(group, { clientX: 50, pointerId: 4 });
      expect(onSelect).not.toHaveBeenCalled();
    },
  );

  it("marks a hovered instant with one line and a hovered day with a band, in both charts", () => {
    const data = response();
    const x = timeScale(data.buckets);
    const at = Date.parse("2026-09-02T06:00:00Z");
    const { container, rerender } = render(
      <LinkedCharts data={data} link={linkOf({ hover: { at } })} />,
    );
    const marks = () => [...container.querySelectorAll('[data-mark="hover"]')];
    expect(marks().map((mark) => mark.tagName.toLowerCase())).toEqual([
      "line",
      "line",
    ]);
    for (const mark of marks()) {
      expect(mark.getAttribute("data-hover")).toBe("instant");
      expect(mark.getAttribute("x1")).toBe(String(x(at)));
      expect(mark.getAttribute("x2")).toBe(String(x(at)));
      expect(mark.getAttribute("y1")).toBe(String(PLOT_TOP));
      expect(mark.getAttribute("y2")).toBe(String(PLOT_BOTTOM));
    }
    // A whole activity cell has width on this axis, so it reads as a band.
    const day = {
      start: Date.parse(data.buckets[1]!.start),
      end: Date.parse(data.buckets[1]!.end),
    };
    rerender(
      <LinkedCharts data={data} link={linkOf({ hover: { at, span: day } })} />,
    );
    expect(marks().map((mark) => mark.tagName.toLowerCase())).toEqual([
      "rect",
      "rect",
    ]);
    for (const mark of marks()) {
      expect(mark.getAttribute("data-hover")).toBe("span");
      expect(Number(mark.getAttribute("x"))).toBeCloseTo(x(day.start));
      expect(Number(mark.getAttribute("width"))).toBeCloseTo(
        x(day.end) - x(day.start),
      );
      expect(Number(mark.getAttribute("y"))).toBe(PLOT_TOP);
      expect(Number(mark.getAttribute("height"))).toBe(PLOT_BOTTOM - PLOT_TOP);
    }
  });

  it("draws one vertical line while the pointer is on the chart, not two", () => {
    const data = response();
    const at = Date.parse("2026-09-02T06:00:00Z");
    const { container, getByRole } = render(
      <BurnChart
        range="30d"
        data={data}
        selectedIndex={0}
        onSelect={vi.fn()}
        link={linkOf({ hover: { at } })}
      />,
    );
    layOut(getByRole("img", { name: "Burn chart" }));
    fireEvent.pointerMove(
      getByRole("group", { name: "Burn chart selection" }),
      { clientX: CLIENT_OFFSET + timeScale(data.buckets)(at) },
    );
    // Pointing at the chart also raises its own bucket inspector, which reads
    // the bucket's centre. Two full-height lines a few pixels apart claim two
    // different instants, so the inspector keeps the tooltip and drops its line.
    expect(getByRole("tooltip")).toBeTruthy();
    const verticals = [...container.querySelectorAll("line")].filter(
      (line) =>
        line.getAttribute("y1") === String(PLOT_TOP) &&
        line.getAttribute("y2") === String(PLOT_BOTTOM),
    );
    expect(verticals).toHaveLength(1);
    expect(verticals[0]!.getAttribute("data-hover")).toBe("instant");
  });

  it("clips the selection band to its own window and draws nothing outside it", () => {
    const data = response();
    const x = timeScale(data.buckets);
    const overrun = {
      start: Date.parse("2026-08-31T12:00:00Z"),
      end: Date.parse("2026-09-01T12:00:00Z"),
    };
    const { container, rerender } = render(
      <LinkedCharts data={data} link={linkOf({ selection: overrun })} />,
    );
    const bands = () =>
      [
        ...container.querySelectorAll('[data-mark="selection"]'),
      ] as SVGElement[];
    expect(bands()).toHaveLength(2);
    for (const band of bands()) {
      expect(Number(band.getAttribute("x"))).toBe(PLOT_LEFT);
      expect(Number(band.getAttribute("width"))).toBeCloseTo(
        x(overrun.end) - PLOT_LEFT,
      );
      expect(Number(band.getAttribute("y"))).toBe(PLOT_TOP);
      expect(Number(band.getAttribute("height"))).toBe(PLOT_BOTTOM - PLOT_TOP);
    }
    // Selections that miss this window leave no trace at all: no band, no hint.
    rerender(
      <LinkedCharts
        data={data}
        link={linkOf({
          selection: {
            start: Date.parse("2026-08-20T00:00:00Z"),
            end: Date.parse("2026-08-21T00:00:00Z"),
          },
          hover: {
            at: Date.parse("2026-08-20T06:00:00Z"),
            span: {
              start: Date.parse("2026-08-20T00:00:00Z"),
              end: Date.parse("2026-08-21T00:00:00Z"),
            },
          },
        })}
      />,
    );
    expect(container.querySelectorAll("[data-mark]")).toHaveLength(0);
    // A selection touching the first bucket's start still ends outside it.
    rerender(
      <LinkedCharts
        data={data}
        link={linkOf({
          selection: {
            start: Date.parse("2026-08-31T00:00:00Z"),
            end: Date.parse("2026-09-01T00:00:00Z"),
          },
        })}
      />,
    );
    expect(container.querySelectorAll("[data-mark]")).toHaveLength(0);
  });

  it("selects a normalised span from a backwards drag without moving the window", () => {
    const data = response();
    const link = linkOf();
    const { container, getByRole } = render(
      <BurnChart
        range="30d"
        data={data}
        selectedIndex={0}
        onSelect={vi.fn()}
        link={link}
      />,
    );
    layOut(getByRole("img", { name: "Burn chart" }));
    const group = getByRole("group", { name: "Burn chart selection" });
    const x = timeScale(data.buckets);
    const axis = container.querySelector('[data-axis="time"]')!.outerHTML;
    const later = Date.parse("2026-09-03T00:00:00Z");
    const earlier = Date.parse("2026-09-01T12:00:00Z");
    fireEvent.pointerDown(group, {
      clientX: CLIENT_OFFSET + x(later),
      pointerId: 1,
    });
    fireEvent.pointerMove(group, {
      clientX: CLIENT_OFFSET + x(earlier),
      pointerId: 1,
      buttons: 1,
    });
    fireEvent.pointerUp(group, {
      clientX: CLIENT_OFFSET + x(earlier),
      pointerId: 1,
    });
    const span = vi.mocked(link.onSelect).mock.lastCall![0]!;
    expect(span.start).toBeLessThan(span.end);
    expect(span.start).toBeCloseTo(earlier, -3);
    expect(span.end).toBeCloseTo(later, -3);
    // Reading a range never rescales the axis it was read from.
    expect(container.querySelector('[data-axis="time"]')!.outerHTML).toBe(axis);

    // A click keeps its existing meaning — inspect this bucket. Selecting on it
    // too would hand the reader a band on their very first click, and the only
    // gesture that takes one back is Escape.
    vi.mocked(link.onSelect).mockClear();
    const clicked = data.buckets[1]!;
    const middle = CLIENT_OFFSET + bucketX(clicked, x);
    fireEvent.pointerDown(group, { clientX: middle, pointerId: 2, button: 0 });
    fireEvent.pointerUp(group, { clientX: middle + 1, pointerId: 2 });
    expect(link.onSelect).not.toHaveBeenCalled();

    fireEvent.keyDown(group, { key: "Escape" });
    expect(link.onSelect).toHaveBeenLastCalledWith(null);
  });

  it("refuses to drag from a non-primary button, or once one is released", () => {
    const data = response();
    const link = linkOf();
    const { container } = render(
      <BurnChart
        range="30d"
        data={data}
        selectedIndex={0}
        onSelect={vi.fn()}
        link={link}
      />,
    );
    const group = container.querySelector("fieldset")!;
    layOut(container.querySelector('svg[role="img"]')!);
    const x = timeScale(data.buckets);
    const from =
      CLIENT_OFFSET + x(Date.parse(data.buckets[0]!.start) + 3_600_000);
    const to = CLIENT_OFFSET + x(Date.parse(data.buckets[2]!.start));

    // A right-click's release can be swallowed by the context menu.
    fireEvent.pointerDown(group, { clientX: from, pointerId: 3, button: 2 });
    fireEvent.pointerMove(group, { clientX: to, pointerId: 3, buttons: 2 });
    expect(link.onSelect).not.toHaveBeenCalled();

    // And a primary drag whose release never arrives must not keep extending
    // on bare movement afterwards.
    fireEvent.pointerDown(group, { clientX: from, pointerId: 4, button: 0 });
    fireEvent.pointerMove(group, { clientX: to, pointerId: 4, buttons: 0 });
    expect(link.onSelect).not.toHaveBeenCalled();
  });

  it("reports the instant under the pointer and clears it on leave", () => {
    const data = response();
    const link = linkOf();
    const { getByRole } = render(
      <StatusFlowChart
        range="30d"
        data={data}
        selectedIndex={0}
        onSelect={vi.fn()}
        link={link}
      />,
    );
    layOut(getByRole("img", { name: "Status flow chart" }));
    const group = getByRole("group", { name: "Status flow chart selection" });
    const x = timeScale(data.buckets);
    const at = Date.parse("2026-09-02T12:00:00Z");
    fireEvent.pointerMove(group, { clientX: CLIENT_OFFSET + x(at) });
    const hover = vi.mocked(link.onHover).mock.lastCall![0]!;
    expect(hover.at).toBeCloseTo(at, -3);
    expect(hover.span).toBeUndefined();
    expect(link.onSelect).not.toHaveBeenCalled();
    // The last instant of the window, never the exclusive end past its edge.
    fireEvent.pointerMove(group, {
      clientX: CLIENT_OFFSET + CHART_WIDTH + 200,
    });
    expect(vi.mocked(link.onHover).mock.lastCall![0]!.at).toBe(
      Date.parse(data.buckets[2]!.end) - 1,
    );
    fireEvent.pointerLeave(group);
    expect(link.onHover).toHaveBeenLastCalledWith(null);
  });

  it("breaks both lines and the band across an unknown interval", () => {
    const data = response();
    const middle = data.buckets[1]!;
    middle.stock!.remaining = unknown(8, 2);
    middle.quality = "mixed";
    const { container, getByRole } = render(
      <BurnChart
        range="30d"
        data={data}
        selectedIndex={1}
        onSelect={vi.fn()}
      />,
    );
    const x = timeScale(data.buckets);
    const y = lineCountScale([20, 28, 30], PLOT_TOP, PLOT_BOTTOM).y;
    const from = x(Date.parse(middle.start));
    const to = x(Date.parse(middle.end));
    const d = (series: string) =>
      container.querySelector(`[data-series="${series}"]`)!.getAttribute("d")!;
    expect(d("scope").split(" M")).toEqual([
      `M${PLOT_LEFT},${y(30)} L${from},${y(30)}`,
      `${to},${y(30)} L${PLOT_RIGHT},${y(30)}`,
    ]);
    expect(d("completed").split(" M")).toEqual([
      `M${PLOT_LEFT},${y(20)} L${from},${y(20)}`,
      `${to},${y(28)} L${PLOT_RIGHT},${y(28)}`,
    ]);
    expect(d("remaining")).toBe(
      `M${PLOT_LEFT},${y(30)} L${from},${y(30)} L${from},${y(20)} L${PLOT_LEFT},${y(20)} Z ` +
        `M${to},${y(30)} L${PLOT_RIGHT},${y(30)} L${PLOT_RIGHT},${y(28)} L${to},${y(28)} Z`,
    );
    expect(
      container.querySelector('[data-series$="-point"][data-bucket-index="1"]'),
    ).toBeNull();
    fireEvent.focus(getByRole("group", { name: "Burn chart selection" }));
    expect(readoutRows(getByRole("tooltip"))).toBe(
      "Scope: 30 · Completed: — · Remaining: —",
    );
  });

  it.each(["unknown total", "unknown cards", "missing stock"] as const)(
    "gaps open composition for %s while preserving independently known burn measures",
    (scenario) => {
      const data = response();
      const middle = data.buckets[1]!;
      if (scenario === "unknown total") {
        middle.stock!.open_total = unknown(10, 1);
      } else if (scenario === "unknown cards") {
        middle.stock!.unknown_cards = 1;
      } else {
        middle.stock = null;
      }
      const { container, getByRole } = render(<SharedSelection data={data} />);
      const x = timeScale(data.buckets);
      for (const path of container.querySelectorAll(
        '[data-series="open-stock"]',
      )) {
        const segments = path.getAttribute("d")!.match(/M[^M]+/g)!;
        expect(segments).toHaveLength(2);
        expect(segments[0]).toContain(` L${x(Date.parse(middle.start))},`);
        expect(segments[0]).toMatch(/ Z\s*$/);
        expect(segments[1]!.startsWith(`M${x(Date.parse(middle.end))},`)).toBe(
          true,
        );
        expect(segments[1]).toContain(` L${PLOT_RIGHT},`);
        expect(segments[1]).toMatch(/ Z$/);
      }
      if (scenario !== "missing stock") {
        for (const [series, value] of [
          ["scope-point", "30"],
          ["completed-point", "8"],
        ]) {
          expect(
            container
              .querySelector(
                `[data-series="${series}"][data-bucket-index="1"]`,
              )!
              .getAttribute("data-value"),
          ).toBe(value);
        }
      }
      fireEvent.keyDown(
        getByRole("group", { name: "Status flow chart selection" }),
        { key: "ArrowRight" },
      );
      expect(readoutRows(getByRole("tooltip"))).toBe(
        "Review: — · Archived open: — · Open: —",
      );
    },
  );

  it("ignores the completion flow", () => {
    const data = response();
    const { getByRole, rerender } = render(
      <BurnChart
        range="30d"
        data={data}
        selectedIndex={1}
        onSelect={vi.fn()}
      />,
    );
    const before = getByRole("img", { name: "Burn chart" }).outerHTML;
    data.buckets[1]!.flow!.completed = unknown(3, 2);
    data.buckets[2]!.flow!.completed = exact(1_000_000_000);
    rerender(
      <BurnChart
        range="30d"
        data={data}
        selectedIndex={1}
        onSelect={vi.fn()}
      />,
    );
    expect(getByRole("img", { name: "Burn chart" }).outerHTML).toBe(before);
    fireEvent.focus(getByRole("group", { name: "Burn chart selection" }));
    expect(readoutRows(getByRole("tooltip"))).toBe(
      "Scope: 30 · Completed: 8 · Remaining: 22",
    );
  });

  it("uses elapsed time for step boundaries, point positions and selection across DST and a short final interval", () => {
    const data = response();
    // New York's spring transition: 24 hours, 23 hours, then 6 hours.
    const boundaries = [
      "2026-03-07T00:00:00-05:00",
      "2026-03-08T00:00:00-05:00",
      "2026-03-09T00:00:00-04:00",
      "2026-03-09T06:00:00-04:00",
    ];
    data.timezone = "America/New_York";
    data.from = boundaries[0]!;
    data.to = boundaries[3]!;
    data.as_of = boundaries[3]!;
    data.buckets.forEach((bucket, index) => {
      bucket.start = boundaries[index]!;
      bucket.end = boundaries[index + 1]!;
    });
    const x = timeScale(data.buckets);
    const width = PLOT_RIGHT - PLOT_LEFT;
    expect(x(Date.parse(boundaries[0]!))).toBe(PLOT_LEFT);
    expect(x(Date.parse(boundaries[1]!))).toBeCloseTo(
      PLOT_LEFT + (width * 24) / 53,
    );
    expect(x(Date.parse(boundaries[2]!))).toBeCloseTo(
      PLOT_LEFT + (width * 47) / 53,
    );
    expect(x(Date.parse(boundaries[3]!))).toBe(PLOT_RIGHT);
    expect(bucketX(data.buckets[2]!, x)).toBeCloseTo(
      PLOT_LEFT + (width * 50) / 53,
    );
    const { container, getByRole } = render(<SharedSelection data={data} />);
    const points = container.querySelectorAll(
      '[data-series="completed-point"]',
    );
    expect(points).toHaveLength(3);
    for (const [index, center] of [12, 35.5, 50].entries()) {
      expect(Number(points[index]!.getAttribute("cx"))).toBeCloseTo(
        PLOT_LEFT + (width * center) / 53,
      );
    }
    const y = burnScale(30).y;
    const completed = container.querySelector('[data-series="completed"]')!;
    expect(completed.getAttribute("d")).toContain(
      `L${x(Date.parse(boundaries[1]!))},${y(20)} L${x(Date.parse(boundaries[1]!))},${y(8)}`,
    );
    expect(completed.getAttribute("d")).toContain(
      `L${x(Date.parse(boundaries[2]!))},${y(8)} L${x(Date.parse(boundaries[2]!))},${y(28)}`,
    );
    for (const path of container.querySelectorAll(
      '[data-series="open-stock"]',
    )) {
      for (const boundary of boundaries.slice(1, 3)) {
        expect(path.getAttribute("d")).toContain(
          `L${x(Date.parse(boundary))},`,
        );
      }
    }
    for (const title of ["Burn chart", "Status flow chart"]) {
      const svg = getByRole("img", { name: title });
      vi.spyOn(svg, "getBoundingClientRect").mockReturnValue({
        x: 10,
        y: 0,
        left: 10,
        right: 570,
        top: 0,
        bottom: CHART_HEIGHT,
        width: CHART_WIDTH,
        height: CHART_HEIGHT,
        toJSON: () => ({}),
      });
      const group = getByRole("group", { name: `${title} selection` });
      for (const [hours, selected] of [
        [20, 0],
        [40, 1],
        [50, 2],
      ] as const) {
        fireEvent.pointerMove(group, {
          clientX: 10 + PLOT_LEFT + (width * hours) / 53,
        });
        expect(
          [...container.querySelectorAll("[data-selected-bucket]")].map(
            (element) => element.getAttribute("data-selected-bucket"),
          ),
        ).toEqual([String(selected), String(selected)]);
      }
    }
  });

  it("draws observed values across their full intervals and restarts after unknown intervals", () => {
    const buckets = response().buckets;
    const hours = (time: number) =>
      (time - Date.parse(buckets[0]!.start)) / 3_600_000;
    expect(stepPath(buckets, [10, 22, 2], hours, (value) => value)).toBe(
      "M0,10 L24,10 L24,22 L48,22 L48,2 L72,2",
    );
    expect(stepPath(buckets, [10, null, 2], hours, (value) => value)).toBe(
      "M0,10 L24,10 M48,2 L72,2",
    );
    expect(stepPath(buckets, [null, 0, null], hours, (value) => value)).toBe(
      "M24,0 L48,0",
    );
  });

  it.each([0, 1, 2, 7, 22, 1_000_000_000])(
    "uses zero-based integer count axes for a maximum of %s",
    (max) => {
      // The burn chart's untitled axis follows scope; the status flow's follows
      // the open total.
      const scales = [
        { axis: "count", top: PLOT_TOP, bottom: PLOT_BOTTOM, intervals: 4 },
        { axis: "Open", top: PLOT_TOP, bottom: PLOT_BOTTOM, intervals: 4 },
      ];
      const data = response();
      for (const bucket of data.buckets) {
        bucket.stock!.scope = exact(max);
        bucket.stock!.remaining = exact(max);
        bucket.stock!.open_total = exact(max);
        bucket.stock!.by_status = [{ status_id: 1, count: max }];
      }
      const { container } = render(<SharedSelection data={data} />);
      for (const { axis: name, top, bottom, intervals } of scales) {
        const scale = countScale(max, top, bottom, intervals);
        expect(scale.ticks[0]).toBe(0);
        expect(scale.ticks.every(Number.isInteger)).toBe(true);
        expect(scale.ticks.at(-1)).toBeGreaterThanOrEqual(Math.max(1, max));
        expect(scale.y(0)).toBe(bottom);
        expect(scale.y(scale.ticks.at(-1)!)).toBe(top);
        expect(scale.y(max)).toBeGreaterThanOrEqual(top);
        expect(scale.y(max)).toBeLessThanOrEqual(bottom);
        for (let index = 1; index < scale.ticks.length; index++) {
          expect(scale.ticks[index]).toBeGreaterThan(scale.ticks[index - 1]!);
        }
        const axis = container.querySelector(`[data-axis="${name}"]`)!;
        const ticks = [...axis.querySelectorAll(":scope > g > text")].map(
          (text) => Number(text.textContent),
        );
        expect(ticks).toEqual(scale.ticks);
        expect(
          [...axis.querySelectorAll("line")].map((line) =>
            Number(line.getAttribute("y1")),
          ),
        ).toEqual(scale.ticks.map(scale.y));
      }
    },
  );

  it.each([
    [1, [0, 1]],
    [7, [0, 2, 4, 6, 8]],
    [22, [0, 5, 10, 15, 20, 25]],
    [40, [0, 10, 20, 30, 40]],
    [45, [0, 10, 20, 30, 40, 50]],
    [47, [0, 10, 20, 30, 40, 50]],
  ])(
    "puts a maximum of %s under a ceiling that follows the data",
    (max, ticks) => {
      // Literal oracles, not a second call to countScale: the ceiling is the
      // whole point. Four rounded steps used to put 22 under 40 and 45 under 80.
      expect(countScale(max, PLOT_TOP, PLOT_BOTTOM).ticks).toEqual(ticks);
    },
  );

  it.each([25, 50])(
    "lets a maximum of %s sit exactly on the top gridline",
    (max) => {
      // A nice step divides these exactly, so the series touches PLOT_TOP with
      // no headroom. That is deliberate: inventing a step to leave room is what
      // produced the loose axes, and the SVG has room above PLOT_TOP to draw in.
      const scale = countScale(max, PLOT_TOP, PLOT_BOTTOM);
      expect(scale.ticks.at(-1)).toBe(max);
      expect(scale.y(max)).toBe(PLOT_TOP);
    },
  );

  // Each pair is the lowest and the highest value drawn.
  it.each([
    ["a month of a large project", [780, 1250], [750, 1000, 1250]],
    ["a week of one", [1217, 1252], [1210, 1220, 1230, 1240, 1250, 1260]],
    ["a lowest value on a gridline", [1200, 1250], [1175, 1200, 1225, 1250]],
    ["the first span off 0", [501, 1250], [500, 750, 1000, 1250]],
    [
      "a window where nothing moved",
      [1250, 1250],
      [1248, 1249, 1250, 1251, 1252],
    ],
    ["one card in the window", [1249, 1250], [1247, 1248, 1249, 1250, 1251]],
  ])(
    "starts a line axis just under the lowest value: %s",
    (_, values, ticks) => {
      const scale = lineCountScale(values, PLOT_TOP, PLOT_BOTTOM);
      expect(scale.ticks).toEqual(ticks);
      expect(scale.y(ticks[0]!)).toBe(PLOT_BOTTOM);
      expect(scale.y(ticks.at(-1)!)).toBe(PLOT_TOP);
      // Only a 0 may lie on the floor, so no value here does.
      for (const value of values)
        expect(scale.y(value)).toBeLessThan(PLOT_BOTTOM);
    },
  );

  it.each([
    ["a project from its first day", [0, 1250], [0, 250, 500, 750, 1000, 1250]],
    ["a floor one gridline up", [500, 1250], [0, 250, 500, 750, 1000, 1250]],
    ["a project of one card", [1, 1], [0, 1]],
    ["a project of five cards", [4, 5], [0, 1, 2, 3, 4, 5]],
    ["no value known", [], [0, 1]],
  ])("keeps a line axis on 0: %s", (_, values, ticks) => {
    expect(lineCountScale(values, PLOT_TOP, PLOT_BOTTOM).ticks).toEqual(ticks);
  });

  it("fits the burn chart's axis to its lines, and leaves the stacked chart's on 0", () => {
    const data = response();
    data.buckets.forEach((bucket, index) => {
      const scope = [850, 980, 1250][index]!;
      bucket.stock!.scope = exact(scope);
      bucket.stock!.remaining = exact([70, 30, 25][index]!);
      bucket.stock!.open_total = exact(900);
      bucket.stock!.by_status = [{ status_id: 1, count: 900 }];
    });
    // A day the server lost says nothing about how low the lines go.
    data.buckets[1]!.stock!.remaining = unknown(0, 30);
    const { container } = render(<SharedSelection data={data} />);
    const ticks = (axis: string) =>
      [...container.querySelectorAll(`[data-axis="${axis}"] > g > text`)].map(
        (text) => Number(text.textContent),
      );
    expect(ticks("count")).toEqual([750, 1000, 1250]);
    expect(ticks("Open")[0]).toBe(0);
    const y = (value: number) =>
      PLOT_BOTTOM - ((value - 750) / 500) * (PLOT_BOTTOM - PLOT_TOP);
    const x = timeScale(data.buckets);
    expect(
      container.querySelector('[data-series="scope"]')!.getAttribute("d"),
    ).toBe(stepPath(data.buckets, [850, null, 1250], x, y));
    expect(
      container.querySelector('[data-series="completed"]')!.getAttribute("d"),
    ).toBe(stepPath(data.buckets, [780, null, 1225], x, y));
    expect(
      container
        .querySelector('[data-series="completed-point"]')!
        .getAttribute("cy"),
    ).toBe(String(y(780)));
  });

  it.each(["empty", "zero", "one", "all unknown", "not applicable"])(
    "renders finite geometry for %s data",
    (scenario) => {
      const data = response();
      if (scenario === "empty") data.buckets = [];
      if (scenario === "one") data.buckets = data.buckets.slice(0, 1);
      for (const bucket of data.buckets) {
        if (scenario === "not applicable") {
          bucket.quality = "not_applicable";
          bucket.stock = null;
          bucket.flow = null;
        } else if (scenario === "zero" || scenario === "all unknown") {
          const value = scenario === "zero" ? exact(0) : unknown(0, 1);
          // Scope and remaining count the same cards, so the server leaves
          // both unknown together.
          bucket.stock!.scope = value;
          bucket.stock!.remaining = value;
          bucket.stock!.open_total = value;
          bucket.stock!.unknown_cards = scenario === "zero" ? 0 : 1;
          bucket.stock!.by_status = bucket.stock!.by_status.map((entry) => ({
            ...entry,
            count: 0,
          }));
          bucket.flow!.completed = value;
          bucket.quality = scenario === "zero" ? "exact" : "unknown";
        }
      }
      const onSelect = vi.fn();
      const { container, getByRole } = render(
        <>
          <BurnChart
            range="30d"
            data={data}
            selectedIndex={999}
            onSelect={onSelect}
          />
          <StatusFlowChart
            range="30d"
            data={data}
            selectedIndex={999}
            onSelect={onSelect}
          />
        </>,
      );
      const svgs = container.querySelectorAll('svg[role="img"]');
      expect(svgs).toHaveLength(2);
      for (const svg of svgs) {
        expect(svg.outerHTML).not.toMatch(/NaN|Infinity/);
        for (const path of svg.querySelectorAll("path[d]")) {
          const coordinates = path
            .getAttribute("d")!
            .replace(/[MLZ]/g, " ")
            .split(/[\s,]+/)
            .filter(Boolean)
            .map(Number);
          expect(coordinates.every(Number.isFinite)).toBe(true);
        }
        for (const element of svg.querySelectorAll(
          "rect, circle, line, text",
        )) {
          for (const name of [
            "x",
            "y",
            "x1",
            "x2",
            "y1",
            "y2",
            "cx",
            "cy",
            "width",
            "height",
            "r",
          ]) {
            const attribute = element.getAttribute(name);
            if (attribute !== null) {
              expect(Number.isFinite(Number(attribute))).toBe(true);
              if (["width", "height", "r"].includes(name)) {
                expect(Number(attribute)).toBeGreaterThanOrEqual(0);
              }
            }
          }
        }
      }
      if (scenario === "empty") {
        for (const title of ["Burn chart", "Status flow chart"]) {
          const group = getByRole("group", { name: `${title} selection` });
          expect(group.getAttribute("tabindex")).toBe("-1");
          fireEvent.keyDown(group, { key: "End" });
          fireEvent.pointerDown(group, { clientX: 100, pointerId: 1 });
        }
        expect(onSelect).not.toHaveBeenCalled();
        expect(container.querySelector("[data-selected-bucket]")).toBeNull();
      } else {
        for (const svg of svgs) {
          expect(svg.getAttribute("data-selected-bucket")).toBe(
            String(data.buckets.length - 1),
          );
        }
      }
      if (scenario === "one") {
        const midpoint = (PLOT_LEFT + PLOT_RIGHT) / 2;
        for (const series of ["scope-point", "completed-point"]) {
          expect(
            Number(
              container
                .querySelector(`[data-series="${series}"]`)!
                .getAttribute("cx"),
            ),
          ).toBe(midpoint);
        }
        const y = burnScale(30).y(30);
        expect(
          container.querySelector('[data-series="scope"]')!.getAttribute("d"),
        ).toBe(`M${PLOT_LEFT},${y} L${PLOT_RIGHT},${y}`);
        for (const path of container.querySelectorAll(
          '[data-series="open-stock"]',
        )) {
          expect(path.getAttribute("d")).toMatch(/ Z$/);
          expect(path.getAttribute("d")).toContain(`M${PLOT_LEFT},`);
          expect(path.getAttribute("d")).toContain(`L${PLOT_RIGHT},`);
        }
      }
      if (scenario === "zero") {
        const points = container.querySelectorAll('[data-series$="-point"]');
        expect(points).toHaveLength(6);
        for (const point of points) {
          expect(Number(point.getAttribute("cy"))).toBe(PLOT_BOTTOM);
        }
      }
      if (scenario === "all unknown" || scenario === "not applicable") {
        expect(container.querySelector('[data-series$="-point"]')).toBeNull();
        for (const path of container.querySelectorAll("path[data-series]")) {
          expect(path.getAttribute("d")).toBe("");
        }
      }
    },
  );
});

describe("insights readout", () => {
  const entry = (label: string, value: string) => ({
    label,
    value,
    color: "currentColor",
  });

  it("writes each entry and then the total, one separator between two", () => {
    expect(
      readoutText({
        entries: [
          entry("Scope", "30"),
          entry("Completed", "8"),
          entry("Remaining", "22"),
        ],
      }),
    ).toBe("Scope: 30 · Completed: 8 · Remaining: 22");
    expect(
      readoutText({
        entries: [entry("Backlog", "6"), entry("Doing", "4")],
        total: { label: "Open", value: "10" },
      }),
    ).toBe("Backlog: 6 · Doing: 4 · Open: 10");
    expect(
      readoutText({ entries: [], total: { label: "Open", value: "0" } }),
    ).toBe("Open: 0");
  });

  // At 560 by 340 a pixel is a viewBox unit, so the interval reads as given.
  const place = (
    start: number,
    end: number,
    box: { width?: number; height?: number } = {},
    size = { width: CHART_WIDTH, height: CHART_HEIGHT },
  ) =>
    readoutPlacement({
      ...size,
      boxWidth: box.width ?? 150,
      boxHeight: box.height ?? 120,
      start,
      end,
    });

  it("puts the box beside the interval, on the side with more room", () => {
    expect(place(100, 110)).toEqual({ left: 118, top: PLOT_TOP });
    expect(place(400, 410)).toEqual({ left: 242, top: PLOT_TOP });
  });

  it("keeps the box inside the card when neither side has the room", () => {
    expect(place(100, 110, { width: 600 }).left).toBe(0);
    expect(place(0, 10, { width: 560 }).left).toBe(0);
  });

  it("lifts a box taller than the plot until its bottom meets the plot's", () => {
    expect(place(100, 110, { height: 300 }).top).toBe(PLOT_BOTTOM - 300);
    expect(place(100, 110, { height: 300 }).top).toBeLessThan(0);
  });

  it("draws each row's swatch as its legend entry draws it", () => {
    const { getByRole } = render(<SharedSelection data={response()} />);
    const swatches = (element: HTMLElement) =>
      within(element)
        .getAllByRole("listitem")
        .map((row) => row.querySelector('[aria-hidden="true"]')?.outerHTML);
    for (const title of ["Burn chart", "Status flow chart"]) {
      const group = getByRole("group", { name: `${title} selection` });
      fireEvent.focus(group);
      const legend = swatches(getByRole("list", { name: `${title} legend` }));
      const rows = swatches(within(group).getByRole("tooltip"));
      // The status flow chart's last row is its total, which has no swatch.
      expect(rows).toEqual(
        title === "Burn chart" ? legend : [...legend, undefined],
      );
      fireEvent.blur(group);
    }
    fireEvent.focus(getByRole("group", { name: "Burn chart selection" }));
    expect(
      within(getByRole("tooltip")).getAllByRole("listitem")[2]?.innerHTML,
    ).toContain("opacity: 0.35");
  });

  it("puts the box where readoutPlacement says, beside the interval it reads", () => {
    vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(150);
    vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(120);
    const data = response();
    const x = timeScale(data.buckets);
    const edges = (bucket: Bucket) => ({
      start: x(Date.parse(bucket.start)),
      end: x(Date.parse(bucket.end)),
    });
    const { getByRole } = render(<SharedSelection data={data} />);
    layOut(getByRole("img", { name: "Burn chart" }));
    const group = getByRole("group", { name: "Burn chart selection" });
    const box = () => within(group).getByRole("tooltip");
    fireEvent.focus(group);
    const first = readoutPlacement({
      width: CHART_WIDTH,
      height: CHART_HEIGHT,
      boxWidth: 150,
      boxHeight: 120,
      ...edges(data.buckets[0]!),
    });
    // The style keeps six decimals.
    expect(Number.parseFloat(box().style.left)).toBeCloseTo(first.left, 5);
    expect(box().style.top).toBe(`${first.top}px`);
    fireEvent.keyDown(group, { key: "End" });
    const last = edges(data.buckets.at(-1)!);
    expect(Number.parseFloat(box().style.left) + 150).toBeLessThanOrEqual(
      last.start,
    );
    expect(box().style.top).toBe(`${PLOT_TOP}px`);
  });

  it("scales the interval and the plot to the chart's drawn size", () => {
    expect(
      place(100, 110, { height: 140 }, { width: 280, height: 170 }),
    ).toEqual({ left: 63, top: PLOT_BOTTOM / 2 - 140 });
  });
});

// Both charts as the page lays them out, sharing a live link the way the page
// does, so a pointer or a key on one reaches the other.
describe("insights charts read together", () => {
  function ReadTogether({ data }: { data: BurnResponse }) {
    const [hover, setHover] = useState<InsightsHover | null>(null);
    const [selection, setSelection] = useState<TimeSpan | null>(null);
    return (
      <InsightsResults
        data={data}
        range="30d"
        link={{ hover, selection, onHover: setHover, onSelect: setSelection }}
      />
    );
  }

  function setUp() {
    const data = response();
    const view = render(<ReadTogether data={data} />);
    const group = (title: string) =>
      view.getByRole("group", { name: `${title} selection` });
    for (const name of ["Burn chart", "Status flow chart"])
      layOut(view.getByRole("img", { name }));
    return {
      ...view,
      data,
      burn: group("Burn chart"),
      status: group("Status flow chart"),
      x: timeScale(data.buckets),
    };
  }
  const readout = (group: HTMLElement) => within(group).queryByRole("tooltip");
  const span = (group: HTMLElement) =>
    readout(group)?.firstElementChild?.textContent;
  const dashed = (group: HTMLElement) =>
    group.querySelector("line[stroke-dasharray]");

  it("shows the interval under the pointer in both charts", () => {
    const { burn, status, data, x } = setUp();
    fireEvent.pointerMove(status, {
      clientX: CLIENT_OFFSET + x(Date.parse(data.buckets[1]!.start)) + 1,
    });
    expect(readout(status)).not.toBeNull();
    expect(readoutRows(readout(burn)!)).toBe(
      "Scope: 30 · Completed: 8 · Remaining: 22",
    );
    expect(span(burn)).toBe(span(status));
    // The other chart marks the pointer's instant, not the interval's middle.
    expect(burn.querySelector('[data-hover="instant"]')).not.toBeNull();
    expect(dashed(burn)).toBeNull();
    fireEvent.pointerLeave(status);
    expect(readout(status)).toBeNull();
    expect(readout(burn)).toBeNull();
  });

  it("follows the keyboard in both charts, and Escape clears both", () => {
    const { burn, status } = setUp();
    fireEvent.focus(burn);
    expect(readout(status)).not.toBeNull();
    expect(dashed(status)).not.toBeNull();
    const before = span(status);
    fireEvent.keyDown(burn, { key: "ArrowLeft" });
    expect(span(status)).not.toBe(before);
    expect(span(status)).toBe(span(burn));
    fireEvent.keyDown(burn, { key: "Escape" });
    expect(readout(burn)).toBeNull();
    expect(readout(status)).toBeNull();
  });

  it("shows no readout for a day pointed at on the calendar", () => {
    const data = response();
    const day = {
      start: Date.parse(data.buckets[1]!.start),
      end: Date.parse(data.buckets[1]!.end),
    };
    const { queryAllByRole } = render(
      <InsightsResults
        data={data}
        range="30d"
        link={linkOf({ hover: { at: day.start, span: day } })}
      />,
    );
    expect(queryAllByRole("tooltip")).toHaveLength(0);
  });

  it("shows no readout once the charts come back from a range with no data", () => {
    const { burn, data, rerender, queryAllByRole } = setUp();
    fireEvent.focus(burn);
    expect(queryAllByRole("tooltip")).toHaveLength(2);
    rerender(<ReadTogether data={{ ...data, buckets: [] }} />);
    rerender(<ReadTogether data={data} />);
    expect(queryAllByRole("tooltip")).toHaveLength(0);
  });

  it("reports that it is no longer read when it goes away while read", () => {
    const onInspectingChange = vi.fn();
    const { getByRole, unmount } = render(
      <BurnChart
        range="30d"
        data={response()}
        selectedIndex={0}
        onSelect={vi.fn()}
        onInspectingChange={onInspectingChange}
      />,
    );
    fireEvent.focus(getByRole("group", { name: "Burn chart selection" }));
    expect(onInspectingChange).toHaveBeenLastCalledWith(true);
    unmount();
    expect(onInspectingChange).toHaveBeenLastCalledWith(false);
  });
});

// The unit tests above hand each surface a link by hand. These drive a real
// pointer across real components sharing one state, which is the only place
// the two halves of the contract meet.
describe("insights linked surfaces", () => {
  const WINDOW = { from: "2026-09-01", to: "2026-09-08" };

  function activityDays(): ActivityDay[] {
    return Array.from({ length: 7 }, (_, offset) => {
      const date = `2026-09-0${offset + 1}`;
      return {
        date,
        state: "recorded",
        count: offset,
        start: `${date}T00:00:00.000Z`,
        end: `2026-09-0${offset + 2}T00:00:00.000Z`,
      };
    });
  }

  function LinkedSurfaces({ data }: { data: BurnResponse }) {
    const [hover, setHover] = useState<InsightsHover | null>(null);
    const [selection, setSelection] = useState<TimeSpan | null>(null);
    const [selectedIndex, onSelect] = useState(0);
    const link: InsightsLink = {
      hover,
      selection,
      onHover: setHover,
      onSelect: setSelection,
    };
    return (
      <>
        <BurnChart
          range="30d"
          data={data}
          selectedIndex={selectedIndex}
          onSelect={onSelect}
          link={link}
        />
        <ActivityCalendar
          {...WINDOW}
          days={activityDays()}
          selection={null}
          today="2026-09-07"
          onDayChange={vi.fn()}
          onRetry={vi.fn()}
          link={link}
        />
      </>
    );
  }

  function setUp() {
    const data = response();
    const view = render(<LinkedSurfaces data={data} />);
    layOut(view.getByRole("img", { name: "Burn chart" }));
    return {
      ...view,
      data,
      group: view.getByRole("group", { name: "Burn chart selection" }),
      x: timeScale(data.buckets),
      cell: (date: string) =>
        view.container.querySelector(`[data-date="${date}"]`)!,
      mark: (date: string, kind: string) =>
        view.container.querySelector(
          `[data-date="${date}"] [data-mark="${kind}"]`,
        ),
    };
  }

  it("outlines the cell holding the instant the pointer reads off a chart", () => {
    const { group, x, mark } = setUp();
    fireEvent.pointerMove(group, {
      clientX: CLIENT_OFFSET + x(Date.parse("2026-09-02T06:00:00Z")),
    });
    expect(mark("2026-09-02", "hover")).toBeTruthy();
    expect(mark("2026-09-01", "hover")).toBeNull();
    expect(mark("2026-09-03", "hover")).toBeNull();
  });

  it("keeps the margin past a chart's right edge inside its last day", () => {
    const { group, mark } = setUp();
    // The window is half-open, so its exclusive `end` is midnight owned by the
    // next cell. Reading it raw would outline a day the chart never covered.
    fireEvent.pointerMove(group, {
      clientX: CLIENT_OFFSET + CHART_WIDTH + 200,
    });
    expect(mark("2026-09-03", "hover")).toBeTruthy();
    expect(mark("2026-09-04", "hover")).toBeNull();
  });

  it("reads a hovered activity cell as a band on the chart, never a line", () => {
    const { container, cell } = setUp();
    fireEvent.pointerEnter(cell("2026-09-02").parentElement as HTMLElement);
    const marks = [...container.querySelectorAll('svg [data-mark="hover"]')];
    expect(marks.map((node) => node.getAttribute("data-hover"))).toEqual([
      "span",
    ]);
    expect(marks[0]!.tagName.toLowerCase()).toBe("rect");
  });

  it("fills each cell over the hours a chart drag selected", () => {
    const { group, x, container, mark } = setUp();
    const from = Date.parse("2026-09-01T12:00:00Z");
    const to = Date.parse("2026-09-03T12:00:00Z");
    fireEvent.pointerDown(group, { clientX: CLIENT_OFFSET + x(from) });
    fireEvent.pointerMove(group, {
      clientX: CLIENT_OFFSET + x(to),
      buttons: 1,
    });
    fireEvent.pointerUp(group, { clientX: CLIENT_OFFSET + x(to) });
    // Noon to noon two days later: half of the first cell from its middle down,
    // all of the second, half of the third from its top.
    const band = (date: string) => {
      const node = mark(date, "selection") as HTMLElement;
      return [parseFloat(node.style.top), parseFloat(node.style.height)];
    };
    expect(band("2026-09-01")[0]).toBeCloseTo(50, 1);
    expect(band("2026-09-01")[1]).toBeCloseTo(50, 1);
    expect(band("2026-09-02")).toEqual([0, 100]);
    expect(band("2026-09-03")[0]).toBeCloseTo(0, 1);
    expect(band("2026-09-03")[1]).toBeCloseTo(50, 1);
    expect(mark("2026-09-04", "selection")).toBeNull();
    // The drag reads the window; it never moves it.
    expect(
      container.querySelectorAll('svg [data-mark="selection"]'),
    ).toHaveLength(1);
  });
});

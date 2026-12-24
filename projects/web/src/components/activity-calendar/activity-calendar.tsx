import { Button } from "@orz/ui/components/button";
import {
  Card,
  CardAction,
  CardContent,
  CardHeader,
  CardTitle,
} from "@orz/ui/components/card";
import { EmptyState } from "@orz/ui/components/empty-state";
import { LoadFailure } from "@orz/ui/components/load-failure";
import {
  type ActivityDay,
  type ActivitySelection,
  enumLookup,
} from "@todou/shared";
import { clsx } from "clsx";
import { CalendarIcon, XIcon } from "lucide-react";
import {
  type KeyboardEvent,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { activityDateLabel } from "@/lib/activity-calendar-search.ts";
import {
  dayCoverage,
  type InsightsLink,
  spanContains,
  type TimeSpan,
} from "@/lib/insights-selection.ts";

export interface ActivityCalendarProps {
  /** Inclusive first local date of the window. The parent owns URL state and fetching. */
  from: string;
  /** Exclusive last local date of the window. */
  to: string;
  /** Complete DTO days for the window; [] while no snapshot is available. Counts are never inferred. */
  days: readonly ActivityDay[];
  /** Selection from the same snapshot as days. Only its date is used here. */
  selection: ActivitySelection | null;
  /** YYYY-MM-DD at the response cutoff in its timezone, supplied by the parent. */
  today: string;
  /** Requests a recorded date. Moving keyboard focus never calls this callback. */
  onDayChange: (date: string) => void;
  /** True for initial loading or refresh; an existing snapshot stays visible. */
  loading?: boolean;
  /** Safe request error text. Errors never become a calendar of zeroes. */
  error?: string | null;
  /** Retry the parent-owned request. */
  onRetry: () => void;
  /**
   * Hover and instant selection shared with the insights charts. Callers that
   * show the calendar on its own omit it, and then the cells report nothing
   * beyond their own day selection.
   */
  link?: InsightsLink;
  /**
   * Drop the selected day, leaving the window showing everything again. The
   * visible way back out: every other gesture on this grid sets a selection,
   * and until this existed only Escape on a focused cell undid one — which is
   * no route at all for a reader who picked the day with a pointer.
   *
   * Callers with no day to drop leave this off; the control is still drawn,
   * disabled, so the route out is somewhere the reader has already seen by
   * the time they want it.
   */
  onClear?: () => void;
}

const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const MONTHS = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
];
// The theme's first chart colour, as a chart's one series is drawn. Each step
// fills its cell edge to edge; a day with nothing on it is the outline alone.
const RAMP = [
  "border-transparent bg-chart-1/25",
  "border-transparent bg-chart-1/45",
  "border-transparent bg-chart-1/70",
  "border-transparent bg-chart-1",
];
const ARROW_STEPS: Record<string, number | undefined> = {
  ArrowUp: -1,
  ArrowDown: 1,
  ArrowLeft: -7,
  ArrowRight: 7,
};

export interface ActivityLevel {
  label: string;
  className: string;
  /** Inclusive upper bound of the counts this level covers; 0 for the empty level. */
  bound: number;
}

/**
 * Quartiles of the counts actually on screen, so each swatch carries about a
 * quarter of the active days. Cutting the 0..max *range* into four instead
 * reads the ramp off the busiest day alone: one day of 40 against a month of
 * ones puts every ordinary day in the lightest bucket and tells the reader
 * nothing about how they differ.
 *
 * Nearest-rank, and duplicate cuts are dropped rather than repeated — a set
 * with few distinct counts genuinely has fewer levels to show, which is also
 * why a quiet project still reaches the darkest swatch.
 */
export function activityLevels(counts: readonly number[]): ActivityLevel[] {
  // Zero is its own level; it must not drag the quartiles down with it.
  const active = [...counts].filter((count) => count > 0).sort((a, b) => a - b);
  const bounds: number[] = [];
  for (let index = 1; index <= RAMP.length; index++) {
    const rank = Math.ceil((active.length * index) / RAMP.length);
    const bound = active[Math.max(0, rank - 1)];
    if (bound !== undefined && bound !== bounds.at(-1)) bounds.push(bound);
  }
  return [
    { label: "0", className: "border-border bg-transparent", bound: 0 },
    ...bounds.map((bound, index) => {
      const lower = (bounds[index - 1] ?? 0) + 1;
      return {
        label: lower === bound ? String(bound) : `${lower}–${bound}`,
        className:
          RAMP[
            bounds.length === 1
              ? RAMP.length - 1
              : Math.round((index * (RAMP.length - 1)) / (bounds.length - 1))
          ] ?? RAMP[RAMP.length - 1],
        bound,
      };
    }),
  ];
}

function level(count: number, levels: readonly ActivityLevel[]): number {
  const index = levels.findIndex((entry) => count <= entry.bound);
  return index < 0 ? levels.length - 1 : index;
}

// Gregorian geometry only: no local Date midnight, timestamps, or timezone
// conversion. DTO date strings remain the identity of each server-side bucket.
function monthLength(year: number, month: number): number {
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  return [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][
    month - 1
  ] as number;
}

function isoDate(year: number, month: number, day: number): string {
  return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

/** Sakamoto's congruence, rotated so Monday is row 0. */
function weekdayIndex(date: string): number {
  const year = Number(date.slice(0, 4));
  const month = Number(date.slice(5, 7));
  const day = Number(date.slice(8, 10));
  const shift = [0, 3, 2, 5, 0, 3, 5, 1, 4, 6, 2, 4][month - 1] as number;
  const base = month < 3 ? year - 1 : year;
  const sunday =
    (base +
      Math.floor(base / 4) -
      Math.floor(base / 100) +
      Math.floor(base / 400) +
      shift +
      day) %
    7;
  return (sunday + 6) % 7;
}

/** Half-open [from, to) of local dates; a year is just one window among many. */
function windowGeometry(from: string, to: string) {
  const dates: string[] = [];
  let year = Number(from.slice(0, 4));
  let month = Number(from.slice(5, 7));
  let day = Number(from.slice(8, 10));
  // The server caps the span; this bound only stops a malformed pair looping.
  while (dates.length < 400) {
    const date = isoDate(year, month, day);
    if (date >= to) break;
    dates.push(date);
    day += 1;
    if (day > monthLength(year, month)) {
      day = 1;
      month += 1;
      if (month > 12) {
        month = 1;
        year += 1;
      }
    }
  }
  const offset = dates[0] ? weekdayIndex(dates[0]) : 0;
  return { dates, offset, weeks: Math.ceil((dates.length + offset) / 7) };
}

/**
 * Each cell's instants, as the server states them. A civil date that was
 * skipped covers no instant, and such a cell can be neither pointed at nor
 * covered by a selection, so it is left out of the map.
 */
function daySpans(days: readonly ActivityDay[]): Map<string, TimeSpan> {
  const spans = new Map<string, TimeSpan>();
  for (const day of days) {
    const start = Date.parse(day.start);
    const end = Date.parse(day.end);
    if (Number.isFinite(start) && start < end)
      spans.set(day.date, { start, end });
  }
  return spans;
}

function dayLabel(date: string, day: ActivityDay | undefined, today: string) {
  const value = day
    ? enumLookup(
        {
          recorded: `${day.count} active ${day.count === 1 ? "card" : "cards"}`,
          future: "Future date",
          not_applicable: "Not applicable",
        } satisfies Record<ActivityDay["state"], string>,
        day.state,
        () => "Unknown activity state",
        "ActivityDay.state",
      )
    : "No data";
  return `${activityDateLabel(date, today)}: ${value}`;
}

/** Pure display and interaction: callers atomically supply a calendar snapshot. */
export function ActivityCalendar({
  from,
  to,
  days,
  selection,
  today,
  onDayChange,
  loading = false,
  error = null,
  onRetry,
  link,
  onClear,
}: ActivityCalendarProps) {
  const id = useId();
  const buttons = useRef(new Map<string, HTMLButtonElement>());
  const calendar = useRef<HTMLFieldSetElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const heldFocus = useRef(false);
  const dragAnchor = useRef<TimeSpan | null>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const placedWindow = useRef<string | null>(null);
  const pointed = useRef<string | null>(null);
  const { dates, offset, weeks } = windowGeometry(from, to);
  const byDate = new Map(days.map((day) => [day.date, day]));
  const spans = daySpans(days);
  const levels = activityLevels(
    days.map((day) => (day.state === "recorded" ? day.count : 0)),
  );
  const recorded = dates.filter(
    (date) => byDate.get(date)?.state === "recorded",
  );
  const selectedDate = selection?.date ?? null;
  const defaultDate =
    selectedDate && recorded.includes(selectedDate)
      ? selectedDate
      : recorded.includes(today)
        ? today
        : (recorded.at(-1) ?? null);
  const [rovingDate, setRovingDate] = useState<string | null>(defaultDate);
  const [inspectedDate, setInspectedDate] = useState<string | null>(null);
  const activeDate =
    rovingDate && recorded.includes(rovingDate) ? rovingDate : defaultDate;

  // The cell a keyboard reader is standing on. Focus a click left behind does
  // not count: the readout would stay up after the pointer had moved away.
  function keyboardDate(): string | null {
    const focused = document.activeElement;
    // A cell disabled under the focus has let go of it, whatever the engine
    // still reports as active.
    if (
      !(focused instanceof HTMLButtonElement) ||
      focused.disabled ||
      !calendar.current?.contains(focused)
    )
      return null;
    try {
      if (!focused.matches(":focus-visible")) return null;
    } catch {
      // An engine without the selector; any focus there counts.
    }
    return focused.dataset.date ?? null;
  }

  // A changed controlled selection (including back/forward) resets the tab stop.
  // Move DOM focus only if the user was already navigating the dates.
  // biome-ignore lint/correctness/useExhaustiveDependencies: `keyboardDate` reads only refs and the document.
  useEffect(() => {
    const focused = document.activeElement;
    // A parent clears selection while the requested day's cards load. Keep
    // the reader on that date until the new controlled selection arrives.
    const retained =
      selectedDate === null &&
      focused instanceof HTMLButtonElement &&
      calendar.current?.contains(focused) &&
      !focused.disabled
        ? focused.dataset.date
        : undefined;
    const next = retained ?? defaultDate;
    setRovingDate(next);
    // Whatever is still pointed at keeps its readout: the click that picked a
    // day is usually still resting on it.
    setInspectedDate(pointed.current ?? keyboardDate());
    if (next && calendar.current?.contains(focused)) {
      buttons.current.get(next)?.focus();
    }
  }, [defaultDate, selectedDate]);

  // Fifty-two weeks are wider than a phone, and the grid would open on the
  // oldest of them. Opening on the newest end, or on the picked day, happens
  // once per window: after that the reader owns the scroll position, short of
  // a picked day they cannot see -- one the response brought in late, or Back.
  // Only this grid's own scroller moves, never the page.
  useLayoutEffect(() => {
    const box = scroller.current;
    if (!box || box.scrollWidth <= box.clientWidth) return;
    const cell = selectedDate ? buttons.current.get(selectedDate) : undefined;
    const windowKey = `${from}/${to}`;
    if (placedWindow.current === windowKey) {
      if (!cell) return;
      const left = cell.offsetLeft;
      if (
        left >= box.scrollLeft &&
        left + cell.offsetWidth <= box.scrollLeft + box.clientWidth
      )
        return;
    }
    placedWindow.current = windowKey;
    box.scrollLeft = cell
      ? cell.offsetLeft - (box.clientWidth - cell.offsetWidth) / 2
      : box.scrollWidth;
  }, [from, to, selectedDate]);

  // Ref cleanup runs before a focused date is removed on a year change.
  // After removal activeElement is body, so a post-commit contains() cannot
  // tell whether this calendar owned focus. Never steal it from another control.
  useEffect(() => {
    if (!heldFocus.current) return;
    if (document.activeElement !== document.body) {
      heldFocus.current = false;
    } else if (activeDate) {
      heldFocus.current = false;
      buttons.current.get(activeDate)?.focus();
    }
  });

  useEffect(() => {
    const releaseFocus = (event: FocusEvent) => {
      if (
        event.target instanceof Node &&
        !calendar.current?.contains(event.target)
      ) {
        heldFocus.current = false;
      }
    };
    document.addEventListener("focusin", releaseFocus);
    return () => document.removeEventListener("focusin", releaseFocus);
  }, []);

  useEffect(() => {
    const focused = document.activeElement;
    // Losing every selectable date must not drop a keyboard reader on <body>.
    // The heading outlives any window, so it is the landing point once the grid
    // can no longer hold focus -- whether its dates were removed outright or
    // merely turned unselectable, which blurs them without unmounting them.
    if (activeDate === null) {
      const owned =
        calendar.current?.contains(focused) ||
        (heldFocus.current && focused === document.body);
      if (!loading && !error && owned) {
        heldFocus.current = false;
        heading.current?.focus();
      }
    } else if (
      calendar.current?.contains(focused) &&
      focused instanceof HTMLButtonElement &&
      focused.disabled
    ) {
      buttons.current.get(activeDate)?.focus();
    }
  }, [activeDate, loading, error]);

  // A drag often ends outside the grid, where no cell receives the release,
  // so the document is what ends the gesture.
  useEffect(() => {
    const endDrag = () => {
      dragAnchor.current = null;
    };
    document.addEventListener("pointerup", endDrag);
    document.addEventListener("pointercancel", endDrag);
    return () => {
      document.removeEventListener("pointerup", endDrag);
      document.removeEventListener("pointercancel", endDrag);
    };
  }, []);

  function selectDay(date: string) {
    const span = spans.get(date);
    if (link && span) link.onSelect(span);
  }

  function dragTo(span: TimeSpan | undefined) {
    const anchor = dragAnchor.current;
    if (!link || !span || !anchor) return;
    link.onSelect({
      start: Math.min(anchor.start, span.start),
      end: Math.max(anchor.end, span.end),
    });
  }

  function focusDate(date: string) {
    setRovingDate(date);
    setInspectedDate(date);
    buttons.current.get(date)?.focus();
  }

  function onKeyDown(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    if (typeof event.key !== "string") return;
    if (event.altKey || event.ctrlKey || event.metaKey) return;
    if (event.key === "Escape") {
      // The same way out as the charts offer: every other gesture here sets a
      // selection, so without this there is no route back to none.
      link?.onHover(null);
      link?.onSelect(null);
      return;
    }
    if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      if (!event.repeat) {
        selectDay(dates[index]);
        onDayChange(dates[index]);
      }
      return;
    }
    let next = index;
    const step = enumLookup(
      ARROW_STEPS,
      event.key,
      () => undefined,
      "KeyboardEvent.key",
    );
    if (step !== undefined) {
      next += step;
      while (
        next >= 0 &&
        next < dates.length &&
        byDate.get(dates[next])?.state !== "recorded"
      ) {
        next += step;
      }
    } else if (event.key === "Home" || event.key === "End") {
      const start = index - ((index + offset) % 7);
      const first = Math.max(0, start);
      const last = Math.min(dates.length - 1, start + 6);
      const direction = event.key === "Home" ? 1 : -1;
      next = direction === 1 ? first : last;
      while (
        next >= first &&
        next <= last &&
        byDate.get(dates[next])?.state !== "recorded"
      ) {
        next += direction;
      }
    } else {
      return;
    }
    event.preventDefault();
    if (
      next >= 0 &&
      next < dates.length &&
      byDate.get(dates[next])?.state === "recorded"
    ) {
      focusDate(dates[next]);
    }
  }

  const readDate =
    inspectedDate && dates.includes(inspectedDate) ? inspectedDate : activeDate;
  // A hover that carries a span came from a cell of this grid, so only a
  // chart's bare instant has to be matched against the cells here.
  const hoverAt =
    link?.hover && link.hover.span === undefined ? link.hover.at : null;
  // One control for both kinds of selection this grid can hold: the day whose
  // cards are listed below it, and the span the insights charts are drawn
  // against. A reader who dragged a range and then picked a day has made two
  // of them, and would otherwise have to guess that they clear separately.
  const clearable =
    (selection !== null && onClear !== undefined) ||
    (link?.selection ?? null) !== null;

  // With nothing to keep, a failed read is the failure alone: a grid of empty
  // cells under it would read as a year with no activity in it.
  const failedCold = error !== null && days.length === 0;
  const readoutDate =
    inspectedDate && dates.includes(inspectedDate) ? inspectedDate : null;

  return (
    <Card
      role="region"
      aria-labelledby={`${id}-heading`}
      aria-busy={loading}
      className="w-full max-w-full"
    >
      <CardHeader>
        <CardTitle>
          <h2
            ref={heading}
            id={`${id}-heading`}
            tabIndex={-1}
            className="focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-ring"
          >
            Activity
          </h2>
        </CardTitle>
        {/* Drawn whether or not there is anything to clear: a control that
            only appears once the reader has made a selection is a control
            they first meet while already wanting it gone. */}
        <CardAction>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={!clearable}
            onClick={() => {
              link?.onHover(null);
              link?.onSelect(null);
              onClear?.();
            }}
          >
            <XIcon aria-hidden />
            Clear selection
          </Button>
        </CardAction>
      </CardHeader>
      <CardContent className="space-y-3">
        {/* A refresh keeps the mounted calendar at its size: only the cold load
          may take layout, so an update never moves what the reader is aiming at. */}
        {loading && (
          <p role="status" className="sr-only">
            Loading activity…
          </p>
        )}
        {error && (
          <LoadFailure
            message="Couldn't load activity."
            detail={error}
            onRetry={onRetry}
            retrying={loading}
          />
        )}
        {!failedCold && (
          <>
            <p id={`${id}-instructions`} className="sr-only">
              Up and Down move one day; Left and Right move one week. Home and
              End move to the first and last available day of the week. Enter or
              Space selects a day.
            </p>
            {/* The grid's geometry comes from the window, not from the response, so
          it is always drawn: a cold load shows the cells it is about to fill
          rather than a differently sized block that then swaps for them, and a
          refresh never collapses the grid the reader is pointing at. */}
            {/* The scroll padding keeps a cell the keyboard moves to clear of
                the weekday labels pinned over the left edge. */}
            <div
              ref={scroller}
              className="relative w-full min-w-0 max-w-full scroll-ps-12 overflow-x-auto overscroll-x-contain"
              data-activity-scroll
            >
              <fieldset
                ref={calendar}
                aria-label={`Activity dates ${activityDateLabel(from, today)} to ${activityDateLabel(dates.at(-1) ?? from, today)}`}
                aria-describedby={`${id}-instructions`}
                // The floor under a column: on touch a cell is a target, and 20px
                // with the 4px gap puts the centres 24px apart (WCAG 2.5.8).
                className="m-0 grid w-max min-w-full gap-1 border-0 p-1 [--activity-cell-min:0.5rem] touch:[--activity-cell-min:1.25rem]"
                style={{
                  // Fluid columns with a floor, not a fixed 1rem: 52 weeks of fixed
                  // cells are wider than any container this sits in, so the grid
                  // always wore a scrollbar. It now takes the width it is given, and
                  // only falls back to scrolling once cells would go under the floor.
                  gridTemplateColumns: `2.5rem repeat(${weeks}, minmax(var(--activity-cell-min), 1fr))`,
                  gridTemplateRows: "1rem repeat(7, auto)",
                }}
              >
                {/* Pinned to the left edge on the card's colour: a phone opens
                    on the newest weeks, scrolled well past them. A grid item
                    sticks only within its own area, so each spans its whole
                    row and keeps to the label column and its gap by width.
                    `leading-none`: a label's line height would otherwise set
                    the row, and stretch the cells beside it into upright
                    bars. */}
                <span
                  aria-hidden="true"
                  className="sticky left-0 z-1 w-11 justify-self-start bg-card"
                  style={{ gridColumn: "1 / -1", gridRow: 1 }}
                />
                {WEEKDAYS.map((name, index) => (
                  <span
                    key={name}
                    aria-hidden="true"
                    className="sticky left-0 z-1 flex w-11 items-center self-stretch justify-self-start bg-card text-ui-sm leading-none text-muted-foreground"
                    style={{ gridColumn: "1 / -1", gridRow: index + 2 }}
                  >
                    {name}
                  </span>
                ))}
                {dates.map((date, index) => {
                  const day = byDate.get(date);
                  const enabled = day?.state === "recorded";
                  const intensity = enabled
                    ? level(day.count, levels)
                    : undefined;
                  const label = dayLabel(date, day, today);
                  const column = Math.floor((index + offset) / 7) + 2;
                  const span = spans.get(date);
                  const outlined =
                    span !== undefined &&
                    hoverAt !== null &&
                    spanContains(span, hoverAt);
                  const covered =
                    span && link?.selection
                      ? dayCoverage(span, link.selection)
                      : null;
                  return (
                    <span key={date} className="contents">
                      {date.endsWith("-01") && (
                        <span
                          aria-hidden="true"
                          className="text-ui-sm text-muted-foreground"
                          style={{
                            gridColumn: `${column} / span 3`,
                            gridRow: 1,
                          }}
                        >
                          {MONTHS[Number(date.slice(5, 7)) - 1]}
                        </span>
                      )}
                      <span
                        // `items-start`: stretched, the button would take the row's
                        // height rather than its own square.
                        className="flex w-full min-w-0 items-start"
                        style={{
                          gridColumn: column,
                          gridRow: ((index + offset) % 7) + 2,
                        }}
                        onPointerEnter={() => {
                          pointed.current = date;
                          setInspectedDate(date);
                          if (span) link?.onHover({ at: span.start, span });
                          dragTo(span);
                        }}
                        onPointerLeave={(event) => {
                          if (event.pointerType !== "touch") {
                            pointed.current = null;
                            setInspectedDate(keyboardDate());
                          }
                          link?.onHover(null);
                        }}
                        onPointerDown={(event) => {
                          if (event.pointerType === "touch")
                            setInspectedDate(date);
                          if (event.button === 0)
                            dragAnchor.current = span ?? null;
                        }}
                      >
                        <button
                          ref={(node) => {
                            if (node) buttons.current.set(date, node);
                            else {
                              if (
                                buttons.current.get(date) ===
                                document.activeElement
                              ) {
                                heldFocus.current = true;
                              }
                              buttons.current.delete(date);
                            }
                          }}
                          type="button"
                          disabled={!enabled}
                          tabIndex={enabled && activeDate === date ? 0 : -1}
                          aria-label={label}
                          aria-pressed={
                            enabled ? selectedDate === date : undefined
                          }
                          aria-current={date === today ? "date" : undefined}
                          aria-describedby={
                            readDate === date ? `${id}-readout` : undefined
                          }
                          data-date={date}
                          data-state={day?.state ?? "unavailable"}
                          data-level={intensity}
                          className={clsx(
                            "relative aspect-square w-full min-w-0 rounded-xs border focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring",
                            intensity !== undefined
                              ? levels[intensity]?.className
                              : // Before the project existed: nothing drawn, the place kept.
                                day?.state === "not_applicable"
                                ? "border-transparent bg-transparent"
                                : "border-border bg-transparent",
                            day?.state === "future" &&
                              "border-dashed opacity-50",
                            enabled &&
                              selectedDate === date &&
                              "outline-2 outline-offset-2 outline-primary",
                          )}
                          onFocus={() => {
                            heldFocus.current = true;
                            setRovingDate(date);
                            setInspectedDate(date);
                          }}
                          onBlur={(event) => {
                            if (
                              !(event.relatedTarget instanceof Node) ||
                              !calendar.current?.contains(event.relatedTarget)
                            )
                              setInspectedDate(pointed.current);
                          }}
                          onKeyDown={(event) => onKeyDown(event, index)}
                          onClick={() => {
                            focusDate(date);
                            selectDay(date);
                            onDayChange(date);
                          }}
                        >
                          {covered && (
                            // The cell maps time of day from its top to its bottom,
                            // so a partly selected day is marked over the hours the
                            // selection covers. A separate overlay is used here to
                            // keep the count colour visible underneath it.
                            <span
                              aria-hidden="true"
                              data-mark="selection"
                              className="pointer-events-none absolute inset-x-0 rounded-xs bg-foreground/30"
                              style={{
                                top: `${covered[0] * 100}%`,
                                height: `${(covered[1] - covered[0]) * 100}%`,
                              }}
                            />
                          )}
                          {outlined && (
                            <span
                              aria-hidden="true"
                              data-mark="hover"
                              className="pointer-events-none absolute inset-0 rounded-xs outline-2 outline-ring"
                            />
                          )}
                        </button>
                      </span>
                    </span>
                  );
                })}
              </fieldset>
            </div>
            {!loading && !error && recorded.length === 0 && (
              <EmptyState
                orientation="horizontal"
                icon={CalendarIcon}
                title="No available dates in this range"
              />
            )}
            <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
              <ul
                aria-label="Active cards per day"
                className="flex flex-wrap gap-3 text-ui-sm text-muted-foreground"
              >
                {levels.map((entry) => (
                  <li
                    key={entry.label}
                    className="inline-flex items-center gap-1"
                  >
                    <span
                      aria-hidden="true"
                      className={clsx(
                        "size-3 rounded-xs border",
                        entry.className,
                      )}
                    />
                    {entry.label}
                  </li>
                ))}
              </ul>
              {/* The cell under the pointer or the keyboard, by the name a screen
            reader gives it, and the description its `aria-describedby`
            points at. Always in place and a line tall even when empty, and
            wide enough that a longer name never pushes it onto a line of its
            own: pointing at the grid moves nothing below it. */}
              <p
                id={`${id}-readout`}
                role="tooltip"
                aria-live="polite"
                className="min-h-[1lh] min-w-[28ch] flex-1 truncate text-end text-ui-sm text-muted-foreground tabular-nums"
              >
                {readoutDate
                  ? dayLabel(readoutDate, byDate.get(readoutDate), today)
                  : null}
              </p>
            </div>
          </>
        )}
      </CardContent>
    </Card>
  );
}

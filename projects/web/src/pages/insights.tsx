import { Button } from "@orz/ui/components/button";
import { ModuleGrid } from "@orz/ui/components/card";
import { EmptyState } from "@orz/ui/components/empty-state";
import { FieldError } from "@orz/ui/components/field";
import { Input } from "@orz/ui/components/input";
import { Label } from "@orz/ui/components/label";
import { LoadFailure, RefreshFailure } from "@orz/ui/components/load-failure";
import {
  SegmentedControl,
  SegmentedControlItem,
} from "@orz/ui/components/segmented-control";
import {
  Toolbar,
  ToolbarItem,
  ToolbarSeparator,
} from "@orz/ui/components/toolbar";
import { useQuery } from "@tanstack/react-query";
import { useNavigate, useParams, useSearch } from "@tanstack/react-router";
import {
  type BurnResponse,
  Grain,
  type Grain as GrainValue,
} from "@todou/shared";
import { clsx } from "clsx";
import { ChartLineIcon } from "lucide-react";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import { toast } from "sonner";
import { insightsBurnQuery, insightsSettingsQuery } from "@/api/insights.ts";
import { meQuery, projectQuery } from "@/api/queries.ts";
import { ActivityCalendarSection } from "@/components/activity-calendar/activity-calendar-section.tsx";
import { BURN_LEGEND, BurnChart } from "@/components/insights/burn-chart.tsx";
import {
  StatusFlowChart,
  statusFlowLegend,
} from "@/components/insights/status-flow-chart.tsx";
import { InsightsResultsSkeleton } from "@/components/page-skeleton.tsx";
import {
  activityDateSearchParams,
  activityToday,
  browserActivityTimezone,
  centredActivityWindow,
  resolveActivityDateSearch,
  rollingActivityWindow,
} from "@/lib/activity-calendar-search.ts";
import type {
  InsightsRange,
  InsightsSearch,
  InsightsSearchContext,
  ResolvedInsightsSearch,
} from "@/lib/insights-search.ts";
import {
  insightsPresetRequest,
  insightsRequest,
  parseInsightsSearch,
  resolveInsightsSearch,
  shiftCalendarDate,
} from "@/lib/insights-search.ts";
import type {
  InsightsHover,
  InsightsLink,
  TimeSpan,
} from "@/lib/insights-selection.ts";

export function InsightsPage() {
  const { slug } = useParams({ from: "/authed/projects/$slug" });
  // Router search includes raw keys; only the parser may derive invalidity.
  const routed = useSearch({ from: "/authed/projects/$slug/insights" });
  const search = parseInsightsSearch(routed);
  const navigate = useNavigate();
  const viewer = useQuery(meQuery);
  const project = useQuery(projectQuery(slug));
  const [context] = useState<InsightsSearchContext>(() => ({
    now: new Date(),
    timezone: browserActivityTimezone(),
  }));
  // Where the reader is pointing and what they picked out of the window. Both
  // stay out of the URL: they answer "right now", and a restored hover would
  // claim a pointer that is no longer on the page.
  const [hover, setHover] = useState<InsightsHover | null>(null);
  const [selection, setSelection] = useState<TimeSpan | null>(null);
  // One object per render handed to every surface, so a pointer on any of them
  // reaches all of them in the same commit. Neither value feeds the queries
  // below: picking a range must never move the window it was picked out of.
  const link: InsightsLink = {
    hover,
    selection,
    onHover: setHover,
    onSelect: setSelection,
  };
  const resolved = resolveInsightsSearch(search, context);
  const activity = resolveActivityDateSearch(search, context);
  const today = activityToday(context.now, context.timezone);
  // A custom range makes the calendar its own picker, so the window frames that
  // range; every preset leaves it on the rolling one.
  const activityWindow =
    resolved.range === "custom" &&
    resolved.from !== undefined &&
    resolved.to !== undefined
      ? centredActivityWindow(
          resolved.from,
          shiftCalendarDate(resolved.to, 1),
          today,
        )
      : rollingActivityWindow(today);
  const activityInvalidNotified = useRef(false);
  useEffect(() => {
    if (activity.invalid && !activityInvalidNotified.current) {
      activityInvalidNotified.current = true;
      toast("Invalid activity date was reset.");
      void navigate({
        to: "/projects/$slug/insights",
        params: { slug },
        search: activityDateSearchParams({
          ...search,
          activity_day: activity.day,
        }),
        replace: true,
      });
    }
  }, [activity.invalid, activity.day, navigate, search, slug]);
  const request = insightsRequest(search, context);
  const settings = useQuery({
    ...insightsSettingsQuery(slug),
    enabled: request !== null,
  });
  const result = useQuery({
    ...insightsBurnQuery(
      slug,
      request ??
        insightsPresetRequest("30d", resolved.grain, resolved.tz, context.now),
      settings.data?.version ?? "",
    ),
    enabled: request !== null && settings.data !== undefined,
  });
  const coldFailure =
    settings.data === undefined && settings.isError
      ? settings
      : result.data === undefined && result.isError
        ? result
        : null;

  // The settings hold the statuses the burn answer will come with, and are
  // read before it. Until they are in, nobody can say how many lines the
  // legends take, nor therefore how far down the calendar stands.
  const statuses = settings.data?.roles;
  const placeUnknown =
    request !== null &&
    coldFailure === null &&
    result.data === undefined &&
    statuses === undefined;

  const applyFilters = (next: InsightsSearch) => {
    void navigate({
      to: "/projects/$slug/insights",
      params: { slug },
      search: {
        activity_day: search.activity_day,
        range: next.range,
        from: next.from,
        to: next.to,
        grain: next.grain,
      },
      replace: true,
    });
  };
  // Said once, like the reset activity date, and the address is rewritten to
  // what the page is really showing, so a reload neither repeats it nor
  // starts from the same bad filters.
  // The route's parser has already dropped the bad fields by the time the page
  // reads them, so parsing what is left finds nothing wrong: the verdict is
  // the flag the parser left beside them (which also lands in the address).
  const filtersInvalid = resolved.invalid === true || routed.invalid === true;
  const filtersResetNotified = useRef(false);
  useEffect(() => {
    if (!filtersInvalid || filtersResetNotified.current) return;
    filtersResetNotified.current = true;
    toast("Invalid URL filters were reset to safe defaults.");
    applyFilters(resolved);
  });

  return (
    <div className="min-w-0 space-y-4">
      <InsightsControls
        search={resolved}
        context={context}
        onChange={applyFilters}
      />
      {resolved.range === "custom" && (
        <InsightsCustomDates
          key={`${resolved.from}/${resolved.to}/${resolved.grain}/${resolved.tz}`}
          search={resolved}
          context={context}
          invalidRange={request === null}
          onChange={applyFilters}
        />
      )}
      {result.data !== undefined && settings.isError && (
        <RefreshFailure
          what="insights settings"
          detail={settings.error.message}
          onRetry={() => void settings.refetch()}
          retrying={settings.isFetching}
        />
      )}
      {result.data !== undefined && result.isError && (
        <RefreshFailure
          what="insights"
          detail={result.error.message}
          onRetry={() => void result.refetch()}
          retrying={result.isFetching}
        />
      )}
      <ModuleGrid className="p-0! xl:grid-cols-2">
        {request === null ? null : coldFailure !== null ? (
          <LoadFailure
            orientation="vertical"
            icon={ChartLineIcon}
            message="Couldn't load insights"
            detail={coldFailure.error?.message}
            onRetry={() => void coldFailure.refetch()}
            retrying={coldFailure.isFetching}
            className="col-span-full py-16"
          />
        ) : result.data === undefined ? (
          <InsightsResultsSkeleton
            legends={statuses && [BURN_LEGEND, statusFlowLegend(statuses)]}
          />
        ) : (
          <InsightsResults
            data={result.data}
            range={resolved.range}
            link={link}
          />
        )}
        {viewer.data && project.data && (
          <div className={clsx("col-span-full", placeUnknown && "invisible")}>
            <ActivityCalendarSection
              viewerId={viewer.data.id}
              scope={{
                kind: "project",
                projectId: project.data.id,
                slug: project.data.slug,
              }}
              {...activityWindow}
              day={activity.day}
              link={link}
              timezone={context.timezone}
              today={today}
              onInvalidDay={(day) => {
                if (!activityInvalidNotified.current) {
                  activityInvalidNotified.current = true;
                  toast("Invalid activity date was reset.");
                }
                void navigate({
                  to: "/projects/$slug/insights",
                  params: { slug },
                  search: activityDateSearchParams(
                    parseInsightsSearch({ ...search, activity_day: day }),
                  ),
                  replace: true,
                });
              }}
              onDayChange={(day, options) =>
                void navigate({
                  to: "/projects/$slug/insights",
                  params: { slug },
                  search: activityDateSearchParams(
                    parseInsightsSearch({ ...search, activity_day: day }),
                  ),
                  replace: options?.replace ?? false,
                })
              }
              // The charts' span lives in component state and the calendar clears
              // it itself; the day is in the URL, so dropping it is a navigation.
              onClearDay={() =>
                void navigate({
                  to: "/projects/$slug/insights",
                  params: { slug },
                  search: activityDateSearchParams(
                    parseInsightsSearch({ ...search, activity_day: undefined }),
                  ),
                })
              }
            />
          </div>
        )}
      </ModuleGrid>
    </div>
  );
}

const RANGE_OPTIONS = [
  ["24h", "24h"],
  ["7d", "7d"],
  ["30d", "30d"],
  ["90d", "90d"],
  ["custom", "Custom"],
] as const;

const GRAIN_LABELS: Record<GrainValue, string> = {
  auto: "Auto",
  "1h": "1h",
  "6h": "6h",
  "12h": "12h",
  "1d": "1d",
  "1w": "1w",
};

const HOUR_MS = 60 * 60 * 1000;

// A conservative lower bound, never an approximation of a local midnight:
// the server alone decides actual IANA calendar boundaries and the 400 limit.
// Subtracting three days for date inputs leaves even skipped dates and DST
// changes to the server while disabling clearly impossible hourly choices.
function minimumHourlyBuckets(
  search: ResolvedInsightsSearch,
  context: InsightsSearchContext,
  grain: "1h" | "6h" | "12h",
): number | null {
  const request = insightsRequest(search, context);
  if (request === null) return null;
  const dates = !request.from.includes("T");
  const from = Date.parse(dates ? `${request.from}T00:00:00Z` : request.from);
  const to = Date.parse(dates ? `${request.to}T00:00:00Z` : request.to);
  const hours = (to - from) / HOUR_MS - (dates ? 72 : 0);
  const step = { "1h": 1, "6h": 6, "12h": 12 }[grain];
  return Math.max(0, Math.floor(hours / step));
}

/** The 30d preset's dates, which a switch to Custom starts from. */
function defaultCustomDates(
  search: ResolvedInsightsSearch,
  context: InsightsSearchContext,
): { from: string; to: string } {
  const preset = insightsPresetRequest(
    "30d",
    search.grain,
    search.tz,
    context.now,
  );
  const end = new Date(`${preset.to}T00:00:00Z`);
  end.setUTCDate(end.getUTCDate() - 1);
  return { from: preset.from, to: end.toISOString().slice(0, 10) };
}

/**
 * The page's one bar: its title and the two choices that decide what the
 * charts read. It stays mounted through every change of them, so the bar is
 * not measured afresh each time; the custom dates, which do start over with
 * each applied range, are a row of their own below it.
 */
export function InsightsControls({
  search,
  context,
  onChange,
}: {
  search: ResolvedInsightsSearch;
  context: InsightsSearchContext;
  onChange: (search: InsightsSearch) => void;
}) {
  const { tz: _tz, invalid: _invalid, ...filters } = search;

  return (
    <Toolbar
      size="sm"
      aria-label="Insights"
      className="todou-insights-bar -mx-1"
    >
      <ToolbarItem>
        <h1 className="todou-page-title me-2">Insights</h1>
      </ToolbarItem>
      <SegmentedControl
        aria-label="Time range"
        value={search.range}
        onValueChange={(next) => {
          const range = next as InsightsRange;
          if (range === "custom") {
            const dates = defaultCustomDates(search, context);
            onChange({
              ...filters,
              range,
              from: search.from ?? dates.from,
              to: search.to ?? dates.to,
            });
          } else onChange({ range, grain: search.grain });
        }}
        priority={2}
        toolbarActive={search.range !== "30d"}
      >
        {RANGE_OPTIONS.map(([range, label]) => (
          <SegmentedControlItem key={range} value={range}>
            {label}
          </SegmentedControlItem>
        ))}
      </SegmentedControl>
      <ToolbarSeparator />
      <SegmentedControl
        aria-label="Granularity"
        value={search.grain}
        onValueChange={(next) =>
          onChange({ ...filters, grain: next as GrainValue })
        }
        priority={1}
        toolbarActive={search.grain !== "auto"}
      >
        {Grain.options.map((grain) => (
          <SegmentedControlItem
            key={grain}
            value={grain}
            disabled={
              (grain === "1h" || grain === "6h" || grain === "12h") &&
              (minimumHourlyBuckets(search, context, grain) ?? 0) > 400
            }
          >
            {GRAIN_LABELS[grain]}
          </SegmentedControlItem>
        ))}
      </SegmentedControl>
    </Toolbar>
  );
}

/**
 * The custom range's two dates, drafted here and applied together. Keyed on
 * the applied range by the page, so a draft never outlives the range it was
 * typed against.
 */
export function InsightsCustomDates({
  search,
  context,
  invalidRange = false,
  onChange,
}: {
  search: ResolvedInsightsSearch;
  context: InsightsSearchContext;
  /** The applied range is no request the server would take. */
  invalidRange?: boolean;
  onChange: (search: InsightsSearch) => void;
}) {
  const { tz: _tz, invalid: _invalid, ...filters } = search;
  const dates = defaultCustomDates(search, context);
  const [from, setFrom] = useState(search.from ?? dates.from);
  const [to, setTo] = useState(search.to ?? dates.to);
  const [error, setError] = useState<string | null>(null);
  const fromId = useId();
  const toId = useId();
  const errorId = useId();
  const message =
    error ??
    (invalidRange ? "Choose a valid custom range of at most 366 days." : null);
  const invalid =
    message === null
      ? {}
      : {
          "aria-invalid": true,
          "aria-describedby": errorId,
        };

  return (
    <form
      className="space-y-1.5"
      onSubmit={(event) => {
        event.preventDefault();
        const next = { ...filters, range: "custom" as const, from, to };
        if (insightsRequest(next, context) === null) {
          setError("Choose valid dates in order, spanning at most 366 days.");
          return;
        }
        setError(null);
        onChange(next);
      }}
    >
      <div className="flex flex-wrap items-end gap-2">
        <div className="grid gap-1.5">
          <Label htmlFor={fromId}>Start date</Label>
          <Input
            id={fromId}
            type="date"
            required
            value={from}
            onChange={(event) => setFrom(event.target.value)}
            className="w-auto"
            {...invalid}
          />
        </div>
        <div className="grid gap-1.5">
          <Label htmlFor={toId}>End date</Label>
          <Input
            id={toId}
            type="date"
            required
            value={to}
            onChange={(event) => setTo(event.target.value)}
            className="w-auto"
            {...invalid}
          />
        </div>
        <Button type="submit" variant="outline">
          Apply dates
        </Button>
      </div>
      {message !== null && (
        <FieldError id={errorId} role="alert">
          {message}
        </FieldError>
      )}
    </form>
  );
}

export function InsightsResults({
  data,
  range,
  link,
}: {
  data: BurnResponse;
  range: InsightsRange;
  /** Absent where the charts stand alone; they simply draw no linked marks. */
  link?: InsightsLink;
}) {
  const [selection, setSelection] = useState({
    data,
    index: data.buckets.length - 1,
  });
  if (selection.data !== data) {
    setSelection({ data, index: data.buckets.length - 1 });
  }
  const selectedIndex =
    selection.data === data ? selection.index : data.buckets.length - 1;
  // Which chart is being read, so the other shows the same readout beside it.
  const [inspecting, setInspecting] = useState({ burn: false, status: false });
  const reportBurn = useCallback(
    (burn: boolean) =>
      setInspecting((current) =>
        current.burn === burn ? current : { ...current, burn },
      ),
    [],
  );
  const reportStatus = useCallback(
    (status: boolean) =>
      setInspecting((current) =>
        current.status === status ? current : { ...current, status },
      ),
    [],
  );
  const props = {
    data,
    range,
    selectedIndex,
    onSelect: (index: number) => setSelection({ data, index }),
    link,
  };
  // Cells of the page's module grid: the two charts side by side where it
  // has two columns, or one state standing in for both across the whole row.
  // A range wholly before the project still has buckets, every one of them
  // not_applicable, so it has as little to draw as a range with none.
  if (
    data.buckets.length === 0 ||
    data.buckets.every((bucket) => bucket.quality === "not_applicable")
  ) {
    return (
      <EmptyState
        role="status"
        icon={ChartLineIcon}
        title="No data in this range"
        className="col-span-full py-16"
      />
    );
  }
  if (data.cohort.count === 0) {
    return (
      <EmptyState
        role="status"
        icon={ChartLineIcon}
        title="No cards in this project"
        className="col-span-full py-16"
      />
    );
  }
  return (
    <>
      <BurnChart
        {...props}
        peerInspecting={inspecting.status}
        onInspectingChange={reportBurn}
      />
      <StatusFlowChart
        {...props}
        peerInspecting={inspecting.burn}
        onInspectingChange={reportStatus}
      />
    </>
  );
}

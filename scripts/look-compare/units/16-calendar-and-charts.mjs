/** Unit 16: the activity calendar and the insights charts. */

const INSIGHTS = "/projects/alpha/insights";
/** Few enough buckets that a chart is read piece by piece (see `DRAWING`). */
const WEEK = `${INSIGHTS}?range=7d&grain=1d`;
const DAY_MS = 86_400_000;

const REFUSED = {
  status: 403,
  json: { error: { code: "forbidden", message: "Not for you." } },
};

/** The date `ago` days before today, as the page writes it in an address. */
const date = (ago) =>
  new Date(Date.now() - ago * DAY_MS).toISOString().slice(0, 10);

/**
 * The calendar's answer, with what `draw` says of each day, by its place in
 * the window. Made here from end to end: the server refuses to be asked about
 * a day before the project, which every day of the seeded one but today is.
 */
function calendar(draw, picked = null) {
  const today = date(0);
  // Fifty-two weeks from a Monday, as the page asks for them.
  const count = 51 * 7 + ((new Date(today).getUTCDay() + 6) % 7) + 1;
  const at = (ago) => `${date(ago)}T00:00:00.000Z`;
  return {
    from: date(count - 1),
    to: date(-1),
    timezone: "UTC",
    cutoff: `${today}T12:00:00.000Z`,
    read_started_at: `${today}T12:00:00.000Z`,
    read_finished_at: `${today}T12:00:00.000Z`,
    days: Array.from({ length: count }, (_, i) => {
      const ago = count - 1 - i;
      const drawn = draw(i, ago);
      return (
        drawn && { date: date(ago), start: at(ago), end: at(ago - 1), ...drawn }
      );
    }).filter(Boolean),
    selection: picked && {
      date: picked,
      total: 0,
      items: [],
      next_cursor: null,
      has_more: false,
    },
  };
}

export function pages() {
  const activity = (what) => ({ url: /\/activity(\?|$)/, ...what });
  /** Every state a day can be in, and nine counts, which fill four levels. */
  const everyState = (i, ago) => {
    if (i < 30) return { state: "not_applicable", count: null };
    // Nothing is said of these.
    if (i < 40) return null;
    if (ago < 2) return { state: "future", count: null };
    return { state: "recorded", count: i % 9 };
  };
  const READ = 20;
  const CLICKED = 12;
  const days = [
    ...[READ, CLICKED].map((ago) => ({
      url: new RegExp(`/activity\\?(.*&)?day=${date(ago)}`),
      json: calendar(everyState, date(ago)),
    })),
    activity({ json: calendar(everyState) }),
  ];
  /** Nothing in the window can be picked. */
  const before = activity({
    json: calendar(() => ({ state: "not_applicable", count: null })),
  });

  const burn = (what) => ({
    url: /^\/projects\/alpha\/insights\/burn/,
    ...what,
  });
  /**
   * Stock on every day of a project made a minute ago. The last day ends at
   * the minute the server answered in, which the other build may be told is
   * the next one.
   */
  const stocked = burn({
    change(answer) {
      const { statuses } = answer;
      const now = answer.buckets.find(({ end }) => end === answer.as_of);
      const known = (value) => ({ value, known: value, unknown: 0 });
      const buckets = answer.buckets.map((bucket, i) => {
        const by_status = statuses.map(({ status_id }, n) => ({
          status_id,
          count: 2 + ((i * (n + 1)) % 5),
        }));
        const sum = (key, wanted) =>
          known(
            by_status.reduce(
              (all, { count }, n) =>
                statuses[n][key] === wanted ? all + count : all,
              0,
            ),
          );
        const remaining = sum("role", "remaining");
        return {
          ...bucket,
          quality: "exact",
          reasons: [],
          flow: now.flow,
          stock: {
            by_status,
            remaining,
            scope: known(remaining.value + sum("role", "completed").value),
            open_total: sum("category", "open"),
            unknown_cards: 0,
          },
        };
      });
      const still = new Date(Date.parse(now.start) + 60_000).toISOString();
      return JSON.parse(
        JSON.stringify({ ...answer, buckets }).replaceAll(answer.as_of, still),
      );
    },
  });

  const page = (name, path, routes, more) => ({
    name: `u16-${name}`,
    path,
    tall: true,
    routes,
    ...more,
  });
  const cell = (ago) => `button[data-date="${date(ago)}"]`;
  const both = [stocked, ...days];
  return [
    page("days", `${WEEK}&activity_day=${date(READ)}`, both),
    // The day under the pointer, named beside the legend.
    page("day-pointed", WEEK, both, { acts: [{ hover: cell(CLICKED) }] }),
    // Picked for its cards, and as the hours the charts mark.
    page("day-picked", WEEK, both, { acts: [{ click: cell(CLICKED) }] }),
    page("days-none", WEEK, [stocked, before]),
    page("days-loading", WEEK, [stocked, activity({ hold: true })], {
      loading: true,
    }),
    page("days-failed", WEEK, [stocked, activity(REFUSED)]),
    page("days-user", `/users/claude-agent?activity_day=${date(READ)}`, days),

    // Read in one chart, both say what they show, and the calendar has a ring
    // round the day.
    page("chart-read", WEEK, both, {
      acts: [{ click: '[aria-label="Burn chart selection"]' }],
    }),
    page(
      "chart-custom",
      `${INSIGHTS}?range=custom&grain=1d&from=${date(2)}&to=${date(0)}`,
      both,
    ),
    page(
      "chart-custom-refused",
      `${INSIGHTS}?range=custom&from=${date(7)}&to=${date(9)}`,
      days,
    ),
    page("charts-none", WEEK, [
      burn({ change: (answer) => ({ ...answer, buckets: [] }) }),
      ...days,
    ]),
    page("charts-no-cards", WEEK, [
      burn({
        change: (answer) => ({
          ...answer,
          cohort: { ...answer.cohort, count: 0 },
        }),
      }),
      ...days,
    ]),
    page("charts-loading", WEEK, [burn({ hold: true }), ...days], {
      loading: true,
    }),
    page("charts-failed", WEEK, [burn(REFUSED), ...days]),
  ];
}

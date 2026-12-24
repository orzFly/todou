/** Unit 1: the shared parts and the issue row. */

const A = "/projects/alpha";
const MOUSE = ["mouse-1280-light", "mouse-700-dark"];

export async function seed(kit, { 0: { agent, labels, cards } }) {
  const { call } = kit;
  const many = [];
  for (const name of [
    "area:cli",
    "area:server",
    "area:docs",
    "needs a name long enough to be cut short on a narrow window",
    "urgent",
  ]) {
    many.push(await call("POST", `${A}/labels`, { name, color: "#8b5cf6" }));
  }
  const open = async (input) =>
    (await call("POST", `${A}/issues`, input)).number;
  // On its own line above the byline, where that cannot hold them all.
  const labelled = await open({
    title: "A card with more labels than a line holds",
    label_ids: [...labels, ...many].map(({ id }) => id),
  });
  const untitled = await open({ body: "The first line stands in for a title" });
  // Alice has read them; what the agent does next is news without a comment,
  // on one card she muted and one she did not.
  await call("GET", "/me/inbox");
  await call("PUT", "/me/read", {});
  await call("PUT", `${A}/issues/${untitled}/mute`, { mode: "forever" });
  for (const number of [labelled, untitled]) {
    await agent.call("PATCH", `${A}/issues/${number}`, {
      label_ids: labels.map(({ id }) => id),
    });
  }
  await call("PATCH", `${A}/issues/${labelled}`, {
    label_ids: [...labels, ...many].map(({ id }) => id),
  });
  // And one comment each, so that the page has a count beside the dots.
  for (const n of [0, 5]) {
    await agent.call("POST", `${A}/issues/${cards[n]}/comments`, {
      body: "One more.",
    });
  }
  return { labelled, untitled };
}

/** An agent holding a watch open, as the server lists one. */
const watcher = (id, name, session) => ({
  user: {
    id,
    login: name.toLowerCase().replaceAll(" ", "-"),
    display_name: name,
    kind: "machine",
    avatar_url: null,
    owner: null,
  },
  agent_context: { agent: "claude-code", session_id: `session-${session}` },
  kind: "watch",
  scope: "issue",
  since: "2026-10-22T10:00:00.000Z",
});
const WATCHERS = [
  watcher(901, "Claude Agent", 1),
  watcher(901, "Claude Agent", 2),
  watcher(902, "Bot One", 3),
  watcher(903, "Bot Two", 4),
  watcher(904, "Bot Three", 5),
];

export function pages({ 0: { me, cards }, 1: { labelled } }) {
  const card = `${A}/issues/${cards[1]}`;
  const watched = {
    url: /^\/projects\/alpha\/watchers/,
    change: () => ({
      project: WATCHERS,
      issues: Object.fromEntries(
        cards.map((number) => [
          String(number),
          // The odd ones are assigned to Alice, who then watches as well.
          number % 2
            ? WATCHERS.slice(2, 3)
            : [{ ...WATCHERS[2], user: me }, ...WATCHERS.slice(3)],
        ]),
      ),
    }),
  };
  const prefers = (prefs) => ({
    url: /^\/me\/prefs/,
    change: (stored) => ({ ...stored, ...prefs }),
  });
  /** Unread states that would take a hundred comments to write. */
  const news = {
    url: /^\/projects\/alpha\/issues\?/,
    change(page) {
      for (const [i, item] of (page.items ?? []).entries()) {
        if (i === 0) item.unread_comments = 120;
        if (i === 1) Object.assign(item, { unread: true, unblocked: true });
        if (i === 2)
          Object.assign(item, { unread_comments: 3, muted: "forever" });
      }
      return page;
    },
  };
  const day = new Date().toISOString().slice(0, 10);
  const activity = (what) => ({ url: /\/activity(\?|$)/, ...what });
  const user = "/users/claude-agent";
  return [
    { name: "u1-list-news", path: A, routes: [news] },
    { name: "u1-inbox-news", path: "/", routes: [news] },
    { name: "u1-list-watched", path: A, routes: [watched] },
    { name: "u1-board-watched", path: `${A}/board`, routes: [watched] },
    { name: "u1-card-watched", path: card, routes: [watched] },
    {
      name: "u1-list-ref-first",
      path: A,
      routes: [prefers({ ref_placement_list: "before" })],
    },
    {
      name: "u1-board-ref-first",
      path: `${A}/board`,
      routes: [prefers({ ref_placement_board: "before" })],
    },
    {
      name: "u1-list-plain-icons",
      path: A,
      routes: [prefers({ project_icon_fallback: "monochrome_text" })],
    },
    // The list beside the open card, its row the current one, which takes a
    // window wider than any environment has.
    {
      name: "u1-current",
      path: `${A}/issues/${labelled}?from=list`,
      wide: true,
      env: ["mouse-1280-light"],
    },
    {
      name: "u1-current-picked",
      path: `${A}/issues/${labelled}?from=list`,
      wide: true,
      env: ["mouse-1280-light"],
      acts: [{ click: "label[data-sweep-start]" }],
    },
    {
      name: "u1-picked",
      path: A,
      env: MOUSE,
      acts: [{ click: "label[data-sweep-start]" }],
    },
    { name: "u1-user-day", path: `${user}?activity_day=${day}` },
    {
      name: "u1-user-day-empty",
      path: `${user}?activity_day=${day}`,
      routes: [
        activity({
          change: (year) => ({
            ...year,
            selection: { ...year.selection, items: [], total: 0 },
          }),
        }),
      ],
    },
    {
      name: "u1-user-day-unselected",
      path: `${user}?activity_day=${day}`,
      routes: [activity({ change: (y) => ({ ...y, selection: null }) })],
    },
    {
      name: "u1-create-failed",
      path: "/projects",
      routes: [
        {
          method: "POST",
          url: /^\/projects$/,
          status: 500,
          json: { error: { code: "internal", message: "It broke." } },
        },
      ],
      acts: [
        { click: /new project/i },
        { click: "[role=dialog] input" },
        { type: "Gamma" },
        { press: "Enter" },
      ],
    },
    {
      name: "u1-user-day-loading",
      path: `${user}?activity_day=${day}`,
      loading: true,
      routes: [activity({ hold: true })],
    },
    {
      name: "u1-user-day-failed",
      path: `${user}?activity_day=${day}`,
      routes: [
        activity({
          status: 500,
          json: { error: { code: "internal", message: "It broke." } },
        }),
      ],
    },
    {
      name: "u1-jump",
      path: A,
      acts: [
        {
          click: /^search$/i,
          among: "button",
          in: ["mouse-700-dark", "touch-390-dark"],
        },
        {
          click: /search/i,
          among: "input,[role=combobox],[role=searchbox]",
        },
        { type: "ALP-3" },
      ],
    },
  ];
}

/**
 * The public parts wait for the units that draw with them. Until then a test
 * holds each to the classes it stands for.
 */
export const tested = [
  ".todou-code",
  ".todou-emphasis",
  ".todou-emphasis--tone-foreground",
  ".todou-note--size-xs",
  ".todou-note--size-ui-sm",
  ".todou-online-dot",
  ".todou-page-title",
  ".todou-plain-link:hover @media (hover: hover)",
  '.todou-quiet-button[aria-expanded="true"]',
].map((rule) => ({ rule, test: "public-parts.test.ts", waits: true }));

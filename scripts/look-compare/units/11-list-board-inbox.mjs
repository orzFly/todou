/** Unit 11: the list, its trash, the board, the inbox, the muted, a new card. */

const A = "/projects/alpha";
const BOARD = `${A}/board`;
const NEW = `${A}/issues/new`;
const MOUSE = ["mouse-1280-light", "mouse-700-dark"];
const TOUCH = ["touch-390-dark", "touch-820-light"];
/** One of each pointer, for what a window's width has no say in. */
const TWO = ["mouse-1280-light", "touch-390-dark"];

/** Taken at once, where a 500 is asked about twice more, with pauses. */
const refused = {
  status: 403,
  json: { error: { code: "forbidden", message: "Not for you." } },
};

export async function seed(kit, { 0: { me, agent } }) {
  const { id } = await kit.call("POST", `${A}/macros`, {
    kind: "issue",
    name: "All of it",
    title: "Every field filled",
    body: [
      "Words.",
      "",
      "/label area:web",
      "/label kind:bug",
      `/assign @${me.login}`,
      `/assign @${agent.login}`,
    ].join("\n"),
  });
  return { macro: id };
}

export function pages({ 0: { me, agent, cards, labels }, 11: { macro } }) {
  const page = (name, path, more) => ({ name: `u11-${name}`, path, ...more });
  const button = (click) => ({ click, among: "button" });
  const item = (click) => ({ click, among: "[role=menuitem]" });
  const more = button(/^more actions$/i);
  const issues = (what) => ({ url: /^\/projects\/alpha\/issues\?/, ...what });
  const further = (what) => ({ url: /[?&]cursor=/, ...what });
  const counts = (what) => ({
    url: /^\/projects\/alpha\/issues\/counts/,
    ...what,
  });
  const role = (viewer_role) => ({
    url: /^\/projects\/alpha(\?|$)/,
    change: (project) => ({ ...project, viewer_role }),
  });
  const prefers = (prefs) => ({
    url: /^\/me\/prefs/,
    change: (stored) => ({ ...stored, ...prefs }),
  });
  /** A page that is not the last one, of a status that counts more. */
  const unread = [
    counts({
      change: (all) => ({
        ...all,
        by_status: Object.fromEntries(
          Object.entries(all.by_status).map(([id, n]) => [id, n && n + 40]),
        ),
      }),
    }),
    issues({ change: (one) => ({ ...one, next_cursor: "further" }) }),
  ];
  const loadMore = button(/^load more/i);

  const keyword = button(/^keyword/i);
  const nowhere = [keyword, { type: "zzzz" }];
  const searching = { url: /[?&]q=zzzz/, hold: true };

  const inbox = (what) => ({ url: /^\/me\/inbox/, ...what });
  const mutes = (what) => ({ url: /^\/me\/mutes/, ...what });
  const muted_at = "2026-10-22T10:00:00.000Z";
  const mutedProjects = mutes({
    change: (mutes) => ({
      ...mutes,
      projects: [
        { slug: "beacon", name: "Beacon", icon_url: null, muted_at },
        {
          slug: "alpha",
          name: "Alpha, a name long enough that a phone has to cut it short",
          icon_url: null,
          muted_at,
        },
      ],
    }),
  });

  /** Everything a card on the board can say at once, on the first of each. */
  const crowded = issues({
    change(page) {
      const [first, second, third] = page.items;
      if (first) {
        Object.assign(first, {
          open_questions: 2,
          spec_version: 3,
          spec_review_status: "unreviewed",
          unread: true,
          unread_comments: 120,
          labels,
          assignees: [
            { ...me, kind: "human" },
            {
              id: 901,
              login: agent.login,
              display_name: "Claude Agent",
              kind: "machine",
              avatar_url: null,
              owner: null,
            },
          ],
        });
      }
      if (second) Object.assign(second, { unread: true, muted: "forever" });
      if (third) Object.assign(third, { labels: [], assignees: [] });
      return page;
    },
  });

  /**
   * Off a button that its own press has disabled: how long it goes on looking
   * pointed at, with the pointer still on it, is timing.
   */
  const away = { hover: "h1" };
  /** Under a finger a picker gives the focus to its rows, not to its box. */
  const picked = (ref) => [
    { click: "[role=dialog] input", in: TOUCH },
    { type: ref },
    { press: "Enter" },
  ];

  return [
    page("list-more", A, { routes: unread }),
    page("list-more-loading", A, {
      routes: [further({ hold: true }), ...unread],
      env: TWO,
      acts: [loadMore],
    }),
    page("list-more-failed", A, {
      routes: [further(refused), ...unread],
      env: TWO,
      acts: [loadMore],
    }),
    page("list-flat", `${A}?category=all`),
    page("list-flat-more", `${A}?category=all`, { routes: unread, env: TWO }),
    page("list-narrowed", `${A}?q=card&assignee=${me.id}`),
    page("list-unmatched", `${A}?q=zzzz`, { env: TWO }),
    page("list-none", A, {
      env: TWO,
      routes: [
        counts({
          change: (all) => ({ ...all, open: 0, by_status: {} }),
        }),
      ],
    }),
    page("list-group-failed", A, { routes: [issues(refused)] }),
    page("list-flat-failed", `${A}?group=none`, {
      routes: [issues(refused)],
      env: TWO,
    }),
    // No box to tick, so the filters' bar is one of its own under a mouse too.
    page("list-reader", A, { routes: [role("reader")] }),
    page("list-keyword", A, { acts: [keyword] }),
    // Until the server answers, no title that is loaded has the word.
    page("list-searching", A, { routes: [searching], acts: nowhere }),
    page("list-searching-flat", `${A}?group=none`, {
      routes: [searching],
      acts: nowhere,
    }),
    page("list-scrolled", `${A}?status=1,2,3,4,5,6`, {
      env: MOUSE,
      acts: [{ hover: "section:last-of-type li:last-child" }],
    }),
    page("trash", `${A}?deleted=true`),
    page("trash-restoring", `${A}?deleted=true`, {
      env: TWO,
      acts: [button(/^restore$/i), away],
    }),
    page("trash-none", `${A}?deleted=true`, {
      env: TWO,
      routes: [issues({ json: { items: [], next_cursor: null } })],
    }),
    page("trash-failed", `${A}?deleted=true`, {
      env: TWO,
      routes: [issues(refused)],
    }),

    page("board-wide", BOARD, { wide: true, env: ["mouse-1280-light"] }),
    ...["narrow", "wide"].map((width) =>
      page(`board-columns-${width}`, BOARD, {
        storage: { "todou:board-width:v1:1": width },
        env: ["mouse-1280-light"],
      }),
    ),
    page("board-crowded", BOARD, { routes: [crowded] }),
    page("board-own-line", BOARD, {
      env: TWO,
      routes: [prefers({ ref_placement_board: "own_line" }), crowded],
    }),
    page("board-reader", BOARD, { routes: [role("reader")] }),
    page("board-labels", BOARD, { acts: [button(/^edit labels$/i)] }),
    page("board-assignees", BOARD, { acts: [button(/^edit assignees$/i)] }),
    page("board-loading", BOARD, {
      loading: true,
      routes: [issues({ hold: true })],
    }),
    page("board-failed", BOARD, { routes: [issues(refused)] }),
    page("board-more", BOARD, { routes: unread }),
    page("board-more-loading", BOARD, {
      env: TWO,
      routes: [further({ hold: true }), ...unread],
      acts: [loadMore],
    }),
    page("board-more-failed", BOARD, {
      env: TWO,
      routes: [further(refused), ...unread],
      acts: [loadMore],
    }),

    page("inbox-cut", "/", {
      routes: [inbox({ change: (all) => ({ ...all, truncated: true }) })],
    }),
    page("inbox-tab", "/?tab=questions"),
    page("inbox-tab-none", "/?tab=mentions", {
      env: TWO,
      routes: [
        inbox({
          change: (all) => ({
            ...all,
            items: all.items.map((each) => ({ ...each, mentions_you: false })),
          }),
        }),
      ],
    }),
    page("inbox-none", "/", {
      env: TWO,
      routes: [inbox({ change: (all) => ({ ...all, items: [] }) })],
    }),
    page("inbox-failed", "/", { env: TWO, routes: [inbox(refused)] }),

    page("muted", "/inbox/muted", { routes: [mutedProjects] }),
    page("muted-ref-first", "/inbox/muted", {
      env: TWO,
      routes: [mutedProjects, prefers({ ref_placement_list: "before" })],
    }),
    page("muted-asked", "/inbox/muted", {
      env: TWO,
      routes: [mutedProjects],
      acts: [button(/^unmute$/i), away],
    }),
    page("muted-none", "/inbox/muted", {
      env: TWO,
      routes: [mutes({ json: { projects: [], issues: [] } })],
    }),
    page("muted-failed", "/inbox/muted", {
      env: TWO,
      routes: [mutes(refused)],
    }),

    page("new-wide", `${NEW}?macro=${macro}`, {
      wide: true,
      env: ["mouse-1280-light"],
    }),
    page("new-filled", `${NEW}?macro=${macro}`),
    page("new-untitled", NEW, { acts: [button(/^create issue$/i)] }),
    page("new-quoting-nothing", `${NEW}?quote_issue=99999`),
    page("new-staged", NEW, {
      acts: [
        more,
        item(/^add a blocked by entry$/i),
        ...picked(`ALP-${cards[2]}`),
        button(/^add a blocked by entry$/i),
        ...picked("nowhere#7"),
        more,
        item(/^add a blocks entry$/i),
        ...picked("nowhere#8"),
      ],
    }),
    page("new-sending", NEW, {
      env: TWO,
      acts: [
        { click: "#new-issue-title" },
        { type: "Dig" },
        button(/^create issue$/i),
        away,
      ],
    }),
    page("new-reporter", NEW, { routes: [role("reporter")] }),
  ];
}

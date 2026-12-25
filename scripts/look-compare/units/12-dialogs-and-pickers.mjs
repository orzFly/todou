/** Unit 12: a card's dialogs, and what the pickers draw in a row. */

const A = "/projects/alpha";
const NARROW = ["mouse-700-dark", "touch-390-dark", "touch-820-light"];
/** A phone's list keeps its filters behind "More actions". */
const WIDER = ["mouse-1280-light", "mouse-700-dark", "touch-820-light"];
/** Where a menu is a sheet, whose search box waits to be touched. */
const TOUCH = ["touch-390-dark", "touch-820-light"];

export async function seed({ call }, { 0: { agent } }) {
  const open = async (title) =>
    (await call("POST", `${A}/issues`, { title, body: "Written on." })).number;
  const written = await open("A card that tools write on");
  const metadata = `${A}/issues/${written}/metadata`;
  await agent.call("PATCH", metadata, {
    entries: [
      { namespace: "build", key: "commit", value: "4f1c9a7" },
      { namespace: "build", key: "note", value: "" },
      {
        namespace: "build",
        key: "log",
        value: Array.from({ length: 9 }, (_, n) => `step ${n + 1}: ok`).join(
          "\n",
        ),
      },
      {
        namespace: "build",
        key: "a.key.longer.than.the.column.of.keys.is.wide",
        value: "One line that is too long for the column of values. ".repeat(3),
      },
    ],
  });
  await call("PATCH", metadata, {
    entries: [{ namespace: "review", key: "state", value: "waiting" }],
  });
  return { written, bare: await open("A card that no tool has written on") };
}

const refused = {
  status: 403,
  json: { error: { code: "forbidden", message: "Not for you." } },
};

export function pages({ 0: { me, cards }, 12: own }) {
  const card = (number) => `${A}/issues/${number}`;
  const button = (click) => ({ click, among: "button" });
  const item = (click) => ({ click, among: "[role=menuitem]" });
  const tab = (click) => ({ click, among: "[role=tab]" });
  const details = { ...button(/^details$/i), in: NARROW };
  const more = button(/^more actions$/i);
  const page = (name, number, acts, ...routes) => ({
    name: `u12-${name}`,
    path: card(number),
    acts: [details, ...acts],
    routes,
  });

  const reader = {
    url: /^\/projects\/alpha(\?|$)/,
    change: (project) => ({ ...project, viewer_role: "reader" }),
  };
  const writing = (what) => ({ method: "PATCH", url: /\/metadata$/, ...what });
  const changed = writing({
    status: 409,
    json: {
      error: {
        code: "metadata_precondition",
        message: "if_match did not hold",
        details: {
          failed: [
            { namespace: "build", key: "commit", current: "77e02b1" },
            // What is stored there, so that the notice can say who wrote it.
            { namespace: "build", key: "note", current: "" },
          ],
        },
      },
    },
  });
  /** The dialog, from the block in the sidebar. */
  const metadata = (name, acts, ...routes) =>
    page(
      `metadata${name}`,
      own.written,
      [{ click: "[data-testid=metadata-open]" }, ...acts],
      ...routes,
    );
  /** The same, of a card with nothing on it, and something typed in Bulk. */
  const typed = (name, words, then, ...routes) =>
    page(
      `metadata-${name}`,
      own.bare,
      [
        more,
        item(/^add metadata$/i),
        tab(/^bulk$/i),
        { click: ".cm-content" },
        { type: words },
        then,
      ],
      ...routes,
    );
  const save = button(/^save$/i);

  const user = (id, login) => ({ ...me, id, login, display_name: login });
  const moving = (what) => ({ method: "POST", url: /\/move$/, ...what });
  const move = (name, acts, ...routes) =>
    page(
      `move${name}`,
      cards[1],
      [
        more,
        item(/move to another project/i),
        button(/pick a project/i),
        ...acts,
      ],
      ...routes,
    );
  const beacon = { click: /beacon/i, among: "[role=option]" };

  const at = "2026-10-22T10:00:00.000Z";
  const link = (n, comment_id = null, more = 0) => ({
    number: cards[n],
    comment_id,
    more,
    created_at: at,
  });
  const references = (name, what) => ({
    ...page(`references${name}`, cards[1], [more, item(/all references/i)], {
      url: /\/issues\/\d+\/references$/,
      ...what,
    }),
    loading: what.hold === true,
  });

  return [
    metadata("", []),
    metadata("-reader", [], reader),
    metadata("-unfolded", [button(/^show all/i)]),
    page("metadata-none", own.bare, [more, item(/^add metadata$/i)]),
    metadata(
      "-delete-refused",
      [button(/^delete review\/state$/i)],
      writing(refused),
    ),
    metadata(
      "-changed",
      [button(/^delete namespace build$/i), button(/^delete$/i)],
      changed,
    ),
    metadata("-bulk", [tab(/^bulk$/i)]),
    metadata("-bulk-reader", [tab(/^bulk$/i)], reader),
    metadata("-json", [tab(/^json$/i)]),
    typed("wrong", "no entry\nnor this", save),
    typed("held", "no entry\nnor this", tab(/^json$/i)),
    typed("refused", "build/more = one", save, writing(refused)),
    typed("saving", "build/more = one", save),

    move("-projects", []),
    move("-checking", [beacon], moving({ hold: true })),
    move("-failed", [beacon], moving(refused)),
    move(
      "-changes",
      [beacon],
      moving({
        json: {
          moved_to: { slug: "beacon", number: 7 },
          reinhabited: true,
          mapping: {
            status: { from: "Backlog", to: "Todo" },
            dropped_labels: ["area:web", "kind:bug", "gone", "since"],
            dropped_assignees: [user(901, "bob"), user(902, "bot-one")],
          },
          issue: null,
        },
      }),
    ),

    references("", {
      change: ({ links_to: [{ project_id }] }) => ({
        linked_from: [
          { project_id, ...link(2, 501) },
          { project_id: 999, ...link(3) },
          { project_id: 999, ...link(4, 502) },
          { project_id, ...link(5) },
        ],
        links_to: [
          { project_id, ...link(2, 503, 2) },
          { project_id, ...link(6) },
        ],
      }),
    }),
    references("-none", { json: { linked_from: [], links_to: [] } }),
    references("-loading", { hold: true }),

    page("ref-typed", own.bare, [
      more,
      item(/^add a blocked by entry$/i),
      { click: /^issue reference$/i, among: "[role=combobox]", in: TOUCH },
      { type: "elsewhere#5" },
    ]),
    {
      name: "u12-list-assignee",
      path: A,
      env: WIDER,
      acts: [button(/^assignee/i)],
    },
  ];
}

export const tested = [
  // Every picker's rows are orz's now, which come at a height of their own.
  { rule: ".todou-picker-row", test: "label-status-rendering.test.ts" },
  // Only a check that fails after one that did not leaves two of them there.
  {
    rule: ":where(.todou-move-issue-preview > :not(:last-child))",
    test: "move-issue-preview.test.tsx",
  },
];

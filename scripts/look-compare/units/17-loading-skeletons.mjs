/** Unit 17: what stands in for a page, a list or a row that is on its way. */

const A = "/projects/alpha";
const CLI = "/cli-auth";
const PHONE = ["touch-390-dark"];
/** Wider than any of the environments, under a mouse and under a finger. */
const WIDE = {
  wide: true,
  env: ["mouse-1280-light", "touch-820-light"],
};

export function pages({ 0: { cards } }) {
  const held = (url) => ({ url, hold: true });
  const page = (name, path, routes, more) => ({
    name: `u17-${name}`,
    path,
    loading: true,
    routes,
    ...more,
  });
  /** Before the account is known the shell draws the shape of any address. */
  const shape = (name, path, more) =>
    page(name, path, [held(/^\/me(\?|$)/)], more);
  const card = `${A}/issues/${cards[0]}`;
  return [
    shape("list", A),
    shape("trash", `${A}?deleted=true`),
    shape("board", `${A}/board`),
    shape("board-wide", `${A}/board`, WIDE),
    shape("insights", `${A}/insights`, { tall: true }),
    shape("settings", `${A}/settings`),
    // Of an address that says nothing of its shape.
    shape("projects", "/projects"),
    shape("home", "/"),
    shape("muted", "/inbox/muted"),
    shape("new", `${A}/issues/new`),
    shape("new-wide", `${A}/issues/new`, WIDE),
    shape("card", card, { tall: true }),
    shape("card-wide", card, { ...WIDE, tall: true }),
    shape("card-beside", `${card}?from=list`, WIDE),
    shape("spec", `${card}/spec`),
    // The rail with the files, under a finger too.
    shape("spec-wide", `${card}/spec`, WIDE),
    shape("file", `${A}/attachments/1`),
    shape("search", `${A}/search`),
    shape("search-asked", `${A}/search?q=needle`),
    shape("grant", "/grant-access?target=alpha"),
    shape("cli", `${CLI}?port=4000&state=x&name=cli`),
    shape("cli-code", CLI),
    page("cli-ask", CLI, [held(/^\/auth\/cli\/requests\/by-code\//)], {
      acts: [
        { click: 'input[placeholder="XXXX-XXXX"]' },
        { type: "abcd-2345" },
        { click: /^continue$/i, among: "button" },
      ],
    }),

    // What the pages themselves draw, once they are there.
    page("groups", A, [held(/^\/projects\/alpha\/issues\?/)]),
    page("rows", `${A}?group=none`, [held(/^\/projects\/alpha\/issues\?/)]),
    // Beside a pane, where the shell takes the trash for a list.
    page("trashed", `${A}?deleted=true`, [
      held(/^\/projects\/alpha\/issues\?/),
    ]),
    page("inbox", "/", [held(/^\/me\/inbox/)]),
    page("hits", `${A}/search?q=needle`, [
      held(/^\/projects\/alpha\/search\?/),
    ]),
    page("charts", `${A}/insights`, [held(/\/insights\/burn/)]),
    page("timeline", card, [held(/\/timeline(\?|$)/)], { tall: true }),
    // In the rail, or in the sheet that a narrower page has for it.
    page(
      "files",
      `${card}/spec?v=2&compare=1&view=rendered`,
      [held(/\/spec\/files\?(.*&)?version=1(&|$)/)],
      {
        acts: [
          { click: /^more actions$/i, among: "button", in: PHONE },
          { click: /^files$/i, among: "[role^=menuitem]", in: PHONE },
          {
            click: /^files$/i,
            among: "button",
            in: ["mouse-700-dark", "touch-820-light"],
          },
        ],
      },
    ),
    page("person", "/users/claude-agent", [held(/^\/users\/claude-agent$/)], {
      tall: true,
    }),
    page(
      "person-cards",
      "/users/claude-agent",
      [held(/^\/users\/claude-agent\/(issues|activity)/)],
      { tall: true },
    ),
  ];
}

/** It stands only while a timeline fills in, between one frame and another. */
export const tested = [
  {
    rule: ".todou-event-head-row[data-loading]",
    test: "page-skeleton.test.tsx",
  },
];

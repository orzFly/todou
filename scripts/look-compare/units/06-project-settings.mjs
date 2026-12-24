/** Unit 6: the project's settings, the account's macros, and the settings frame. */

const A = "/projects/alpha";
const SETTINGS = `${A}/settings`;
/** Below `md` the categories are in a sheet behind a button. */
const SHEET = ["mouse-700-dark", "touch-390-dark"];

export async function seed(kit) {
  const { call } = kit;
  const { id } = await call("GET", A);
  for (const [name, body, project_id] of [
    ["Hand over", "Over to you.\n\n/assign @alice", null],
    ["Long one", `${"More words than a row has room for. ".repeat(8)}`, id],
  ]) {
    await call("POST", "/me/macros", {
      kind: "comment",
      name,
      body,
      project_id,
    });
  }
  await call("POST", `${A}/macros`, {
    kind: "comment",
    name: "Needs a repro",
    body: "Please say how to see it.",
  });
  await call("POST", `${A}/macros`, {
    kind: "issue",
    name: "Bug report",
    body: "What happened\n\nWhat should have",
  });
}

const person = (id, login, more) => ({
  id,
  login,
  display_name: login === "bob" ? "Bob Neutral" : login,
  kind: "human",
  avatar_url: null,
  owner: null,
  ...more,
});

export function pages({ 0: { statuses, me } }) {
  const project = (more) => ({
    url: /^\/projects\/alpha$/,
    change: (stored) => ({ ...stored, ...more }),
  });
  const named = (name) =>
    statuses.find((status) => status.name.toLowerCase() === name).id;
  const line = { block_clear_status_id: named("shipped") };
  const bob = person(901, "bob");
  const machine = (id, login, owner) =>
    person(id, login, { kind: "machine", owner });
  /** A project of three people and their agents, as somebody else sees it. */
  const crowd = [
    {
      url: /^\/me$/,
      change: (stored) => ({ ...stored, is_instance_admin: false }),
    },
    {
      url: /^\/projects\/alpha\/members$/,
      change: (members) => [
        ...members.map((m) =>
          m.user.id === me.id ? { ...m, role: "writer" } : m,
        ),
        { ...members[0], user: bob, role: "reader", owner_role: null },
        // The one a role this client does not know, the other a ceiling.
        {
          ...members[0],
          user: machine(902, "bot-one", bob),
          role: "curator",
          owner_role: "reader",
        },
        {
          ...members[0],
          user: machine(903, "bot-two", bob),
          role: "reader",
          owner_role: undefined,
        },
      ],
    },
  ];
  const denied = {
    url: /^\/projects\/alpha\/access-denials$/,
    json: [
      {
        user: machine(902, "bot-one", bob),
        denied_by: bob,
        created_at: "2026-10-22T10:00:00.000Z",
      },
      {
        user: machine(903, "bot-two-with-a-name-of-some-length", bob),
        denied_by: person(me.id, me.login),
        created_at: "2026-10-20T10:00:00.000Z",
      },
    ],
  };
  const button = (click) => ({ click, among: "button" });
  const page = (name, path, routes = [], ...acts) => ({
    name: `u6-${name}`,
    path: `${SETTINGS}${path}`,
    routes,
    acts,
  });
  return [
    page("general-known-as", "", [
      project({ former_slugs: ["first", "second"] }),
    ]),
    page("general-read", "", [
      project({
        viewer_role: "reader",
        description: "Two lines\nof it.",
        former_slugs: ["first"],
      }),
    ]),

    page("statuses-line", "/statuses", [project(line)]),
    page("statuses-no-line", "/statuses", [
      project({ block_clear_status_id: null }),
    ]),
    page("statuses-read", "/statuses", [
      project({ ...line, viewer_role: "writer" }),
    ]),
    page("statuses-read-no-line", "/statuses", [
      project({ block_clear_status_id: null, viewer_role: "writer" }),
    ]),
    // The default unticked, in the trash still in use, and counted in the
    // charts in a way only a newer server knows.
    page(
      "status-odd",
      "/statuses",
      [
        {
          url: /^\/projects\/alpha\/statuses$/,
          change: (all) =>
            all.map((s) => ({ ...s, is_default: s.id === named("todo") })),
        },
        {
          url: /^\/projects\/alpha\/statuses\/usage$/,
          change: (all) => all.map((s) => ({ ...s, issues: 0, trashed: 2 })),
        },
        {
          url: /^\/projects\/alpha\/insights\/settings$/,
          change: (settings) => ({
            ...settings,
            roles: settings.roles.map((r) => ({ ...r, role: "paused" })),
          }),
        },
      ],
      button(/^edit status todo$/i),
      { click: "[role=checkbox]" },
    ),
    page("status-closed", "/statuses", [], button(/^edit status done$/i)),
    page("new-status-named", "/statuses", [], button(/^new status$/i), {
      type: "In Review",
    }),

    page("label-open", "/labels", [], button(/^edit label area:web$/i)),
    page("new-label-named", "/labels", [], button(/^new label$/i), {
      type: "area:docs",
    }),
    page("labels-read", "/labels", [project({ viewer_role: "reader" })]),
    page("labels-none", "/labels", [
      { url: /^\/projects\/alpha\/labels$/, json: [] },
    ]),

    page("members-read", "/members", crowd),
    page("members-denied", "/members", [denied]),
    // Whom the login names, and the server's refusal under it.
    page(
      "add-person",
      "/members",
      [
        {
          method: "POST",
          url: /^\/projects\/alpha\/members$/,
          status: 409,
          json: { error: { code: "conflict", message: "Already a member." } },
        },
      ],
      button(/^add person$/i),
      { type: "claude-agent" },
      { press: "Enter" },
    ),
    page("roles", "/members", [], button(/^what can each role do/i)),

    page("references-read", "/references", [
      project({ viewer_role: "reader" }),
    ]),
    page("references-none", "/references", [
      {
        url: /^\/projects\/alpha\/references\/config$/,
        change: (config) => ({ ...config, autolinks: [] }),
      },
    ]),
    page("macros-read", "/macros", [project({ viewer_role: "reader" })]),

    {
      ...page("categories", "", [], button(/^general$/i)),
      env: SHEET,
    },
    {
      ...page("loading", "/labels", [
        { url: /^\/projects\/alpha\/labels$/, hold: true },
      ]),
      loading: true,
    },
  ];
}

export const tested = [
  // No act drags.
  {
    rule: ".todou-setting-row-item[data-open][data-lifted]",
    test: "statuses-settings.test.tsx",
  },
];

/** The rows and the groups are drawn in several of the modules. */
export const sheets = ["setting-row", "settings-group"];

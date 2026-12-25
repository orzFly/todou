/** Unit 15: an account's settings, the administration and a person's page. */

const at = (day) => `2026-10-${day}T10:00:00.000Z`;
const LONG = "a-login-of-more-letters-than-a-narrow-window-has-room-for";
/** One pixel, for an account that has a picture. */
const PICTURE =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

const broke = {
  status: 500,
  json: { error: { code: "internal", message: "It broke." } },
};
const project = (id, slug, name) => ({ id, slug, name, icon_url: null });

export function pages({ 0: { me } }) {
  const account = (id, login, display_name, more) => ({
    id,
    login,
    display_name,
    kind: "human",
    avatar_url: null,
    owner: null,
    email: null,
    is_instance_admin: false,
    created_at: at("01"),
    disabled_at: null,
    identities: [],
    ...more,
  });
  const identity = (provider, subject, upstream_name = null) => ({
    provider,
    subject,
    upstream_name,
    linked_at: at("02"),
  });
  const bob = account(901, "bob", "Bob Neutral", {
    email: "bob@example.com",
    identities: [
      identity("home", "3f1c2a", "Bob at home"),
      // One the deployment no longer has.
      identity("legacy", "a-subject-of-many-letters-".repeat(4), "Bob before"),
    ],
  });
  const gone = account(902, "gone", "Gone Neutral", { disabled_at: at("20") });
  const agentOf = (owner, id, login, more) =>
    account(id, login, login, {
      kind: "machine",
      owner: { id: owner.id, login: owner.login },
      ...more,
    });
  const accounts = [
    bob,
    gone,
    account(903, LONG, `Somebody ${LONG}`, {
      identities: [identity("cloud", "c-3"), identity("home", "h-3")],
    }),
    agentOf(bob, 904, "bot-one"),
    agentOf(bob, 905, LONG.replace("login", "robot"), {
      disabled_at: at("21"),
    }),
    agentOf(gone, 906, "bot-of-gone"),
  ];
  const mode = {
    url: /^\/auth\/mode/,
    json: {
      mode: "oidc",
      providers: [
        { id: "home", label: "Home" },
        { id: "cloud", label: "Cloud of a longer name" },
        { id: "third", label: "Third" },
      ],
    },
  };
  const crowd = [
    mode,
    {
      url: /^\/admin\/users$/,
      change: (stored) => [
        ...stored.map((one) =>
          one.id === me.id
            ? { ...one, identities: [identity("home", "me-1")] }
            : one,
        ),
        ...accounts,
      ],
    },
    { url: /^\/admin\/users\/\d+\/project-limit$/, json: { override: null } },
  ];
  const created = {
    method: "POST",
    url: /^\/me\/tokens$/,
    status: 201,
    json: {
      id: 951,
      token: `todou_pat_${"0123456789".repeat(6)}`,
      prefix: "todou_pat_0123",
      name: "cli",
      expires_at: null,
      scopes: [],
    },
  };
  const token = (id, name, holder, more) => ({
    id,
    name,
    prefix: `todou_pat_${id}`,
    created_at: at("03"),
    expires_at: null,
    revoked_at: null,
    last_used_at: null,
    scopes: [],
    holder,
    ...more,
  });
  const bot = agentOf(me, 907, "bot-two");
  const tokens = (json) => ({ url: /^\/me\/tokens/, json });
  const held = [
    // A scope a newer server might send stands beside those this one knows.
    token(941, "cli", me, {
      scopes: ["agents:act", "agents:create", "auth", "later:scope"],
      last_used_at: at("22"),
    }),
    token(942, "a token whose name is a sentence of several words", me, {
      expires_at: "2027-10-22T10:00:00.000Z",
    }),
    token(943, "cli", bot, { last_used_at: at("23") }),
  ];

  /** Alice's own agents and where each is. */
  const agents = (change) => ({ url: /^\/agents(\?|$)/, change });
  const memberships = (what) => ({ url: /^\/me\/agent-memberships/, ...what });
  const seat = (agent_id, brief, role = "writer") => ({
    agent_id,
    project: brief,
    role,
    created_at: at("04"),
  });
  const many = [
    project(921, "one", "One"),
    project(922, "two", `A project of a long name ${LONG}`),
    project(923, "three", "Three"),
    project(924, "four", "Four"),
    project(925, "five", "Five"),
  ];
  const seats = (id) => [
    ...many.map((brief) => seat(id, brief)),
    seat(907, many[1]),
  ];
  const withBots = agents((stored) => [
    ...stored,
    bot,
    agentOf(me, 908, "bot-nowhere"),
  ]);
  /** `claude-agent` in all of them, and Alice an admin of the first two. */
  const inMany = memberships({
    change: ({ memberships: [{ agent_id }] }) => ({
      memberships: seats(agent_id),
      manageable_projects: many
        .slice(0, 2)
        .map((brief) => ({ ...brief, my_role: "admin" })),
    }),
  });

  const person = "/users/claude-agent";
  const theirs = (what) => ({
    url: /^\/users\/[^/]+\/projects/,
    ...what,
  });
  const button = (click) => ({ click, among: "button" });
  const page = (name, path, routes = [], ...acts) => ({
    name: `u15-${name}`,
    path,
    routes,
    acts,
  });
  const loading = (name, path, routes, ...acts) => ({
    ...page(name, path, routes, ...acts),
    loading: true,
  });
  const agent = "/settings/agents/claude-agent";
  return [
    page("users", "/admin/users", crowd),
    page("user-self", `/admin/users/${me.login}`, crowd),
    page("user-person", "/admin/users/bob", crowd),
    page("user-disabled", "/admin/users/gone", crowd),
    page("user-owner-disabled", "/admin/users/bot-of-gone", crowd),
    page("user-long", `/admin/users/${LONG}`, crowd),
    page("user-edit", `/admin/users/${LONG}`, crowd, button(/^edit…$/i)),
    page(
      "user-add-sign-in",
      "/admin/users/bob",
      [
        ...crowd,
        {
          method: "PUT",
          url: /^\/admin\/users\/\d+\/identities\//,
          status: 409,
          json: { error: { code: "conflict", message: "Somebody has it." } },
        },
      ],
      button(/^add…$/i),
      { type: "a-subject" },
      { press: "Enter" },
    ),

    page("projects", "/admin/projects", [
      {
        url: /^\/admin\/projects$/,
        change: (stored) => [
          ...stored,
          {
            ...many[1],
            created_at: at("05"),
            created_by: { ...bot, login: LONG },
            member_count: 1,
          },
          {
            ...many[2],
            created_at: at("06"),
            created_by: null,
            member_count: 0,
          },
        ],
      },
      {
        url: /^\/admin\/project-creation$/,
        json: { who: "everyone", per_user_limit: 3 },
      },
    ]),
    page("projects-none", "/admin/projects", [
      { url: /^\/admin\/projects$/, json: [] },
    ]),

    page("agents", "/settings/agents", [withBots, inMany]),
    page("agents-off", "/settings/agents?state=deactivated", [
      agents((stored) =>
        stored.map((one) => ({ ...one, disabled_at: at("20") })),
      ),
    ]),
    page("agents-none", "/settings/agents", [agents(() => [])]),
    page("agents-projects-failed", "/settings/agents", [
      withBots,
      memberships(broke),
    ]),
    loading("agents-projects-loading", "/settings/agents", [
      memberships({ hold: true }),
    ]),
    page("agent-many", agent, [inMany]),
    page("agent-nowhere", agent, [
      memberships({ json: { memberships: [], manageable_projects: [] } }),
    ]),
    // In every project that Alice could add it to.
    page("agent-everywhere", agent, [
      memberships({
        change: (stored) => ({
          ...stored,
          manageable_projects: stored.memberships.map((m) => ({
            ...m.project,
            my_role: "reader",
          })),
        }),
      }),
    ]),
    page("agent-off", agent, [
      agents((stored) =>
        stored.map((one) => ({
          ...one,
          display_name: `Claude Agent ${LONG}`,
          disabled_at: at("20"),
        })),
      ),
    ]),
    page("agent-edit", agent, [], button(/^edit…$/i)),
    page("agent-add", agent, [], button(/^add to project$/i)),
    page("agent-tokens", agent, [
      {
        url: /^\/agents\/\d+\/tokens$/,
        json: [held[1], held[2]].map((one) => ({ ...one, holder: bot })),
      },
    ]),
    loading("agent-loading", agent, [
      memberships({ hold: true }),
      { url: /^\/agents\/\d+\/tokens$/, hold: true },
    ]),

    page("tokens", "/settings/tokens?holder=all", [tokens(held)]),
    page("tokens-mine", "/settings/tokens", [tokens(held.slice(0, 2))]),
    page("tokens-none", "/settings/tokens", [tokens([])]),
    page(
      "tokens-scopes",
      "/settings/tokens",
      [tokens(held.slice(0, 2))],
      button(/^edit scopes of cli$/i),
    ),
    page(
      "tokens-created",
      "/settings/tokens",
      [created],
      { click: "form input" },
      { type: "cli" },
      { press: "Enter" },
    ),

    page("sign-in", "/settings/sign-in", [
      mode,
      {
        url: /^\/me\/identities$/,
        json: {
          identities: [
            identity("home", "1", "alice@example.com"),
            identity("cloud", "2"),
          ],
        },
      },
    ]),
    page(
      "sign-in-refused",
      "/settings/sign-in?error=identity_taken&provider=cloud",
      [mode, { url: /^\/me\/identities$/, json: { identities: [] } }],
    ),
    loading("sign-in-loading", "/settings/sign-in", [
      mode,
      { url: /^\/me\/identities$/, hold: true },
    ]),

    page("picture", "/settings/profile", [
      {
        url: /^\/me$/,
        change: (stored) => ({ ...stored, avatar_url: PICTURE }),
      },
    ]),
    { ...page("appearance", "/settings/appearance"), tall: true },

    page("person", person, [
      {
        url: /^\/users\/claude-agent$/,
        change: (stored) => ({
          ...stored,
          display_name: `Claude Agent ${LONG}`,
          avatar_url: PICTURE,
        }),
      },
      theirs({
        json: {
          items: many.map((brief, i) => ({
            project: brief,
            role: ["admin", "writer", "reporter", "reader"][i % 4],
            created_at: at("04"),
          })),
        },
      }),
    ]),
    page("person-alone", `/users/${me.login}`, [
      theirs({ json: { items: [] } }),
    ]),
    page("person-failed", person, [theirs(broke)]),
    loading("person-loading", person, [theirs({ hold: true })]),
  ];
}

/** Drawn in several of the modules, on dialogs of their own. */
export const sheets = ["account-dialog"];

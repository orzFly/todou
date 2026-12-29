/** Unit 14: signing in, letting a CLI in, giving access and an invite. */

const FROM = "2026-10-22T10:00:00.000Z";
const CODE = "ABCD2345";
const SUBJECT = "a-subject-too-long-for-one-line-of-the-card-7f3a";
/** Where the card that a code leads to fits the window it was typed in. */
const ROOMY = ["mouse-1280-light", "mouse-700-dark", "touch-820-light"];

const refused = {
  status: 403,
  json: { error: { code: "forbidden", message: "Not for you." } },
};

export function pages({ 0: { me, agent } }) {
  const button = (click) => ({ click, among: "button" });
  const page = (name, path, routes, ...acts) => ({
    name: `u14-${name}`,
    path,
    routes,
    acts,
    // Most of these pages are higher than a phone, whose header slides away.
    tall: true,
  });

  const mode = (what) => ({ url: /^\/auth\/mode/, ...what });
  const oidc = (...providers) =>
    mode({
      json: {
        mode: "oidc",
        providers: providers.map((label) => ({
          id: label.toLowerCase().replaceAll(" ", "-"),
          label,
        })),
        // Read by the pages at `denied` alone.
        refused_sign_in: { provider: "cloud-sso", subject: SUBJECT },
      },
    });
  const login = (name, search, ...routes) =>
    page(`login${name}`, `/login${search}`, routes);
  // In the address as well, for a build from before T-1051 to compare with.
  const denied = `?error=provision_denied&provider=cloud-sso&subject=${SUBJECT}`;

  const machine = (id, login, display_name, more) => ({
    ...me,
    id,
    login,
    display_name,
    kind: "machine",
    owner: { id: me.id, login: me.login },
    email: null,
    is_instance_admin: false,
    created_at: FROM,
    disabled_at: null,
    ...more,
  });
  const agents = (what) => ({ url: /^\/agents(\?|$)/, ...what });
  const two = agents({
    json: [
      machine(agent.id, agent.login, "Claude Agent"),
      machine(
        901,
        "bot-one-with-a-login-of-some-length",
        "An agent whose name is too long for a phone",
      ),
    ],
  });

  const request = (what) => ({
    url: new RegExp(`^/auth/cli/requests/by-code/${CODE}$`),
    ...what,
  });
  const asked = request({
    json: {
      name: "cli on a machine",
      code: CODE,
      requester_ip: "192.0.2.10",
      requester_user_agent: "todou-cli/1.0 (linux; x64) node/24.0.0",
      // Read as "this minute", whichever minute a build is opened in.
      created_at: "2099-01-01T00:00:00.000Z",
      expires_at: "2099-01-01T00:10:00.000Z",
    },
  });
  const answered = (verb, what) => ({
    method: "POST",
    url: new RegExp(`/by-code/${CODE}/${verb}$`),
    ...what,
  });
  const field = { click: 'input[placeholder="XXXX-XXXX"]' };
  const next = button(/^continue$/i);
  /**
   * The code typed in and what is done on the card it leads to. That card
   * comes after the window has grown, so a phone would scroll to act on it:
   * what can be done there is on the pages that open with the card.
   */
  const approve = (name, routes, ...acts) => ({
    ...page(
      `cli-${name}`,
      "/cli-auth",
      routes,
      field,
      { type: "abcd-2345" },
      next,
      ...acts,
    ),
    ...(acts.length > 0 ? { env: ROOMY } : {}),
  });
  const row = (login) => ({ click: login, among: "[role=radio]" });
  const newLogin = { click: 'input[aria-label="New agent login"]' };
  /** The same card without a code, from the link that a CLI opens. */
  const loopback = (name, routes, ...acts) =>
    page(
      `cli-loopback${name}`,
      `/cli-auth?port=4000&state=x&grant=1&name=cli&challenge=${"a".repeat(43)}`,
      [two, ...routes],
      ...acts,
    );

  const grant = (name, search, routes, ...acts) =>
    page(`grant${name}`, `/grant-access?${search}`, routes, ...acts);
  const invite = (name, routes) =>
    page(`invite${name}`, "/invite/k3Vx9QmT2bWc8LrY5nHs7PdFz4JuGa1E", routes);
  const nobody = {
    url: /^\/me$/,
    status: 401,
    json: { error: { code: "unauthorized", message: "Nobody is signed in." } },
  };
  const preview = {
    project_name: "Alpha",
    invited_by: "Bob Neutral",
    role: "reporter",
  };
  const opened = (json, what) => ({
    method: "POST",
    url: new RegExp(`^/invites/${what}$`),
    json,
  });
  const all = `target=alpha&target=beacon&target=nowhere%2Fat-all&target=once&login=${agent.login}&uid=${agent.id}#reason=${encodeURIComponent("The build reads both.\nA second line, and one word that is long: " + "x".repeat(90))}`;
  const directory = {
    url: /^\/me\/reference-directory/,
    change: (read) => ({
      ...read,
      // A name that two projects had, one after the other.
      slug_entries: [
        ...(read.slug_entries ?? []),
        { slug: "once", canonical: "alpha", from: "2026-01-01T00:00:00.000Z" },
        { slug: "once", canonical: "beacon", from: "2026-02-01T00:00:00.000Z" },
      ].map((entry) =>
        entry.slug === "once"
          ? { ...entry, to: "2026-03-01T00:00:00.000Z" }
          : entry,
      ),
    }),
  };
  const alone = {
    url: /^\/me(\?|$)/,
    change: (read) => ({ ...read, is_instance_admin: false }),
  };
  const person = (id, login) => ({
    id,
    login,
    display_name: login,
    kind: "human",
    avatar_url: null,
    owner: null,
  });
  /** A project where Alice is a writer and the given people are its admins. */
  const readable = (slug, ...admins) => ({
    url: new RegExp(`^/projects/${slug}/members$`),
    change: (members) => [
      ...members
        .filter(({ user }) => user.id === me.id)
        .map((member) => ({ ...member, role: "writer" })),
      ...admins.map((login, n) => ({
        ...members[0],
        user: person(950 + n, login),
        role: "admin",
      })),
    ],
  });

  return [
    login("", ""),
    login("-refused", "", {
      method: "POST",
      url: /^\/auth\/login$/,
      ...refused,
    }),
    login("-unreachable", "", mode(refused)),
    login("-forward", "", mode({ json: { mode: "forward" } })),
    login("-failed", denied, oidc("Cloud SSO")),
    login("-failed-choose", denied, oidc("Cloud SSO", "Other")),
    login("-logged-out", "?logged_out=true", oidc("Cloud SSO")),
    login("-logged-out-choose", "?logged_out=true", oidc("Cloud SSO", "Other")),
    login("-choose", "", oidc("Cloud SSO", "Other")),

    page("cli-outdated", "/cli-auth?port=4000&state=x&name=cli", []),
    page("cli-code", "/cli-auth", []),
    page("cli-code-malformed", "/cli-auth", [], field, { type: "12" }, next),
    approve("code-unknown", [request({ ...refused, status: 404 })]),
    approve("code-unreadable", [request({ ...refused, status: 500 })]),
    approve("agents-unreadable", [asked, agents(refused)]),
    approve("ask", [asked, two]),
    approve("ask-new", [asked, two], newLogin, { type: "bot-two" }),
    approve("ask-no-agents", [asked, agents({ json: [] })]),
    approve(
      "ask-refused",
      [asked, two, answered("approve", refused)],
      row(/yourself/),
      button(/^authorize$/i),
    ),
    approve(
      "deny-refused",
      [asked, two, answered("deny", refused)],
      button(/^deny$/i),
    ),
    approve(
      "approved",
      [asked, two, answered("approve", { json: { agent_id: null } })],
      row(/yourself/),
      button(/^authorize$/i),
    ),
    approve(
      "denied",
      [asked, two, answered("deny", { json: {} })],
      button(/^deny$/i),
    ),
    loopback("", []),
    loopback("-sending", [], row(/@bot-one/), button(/^authorize$/i)),
    loopback("-new-malformed", [], newLogin, { type: "Bot Two" }),
    loopback(
      "-refused",
      [{ method: "POST", url: /^\/auth\/cli\/grants$/, ...refused }],
      row(/yourself/),
      button(/^authorize$/i),
    ),

    grant("", all, [directory, two]),
    grant(
      "-picked",
      all,
      [directory, two],
      // After the letters on its icon.
      button(/^(bea)?\s*beacon$/i),
    ),
    grant(
      "-sending",
      "target=beacon&uid=901",
      [two],
      button(/^add to beacon as writer$/i),
    ),
    grant("-asks", `target=alpha&uid=${agent.id}&role=admin`, []),
    grant("-empty", "", [two]),
    grant("-unseen", "target=alpha&login=bot-two&uid=903", []),
    grant("-declined", "target=alpha&uid=901", [
      two,
      {
        url: /^\/projects\/alpha\/access-denials$/,
        json: [
          {
            user: machine(901, "bot-one", "Bot One"),
            denied_by: person(950, "bob"),
            created_at: FROM,
          },
        ],
      },
    ]),
    // Somebody else's agent, in a project that is not Alice's to administer.
    grant("-refused", "target=alpha&uid=904", [
      alone,
      {
        url: /^\/projects(\?|$)/,
        change: (projects) =>
          projects.map((project) => ({ ...project, viewer_role: "writer" })),
      },
      {
        url: /^\/users\/904$/,
        json: machine(904, "bobs-bot", "Bob's bot", {
          owner: { id: 950, login: "bob" },
        }),
      },
      readable("alpha", "bob", "carol"),
    ]),
    grant("-no-agents", "", [agents({ json: [] })]),
    grant("-no-active-agents", "", [
      agents({
        json: [machine(902, "bot-two", "Bot Two", { disabled_at: FROM })],
      }),
    ]),
    grant("-unreadable", "target=alpha", [agents(refused)]),

    invite("-signed-out", [
      oidc("Home SSO"),
      nobody,
      opened(preview, "preview"),
    ]),
    invite("-providers", [
      oidc("Home SSO", "Cloud SSO"),
      nobody,
      opened(preview, "preview"),
    ]),
    invite("", [
      oidc("Home SSO"),
      opened({ invite: preview, member: null }, "open"),
    ]),
    invite("-member", [
      oidc("Home SSO"),
      opened(
        { invite: null, member: { slug: "alpha", name: "Alpha" } },
        "open",
      ),
    ]),
    invite("-dead", [
      oidc("Home SSO"),
      {
        ...opened(undefined, "open"),
        status: 404,
        json: { error: { code: "not_found", message: "invite not found" } },
      },
    ]),
  ];
}

/** Named after the part, which more than one of the modules draws. */
export const sheets = ["auth-page", "auth-target"];

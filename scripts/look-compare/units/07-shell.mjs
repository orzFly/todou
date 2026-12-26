/** Unit 7: the shell, home and the list of projects. */

const A = "/projects/alpha";
/** Too narrow for the shell's pane, so the places are a sheet away. */
const SHEET = ["mouse-700-dark", "touch-390-dark", "touch-820-light"];
const PANE = ["mouse-1280-light"];

export async function seed({ call }) {
  // One that its REF alone would not find, and one that has none.
  await call("POST", "/projects", {
    slug: "u7-homelab",
    name: "Potato field",
    description:
      "A description long enough that the card cuts it short: rows, wells and water, the seed potatoes, and the shed at the end of the lane where the tools hang.",
  });
  await call("PUT", "/projects/u7-homelab/references/format", { prefix: "HL" });
  await call("POST", "/projects", {
    slug: "u7-shed",
    name: "Shed",
    description: "",
  });
}

const broke = {
  status: 500,
  json: { error: { code: "internal", message: "It broke." } },
};

export function pages({ 0: { me, cards } }) {
  const today = Math.floor(Date.now() / 86_400_000);
  /** Alice has been to two of her projects; the others are drawn dimmed. */
  const storage = {
    [`todou:project-visits:v1:${me.id}`]: JSON.stringify(
      Object.fromEntries(
        ["alpha", "u7-shed"].map((slug) => [
          slug,
          { d: { [today]: 1 }, t: Date.now() },
        ]),
      ),
    ),
  };
  /** An agent watches Alpha and Homelab, one of each kind. */
  const watched = {
    url: /^\/projects\/(?:alpha|u7-homelab)\/watchers/,
    change: () => ({
      project: [
        {
          user: {
            id: 901,
            login: "claude-agent",
            display_name: "Claude Agent",
            kind: "machine",
            avatar_url: null,
            owner: null,
          },
          agent_context: { agent: "claude-code", session_id: "session-1" },
          kind: "watch",
          scope: "project",
          since: "2026-10-22T10:00:00.000Z",
        },
      ],
      issues: {},
    }),
  };
  const projects = (what) => ({ url: /^\/projects(\?|$)/, ...what });
  const account = (what) => ({ url: /^\/me(\?|$)/, ...what });
  // What the runner writes in place of a build's own version.
  const version = (version) => ({ url: /^\/version/, json: { version } });
  const sheet = { click: /^projects$/i, among: "button", in: SHEET };
  const switcher = (...acts) => [
    { click: 'button[aria-label="Switch project"]' },
    ...acts,
  ];
  const card = `${A}/issues/${cards[1]}`;
  return [
    {
      name: "u7-places",
      path: "/",
      storage,
      routes: [watched, version("v0.0.0-compared")],
      acts: [sheet],
    },
    {
      name: "u7-places-loading",
      path: "/",
      loading: true,
      routes: [projects({ hold: true })],
      acts: [sheet],
    },
    {
      name: "u7-places-failed",
      path: "/",
      routes: [projects(broke)],
      acts: [sheet],
    },
    { name: "u7-projects", path: "/projects", storage, routes: [watched] },
    {
      name: "u7-projects-none",
      path: "/projects",
      routes: [projects({ json: [] })],
    },
    { name: "u7-version", path: card, routes: [version("v0.0.0-compared")] },
    { name: "u7-version-other", path: card, routes: [version("v0.0.1")] },
    {
      name: "u7-version-other-pane",
      path: "/",
      env: PANE,
      routes: [version("v0.0.1")],
    },
    {
      name: "u7-account-loading",
      path: A,
      loading: true,
      routes: [account({ hold: true })],
    },
    {
      name: "u7-account-loading-board",
      path: `${A}/board`,
      loading: true,
      routes: [account({ hold: true })],
    },
    { name: "u7-account-unavailable", path: A, routes: [account(broke)] },
    // The same address is beside the inbox in a wide window and alone in the
    // others, where the card's page slides in over what it was opened from.
    ...["list", "board", "inbox"].flatMap((from) => [
      { name: `u7-from-${from}`, path: `${card}?from=${from}` },
      {
        name: `u7-from-${from}-wide`,
        path: `${card}?from=${from}`,
        wide: true,
        env: PANE,
      },
    ]),
    { name: "u7-missing", path: "/projects/nowhere" },
    { name: "u7-missing-board", path: "/projects/nowhere/board" },
    { name: "u7-switcher", path: A, storage, acts: switcher() },
    ...["potato", "homel", "hl", "u7-s"].map((typed) => ({
      name: `u7-switcher-${typed}`,
      path: A,
      storage,
      acts: switcher(
        // A finger opens it without the field in focus, to keep the keyboard
        // away.
        {
          click: 'input[placeholder="Search projects…"]',
          in: ["touch-390-dark", "touch-820-light"],
        },
        { type: typed },
      ),
    })),
    {
      name: "u7-new-project",
      path: "/projects",
      acts: [
        { click: /new project/i },
        { click: "#project-ref-prefix" },
        { type: "POT" },
      ],
    },
  ];
}

/** Up while the account was read once and cannot be read again. */
export const tested = [
  { rule: ".todou-connection-banner", test: "connection-banner.test.tsx" },
];

/** Unit 5: what a timeline draws between its comments. */

const A = "/projects/alpha";

/** A line somebody writes about themselves, as the server stores it. */
const action = (body) => ({ body, kind: "action" });
const LONG =
  "is reading `the diff` line by line, which takes the better part of a morning, and will write down what holds and what does not before anyone builds on it.";

/** Every way a spec's files change, over five versions. */
async function seedSpec(kit, agent) {
  const { call } = kit;
  const { number } = await call("POST", `${A}/issues`, {
    title: "A spec with a history",
    body: "x",
  });
  const card = `${A}/issues/${number}`;
  const push = (message, files) =>
    agent.call("POST", `${card}/spec/push`, {
      ...(message === null ? {} : { message }),
      files: Object.entries(files).map(([path, body]) => ({ path, body })),
    });
  const lines = (from, to, word = "line") =>
    Array.from({ length: to - from + 1 }, (_, i) => `${word} ${from + i}`).join(
      "\n",
    );
  const design = lines(1, 40);
  await push(null, {
    "design.md": design,
    "gone.md": lines(1, 6),
    "notes/before.md": lines(1, 12, "note"),
    "notes/moved.md": lines(1, 12, "word"),
    "same.md": lines(1, 3, "same"),
  });
  await push(
    "The second round, whose words are longer than the card is wide.",
    {
      "design.md": design.replace("line 20", "line twenty"),
      "notes/after.md": `${lines(1, 12, "note")}\nand one`,
      "moved.md": lines(1, 12, "word"),
      "same.md": lines(1, 3, "same"),
      "a/path/long/enough/to/be/cut/short/on/any/window/there/is/plan.md":
        lines(1, 90, "step"),
    },
  );
  const on = (line_start, line_end, body) => ({
    anchor: { version: 2, path: "design.md", line_start, line_end },
    body,
  });
  await call("POST", `${card}/spec/reviews`, {
    version: 2,
    verdict: "request_changes",
    body: "Some notes.",
    comments: [
      on(20, 21, "Why twenty in words, and what does the next line say then?"),
      on(1, 1, "The first line."),
      on(39, 40, "The last ones."),
      { anchor: { version: 2, path: "design.md" }, body: "On the file." },
    ],
  });
  const { items } = await call("GET", `${card}/spec/comments`);
  const ids = items.map(({ comment_id }) => comment_id);
  await agent.call("POST", `${card}/spec/comments/resolve`, {
    comment_ids: ids.slice(0, 2),
  });
  await push("v3", {
    "design.md": design.replace("line 20", "line XX"),
    "same.md": lines(1, 3, "same"),
  });
  await agent.call("POST", `${card}/spec/withdraw`, { version: 3 });
  await push("v4", {
    "design.md": `${design}\nline 41`,
    "same.md": lines(1, 3, "same"),
  });
  await agent.call("POST", `${card}/spec/withdraw`, {
    version: 4,
    reason: "The second half does not hold.",
  });
  // Hiding a comment settles it, in a round of its own.
  await call("POST", `${card}/comments/hide`, {
    hidden: true,
    comment_ids: ids.slice(2, 3),
  });
  return { number, ids };
}

export async function seed(kit, { 0: { agent } }) {
  const { call } = kit;
  const open = async (title) =>
    (await call("POST", `${A}/issues`, { title, body: "x" })).number;
  const say = (who, number, input) =>
    who.call("POST", `${A}/issues/${number}/comments`, input);
  const alice = { call };

  // Hers first, whose menu is the one a page opens.
  const said = await open("Lines said in passing");
  const own = await say(alice, said, action(LONG));
  await say(agent, said, action("waves."));
  await say(alice, said, action("is back, see ALP-2."));
  await call("PATCH", `${A}/issues/${said}/comments/${own.id}`, {
    body: LONG,
  });
  const hushed = await say(alice, said, action("takes that back."));
  await call("POST", `${A}/issues/${said}/comments/hide`, {
    hidden: true,
    comment_ids: [hushed.id],
  });

  // Longer than any window, so that the title has scrolled away.
  const quiet = await open("A card with two runs of hidden comments");
  const hidden = [];
  for (let n = 0; n < 12; n++) {
    const comment = await say(agent, quiet, {
      body: `Comment ${n + 1}.\n\n${"A line of it.\n\n".repeat(6)}`,
    });
    if ([2, 3, 7].includes(n)) hidden.push(comment.id);
  }
  await call("POST", `${A}/issues/${quiet}/comments/hide`, {
    hidden: true,
    comment_ids: hidden,
  });

  const bare = await open("A card whose timeline is made up");
  const projects = await call("GET", "/projects");
  const idOf = (slug) => projects.find((p) => p.slug === slug).id;
  return {
    said,
    quiet,
    bare,
    spec: await seedSpec(kit, agent),
    alpha: idOf("alpha"),
    beacon: idOf("beacon"),
  };
}

/** Events as the server lists them, a quarter of an hour apart unless said. */
function events({ me, agent, labels, statuses, cards }, { alpha, beacon }) {
  const alice = {
    id: me.id,
    login: me.login,
    display_name: "Alice Neutral",
    kind: "human",
    avatar_url: null,
    owner: null,
  };
  const bot = {
    ...alice,
    id: agent.id,
    login: agent.login,
    display_name: "Claude Agent",
    kind: "machine",
    owner: { id: me.id, login: me.login },
  };
  const session = {
    agent: "claude-code",
    model: "claude-opus-5",
    session_id: "session-1",
  };
  let id = 900_000;
  let clock = Date.parse("2026-10-22T08:00:00.000Z");
  const event = (event_type, payload = {}, { by = alice, soon } = {}) => {
    clock += (soon ? 5 : 900) * 1_000;
    id += 1;
    return {
      type: "event",
      id,
      event_type,
      actor: by,
      payload,
      created_at: new Date(clock).toISOString(),
      agent_context: by === bot ? session : null,
    };
  };
  const byBot = { by: bot };
  const soon = { soon: true };
  const status = (n) => ({ id: statuses[n].id, name: statuses[n].name });
  const move = (from, to, how) =>
    event("status_changed", { from: status(from), to: status(to) }, how);
  const label = (type, n, how) => event(type, { label: labels[n] }, how);
  const user = ({ id, login }) => ({ user: { id, login } });
  const nobody = { user: { id: 99_999, login: "newcomer" } };
  const file = (filename, more) => ({ attachment: { filename, ...more } });
  const edge = (role, number, edge_id, project = alpha) => ({
    edge_id,
    role,
    other_project_id: project,
    other_number: number,
  });
  const blocker = (number) => ({
    edge_id: 1,
    blocker_project_id: number === null ? null : alpha,
    blocker_number: number,
  });
  const review = (verdict, annotation_count = 0) =>
    event("spec_review", { verdict, version: 2, annotation_count });

  /** One of each kind and of each icon, none of them merged with the next. */
  const single = () => [
    event("opened", {}, byBot),
    event("closed", { to: status(statuses.length - 1) }),
    event("reopened", { to: status(0) }, byBot),
    move(0, 1),
    event("title_changed", {
      from: "An old title that mentions ALP-2",
      to: "A new title that mentions ALP-3 and is long enough to be cut short in a row of the narrower windows",
    }),
    event("title_changed", { from: "", to: "Named at last" }),
    event("title_changed", { from: "Named before", to: "" }),
    label("label_added", 0),
    label("label_removed", 1, byBot),
    event("assigned", user(alice), byBot),
    event("unassigned", user(bot)),
    event("assigned", nobody),
    event("question_answered", { answers: [1, 2], comment_id: 1 }),
    event("question_answered", { answers: [1] }),
    event(
      "question_withdrawn",
      { comment_id: 1, reason: "Settled elsewhere." },
      byBot,
    ),
    event("question_withdrawn", {}),
    event("spec_pushed", { version: 2, added: ["a.md"], message: "Again" }),
    event("spec_withdrawn", { version: 2, reason: "Not yet." }, byBot),
    review("approve"),
    review("request_changes", 3),
    review("comment", 1),
    review("abstain"),
    event("deleted"),
    event("restored"),
    event("moved_out", { to_project: "beacon", to_number: 7 }),
    event("moved_out"),
    event("moved_in", {
      from_project: "beacon",
      from_number: 8,
      status_from: "Todo",
      status_to: "Next",
      dropped_labels: ["kind:bug", "area:web"],
    }),
    event("moved_in"),
    event("block_added", { ...edge("neither", 1, 1) }),
    event("something_newer", { any: "thing" }),
    { type: "future_item", id: 1, created_at: new Date(clock).toISOString() },
    // Nothing on the timeline says who wrote it: there is no page to open.
    event("closed", { to: status(0) }, { by: { ...alice, hidden: true } }),
  ];

  /** Runs that fold to one row, and those that keep a row for each. */
  const runs = () => [
    move(0, 1, byBot),
    move(1, 2, { ...byBot, ...soon }),
    move(0, 1),
    move(1, 0, soon),
    label("label_added", 0),
    label("label_added", 1, soon),
    label("label_removed", 2, soon),
    event("unassigned", user(alice), byBot),
    event("assigned", user(bot), { ...byBot, ...soon }),
    event("assigned", user(alice)),
    event("assigned", nobody, soon),
    event("unassigned", user(alice), byBot),
    event("unassigned", nobody, { ...byBot, ...soon }),
    event("assigned", user(bot)),
    event("unassigned", user(bot), soon),
    event("referenced", { by_project_id: alpha, by_issue: cards[2] }, byBot),
    event("cross_referenced", { by_project_id: beacon, by_issue: 1 }, byBot),
    event("referenced", { by_issue: null }, byBot),
    event("attachment_added", file("a file.png", { id: 1 })),
    event("attachment_added", file("nameless"), soon),
    event("attachment_deleted", file("gone.png"), byBot),
    event("attachment_deleted", file("gone.txt"), { ...byBot, ...soon }),
    event("block_added", edge("blocked", cards[4], 11)),
    event("block_added", edge("blocked", null, 12, null), soon),
    event("block_added", edge("blocker", cards[6], 13), byBot),
    event("block_removed", edge("blocked", cards[7], 14)),
    event("block_cleared", blocker(cards[4]), byBot),
    event("block_reblocked", blocker(null), byBot),
    // Added and taken back at once, with nothing beside it to fold it under.
    event("block_added", edge("blocked", cards[8], 15)),
    event("block_removed", edge("blocked", cards[8], 15), soon),
    // A reference and a round trip that a block takes off the timeline.
    event("referenced", { by_project_id: alpha, by_issue: cards[1] }, byBot),
    event("block_added", edge("blocked", cards[6], 16), { ...byBot, ...soon }),
    event("block_removed", edge("blocked", cards[6], 16), {
      ...byBot,
      ...soon,
    }),
    event("block_added", edge("blocked", cards[1], 17), { ...byBot, ...soon }),
  ];
  return { single: single(), runs: runs() };
}

export function pages({ 0: common, 5: unit }) {
  const { cards } = common;
  const { said, quiet, bare, spec } = unit;
  const card = (number) => `${A}/issues/${number}`;
  const timeline = (number, more = "") =>
    new RegExp(`^${card(number)}/timeline\\?(?!.*types=)${more}`);
  const { single, runs } = events(common, unit);
  const shows = (items) => ({
    url: timeline(bare),
    change: (page) => ({
      ...page,
      items,
      prev_cursor: null,
      total_count: items.length,
    }),
  });
  const closed = (testid) => ({
    click: `[data-testid="${testid}"][aria-expanded="false"]`,
  });
  // Both ends of a card with more between them than either page holds.
  const folded = [
    {
      url: timeline(quiet, "(?!.*(?:last|after)=)"),
      change: (page) => ({
        ...page,
        items: page.items.slice(0, 3),
        total_count: page.total_count + 40,
      }),
    },
    {
      url: timeline(quiet, ".*last="),
      change: (page) => ({
        ...page,
        items: page.items.slice(-3),
        prev_cursor: page.next_cursor,
        total_count: page.total_count + 40,
      }),
    },
  ];
  const menu = { click: /^Comment actions$/, among: "button" };
  const edit = { click: /^edit action$/i, among: "[role=menuitem]" };
  return [
    {
      name: "u5-events",
      path: card(bare),
      tall: true,
      routes: [shows(single)],
    },
    {
      name: "u5-runs",
      path: card(bare),
      tall: true,
      routes: [shows(runs)],
    },
    {
      name: "u5-runs-open",
      path: card(bare),
      tall: true,
      routes: [shows(runs)],
      acts: [
        closed("event-group-toggle"),
        closed("event-group-toggle"),
        closed("event-group-toggle"),
        closed("event-group-toggle"),
        closed("event-group-toggle"),
        closed("fold-toggle"),
      ],
    },
    { name: "u5-said", path: card(said), tall: true },
    { name: "u5-said-menu", path: card(said), acts: [menu] },
    { name: "u5-said-edit", path: card(said), acts: [menu, edit] },
    {
      name: "u5-said-edit-refused",
      path: card(said),
      acts: [menu, edit, { type: "x".repeat(501) }],
    },
    {
      name: "u5-saying",
      path: card(said),
      acts: [
        { click: ".cm-content" },
        { type: "/me waits for an answer" },
        { click: /^post action$/i, among: "button" },
      ],
    },
    { name: "u5-hidden", path: card(quiet) },
    { name: "u5-hidden-tall", path: card(quiet), tall: true },
    { name: "u5-folded", path: card(quiet), tall: true, routes: folded },
    {
      name: "u5-folded-loading",
      path: card(quiet),
      routes: [{ url: timeline(quiet, ".*after="), hold: true }, ...folded],
      acts: [{ click: /^load more$/i, among: "button" }],
    },
    { name: "u5-spec", path: card(spec.number), tall: true },
    {
      name: "u5-spec-hidden",
      path: card(spec.number),
      tall: true,
      acts: [closed("spec-hidden-toggle")],
    },
    {
      name: "u5-spec-context",
      path: card(spec.number),
      tall: true,
      // On a phone the lid keeps this command behind its "⋯".
      env: ["mouse-1280-light", "mouse-700-dark", "touch-820-light"],
      acts: [{ click: /^context$/i, among: 'button[aria-pressed="false"]' }],
    },
    {
      name: "u5-spec-folded",
      path: card(cards[0]),
      tall: true,
      acts: [
        { click: /^collapse file list$/i, among: "button" },
        { click: /^collapse file list$/i, among: "button" },
      ],
    },
    {
      name: "u5-spec-counting",
      path: card(cards[0]),
      tall: true,
      routes: [{ url: /\/spec\/files/, hold: true }],
    },
  ];
}

/** It takes a comment that arrives while the page is open. */
export const tested = [
  ".todou-timeline-new-messages",
  ".todou-timeline-new-messages:active",
].map((rule) => ({ rule, test: "timeline-bottom-hold.test.tsx" }));

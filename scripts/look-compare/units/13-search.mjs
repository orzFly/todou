/** Unit 13: the search page, the box in the header and what both find. */

const A = "/projects/alpha";
const SEARCH = `${A}/search`;
/** Too narrow for the box in the header, which is then behind a button. */
const NARROWER = ["mouse-700-dark", "touch-390-dark"];

const WORDS =
  "The importer retries a needle three times before it gives up, and writes down why. ";
const CONTEXT = {
  agent: "claude-code",
  model: "claude-opus-5-with-a-long-name",
  session_id: "session-1",
};

export async function seed(kit, { 0: { agent, cards } }) {
  const { call } = kit;
  const said = async (body) =>
    (await agent.call("POST", `${A}/issues/${cards[2]}/comments`, { body })).id;
  const comment = await said("A comment that a reference leads to.");
  const hidden = await said("One that is folded away.");
  await call("POST", `${A}/issues/${cards[2]}/comments/hide`, {
    hidden: true,
    comment_ids: [hidden],
  });
  const { number } = await call("POST", "/projects/beacon/issues", {
    title: "A card of the other project",
    body: "x",
  });
  return { comment, hidden, there: number };
}

export function pages({
  0: { me, agent, cards, statuses },
  1: { untitled },
  13: own,
}) {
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
  const at = "2026-10-22T10:00:00.000Z";
  const card = (n, title, body_preview = null) => ({
    number: cards[n],
    title,
    body_preview,
    status: statuses[n % statuses.length],
  });
  const snippet = (text, word = "needle") => {
    const from = text.indexOf(word);
    return { text, ranges: from < 0 ? [] : [[from, from + word.length]] };
  };
  const hit = (issue, more) => ({
    kind: "issue",
    issue,
    comment_id: null,
    spec_path: null,
    field: "body",
    snippet: snippet(WORDS),
    hidden: false,
    author: bot,
    agent_context: CONTEXT,
    created_at: at,
    spec_version: null,
    updated_at: at,
    ...more,
  });
  const comment = (issue, comment_id, more) =>
    hit(issue, { kind: "comment", comment_id, ...more });
  const spec = (issue, spec_path, more) =>
    hit(issue, { kind: "spec", spec_path, spec_version: 2, ...more });

  const found = card(0, "Find a needle");
  const long = `A needle ${"in a title too long for one line of any window ".repeat(3)}`;
  const items = [
    hit(found, { field: "title", snippet: snippet(found.title) }),
    hit(found),
    comment(found, 101),
    comment(found, 102, { hidden: true, snippet: snippet(WORDS.repeat(4)) }),
    comment(found, 103, { author: alice, agent_context: null }),
    // Signed by a person, in the one row there is of it.
    hit(card(1, "Another needle"), {
      field: "title",
      snippet: snippet("Another needle"),
      author: alice,
      agent_context: null,
    }),
    // Too long to be drawn as the title, so a row of its own.
    hit(card(2, long), {
      field: "title",
      snippet: snippet(`${long.slice(0, 120)}…`),
    }),
    spec(card(2, long), "design.md"),
    spec(card(2, long), "a/path/that/takes/room/plan.md", { field: "path" }),
    comment(card(3, "", "The first line stands in"), 104, {
      snippet: snippet("Nothing is marked in this one."),
    }),
  ];
  const unsigned = items.map(
    ({ author, agent_context, created_at, spec_version, ...older }) => older,
  );
  const diagnostics = [
    {
      severity: "error",
      key: "label",
      value: "kind:bgu",
      message: "No label is called kind:bgu here",
      suggestion: "kind:bug",
    },
    {
      severity: "note",
      key: "status",
      value: "nowhere",
      message: "The status was read by the start of its name",
      suggestion: "todo",
    },
    {
      severity: "error",
      key: "harness",
      value: null,
      message: "Nobody has written with that harness",
      suggestion: null,
    },
  ];
  const results = (what) => ({
    url: /^\/projects\/alpha\/search(\?|$)/,
    ...what,
  });
  const answer = (more) =>
    results({
      json: { items: [], has_more: false, diagnostics: [], ...more },
    });
  const refFirst = {
    url: /^\/me\/prefs/,
    change: (stored) => ({ ...stored, ref_placement_list: "before" }),
  };
  const signed = {
    url: /\/comments\/\d+(\?|$)/,
    change: (read) => ({ ...read, agent_context: CONTEXT }),
  };
  const facets = {
    url: /^\/projects\/alpha\/search\/facets/,
    json: {
      harnesses: [
        { agent: "claude-code", count: 12 },
        { agent: "codex", count: 3 },
        { agent: null, count: 5 },
      ],
      sessions: [
        { session_id: "session-1", agent: "codex", count: 3, last_seen: at },
      ],
    },
  };
  const storage = {
    [`todou:search-history:v1:${me.id}`]: JSON.stringify({
      alpha: [
        { q: "label:kind:bug importer", t: Date.now() },
        { q: "importer", t: Date.now() - 1_000 },
      ],
    }),
  };

  const asked = (q) => `${SEARCH}?q=${encodeURIComponent(q)}`;
  const page = (name, path, more) => ({ name: `u13-${name}`, path, ...more });
  const enter = [
    { click: /^(search|jump to)$/i, among: "button", in: NARROWER },
    { click: "header input[name=q]" },
  ];
  /** The box in the header, with `words` in it. */
  const typed = (name, words, more) =>
    page(`box-${name}`, A, {
      acts: [...enter, ...(words === "" ? [] : [{ type: words }])],
      ...more,
    });
  const outside = (name, words) =>
    page(`outside-${name}`, "/", { acts: [...enter, { type: words }] });
  const ref = `ALP-${cards[2]}`;

  return [
    page("hits", asked("needle"), {
      tall: true,
      routes: [answer({ items, has_more: true })],
    }),
    page("hits-ref-first", asked("needle"), {
      tall: true,
      routes: [answer({ items }), refFirst],
    }),
    // From a server that does not say who wrote what it found.
    page("hits-unsigned", asked("needle"), {
      tall: true,
      routes: [answer({ items: unsigned })],
    }),
    page("hits-one", asked("needle is:issue"), {
      routes: [answer({ items: items.slice(0, 1) })],
    }),
    page("diagnostics", asked("label:kind:bgu importer"), {
      routes: [answer({ items: items.slice(0, 3), diagnostics })],
    }),
    page("diagnostics-none", asked("label:kind:bgu"), {
      routes: [answer({ diagnostics: diagnostics.slice(0, 1) })],
    }),
    page("none", asked("nothing has this")),
    page("syntax", SEARCH),
    page("loading", asked("needle"), {
      loading: true,
      routes: [results({ hold: true })],
    }),
    // Refused at once; a 500 is asked about twice more, with pauses between.
    page("failed", asked("needle"), {
      routes: [
        results({
          status: 403,
          json: { error: { code: "forbidden", message: "Not for you." } },
        }),
      ],
    }),

    page("jump-card", asked(ref)),
    page("jump-untitled", asked(`ALP-${untitled}`)),
    page("jump-comment", asked(`${ref}#comment-${own.comment}`), {
      routes: [signed],
    }),
    page("jump-hidden", asked(`${ref}#comment-${own.hidden}`)),
    page("jump-there", asked(`beacon/BEA-${own.there}`)),
    page("jump-project", asked("beacon/")),
    page("jump-external", asked("EXT-12")),
    page("jump-looking", asked(ref), {
      loading: true,
      routes: [{ url: /\/issues\/\d+(\?|$)/, hold: true }],
    }),

    typed("empty", ""),
    typed("history", "", { storage }),
    typed("words", "importer"),
    typed("comment", `${ref}#comment-${own.comment}`, { routes: [signed] }),
    typed("hidden", `${ref}#comment-${own.hidden}`),
    typed("there", `beacon/BEA-${own.there}`),
    typed("untitled", `ALP-${untitled}`),
    typed("project", "beacon/"),
    typed("project-name", "beac"),
    typed("external", "EXT-12"),
    typed("labels", "label:"),
    typed("statuses", "status:"),
    typed("people", "assignee:"),
    typed("harnesses", "harness:", { routes: [facets] }),
    typed("looking", ref, {
      loading: true,
      routes: [{ url: /\/issues\/\d+(\?|$)/, hold: true }],
    }),
    // The first row is lit as the arrow reaches it.
    typed("lit", "beac", {
      acts: [...enter, { type: "beac" }, { press: "ArrowDown" }],
    }),
    page("page-box", asked("importer"), {
      acts: [{ click: "main input[name=q]" }, { type: " beacon/" }],
    }),
    outside("name", "beac"),
    outside("card", ref),
    outside("project", "alpha/"),
  ];
}

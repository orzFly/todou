/**
 * The data and the pages every unit starts from: each address of the client,
 * the menus and dialogs that open on them, and spec documents compared in
 * every way there is. What only one unit's parts can show is in that unit's
 * own file.
 */
import {
  embedPlaces,
  everyForm,
  FILES,
  uploadFiles,
} from "../lib/documents.mjs";

const A = "/projects/alpha";

async function seedCards(kit, agent) {
  const { call } = kit;
  await call("PATCH", "/me", { display_name: "Alice Neutral" });
  for (const [slug, name, prefix] of [
    ["alpha", "Alpha", "ALP"],
    ["beacon", "Beacon", "BEA"],
  ]) {
    await call("POST", "/projects", { slug, name, description: "" });
    await call("PUT", `/projects/${slug}/references/format`, { prefix });
    await call("POST", `/projects/${slug}/members`, {
      login: agent.login,
      role: "writer",
    });
  }
  await call("POST", `${A}/references/autolinks`, {
    prefix: "EXT-",
    url_template: "https://example.com/<num>",
  });
  const labels = [];
  for (const [name, color] of [
    ["area:web", "#3b82f6"],
    ["kind:bug", "#ef4444"],
    ["kind:feature", "#22c55e"],
  ]) {
    labels.push(await call("POST", `${A}/labels`, { name, color }));
  }
  const statuses = await call("GET", `${A}/statuses`);
  const me = await call("GET", "/me");
  const cards = [];
  for (let n = 0; n < 10; n++) {
    const { number } = await call("POST", `${A}/issues`, {
      title:
        n % 3
          ? `Card ${n + 1} with a title`
          : `Card ${n + 1}: a title long enough that it wraps onto a second line in most columns of the board and list`,
      body: [
        "A description.",
        "- [ ] one\n- [x] two",
        "```ts\nconst x = 1;\n```",
        "| a | b |\n|---|---|\n| 1 | 2 |",
        "> quote",
        `See ALP-${Math.max(1, n)} and @claude-agent.`,
      ].join("\n\n"),
      label_ids: labels.slice(0, n % 4).map(({ id }) => id),
      status_id: statuses[n % statuses.length].id,
      assignee_ids: n % 2 ? [me.id] : [],
    });
    cards.push(number);
  }
  return { cards, labels, statuses, me };
}

async function seedActivity(kit, agent, cards) {
  const { call } = kit;
  // Alice has read all there was when she first looked; what follows is new.
  await call("GET", "/me/inbox");
  const card = (n) => `${A}/issues/${cards[n]}`;
  for (const n of [0, 1, 2, 4]) {
    for (let k = 0; k < 3; k++) {
      await agent.call("POST", `${card(n)}/comments`, {
        body: `Update ${k + 1}. ${"More words. ".repeat(12 * k)}`,
      });
    }
  }
  await agent.call("POST", `${card(1)}/comments`, {
    body: "Which way?",
    component: {
      type: "questions",
      questions: [
        {
          header: "Cache",
          question: "Keyed by site?",
          options: [
            { label: "By site", description: "Fewer." },
            { label: "By request", description: "Safer." },
          ],
        },
        {
          question: "Several?",
          multiple: true,
          options: [{ label: "One" }, { label: "Two" }],
        },
      ],
    },
  });
  for (const v of [1, 2]) {
    await agent.call("POST", `${card(0)}/spec/push`, {
      message: `v${v}`,
      files: [
        {
          path: "design.md",
          body: `# Design\n\nLine one v${v}.\n\nShared paragraph.\n\n- item\n- item ${v}\n`,
        },
        {
          path: "plan.md",
          body: `# Plan\n\n1. step\n2. step\n${v > 1 ? "3. more\n" : ""}`,
        },
      ],
    });
  }
  await call("PATCH", card(0), { body: "Edited description with ALP-2." });
  await kit.upload(
    "alpha",
    cards[0],
    "notes.txt",
    "text/plain",
    "some text\nmore\n",
  );
  await call("POST", `${card(3)}/blocked-by`, { ref: `ALP-${cards[4]}` });
  await call("POST", "/me/macros", {
    kind: "comment",
    name: "Close it",
    body: "/close",
  });
  await call("POST", `${A}/macros`, {
    kind: "comment",
    name: "Triage",
    body: "/label area:web",
  });
  await call("PATCH", `${card(1)}/metadata`, {
    entries: [
      {
        namespace: "demo",
        key: "meta",
        value: JSON.stringify({ a: 1, b: "two", c: [1, 2] }),
      },
    ],
  });
  await call("DELETE", card(9));
  await call("PUT", `${card(5)}/mute`, { mode: "forever" });
}

const pushTwice = async (agent, number, files) => {
  for (const v of [1, 2]) {
    await agent.call("POST", `${A}/issues/${number}/spec/push`, {
      message: `v${v}`,
      files: files(v),
    });
  }
};

/** A spec whose embedded files are swapped, removed, added and moved about. */
async function seedEmbeds(kit, agent) {
  const { number } = await kit.call("POST", `${A}/issues`, {
    title: "Embedded files, two versions",
    body: "A card.",
  });
  const files = await uploadFiles(kit, "alpha", number);
  const [, , type, body] = FILES.ts;
  const gone = await kit.upload("alpha", number, "gone.ts", type, body(1));
  const kept = await kit.upload("alpha", number, "kept.ts", type, body(2));
  const kinds = Object.keys(FILES);
  const doc = (title, parts) => `# ${title}\n\n${parts.join("\n\n")}\n`;
  const section = (title, embed) =>
    [`## ${title}`, `Before ${title}.`, embed, `After ${title}.`]
      .filter(Boolean)
      .join("\n\n");
  const across = [
    ["png", "ts"],
    ["ts", "png"],
    ["png", "pdf"],
    ["pdf", "png"],
    ["ts", "md"],
    ["ts", "pdf"],
    ["zip", "ts"],
    ["ts", "zip"],
    ["png", "zip"],
    ["md", "eml"],
    ["mmd", "png"],
  ];
  await pushTwice(agent, number, (v) => {
    const embed = (kind) => files[kind][v - 1].markdown;
    return [
      {
        path: "swap.md",
        body: doc(
          "Swapped",
          kinds.map((k) => section(k, embed(k))),
        ),
      },
      {
        path: "removed.md",
        body: doc(
          "Removed",
          kinds.map((k) => section(k, v === 1 && embed(k))),
        ),
      },
      {
        path: "added.md",
        body: doc(
          "Added",
          kinds.map((k) => section(k, v === 2 && embed(k))),
        ),
      },
      {
        path: "cross.md",
        body: doc(
          "Across kinds",
          across.map((pair) => section(pair.join(" to "), embed(pair[v - 1]))),
        ),
      },
      {
        path: "places.md",
        body: `# Places\n\n${embedPlaces(v, files, { gone, kept })}`,
      },
      {
        path: "one.md",
        body: `# Plan\n\nThe retry helper as it stands.\n\n${embed("ts")}\n\nIt is called from the importer.\n`,
      },
    ];
  });
  await kit.call("DELETE", `${A}/attachments/${gone.id}`);
  return number;
}

/** Two files written with an arrow between them. */
async function seedPairs(kit, agent) {
  const { number } = await kit.call("POST", `${A}/issues`, {
    title: "Pairs written with an arrow",
    body: "x",
  });
  const kinds = ["ts", "md", "pdf", "png"];
  const files = await uploadFiles(kit, "alpha", number, kinds);
  const pair = (a, b) => `![left](${a.href}) -> ![right](${b.href})`;
  const pairs = [
    ...kinds.map((k) => `## ${k}\n\n${pair(files[k][0], files[k][1])}`),
    `## mixed\n\n${pair(files.png[0], files.ts[1])}`,
    "## end\n\nThe end.",
  ].join("\n\n");
  await kit.call("PATCH", `${A}/issues/${number}`, {
    body: `# Pairs\n\n${pairs}\n`,
  });
  await agent.call("POST", `${A}/issues/${number}/comments`, { body: pairs });
  await pushTwice(agent, number, (v) => [
    {
      path: "pairs.md",
      body: `# Pairs\n\n${v === 1 ? "old" : "new"} words here\n\n${pairs}\n`,
    },
    {
      path: "newpairs.md",
      body: `# Pairs\n\nNothing yet.\n${v === 1 ? "" : `\n${pairs}\n`}`,
    },
  ]);
  return number;
}

/** A file of every kind, embedded in a comment. */
async function seedFiles(kit, agent) {
  const { number } = await kit.call("POST", `${A}/issues`, {
    title: "Every kind of file",
    body: "x",
  });
  const files = await uploadFiles(kit, "alpha", number);
  await agent.call("POST", `${A}/issues/${number}/comments`, {
    body: Object.keys(FILES)
      .map((kind) => `${kind}\n\n${files[kind][0].markdown}`)
      .join("\n\n"),
  });
  return number;
}

/** Every form of Markdown, in a card, a comment and a reviewed spec. */
async function seedForms(kit, agent) {
  const { number } = await kit.call("POST", `${A}/issues`, {
    title: "Every form of Markdown",
    body: "x",
  });
  const files = await uploadFiles(kit, "alpha", number);
  const form = (v) => everyForm(v, files);
  const bare = form(1).slice(form(1).indexOf("# Heading one"));
  await kit.call("PATCH", `${A}/issues/${number}`, { body: form(1) });
  await agent.call("POST", `${A}/issues/${number}/comments`, {
    body: `${bare}\n\nSee #comment-1 and T-1.`,
  });
  const long = (v) =>
    `---\ntitle: long\nowner: alice\n---\n\n# Long\n\n${Array.from(
      { length: 24 },
      (_, i) =>
        i === 12
          ? `Paragraph ${i} ${v === 1 ? "oldword" : "newword"}.`
          : i % 5 === 0
            ? `- list ${i}\n- list b`
            : `Paragraph ${i} unchanged.`,
    ).join("\n\n")}\n`;
  const table = (v) =>
    [
      "# Table",
      "",
      v === 1 ? "| h1 | h2 | gone |" : "| h1 | h2 |",
      v === 1 ? "|---|---|---|" : "|---|---|",
      v === 1 ? "| 1 | 2 | 3 |" : "| 1 | 2 |",
      v === 1 ? "| 4 | five | 7 |" : "| 4 | six |",
      ...(v === 1 ? ["| r | r | r |"] : []),
      `| png | ${files.png[v - 1].markdown} |${v === 1 ? " x |" : ""}`,
      "",
    ].join("\n");
  await pushTwice(agent, number, (v) => [
    { path: "rich.md", body: form(v) },
    {
      path: "front.md",
      body: `${v === 1 ? "---\na: 1\nb: two\n---\n\n" : ""}# Front\n\nWords stay.\n`,
    },
    { path: "table.md", body: table(v) },
    { path: "long.md", body: long(v) },
    { path: "note.md", body: form(2) },
  ]);

  const rows = form(2).split("\n");
  const line = (text) => rows.findIndex((row) => row.includes(text)) + 1;
  const on = (path, text) => ({
    anchor: { version: 2, path, line_start: line(text), line_end: line(text) },
    body: `Note on \`${text.replaceAll("`", "")}\`.\n\n- a\n- b`,
  });
  await kit.call("POST", `${A}/issues/${number}/spec/reviews`, {
    version: 2,
    verdict: "comment",
    body: "Some notes.",
    comments: [
      ...[
        "title: Rich",
        "A paragraph with",
        "- item newword",
        "2. second",
        "> A quote",
        "| 1 | newword",
        'const x = "',
        "a[Read]",
        "### Heading three",
        "<details>",
        "plain fence",
      ].map((text) => on("note.md", text)),
      ...[
        "- item newword",
        "> A quote",
        'const x = "',
        "Unchanged two",
        "> Added quote",
        "- Added item",
      ].map((text) => on("rich.md", text)),
      {
        anchor: {
          ...on("note.md", "##### Heading five").anchor,
          col_start: 7,
          col_end: 13,
        },
        body: "On two words",
      },
      { anchor: { version: 2, path: "note.md" }, body: "On the file" },
    ],
  });
  return number;
}

export async function seed(kit) {
  const agent = await kit.agent("claude-agent", "Claude Agent");
  const { cards, labels, statuses, me } = await seedCards(kit, agent);
  await seedActivity(kit, agent, cards);
  return {
    agent,
    cards,
    labels,
    statuses,
    me,
    embeds: await seedEmbeds(kit, agent),
    pairs: await seedPairs(kit, agent),
    forms: await seedForms(kit, agent),
    files: await seedFiles(kit, agent),
  };
}

const MOUSE = ["mouse-1280-light", "mouse-700-dark"];
/** Too narrow for a card's sidebar, which is then behind a button. */
const NARROW = ["mouse-700-dark", "touch-390-dark", "touch-820-light"];
/** Too narrow for the search box in the header, which is then one too. */
const NARROWER = ["mouse-700-dark", "touch-390-dark"];
/** A phone's list keeps its filters behind "More actions". */
const PHONE = ["touch-390-dark"];

/**
 * The charts end at the minute the server answered in, which the clock of the
 * page has no say in, and which the other build may be told is the next one.
 */
const BURN = {
  url: /^\/projects\/alpha\/insights\/burn/,
  change: (burn) => {
    const open = burn.buckets.find(({ end }) => end === burn.as_of);
    if (open === undefined) return burn;
    const still = new Date(Date.parse(open.start) + 60_000).toISOString();
    return JSON.parse(JSON.stringify(burn).replaceAll(burn.as_of, still));
  },
};

export function pages({ 0: { cards, embeds, pairs, forms, files } }) {
  const card = (n) => `${A}/issues/${cards[n]}`;
  const page = (name, path, more) => ({ name, path, ...more });
  const opened = (name, path, ...acts) => ({ name: `o-${name}`, path, acts });
  const tall = (name, path) => ({ name: `x-${name}`, path, tall: true });
  const compared = (number, file, more = "view=rendered") =>
    `${A}/issues/${number}/spec?v=2&compare=1&${more}&file=${file}.md`;
  const button = (click) => ({ click, among: "button" });
  const item = (click) => ({ click, among: "[role=menuitem]" });
  const details = { ...button(/^details$/i), in: NARROW };
  const more = button(/^more actions$/i);
  return [
    page("home", "/"),
    page("projects", "/projects"),
    page("list", A),
    page("board", `${A}/board`),
    page("new", `${A}/issues/new`),
    page("insights", `${A}/insights`, { routes: [BURN] }),
    page("search", `${A}/search?q=card`),
    page("card-spec", card(0)),
    page("card-questions", card(1)),
    page("card-blocked", card(3)),
    page("card-muted", card(5)),
    page("card-trashed", card(9)),
    page("card-missing", `${A}/issues/999`),
    page("spec", `${card(0)}/spec`),
    page("spec-compared", `${card(0)}/spec?v=2&compare=1`),
    page("attachment", `${card(0)}/attachments/notes.txt`),
    page("set-general", `${A}/settings`),
    page("set-members", `${A}/settings/members`),
    page("set-statuses", `${A}/settings/statuses`),
    page("set-labels", `${A}/settings/labels`),
    page("set-macros", `${A}/settings/macros`),
    page("set-references", `${A}/settings/references`),
    page("inbox", "/inbox"),
    page("muted", "/inbox/muted"),
    page("user", "/users/claude-agent"),
    page("me-profile", "/settings/profile"),
    page("me-appearance", "/settings/appearance"),
    page("me-inbox", "/settings/inbox"),
    page("me-macros", "/settings/macros"),
    page("me-sign-in", "/settings/sign-in"),
    page("me-agents", "/settings/agents"),
    page("me-agent", "/settings/agents/claude-agent"),
    page("me-tokens", "/settings/tokens"),
    page("admin", "/admin"),
    page("admin-projects", "/admin/projects"),
    page("admin-users", "/admin/users"),
    page("admin-user", "/admin/users/claude-agent"),
    page(
      "cli-auth",
      "/cli-auth?redirect_uri=http://127.0.0.1:9/cb&state=x&name=cli",
    ),
    page("grant", "/grant-access?user=claude-agent&projects=alpha,beacon"),

    tall("pairs", `${A}/issues/${pairs}`),
    tall("pairs-first", `${A}/issues/${pairs}/spec?v=1&file=pairs.md`),
    tall("pairs-compared", compared(pairs, "pairs")),
    tall("pairs-new", compared(pairs, "newpairs")),
    tall("files", `${A}/issues/${files}`),
    tall("forms", `${A}/issues/${forms}`),
    tall("forms-noted", `${A}/issues/${forms}/spec?v=2&file=note.md`),
    tall("forms-compared", compared(forms, "rich")),
    tall("forms-source", compared(forms, "rich", "view=source")),
    tall("front-compared", compared(forms, "front")),
    tall("table-compared", compared(forms, "table")),
    tall("long-compared", compared(forms, "long")),
    ...["swap", "removed", "added", "cross", "places", "one"].map((file) =>
      tall(`embeds-${file}`, compared(embeds, file)),
    ),
    tall("embeds", `${A}/issues/${embeds}/spec?v=2&file=swap.md`),

    opened("status", card(0), {
      click: /^(todo|backlog|next|in progress|ready to ship|shipped)$/i,
      among: "button",
    }),
    opened("labels", card(1), details, {
      click: '[data-sidebar-section="labels"] button',
    }),
    opened("assignees", card(1), details, {
      click: '[data-sidebar-section="assignees"] button',
    }),
    opened("more", card(1), details, more),
    opened("move", card(1), details, more, item(/move to another project/i)),
    opened("references", card(1), details, more, item(/all references/i)),
    opened("edited", card(0), { click: /\(edited\)/i }),
    opened(
      "revision",
      card(0),
      { click: /\(edited\)/i },
      { click: /Alice/, among: "[role=dialog] button" },
    ),
    opened("notify", card(1), details, button(/notif/i)),
    opened("edit-title", card(1), { click: /edit title/i }),
    opened(
      "edit-body",
      card(1),
      { ...button(/^Description actions/i), in: PHONE },
      { ...item(/^edit$/i), in: PHONE },
      { ...button(/^edit body$/i), in: [...MOUSE, "touch-820-light"] },
    ),
    { ...opened("details", card(1), details), env: NARROW },
    opened("macros", card(1), button(/^macros$/i)),
    opened("comment-actions", card(1), button(/Comment actions/i)),
    opened("skip", card(1), button(/skip unanswered/i)),
    opened("theme", "/", button(/^theme$/i)),
    {
      ...opened(
        "rename",
        `${A}/settings`,
        { click: 'input[aria-label="Slug"]' },
        { type: "-once" },
        button(/^rename$/i),
      ),
      // An old address of another project, which it asks about.
      routes: [
        {
          method: "PATCH",
          url: /^\/projects\/alpha$/,
          status: 409,
          json: { error: { code: "slug_reserved", message: "It was." } },
        },
      ],
    },
    {
      ...opened("select", A, button(/^select every issue in/i)),
      env: MOUSE,
    },
    opened("fold", `${A}/board`, button(/^(fold|collapse)/i)),
    // Where the bar has no room for a filter it is in the ⋯, which is next.
    {
      ...opened("list-status", A, { click: /^status/i }),
      env: [...MOUSE, "touch-820-light"],
    },
    { ...opened("list-more", A, more), env: PHONE },
    {
      ...opened("list-labels", A, { click: /^label/i }),
      env: [...MOUSE, "touch-820-light"],
    },
    {
      ...opened("list-sort", A, { click: /^sort/i }),
      env: MOUSE,
    },
    opened("switcher", A, button(/^switch project$/i)),
    opened("user", "/", { click: /alice|account|user menu/i }),
    opened("new-project", "/projects", { click: /new project/i }),
    opened("new-label", `${A}/settings/labels`, { click: /new label/i }),
    opened("new-status", `${A}/settings/statuses`, { click: /new status/i }),
    opened("edit-status", `${A}/settings/statuses`, { click: /^edit status/i }),
    opened(
      "token",
      "/settings/tokens",
      { click: '[aria-labelledby="new-token-heading"] input' },
      { type: "cli" },
    ),
    opened("new-agent", "/settings/agents", { click: /new agent/i }),
    opened("new-macro", "/settings/macros", { click: /new macro/i }),
    opened("review", `${card(0)}/spec`, { click: /finish review/i }),
    opened(
      "search",
      A,
      { ...button(/^search$/i), in: NARROWER },
      {
        click: /search/i,
        among: "input,[role=combobox],[role=searchbox]",
      },
    ),
    opened("info", "/settings/profile", button(/^about login$/i)),
  ];
}

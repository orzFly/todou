/** Unit 9: the comments beside a spec's text, finishing a review, a newer version. */

const A = "/projects/alpha";
const MOUSE = ["mouse-1280-light", "mouse-700-dark"];

const FILE = "notes/deep/enough/to/be/cut/short/in/a/preview/design.md";
const body = (word) => `# Design

A paragraph that says ${word},
over a second line.

One that waits for an answer.

One that has had it.

One of my own.

The last of them.
`;

export async function seed(kit, { 0: { agent } }) {
  const { call } = kit;
  const { number } = await call("POST", `${A}/issues`, {
    title: "A spec that is being reviewed",
    body: "x",
  });
  const spec = `${A}/issues/${number}/spec`;
  const push = (word, message) =>
    agent.call("POST", `${spec}/push`, {
      message,
      files: [{ path: FILE, body: body(word) }],
    });
  await push("little", "The first round");
  await push(
    "more",
    "The second round, whose words go on for longer than the notice of a newer version has lines to give them, so that what is left of them is cut off somewhere in here.",
  );
  const line = (text) =>
    body("more")
      .split("\n")
      .findIndex((row) => row.includes(text)) + 1;
  const at = (text, to = text, more = {}) => ({
    version: 2,
    path: FILE,
    line_start: line(text),
    line_end: line(to),
    ...more,
  });
  const notes = [
    [at("A paragraph", "over a second"), "What does it say?"],
    [
      at("A paragraph", "A paragraph", { col_start: 3, col_end: 11 }),
      "On one word,\nin two lines.",
    ],
    [at("A paragraph"), "Answered."],
    [at("One that waits"), "Is there one?"],
    [at("One that has"), "And here?"],
    [at("The last"), "To be hidden."],
  ];
  await call("POST", `${spec}/reviews`, {
    version: 2,
    verdict: "comment",
    body: "Some notes.",
    comments: notes.map(([anchor, text]) => ({ anchor, body: text })),
  });
  const { items } = await call("GET", `${spec}/comments`);
  const idOf = (text) => items.find((item) => item.body === text).comment_id;
  await agent.call("POST", `${spec}/comments/resolve`, {
    comment_ids: ["Answered.", "And here?", "To be hidden."].map(idOf),
  });
  await call("POST", `${A}/issues/${number}/comments/hide`, {
    hidden: true,
    comment_ids: [idOf("To be hidden.")],
  });
  return {
    number,
    at,
    quoted: idOf("Answered."),
    hidden: idOf("To be hidden."),
  };
}

export function pages({ 9: { number, at, quoted, hidden } }) {
  const card = `${A}/issues/${number}`;
  const draft = (id, anchor, text) => ({
    id,
    anchor,
    quote: "What it was about.",
    body: text,
  });
  const storage = {
    [`todou-spec-review:alpha:${number}`]: JSON.stringify([
      draft("first", at("A paragraph"), "One of mine,\nin two lines."),
      draft("own", at("One of my own"), "The only one here."),
      draft(
        "file",
        { version: 2, path: FILE, line_start: null, line_end: null },
        `On all of it, ${"at length ".repeat(12)}`,
      ),
      // Whose lines have changed since.
      draft("old", { ...at("A paragraph"), version: 1 }, "On the first round."),
    ]),
  };
  const page = (name, acts = [], more = {}) => ({
    name: `u9-${name}`,
    path: `${card}/spec?v=2`,
    acts,
    ...more,
  });
  const button = (click) => ({ click, among: "button" });
  /** The first count beside the text that is drawn so. */
  const count = (look, words) => ({
    click: `[data-annotation-ui][aria-label^="${words}"].orz-badge--${look}`,
  });
  const finish = button(/^finish review/i);
  const newer = (more) => ({
    path: `${card}/spec?v=1`,
    ...(more && {
      routes: [
        {
          url: new RegExp(`/issues/${number}/spec$`),
          change: (info) => ({
            ...info,
            versions: info.versions.map((version) => ({ ...version, ...more })),
          }),
        },
      ],
    }),
  });
  const onCard = { path: card, env: MOUSE };
  const preview = (id) => ({
    hover: `a[href$="/issues/${number}#comment-${id}"]:not(.todou-comment-meta)`,
  });
  return [
    page("counts", [], { storage }),
    page("comments", [count("variant-marker", "4 ")], { storage }),
    page("draft", [count("variant-marker", "1 ")], { storage }),
    page("settled", [count("variant-outline", "1 ")]),
    page("resolving", [count("intent-warning", "3 "), button(/^resolve$/i)]),

    page("newer", [], newer()),
    page(
      "newer-untold",
      [],
      newer({
        message: null,
        author: {
          id: 99,
          login: "newcomer",
          display_name: "Somebody whose name is far too long for a notice",
          kind: "human",
          avatar_url: null,
          owner: null,
        },
      }),
    ),

    page("review", [finish], { storage }),
    page("review-written", [
      finish,
      { click: "[role=dialog] .cm-content" },
      { type: "A summary\n".repeat(20) },
    ]),
    page("review-plain", [finish], {
      storage: { "todou:plain-text-editor:v1": "on" },
    }),
    page("review-sending", [finish, button(/^comment$/i)], { storage }),

    page("preview-quoted", [preview(quoted)], onCard),
    page(
      "preview-hidden",
      [
        { click: /hidden comments?$/, among: ".todou-event-group-toggle" },
        preview(hidden),
      ],
      onCard,
    ),
  ];
}

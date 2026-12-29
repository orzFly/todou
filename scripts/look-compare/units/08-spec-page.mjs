/** Unit 8: a spec's page, its documents and their source, compared and noted. */

const A = "/projects/alpha";
/** Every command is on the bar, or what does not fit it is in its ⋯. */
const ALL_OUT = ["mouse-1280-light", "touch-820-light"];
const WITH_MORE = ["mouse-700-dark", "touch-390-dark"];
/** Too narrow for the files to stand beside the document. */
const NO_RAIL = [...WITH_MORE, "touch-820-light"];

export const sheets = ["spec-file", "spec-tag", "spec-thread"];

const F = "```";
const lines = (count, of) =>
  Array.from({ length: count }, (_, i) => `${of} ${i + 1}`).join("\n");

/** A document whose words change in the middle, under notes of every kind. */
const design = (word) => `# Design

The first line of the design.

A paragraph whose words change: ${word} here,
and which goes on
for so many lines
that a quote of it
is cut short
after a few.

Read the plan before this.

${F}ts
const kept = 1;
const more = 2;
${F}

The last line.
`;

/** What a comparison restores of a list, a table and the front matter. */
const marks = (v, picture) => `---
${v === 1 ? "# ahead of the first field\n" : ""}title: Marks
${v === 1 ? "gone: field\n" : ""}---

# Marks

1. one
${v === 1 ? "2. two, which goes\n" : ""}3. three

A list that loses its numbers.

${v === 1 ? "7. Alpha\n8. Beta, which goes\n9. Gamma" : "- Alpha\n- Gamma"}

And one that gains them.

${v === 1 ? "- Delta\n- Epsilon, which goes\n- Zeta" : "7. Delta\n8. Zeta"}

| picture | words |
|---|---|
| stays | here |
${v === 1 ? `| ${picture} | go |\n` : ""}
Words over the listing.

${F}ts
const listed = 1;
${F}

Words between the two.

${F}ts
const listed = 2;
${F}

Words under it.
${v === 1 ? "" : "\nA paragraph that is new.\n"}`;

/** Every byte that moves is one the parser throws away. */
const table = (v) =>
  v === 1
    ? "# Table\n\n| a | b |\n|---|---|\n| 1 | 2 |\n"
    : "# Table\n\n| a   | b   |\n| --- | --- |\n| 1   | 2   |\n";

export async function seed(kit, { 0: { agent } }) {
  const { call } = kit;
  const { number } = await call("POST", `${A}/issues`, {
    title: "A spec that is read closely",
    body: "x",
  });
  const picture = await kit.upload(
    "alpha",
    number,
    "gone.svg",
    "image/svg+xml",
    '<svg xmlns="http://www.w3.org/2000/svg" width="90" height="40"><rect width="90" height="40" fill="#468"/></svg>',
  );
  const spec = `${A}/issues/${number}/spec`;
  const files = (v) => ({
    "design.md": design(v === 1 ? "oldword" : "newword"),
    "empty.md": "",
    "marks.md": marks(v, picture.markdown),
    "same.md": lines(3, "same"),
    "table.md": table(v),
    ...(v === 1
      ? {
          "gone.md": lines(6, "gone"),
          "notes/before.md": lines(12, "note"),
          "notes/moved.md": lines(12, "word"),
          "was-empty.md": "",
        }
      : {
          "is-empty.md": "",
          "moved.md": lines(12, "word"),
          "notes/after.md": `${lines(12, "note")}\nand one`,
        }),
  });
  const push = (v, message) =>
    agent.call("POST", `${spec}/push`, {
      ...(message === undefined ? {} : { message }),
      files: Object.entries(files(v)).map(([path, body]) => ({ path, body })),
    });
  // The second and the fourth are one and the same.
  await push(1);
  await agent.call("POST", `${spec}/withdraw`, { version: 1 });
  await push(
    2,
    "The second round, whose words are longer than the menu of the versions is wide and take a line of their own, and one more after that, which is left out.",
  );
  await agent.call("POST", `${spec}/withdraw`, {
    version: 2,
    reason: "Half of it does not hold.",
  });
  await push(1, "Back to the first");
  const at = (v, path, text, to = text) => {
    const rows = files(v)[path].split("\n");
    const line = (what) => rows.findIndex((row) => row.includes(what)) + 1;
    return {
      version: v === 1 ? 3 : 4,
      path,
      line_start: line(text),
      line_end: line(to),
    };
  };
  const review = (version, comments) =>
    call("POST", `${spec}/reviews`, {
      version,
      verdict: "comment",
      body: "Some notes.",
      comments: comments.map(([anchor, body]) => ({ anchor, body })),
    });
  const settle = async (...bodies) => {
    const { items } = await call("GET", `${spec}/comments`);
    await agent.call("POST", `${spec}/comments/resolve`, {
      comment_ids: items
        .filter(({ body }) => bodies.includes(body))
        .map(({ comment_id }) => comment_id),
    });
  };
  await review(3, [
    [at(1, "design.md", "oldword", "goes on"), "Why this word?"],
    [at(1, "design.md", "oldword"), "And not another?"],
    [at(1, "design.md", "Read the plan"), "Which plan?"],
  ]);
  await settle("And not another?");
  await push(2, "The words it asked for, and the files where they belong now.");
  await review(4, [
    [{ version: 4, path: "design.md" }, "On the file."],
    [{ version: 4, path: "design.md" }, "On the file, and answered."],
    [at(2, "design.md", "newword"), "Better."],
    [at(2, "design.md", "The last line"), "Is it?"],
    [at(2, "same.md", "same 2"), "Still the same."],
    [at(2, "marks.md", "is new"), "New, and noted."],
    // From the words before a listing to those after it.
    [
      {
        ...at(2, "marks.md", "Words over", "Words between"),
        col_start: 7,
        col_end: 5,
      },
      "All of this.",
    ],
    [at(2, "marks.md", "const listed = 2"), "And this one."],
  ]);
  await settle("On the file, and answered.", "Is it?");
  return { number, at };
}

export function pages({ 0: { cards }, 8: { number, at } }) {
  const spec = `${A}/issues/${number}/spec`;
  const compared = (file, more = "&view=rendered") =>
    `${spec}?v=4&compare=3${more}&file=${file}`;
  const draft = (id, anchor, quote, body) => ({ id, anchor, quote, body });
  const storage = {
    [`todou-spec-review:alpha:${number}`]: JSON.stringify([
      draft(
        "file",
        { version: 4, path: "design.md", line_start: null, line_end: null },
        "",
        "On all of it.",
      ),
      draft(
        "words",
        { ...at(2, "design.md", "Read the plan"), col_start: 10, col_end: 13 },
        "plan",
        "On one word.",
      ),
      draft(
        "long",
        at(1, "design.md", "oldword", "after a few"),
        design("oldword").split("\n").slice(4, 10).join("\n"),
        "On words\nthat are gone.",
      ),
      draft("bare", at(1, "design.md", "oldword"), "", "Without a quote."),
      draft(
        "listing",
        {
          ...at(2, "marks.md", "Words between", "Words under"),
          col_start: 7,
          col_end: 5,
        },
        "between the two.",
        "Around the second.",
      ),
      draft("marked", at(2, "marks.md", "Marks"), "# Marks", "The title."),
    ]),
  };
  const page = (name, path, more) => ({ name: `u8-${name}`, path, ...more });
  const tall = (name, path, more) => page(name, path, { tall: true, ...more });
  /** A command on the bar, or in a menu of one that has no room for it. */
  const command = (click, hidden = [], menu = /^more actions$/i) => [
    { click: menu, among: "button", in: hidden },
    { click, among: "[role^=menuitem]", in: hidden },
    {
      click,
      among: "button",
      in: [...ALL_OUT, ...WITH_MORE].filter((env) => !hidden.includes(env)),
    },
  ];
  const onTheFile = command(/^comment file$/i, WITH_MORE);
  // Only the box of a staged comment that lost its lines quotes them so.
  const lost = "div:has(> blockquote) button";
  return [
    tall("notes", `${spec}?v=4&file=design.md`, { storage }),
    tall("notes-old", `${spec}?v=3&file=design.md`, { storage }),
    tall("resolving", `${spec}?v=4&file=design.md`, {
      acts: [{ click: /^resolve$/i, among: "button" }],
    }),
    tall("marks", compared("marks.md"), { storage }),

    page("file-comment", `${spec}?v=4&file=design.md`, {
      acts: onTheFile,
    }),
    page("file-comment-written", `${spec}?v=4&file=design.md`, {
      acts: [
        ...onTheFile,
        // Asked for in the menu, it opens without the focus, which goes back
        // to the button of the menu.
        { click: '.cm-content[aria-label="Spec comment"]', in: WITH_MORE },
        { type: "Words on the file." },
      ],
    }),
    page("file-comment-plain", `${spec}?v=4&file=design.md`, {
      storage: { "todou:plain-text-editor:v1": "on" },
      acts: onTheFile,
    }),
    page("draft-again", `${spec}?v=4&file=design.md`, {
      storage,
      acts: [{ click: /^edit$/i, among: lost }],
    }),

    tall("source", compared("design.md", ""), {
      acts: [{ click: /show file$/i, among: "button" }],
    }),
    page("source-same", `${spec}?v=4&compare=2`),
    tall("source-whole", `${spec}?v=1&file=design.md`, {
      acts: [
        // "Claude Agent pushed v4" lies over a phone's menu.
        {
          click: /^close$/i,
          among: "[data-sonner-toast] button",
          in: ["touch-390-dark"],
        },
        ...command(/^source$/i, WITH_MORE, /^view: rendered$/i),
      ],
    }),
    // The comparison turned off, which no address says.
    tall("source-noted", `${spec}?v=4&file=design.md`, {
      env: ALL_OUT,
      acts: [/^compare$/i, /^source$/i].flatMap((click) => command(click)),
    }),
    page("removed", compared("gone.md")),
    page("nowhere", `${spec}?v=4&file=nowhere.md`),
    page("source-only", compared("table.md")),

    page("versions", `${spec}?v=4`, {
      env: ALL_OUT,
      acts: [{ click: /^version/i, among: "button" }],
    }),
    page("baselines", compared("design.md"), {
      env: ALL_OUT,
      acts: [{ click: /^against/i, among: "button" }],
    }),
    page("versions-behind", `${spec}?v=4`, {
      env: WITH_MORE,
      acts: command(/^version/i),
    }),
    page("more", compared("design.md"), {
      env: WITH_MORE,
      acts: [{ click: /^more actions$/i, among: "button" }],
    }),
    page("files", compared("design.md"), {
      env: NO_RAIL,
      acts: command(/^files$/i),
    }),
    page("beside", `${spec}?v=4&file=design.md&from=list`, {
      storage,
      wide: true,
      env: ["mouse-1280-light"],
    }),
    page("first", `${A}/issues/${cards[0]}/spec?v=1`),
  ];
}

export const tested = [
  // Taken by the review of a version while the next one is pushed.
  { rule: ".todou-spec-view-newer", test: "spec-withdraw-page.test.tsx" },
  ...[
    ".orz-markdown table.orz-markdown-frontmatter tr.spec-del-row th",
    ".orz-markdown pre.spec-del-structure",
    ".orz-markdown .spec-ins-block:not(.spec-annotated):has(> .spec-img-compare)",
    ".orz-markdown .spec-changed:not(.spec-annotated):has( > :is(.spec-img-compare, span.spec-ins-block) ).task-list-item",
    ".orz-markdown table:not(.orz-markdown-frontmatter):is(.spec-ins-block, .spec-del-structure)",
    ".orz-markdown table:not(.orz-markdown-frontmatter) tr.spec-ins-block",
    ".orz-markdown table:not(.orz-markdown-frontmatter) tr.spec-annotated:is(.spec-changed, .spec-ins-block)",
  ].map((rule) => ({ rule, test: "spec-document-look.test.ts" })),
];

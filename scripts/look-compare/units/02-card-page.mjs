/** Unit 2: the title and the sidebar of a card's page. */

const A = "/projects/alpha";
const MOUSE = ["mouse-1280-light", "mouse-700-dark"];
/** Too narrow for the sidebar, which is then behind a button. */
const NARROW = ["mouse-700-dark", "touch-390-dark", "touch-820-light"];
const PHONE = ["touch-390-dark"];
const TOUCH = [...PHONE, "touch-820-light"];
const WIDER = [...MOUSE, "touch-820-light"];

/**
 * A refusal, which the client takes at once. A 500 it asks about twice more,
 * with pauses long enough for the page to be read in the middle.
 */
const refused = {
  status: 403,
  json: { error: { code: "forbidden", message: "Not for you." } },
};

export async function seed(kit, { 0: { agent, statuses, labels, me } }) {
  const { call } = kit;
  const open = async (title, more, as = call) =>
    (await as("POST", `${A}/issues`, { title, ...more })).number;
  const card = (number) => `${A}/issues/${number}`;
  const shipped = statuses.findLast(({ category }) => category === "closed");
  const close = (number) =>
    call("PATCH", card(number), { status_id: shipped.id });

  // Edges of every kind: holding, let go, to a card in the trash, both ways.
  const blocked = await open("A card in the middle of others", {
    body: "Waits.",
  });
  const long =
    "with a title long enough that it wraps under itself in the sidebar";
  const [before, over, gone, after, ended] = [
    await open(`A blocker ${long}`),
    await open("A blocker that is over"),
    await open(`A blocker in the trash ${long}`),
    await open("A card that waits for this one"),
    await open("A card that waited for this one"),
  ];
  for (const number of [before, over, gone]) {
    await call("POST", `${card(blocked)}/blocked-by`, {
      ref: `ALP-${number}`,
    });
  }
  for (const number of [after, ended]) {
    await call("POST", `${card(number)}/blocked-by`, { ref: `ALP-${blocked}` });
  }
  await close(over);
  await close(ended);
  await call("DELETE", card(gone));

  // In the trash with a value in every field and a row in every block.
  const trashed = await open("A card in the trash that had it all", {
    body: "Gone.",
    label_ids: labels.map(({ id }) => id),
    assignee_ids: [me.id, agent.id],
  });
  await call("POST", `${card(trashed)}/blocked-by`, { ref: `ALP-${before}` });
  await call("PATCH", `${card(trashed)}/metadata`, {
    entries: [
      { namespace: "demo", key: "meta", value: JSON.stringify("one") },
      { namespace: "demo", key: "more", value: JSON.stringify("two") },
      { namespace: "tests", key: "run", value: JSON.stringify("three") },
    ],
  });
  await kit.upload("alpha", trashed, "kept.txt", "text/plain", "kept\n");
  await call("DELETE", card(trashed));

  // More files than the sidebar lists, one of them deleted, linked from here
  // and from another card, above a timeline long enough to scroll them to the
  // top of the window.
  const filed = await open("A card with files", { body: "Files." });
  const files = [];
  for (const name of [
    "one.txt",
    "two.txt",
    "three.json",
    "a name too long for the sidebar to hold on one line of it.log",
    "five.zip",
    "six.txt",
    "seven.txt",
  ]) {
    files.push(
      await kit.upload("alpha", filed, name, "text/plain", `${name}\n`),
    );
  }
  const link = ({ href }, name) => `[${name}](${href})`;
  await call("PATCH", card(filed), {
    body: `See ${link(files[0], "one")} and ${link(files[1], "two")}.`,
  });
  for (let n = 0; n < 12; n++) {
    await agent.call("POST", `${card(filed)}/comments`, {
      body: `Comment ${n + 1} on ${link(files[n % 2], "a file")}.\n\n${"More words. ".repeat(40)}`,
    });
  }
  await call("PATCH", card(before), {
    body: `The file is ${link(files[0], "over there")}.`,
  });
  await call("DELETE", `${A}/attachments/${files[6].id}`);

  return {
    blocked,
    gone,
    trashed,
    filed,
    bare: await open("A card of the agent's without a word", {}, agent.call),
  };
}

export function pages({ 0: { cards }, 2: own }) {
  const card = (number) => `${A}/issues/${number}`;
  const page = (name, path, more) => ({ name: `u2-${name}`, path, ...more });
  const button = (click) => ({ click, among: "button" });
  const item = (click) => ({ click, among: "[role=menuitem]" });
  const details = { ...button(/^details$/i), in: NARROW };
  const more = button(/^more actions$/i);
  const issue = (number, what) => ({
    url: new RegExp(`^/projects/alpha/issues/${number}(\\?|$)`),
    ...what,
  });
  const untitled = {
    url: /^\/projects\/alpha\/issues\/\d+(\?|$)/,
    change: (it) => ({ ...it, title: "" }),
  };
  const refAfter = {
    url: /^\/me\/prefs/,
    change: (stored) => ({
      ...stored,
      ref_placement_detail: "after",
      ref_placement_reference: "after",
    }),
  };
  const reader = {
    url: /^\/projects\/alpha(\?|$)/,
    change: (project) => ({ ...project, viewer_role: "reader" }),
  };
  const references = (what) => ({
    url: /\/attachments\/\d+\/references/,
    ...what,
  });
  const wide = { wide: true, env: ["mouse-1280-light"] };
  const blocked = card(own.blocked);
  // The hash opens the list of files and brings it to the top, which takes
  // the heading out of sight.
  const files = card(own.filed);
  const filed = `${files}#attachments`;
  const listed = { click: "#attachments [aria-expanded]" };
  const chosen = [listed, button(/^select all/i)];
  // A phone's list keeps its commands behind a button of its own.
  const deleting = [
    ...chosen,
    { ...button(/^delete \d+$/i), in: WIDER },
    { ...more, in: PHONE },
    { ...item(/^delete \d+$/i), in: PHONE },
  ];
  return [
    page("bare", card(own.bare)),
    page("bare-details", card(own.bare), { acts: [details] }),
    page("agent-loading", card(own.bare), {
      loading: true,
      routes: [{ url: /\/timeline(\?|$)/, hold: true }],
    }),
    page("untitled", card(cards[0]), { routes: [untitled] }),
    page("ref-after", card(cards[0]), { routes: [refAfter] }),
    page("wide", card(cards[0]), wide),
    page("body-editing-plain", card(cards[1]), {
      storage: { "todou:plain-text-editor:v1": "on" },
      env: ["mouse-1280-light", "touch-390-dark"],
      acts: [
        { ...button(/^description actions$/i), in: PHONE },
        { ...item(/^edit$/i), in: PHONE },
        { ...button(/^edit body$/i), in: MOUSE },
      ],
    }),
    page("title-editing-wide", card(cards[0]), {
      ...wide,
      acts: [{ click: /edit title/i }],
    }),

    page("blocks", blocked, {
      acts: [
        details,
        button(/no longer blocking/i),
        button(/no longer blocked by this/i),
      ],
    }),
    page("blocks-add", blocked, {
      acts: [details, button(/^add a blocked by entry$/i)],
    }),
    page("blocks-add-first", card(cards[1]), {
      acts: [details, more, item(/^add a blocks entry$/i)],
    }),
    page("blocks-removing", blocked, {
      acts: [details, button(/^remove this blocks entry$/i)],
    }),
    page("blocks-unseen", blocked, {
      acts: [details],
      routes: [
        issue(own.blocked, {
          change: (it) => ({
            ...it,
            blocked_by: it.blocked_by.map((edge) => ({
              ...edge,
              project_id: null,
              project: null,
              number: null,
              ref: null,
              hidden: true,
            })),
          }),
        }),
      ],
    }),
    page("blocks-trashed-loading", blocked, {
      acts: [details],
      routes: [issue(own.gone, { hold: true })],
    }),
    page("blocks-ref-after", blocked, { acts: [details], routes: [refAfter] }),
    page("blocks-reader", blocked, { acts: [details], routes: [reader] }),
    page("blocks-staged", `${A}/issues/new`, {
      acts: [more, item(/^add a blocked by entry$/i)],
    }),
    page("blocks-hovered", `${A}`, {
      env: MOUSE,
      acts: [{ hover: '[role=img][title="waiting for 2 other issue(s)"]' }],
    }),

    page("trashed", card(own.trashed), { acts: [details] }),
    page("restoring", card(own.trashed), { acts: [button(/^restore$/i)] }),
    page("trash-asked", card(cards[1]), {
      acts: [details, more, item(/move to trash/i)],
    }),
    page("quote", card(cards[1]), {
      acts: [
        button(/^description actions$/i),
        { ...item(/reference in a new issue/i), in: TOUCH },
        {
          hover: /reference in a new issue/i,
          among: "[role=menuitem]",
          in: MOUSE,
        },
      ],
    }),
    page("metadata-failed", card(cards[1]), {
      acts: [details],
      routes: [{ url: /\/metadata(\?|$)/, ...refused }],
    }),
    page("spec-details", card(cards[0]), { acts: [details] }),
    // Attach files is there only once the composer has unfolded.
    page("writing", card(cards[1]), {
      acts: [
        { click: "[data-collapsed] .cm-content" },
        { hover: /^attach files$/i, among: "button" },
      ],
    }),

    page("scrolled", filed),
    page("scrolled-untitled", filed, { routes: [untitled, refAfter] }),
    page("scrolled-wide", filed, wide),
    page("scrolled-beside", `${files}?from=list#attachments`, wide),
    page("files", files, { tall: true }),
    page("files-details", files, { acts: [details] }),
    page("file-delete", files, { acts: [listed, button(/^delete /)] }),
    page("file-delete-loading", files, {
      loading: true,
      acts: [listed, button(/^delete /)],
      routes: [references({ hold: true })],
    }),
    page("file-delete-failed", files, {
      acts: [listed, button(/^delete /)],
      routes: [references(refused)],
    }),
    page("files-chosen", files, { acts: chosen }),
    page("files-delete", files, { acts: deleting }),
    page("files-delete-failed", files, {
      acts: deleting,
      routes: [references(refused)],
    }),

    page("spec-none", `${card(cards[1])}/spec`),
    page("spec-wide", `${card(cards[0])}/spec`, wide),
    page("spec-ref-after", `${card(cards[0])}/spec`, { routes: [refAfter] }),
    page("spec-ref-after-wide", `${card(cards[0])}/spec`, {
      ...wide,
      routes: [refAfter],
    }),
    page("spec-untitled", `${card(cards[0])}/spec`, { routes: [untitled] }),
  ];
}

/** Below `sm`, where a phone's header stands, no environment has a mouse. */
export const tested = [
  {
    rule: ".todou-return-link--scale-nav:hover @media (hover: hover)",
    test: "return-link.test.ts",
  },
];

/** Unit 4: comments and the composer. */
import { resolve } from "node:path";

const ROOT = resolve(import.meta.dirname, "../../..");
const A = "/projects/alpha";
const MOUSE = ["mouse-1280-light", "mouse-700-dark"];
/** Its composer is folded away behind a floating button. */
const PHONE = ["touch-390-dark"];
/** For a second press in the box, too: a phone's header slides as it scrolls. */
const NO_PHONE = [...MOUSE, "touch-820-light"];

/** A comment that this unit's sheets draw on a spec. */
export const sheets = ["spec-thread"];

const FENCES = [
  "A paragraph over a fence.",
  "```ts\nconst answer = 42;\n```",
  // What it leaves out is said under the frame.
  '```mermaid\nflowchart LR\n  A@{ img: "https://example.com/pictured.png", w: 80, h: 45 } --> B\n```',
  "And under it.",
].join("\n\n");

export async function seed(kit, { 0: { agent, forms } }) {
  const { call } = kit;
  const { number } = await call("POST", `${A}/issues`, {
    title: "Comments of every kind",
    body: "A card.",
  });
  const comments = `${A}/issues/${number}/comments`;
  const say = async (who, body) =>
    (await who.call("POST", comments, { body })).id;
  const first = await say(agent, "The first comment.");
  const fences = await say(agent, FENCES);
  await say(agent, "An unknown client wrote this.");
  const edited = await say(kit, "Alice wrote this.");
  for (const body of ["Alice wrote this once.", "Alice wrote this twice."]) {
    await call("PATCH", `${comments}/${edited}`, { body });
  }
  const hidden = await say(agent, "This one is put away.");
  await call("POST", `${comments}/hide`, {
    hidden: true,
    comment_ids: [hidden],
  });
  await say(agent, `See #comment-${first}.`);

  // On a spec: one on a file as a whole, settled, and the event that says so.
  const spec = `${A}/issues/${forms}/spec`;
  await call("POST", `${spec}/reviews`, {
    version: 2,
    verdict: "comment",
    body: "On a file as a whole.",
    comments: [
      { anchor: { version: 2, path: "note.md" }, body: "Settled, on the file" },
    ],
  });
  const { items } = await call("GET", `${spec}/comments`);
  const settled = items.find(({ body }) => body.startsWith("Settled"));
  await call("POST", `${spec}/comments/resolve`, {
    comment_ids: [settled.comment_id],
  });
  return { number, first, fences, settled: settled.comment_id };
}

const ago = (minutes) => new Date(Date.now() - minutes * 60_000).toISOString();
/** Who watches the card, one for each way there is. */
const watcher = (id, name, session, more) => ({
  user: {
    id,
    login: name.toLowerCase().replaceAll(" ", "-"),
    display_name: name,
    kind: "machine",
    avatar_url: null,
    owner: null,
  },
  agent_context: { agent: "claude-code", session_id: `session-${session}` },
  kind: "watch",
  scope: "issue",
  since: ago(180 - session),
  ...more,
});
const WATCHERS = [
  watcher(901, "Claude Agent", 1),
  watcher(901, "Claude Agent", 2, { kind: "question_wait" }),
  watcher(902, "Bot One", 3, {
    kind: "marked",
    // Longer than any run takes, and hours past the clock the pages have.
    expires_at: "2036-10-22T10:00:00.000Z",
    agent_context: { agent: "codex", model: "gpt", session_id: "session-3" },
  }),
];

export function pages({
  0: { cards, forms },
  4: { number, first, fences, settled },
}) {
  const card = `${A}/issues/${number}`;
  const button = (click, more) => ({ click, among: "button", ...more });
  const page = (name, acts = [], more = {}) => ({
    name: `u4-${name}`,
    path: card,
    acts,
    ...more,
  });
  // The editor is folded on every width until it is entered.
  const enter = { click: "form .cm-content" };
  const type = (text) => [enter, { type: text }];
  const send = button(/^(comment|post action)$/i, {
    among: "form button[type=submit]",
  });
  const files = (into) => ({
    into,
    files: [
      "projects/web/test/browser/avatar-ok.svg",
      "README.md",
      "projects/web/node_modules/@orz/ui/fonts/openmono/OpenMono-Bold-arrows.woff2",
    ].map((file) => resolve(ROOT, file)),
  });
  const fails = (method, url) => ({
    method,
    url,
    status: 500,
    json: { error: { code: "internal", message: "It broke." } },
  });
  const openEditor = [
    button(/^edit comment$/i, { in: NO_PHONE }),
    button(/^comment actions$/i, { in: PHONE }),
    { click: /^edit$/i, among: "[role=menuitem]", in: PHONE },
  ];
  const revisions = (what) => ({ url: /\/revisions(\?|$)/, ...what });
  /** A name for each way an agent may give its own. */
  const contexts = {
    url: /\/timeline(\?|$)/,
    change(timeline) {
      const contexts = [
        { agent: "claude-code", model: "claude-fable-5", session_id: "one" },
        { agent: "codex", model: "a-model-with-a-name-longer-than-a-phone" },
        { agent: "aider", session_id: "two" },
      ];
      let n = 0;
      for (const item of timeline.items ?? []) {
        if (item.type === "comment" && item.agent_context === null) {
          item.agent_context = contexts[n++ % contexts.length];
        }
      }
      return timeline;
    },
  };
  const watched = {
    url: /^\/projects\/alpha\/watchers/,
    change: () => ({ project: [], issues: { [String(number)]: WATCHERS } }),
  };
  return [
    page("card", [], { tall: true }),
    page("agents", [], { tall: true, routes: [contexts] }),
    page("named", [], { path: `${card}#comment-${fences}` }),
    page("loading", [], {
      loading: true,
      routes: [{ url: /\/issues\/\d+(\/timeline)?(\?|$)/, hold: true }],
    }),
    page("revealed", [button(/reveal|show/i)]),
    page("preview", [{ hover: `p a[href$="#comment-${first}"]` }], {
      env: MOUSE,
    }),
    page(
      "preview-annotation",
      [
        {
          hover: `a[href$="/issues/${forms}#comment-${settled}"]:not([data-testid])`,
        },
      ],
      { path: `${A}/issues/${forms}`, env: MOUSE },
    ),
    page("edit", openEditor),
    page("edit-files", [...openEditor, files("article input[type=file]")]),

    page("revisions", [button(/^\(edited\)$/i)], {
      routes: [
        revisions({
          change(history) {
            const by = {
              agent: "claude-code",
              model: "claude-fable-5",
              session_id: "one",
            };
            history.items[0].agent_context = by;
            return history;
          },
        }),
      ],
    }),
    page("revisions-loading", [button(/^\(edited\)$/i)], {
      loading: true,
      routes: [revisions({ hold: true })],
    }),
    page("revisions-failed", [button(/^\(edited\)$/i)], {
      routes: [fails("GET", /\/revisions(\?|$)/)],
    }),
    page("revisions-none", [button(/^\(edited\)$/i)], {
      routes: [revisions({ json: { items: [] } })],
    }),

    page("write", [enter]),
    page("write-nothing", [enter, send], { env: NO_PHONE }),
    page("command", [...type("/close"), { press: "Escape" }]),
    // Sent, or the verdict would come a second later, while the page is read.
    page("command-broken", [...type("/status nowhere\n\nHello"), send]),
    page("action", type("/me waves")),
    page("hide-all", type("/hide-all"), {
      path: `${A}/issues/${cards[1]}`,
    }),
    page("sending", [...type("Hello"), send]),
    page("send-failed", [...type("Hello, once more, at some length"), send], {
      // Two things to report at once.
      routes: [watched, fails("POST", /\/comments$/)],
    }),
    page("files", [enter, files("form input[type=file]")]),
    page("macros", [enter, button(/^macros$/i)], { env: NO_PHONE }),

    page("watched", [], { routes: [watched] }),
    page("watchers", [{ click: "[data-composer-watchers] button" }], {
      routes: [watched],
    }),

    page("settled", [], {
      path: `${A}/issues/${forms}/spec?v=2&file=note.md`,
      tall: true,
    }),
    page("notes", [button(/comment\(s\) on this block$/i)], {
      path: `${A}/issues/${forms}/spec?v=2&file=note.md`,
    }),
  ];
}

export const tested = [
  // A send's upload draws a spinner beside it, and the page never rests.
  {
    rule: ".todou-staged-file-remove:disabled",
    test: "staged-files.test.tsx",
  },
];

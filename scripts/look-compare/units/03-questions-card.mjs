/** Unit 3: the questions card. */

const A = "/projects/alpha";
/** Too narrow for a lid's command, which is then behind its `⋯`. */
const PHONE = ["touch-390-dark"];
const WIDER = ["mouse-1280-light", "mouse-700-dark", "touch-820-light"];

const LONG =
  "An answer in more words than a line of the narrowest window holds, so that the control stands beside the first of them and not halfway down";

const QUESTIONS = [
  {
    header: "Cache",
    question: "Keyed by **what**?\n\nEach has its price.",
    options: [
      { label: "By site", description: "Fewer entries, see `ALP-1`." },
      { label: LONG, description: "Safer.\n\n```ts\nconst key = 1;\n```" },
      { label: "Not at all" },
    ],
  },
  {
    question: "Several?",
    multiple: true,
    options: [
      { label: "One", description: "The first." },
      { label: "Two" },
      { label: "Three", description: `${LONG}.` },
    ],
  },
  {
    header: "Rollout",
    question: "At once?",
    options: [{ label: "Yes" }, { label: "In steps" }],
  },
  {
    question: "Where?",
    multiple: true,
    options: [{ label: "Here" }, { label: "There" }],
  },
];

export async function seed(kit, { 0: { agent } }) {
  const { call } = kit;
  const card = async (title) =>
    (await call("POST", `${A}/issues`, { title, body: "A card." })).number;
  const ask = async (number, body, questions = QUESTIONS) => {
    const { id } = await agent.call("POST", `${A}/issues/${number}/comments`, {
      body,
      component: { type: "questions", questions },
    });
    return { id, path: `${A}/issues/${number}/comments/${id}` };
  };

  const asked = await card("Questions that wait");
  await ask(asked, "Which way?");

  const settled = await card("Questions that do not");
  const answers = (...given) => ({
    answers: given.map((answer, i) => ({ key: `q${i + 1}`, ...answer })),
  });
  const byAlice = await ask(settled, "Answered by Alice");
  await call(
    "POST",
    `${byAlice.path}/answers`,
    answers(
      { selected: [1], other: `${LONG}.` },
      { selected: [0, 2] },
      { declined: true },
      {
        declined: true,
        other: "Not for me to say.\n\n```ts\nconst x = 1;\n```",
      },
    ),
  );
  const byAgent = await ask(settled, "Answered by an agent");
  await agent.call(
    "POST",
    `${byAgent.path}/answers`,
    answers(
      { other: "None of these." },
      { selected: [1] },
      { selected: [0] },
      { selected: [0, 1] },
    ),
  );
  const takenBack = await ask(settled, "Taken back, and why");
  await agent.call("POST", `${takenBack.path}/questions/withdraw`, {
    reason: `${LONG}. See ALP-1 and @alice.`,
  });
  const silently = await ask(settled, "Taken back", QUESTIONS.slice(2));
  await call("POST", `${silently.path}/questions/withdraw`, {});
  return { asked, settled, described: [byAlice.id, takenBack.id] };
}

/**
 * Not here: the form in its floating window (T-530). A browser has one such
 * window, and the two builds take it from each other.
 */
export function pages({ 3: { asked, settled, described } }) {
  const tall = (name, number, more) => ({
    name: `u3-${name}`,
    path: `${A}/issues/${number}`,
    tall: true,
    ...more,
  });
  const status = (what) => ({ url: /\/questions$/, ...what });
  /** The row an option is drawn in; the last one is the option to decline. */
  const row = (key, nth) => ({
    click: `[data-question-key="${key}"] [data-option-row]:nth-child(${nth})`,
  });
  const answered = [
    row("q1", 1),
    row("q2", 1),
    row("q2", 3),
    row("q3", 3),
    row("q4", 3),
  ];
  const button = (click) => ({ click, among: "button" });
  const show = /^show option descriptions$/i;
  return [
    tall("asked", asked),
    tall("picked", asked, { acts: answered.slice(0, 4) }),
    tall("sending", asked, {
      acts: [...answered, button(/^submit answers$/i)],
    }),
    tall("plain", asked, { storage: { "todou:plain-text-editor:v1": "on" } }),
    tall("unknown", asked, { routes: [status({ hold: true })], loading: true }),
    tall("unknown-failed", asked, {
      routes: [
        status({
          status: 500,
          json: { error: { code: "internal", message: "It broke." } },
        }),
      ],
    }),
    tall("settled", settled),
    tall("settled-described", settled, {
      acts: described.flatMap((id) => [
        { click: show, among: `#comment-${id} button`, in: WIDER },
        { click: `#comment-${id} .orz-toolbar-overflow-trigger`, in: PHONE },
        { click: show, among: "[role=menuitem]", in: PHONE },
      ]),
    }),
  ];
}

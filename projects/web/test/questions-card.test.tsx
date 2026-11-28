import { formatTimestamp } from "@orz/ui/components/timestamp";
import {
  act,
  fireEvent,
  type RenderResult,
  waitFor,
  within,
} from "@testing-library/react";
import type { QuestionsComponent } from "@todou/shared";
import { Window as HappyWindow } from "happy-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { QuestionsCard } from "../src/components/timeline/questions-card.tsx";
import { cmPressKey, cmSetValue } from "./cm.ts";
import { FakeResizeObserver, resizePage } from "./fake-resize-observer.ts";
import { renderWithProviders } from "./render.tsx";

// A fence in an answer reaches the real pierre CodeView through MarkdownView,
// and the highlighter has no business starting under happy-dom.
vi.mock("@pierre/diffs/react", () => ({
  MultiFileDiff: () => null,
  CodeView: ({ items }: { items: Array<{ file: { contents: string } }> }) => (
    <div data-testid="code-view">
      {items.map((i) => i.file.contents).join("\n")}
    </div>
  ),
}));

const user = {
  id: 1,
  login: "user",
  display_name: "User",
  kind: "human" as const,
  avatar_url: null,
  owner: null,
};

const component: QuestionsComponent = {
  type: "questions",
  questions: [
    {
      key: "schema",
      header: "Data model",
      question: "Where does the payload live?",
      multiple: false,
      options: [
        {
          label: "New entity",
          description: "A clean row per record, plus a migration.",
        },
        {
          label: "Inline",
          description: "No migration; queries can never filter on it.",
        },
      ],
    },
    {
      key: "scope",
      question: "Which environments?",
      multiple: true,
      options: [
        { label: "dev", description: "Cheap to revert." },
        { label: "prod" },
      ],
    },
  ],
};

/** Same shape, no `description` anywhere: the expand toggle has nothing to show. */
const noDescriptions: QuestionsComponent = {
  type: "questions",
  questions: [
    {
      key: "schema",
      header: "Data model",
      question: "Where does the payload live?",
      multiple: false,
      options: [{ label: "New entity" }, { label: "Inline" }],
    },
  ],
};

const answered = {
  event_id: 7,
  actor: user,
  created_at: "2026-08-12T01:00:00Z",
  answers: [
    {
      key: "schema",
      selected: [{ index: 1, label: "Inline" }],
      other: "ship it",
      declined: false,
    },
    { key: "scope", selected: [], other: null, declined: true },
  ],
};

/** Same answers, with the fence in `other` that used to collapse the column. */
const answeredWithFence = {
  ...answered,
  answers: [
    {
      key: "schema",
      selected: [{ index: 1, label: "Inline" }],
      other: "prose, then a fence.\n\n```ts\nconst x = 1;\n```\n",
      declined: false,
    },
    { key: "scope", selected: [], other: null, declined: true },
  ],
};

/**
 * The flex item carrying this markdown — the ancestor whose own parent is the
 * flex row. Widths and heights are measured in a real browser (happy-dom has
 * no layout engine); the numbers live on T-287's spec.
 */
function flexItem(md: Element): HTMLElement {
  let node = md;
  while (node.parentElement !== null) {
    if (node.parentElement.classList.contains("flex"))
      return node as HTMLElement;
    node = node.parentElement;
  }
  throw new Error("no flex row above this .markdown-body");
}

const markdownBodyOf = (
  view: { getByText: (t: string) => HTMLElement },
  text: string,
): Element => {
  const body = view.getByText(text).closest(".markdown-body");
  expect(body).not.toBeNull();
  return body as Element;
};

const withdrawal = {
  event_id: 9,
  actor: user,
  created_at: "2026-08-12T02:00:00Z",
  reason: "settled in #12 by @alice, see **notes**",
};

const item = (
  answer: unknown,
  comp: QuestionsComponent,
  withdrawn: unknown = null,
) => ({
  comment_id: 42,
  author: user,
  created_at: "2026-08-12T00:00:00Z",
  questions: comp.questions,
  answer,
  withdrawal: withdrawn,
});

/** Route-table fetch stub; records POST bodies for assertions. */
function stubFetch(
  answer: unknown = null,
  comp: QuestionsComponent = component,
  withdrawn: unknown = null,
) {
  const posts: unknown[] = [];
  vi.stubGlobal("fetch", async (input: unknown, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    if (method === "GET" && url.includes("/questions")) {
      return Response.json({
        items: [item(answer, comp, withdrawn)],
        open: answer || withdrawn ? 0 : 2,
      });
    }
    if (method === "POST" && url.includes("/comments/42/answers")) {
      posts.push(JSON.parse(String(init?.body)));
      return Response.json(
        { type: "event", id: 7, event_type: "question_answered" },
        { status: 201 },
      );
    }
    throw new Error(`unexpected fetch: ${method} ${url}`);
  });
  return posts;
}

function deferred() {
  let resolve!: (value: unknown) => void;
  const promise = new Promise((r: (value: unknown) => void) => {
    resolve = r;
  });
  return { promise, resolve };
}

/**
 * Route-table fetch stub whose GET and POST answers the test settles by
 * hand: a slow `/questions` or a slow POST is a promise resolved when the
 * screen should change, and `gets` records every `/questions` GET so a
 * test can assert one was never sent.
 */
function deferredFetch(comp: QuestionsComponent = component) {
  const posts: unknown[] = [];
  const gets: string[] = [];
  const get = deferred();
  const post = deferred();
  vi.stubGlobal("fetch", async (input: unknown, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    if (method === "GET" && url.includes("/questions")) {
      gets.push(url);
      const answer = await get.promise;
      return Response.json({
        items: [item(answer, comp)],
        open: answer ? 0 : 2,
      });
    }
    if (method === "POST" && url.includes("/comments/42/answers")) {
      posts.push(JSON.parse(String(init?.body)));
      const event = await post.promise;
      return Response.json(event, { status: 201 });
    }
    throw new Error(`unexpected fetch: ${method} ${url}`);
  });
  return { posts, gets, resolveGet: get.resolve, resolvePost: post.resolve };
}

afterEach(() => {
  vi.unstubAllGlobals();
  FakeResizeObserver.instances = [];
  vi.restoreAllMocks();
  // A range left standing would trip the next test's click guard.
  window.getSelection()?.removeAllRanges();
});

function renderCard(comp: QuestionsComponent = component) {
  return renderWithProviders(
    <QuestionsCard slug="p" issueNumber={19} commentId={42} component={comp} />,
  );
}

const optionButton = (
  view: { getByText: (t: string) => HTMLElement },
  label: string,
) => view.getByText(label).closest("button") as HTMLButtonElement;

/**
 * The gated submit, found by its label. Since T-517 it carries aria-disabled
 * rather than the native attribute — a disabled control cannot take the
 * click that points at the first unanswered question. A role query, not a
 * structural index: the force button sits in the same row while the gate
 * holds, so positions move with it.
 */
const submitButton = (view: RenderResult) =>
  view.getByRole("button", {
    name: /^(Submit answers|Answer all to submit|Submitting…)$/,
  });

describe("QuestionsCard (unanswered)", () => {
  it("gates submit until every question is resolved", async () => {
    stubFetch();
    const view = renderCard();
    await view.findByText("awaiting answer");

    expect(submitButton(view).getAttribute("aria-disabled")).toBe("true");

    fireEvent.click(optionButton(view, "New entity"));
    // The second question is still open, so the gate holds.
    expect(submitButton(view).getAttribute("aria-disabled")).toBe("true");

    fireEvent.click(optionButton(view, "dev"));
    await waitFor(() =>
      expect(submitButton(view).getAttribute("aria-disabled")).toBe("false"),
    );
  });

  it("keeps single-select single and decline exclusive", async () => {
    stubFetch();
    const view = renderCard();
    await view.findByText("awaiting answer");

    // Radio semantics: the second pick replaces the first.
    fireEvent.click(optionButton(view, "New entity"));
    fireEvent.click(optionButton(view, "Inline"));
    expect(optionButton(view, "New entity").getAttribute("aria-pressed")).toBe(
      "false",
    );
    expect(optionButton(view, "Inline").getAttribute("aria-pressed")).toBe(
      "true",
    );

    // Declining clears the selection; re-selecting withdraws the decline.
    const declines = view.getAllByText("Decline to answer");
    const declineBtn = declines[0]?.closest("button") as HTMLButtonElement;
    fireEvent.click(declineBtn);
    expect(declineBtn.getAttribute("aria-pressed")).toBe("true");
    expect(optionButton(view, "Inline").getAttribute("aria-pressed")).toBe(
      "false",
    );
    fireEvent.click(optionButton(view, "Inline"));
    expect(declineBtn.getAttribute("aria-pressed")).toBe("false");
  });

  it("re-clicking a selected option clears it, back to unanswered", async () => {
    stubFetch();
    const view = renderCard();
    await view.findByText("awaiting answer");

    const submit = submitButton(view);

    // Both questions resolved, so the gate opens…
    fireEvent.click(optionButton(view, "New entity"));
    fireEvent.click(optionButton(view, "dev"));
    expect(optionButton(view, "New entity").getAttribute("aria-pressed")).toBe(
      "true",
    );
    await waitFor(() =>
      expect(submit.getAttribute("aria-disabled")).toBe("false"),
    );

    // …and clearing the single-select pick closes it again (T-181).
    fireEvent.click(optionButton(view, "New entity"));
    expect(optionButton(view, "New entity").getAttribute("aria-pressed")).toBe(
      "false",
    );
    await waitFor(() =>
      expect(submit.getAttribute("aria-disabled")).toBe("true"),
    );

    // Multi-select deselect keeps working.
    fireEvent.click(optionButton(view, "dev"));
    expect(optionButton(view, "dev").getAttribute("aria-pressed")).toBe(
      "false",
    );

    // Clearing an option does not hand the question back to decline…
    const declines = view.getAllByText("Decline to answer");
    const declineBtn = declines[0]?.closest("button") as HTMLButtonElement;
    fireEvent.click(declineBtn);
    fireEvent.click(optionButton(view, "Inline"));
    fireEvent.click(optionButton(view, "Inline"));
    expect(optionButton(view, "Inline").getAttribute("aria-pressed")).toBe(
      "false",
    );
    expect(declineBtn.getAttribute("aria-pressed")).toBe("false");
    // …it just stays available.
    fireEvent.click(declineBtn);
    expect(declineBtn.getAttribute("aria-pressed")).toBe("true");
  });

  it("submits everything at once, with other text and multi-select", async () => {
    const posts = stubFetch();
    const view = renderCard();
    await view.findByText("awaiting answer");

    fireEvent.click(optionButton(view, "Inline"));
    fireEvent.click(optionButton(view, "dev"));
    fireEvent.click(optionButton(view, "prod"));
    cmSetValue(view.container, "and keep it strict");

    const submit = await view.findByText("Submit answers");
    await waitFor(() =>
      expect((submit.closest("button") as HTMLButtonElement).disabled).toBe(
        false,
      ),
    );
    fireEvent.click(submit);

    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0]).toEqual({
      answers: [
        {
          key: "schema",
          selected: [1],
          other: "and keep it strict",
          declined: false,
        },
        { key: "scope", selected: [0, 1], declined: false },
      ],
    });
  });

  it("lets the option rows be selected for copying", async () => {
    stubFetch();
    const view = renderCard();
    await view.findByText("awaiting answer");

    // Chromium refuses to *start* a selection inside a <button> unless the
    // used value of user-select is overridden (T-235).
    expect(optionButton(view, "New entity").className).toContain("select-text");
    const declineBtn = view
      .getAllByText("Decline to answer")[0]
      ?.closest("button") as HTMLButtonElement;
    expect(declineBtn.className).toContain("select-text");
  });

  it("gives all four row states a hover, none of them while submitting", async () => {
    stubFetch();
    const view = renderCard();
    await view.findByText("awaiting answer");

    const declineButton = () =>
      view
        .getAllByText("Decline to answer")[0]
        ?.closest("button") as HTMLButtonElement;

    const unselected = optionButton(view, "New entity").className;
    expect(unselected).toContain("enabled:hover:border-foreground/45");
    expect(unselected).toContain("enabled:hover:bg-foreground/6");

    fireEvent.click(optionButton(view, "New entity"));
    const selected = optionButton(view, "New entity").className;
    expect(selected).toContain("enabled:hover:bg-primary/30");
    // The border is what marks a row selected; hover deepens the fill instead,
    // so that hovering never reads as a change of state.
    expect(selected).not.toContain("hover:border-foreground");

    const undeclared = declineButton().className;
    expect(undeclared).toContain("enabled:hover:border-foreground/45");
    expect(undeclared).toContain("enabled:hover:bg-foreground/6");

    // Exclusive with the selection above, which is why `selected` is read first.
    fireEvent.click(declineButton());
    const declared = declineButton().className;
    expect(declared).toContain("enabled:hover:bg-destructive/20");
    expect(declared).not.toContain("hover:border-destructive");

    // `:hover` matches a disabled button too, so a hover colour that is not
    // behind `enabled:` keeps lighting the row while the answer is in flight.
    // The lookbehind is the whole assertion: `enabled:hover:bg-` contains
    // `hover:bg-`, so a plain substring test here could never fail.
    for (const className of [unselected, selected, undeclared, declared]) {
      expect(className).not.toMatch(/(?<!enabled:)hover:bg-/);
    }
  });

  it("does not toggle an option when the click ends a selection in the row", async () => {
    stubFetch();
    const view = renderCard();
    await view.findByText("awaiting answer");

    const row = optionButton(view, "New entity");
    const textNode = view.getByText("New entity").firstChild as Node;
    window.getSelection()?.setBaseAndExtent(textNode, 0, textNode, 3);
    fireEvent.click(row);
    expect(row.getAttribute("aria-pressed")).toBe("false");
  });

  it("still toggles on a plain click, and past a selection elsewhere", async () => {
    stubFetch();
    const view = renderCard();
    await view.findByText("awaiting answer");

    fireEvent.click(optionButton(view, "New entity"));
    expect(optionButton(view, "New entity").getAttribute("aria-pressed")).toBe(
      "true",
    );

    // A selection left standing on the question text must not freeze the row:
    // the guard only fires for a selection that ends inside the row itself.
    const elsewhere = view.getByText("Where does the payload live?")
      .firstChild as Node;
    window.getSelection()?.setBaseAndExtent(elsewhere, 0, elsewhere, 5);
    fireEvent.click(optionButton(view, "New entity"));
    expect(optionButton(view, "New entity").getAttribute("aria-pressed")).toBe(
      "false",
    );
  });

  it("gives the option row's markdown the whole row width", async () => {
    stubFetch();
    const view = renderCard();
    await view.findByText("awaiting answer");

    // The flex item is the box around label and description, not the
    // InlineMarkdown wrapper inside it.
    expect([...flexItem(markdownBodyOf(view, "New entity")).classList]).toEqual(
      expect.arrayContaining(["min-w-0", "flex-1"]),
    );
  });

  it("double-clicking a word toggles exactly once", async () => {
    stubFetch();
    const view = renderCard();
    await view.findByText("awaiting answer");

    // A double click dispatches two clicks: the first before the word is
    // selected, the second with it — so the net effect matches one click.
    fireEvent.click(optionButton(view, "New entity"));
    const textNode = view.getByText("New entity").firstChild as Node;
    window.getSelection()?.setBaseAndExtent(textNode, 0, textNode, 3);
    fireEvent.click(optionButton(view, "New entity"));
    expect(optionButton(view, "New entity").getAttribute("aria-pressed")).toBe(
      "true",
    );
  });

  it("submits the whole form from a question's Other box on Ctrl-Enter", async () => {
    const posts = stubFetch();
    const view = renderCard();
    await view.findByText("awaiting answer");

    fireEvent.click(optionButton(view, "New entity"));
    fireEvent.click(optionButton(view, "dev"));
    // The second question's box, not the first: what is submitted is the
    // form the editor belongs to, not the box it sits in.
    cmSetValue(view.container, "and keep it strict", 1);
    await waitFor(() =>
      expect(submitButton(view).getAttribute("aria-disabled")).toBe("false"),
    );

    cmPressKey(view.container, "Enter", { ctrlKey: true }, 1);

    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0]).toEqual({
      answers: [
        { key: "schema", selected: [0], declined: false },
        {
          key: "scope",
          selected: [0],
          other: "and keep it strict",
          declined: false,
        },
      ],
    });
  });

  it("sends nothing on Ctrl-Enter while a question is still open", async () => {
    const posts = stubFetch();
    const view = renderCard();
    await view.findByText("awaiting answer");

    // Only q1, which leaves q2 genuinely unresolved — its "other" box counts
    // as an answer the moment it holds text (`resolved()`), so touching it
    // would finish the form and this test would be asserting nothing.
    fireEvent.click(optionButton(view, "New entity"));
    // The premise, stated: the gate holds here (aria-disabled since T-517,
    // because the button stays pressable to point at the unanswered
    // question), so the callback has to carry the condition itself.
    expect(submitButton(view).getAttribute("aria-disabled")).toBe("true");

    cmPressKey(view.container, "Enter", { ctrlKey: true });

    await act(async () => {});
    expect(posts).toEqual([]);
  });
});

describe("QuestionsCard gated submit (T-517)", () => {
  it("reveals the first unanswered question when the gated submit is pressed", async () => {
    const posts = stubFetch();
    const view = renderCard();
    await view.findByText("awaiting answer");

    // q2 answered, q1 not: the jump must land on q1 — the first unanswered
    // question, not merely the first on the card.
    fireEvent.click(optionButton(view, "dev"));
    const reveals: string[] = [];
    vi.spyOn(Element.prototype, "scrollIntoView").mockImplementation(function (
      this: Element,
    ) {
      reveals.push(this.getAttribute("data-question-key") ?? this.id);
    });

    fireEvent.click(submitButton(view));

    expect(reveals).toEqual(["schema"]);
    // The flash lands on the same row the reveal scrolled to.
    expect(
      view.container
        .querySelector('[data-question-key="schema"]')
        ?.classList.contains("anchor-flash"),
    ).toBe(true);
    // Pointing is not submitting.
    expect(posts).toEqual([]);
  });

  it("holds that question while the page above it goes on loading (T-527)", async () => {
    stubFetch();
    vi.stubGlobal("ResizeObserver", FakeResizeObserver);
    const view = renderCard();
    await view.findByText("awaiting answer");
    const reveals: string[] = [];
    vi.spyOn(Element.prototype, "scrollIntoView").mockImplementation(function (
      this: Element,
    ) {
      reveals.push(this.getAttribute("data-question-key") ?? this.id);
    });

    fireEvent.pointerDown(submitButton(view));
    fireEvent.click(submitButton(view));
    resizePage();
    expect(reveals).toEqual(["schema", "schema"]);
    // Choosing the answer is the reader's input: the hold lets go.
    fireEvent.pointerDown(optionButton(view, "New entity"));
    resizePage();
    expect(reveals).toEqual(["schema", "schema"]);
  });

  it("force-submits through the confirm, declining only the unanswered", async () => {
    const posts = stubFetch();
    const view = renderCard();
    await view.findByText("awaiting answer");

    // q2 answered with a real pick, q1 left open.
    fireEvent.click(optionButton(view, "dev"));
    fireEvent.click(view.getByRole("button", { name: "Skip unanswered…" }));

    expect(
      await view.findByText(
        /This will decline to answer the 1 unanswered question for you/,
      ),
    ).toBeTruthy();
    fireEvent.click(view.getByRole("button", { name: "Submit anyway" }));

    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0]).toEqual({
      answers: [
        { key: "schema", selected: [], declined: true },
        { key: "scope", selected: [0], declined: false },
      ],
    });
  });

  it("cancel of the force confirm submits nothing", async () => {
    const posts = stubFetch();
    const view = renderCard();
    await view.findByText("awaiting answer");

    fireEvent.click(view.getByRole("button", { name: "Skip unanswered…" }));
    fireEvent.click(view.getByRole("button", { name: "Keep answering" }));

    await act(async () => {});
    expect(posts).toEqual([]);
    // The gate still holds and the force button remains.
    expect(submitButton(view).getAttribute("aria-disabled")).toBe("true");
    expect(view.getByRole("button", { name: "Skip unanswered…" })).toBeTruthy();
  });
});

describe("QuestionsCard (answered)", () => {
  it("renders read-only results with no way back in", async () => {
    stubFetch(answered);
    const view = renderCard();

    await view.findByText("answered by");
    expect(view.queryByText("Submit answers")).toBeNull();
    expect(view.queryByText("awaiting answer")).toBeNull();
    expect(view.getByText("declined to answer")).toBeTruthy();
    expect(view.getByText("ship it")).toBeTruthy();
    // No interactive option buttons remain.
    expect(view.getByText("Inline").closest("button")).toBeNull();
    // Minutes like every other timeline time, not `toLocaleString()` seconds.
    const at = view.container.querySelector(
      `time[datetime="${new Date(answered.created_at).toISOString()}"]`,
    );
    expect(at?.textContent).toBe(formatTimestamp(answered.created_at));
  });

  it("hides the option descriptions until the toggle is pressed", async () => {
    stubFetch(answered);
    const view = renderCard();

    await view.findByText("answered by");
    expect(
      view.queryByText("A clean row per record, plus a migration."),
    ).toBeNull();
    const toggle = view
      .getByText("show option descriptions")
      .closest("button") as HTMLButtonElement;
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
  });

  it("keeps the picked option marked while descriptions are expanded", async () => {
    stubFetch(answered);
    const view = renderCard();

    await view.findByText("answered by");
    const picked = () =>
      view.container.querySelector(".bg-primary\\/10") as HTMLElement;
    const checks = () =>
      view.container.querySelectorAll("svg.text-primary").length;
    const before = checks();

    fireEvent.click(view.getByText("show option descriptions"));
    expect(
      view.getByText("No migration; queries can never filter on it."),
    ).toBeTruthy();
    // The unpicked option keeps its description too, just dimmed with the row.
    expect(
      view.getByText("A clean row per record, plus a migration."),
    ).toBeTruthy();
    expect(checks()).toBe(before);
    expect(picked().textContent).toContain("Inline");
    const toggle = view
      .getByText("hide option descriptions")
      .closest("button") as HTMLButtonElement;
    expect(toggle.getAttribute("aria-expanded")).toBe("true");

    fireEvent.click(toggle);
    expect(
      view.queryByText("No migration; queries can never filter on it."),
    ).toBeNull();
  });

  it("gives a fenced answer the whole row width", async () => {
    stubFetch(answeredWithFence);
    const view = renderCard();

    await view.findByText("answered by");
    // `other:` row: the flex item is InlineMarkdown's own wrapper…
    expect([
      ...flexItem(markdownBodyOf(view, "prose, then a fence.")).classList,
    ]).toEqual(expect.arrayContaining(["min-w-0", "flex-1"]));
    // …while the option row's is the box around label and description.
    expect([...flexItem(markdownBodyOf(view, "Inline")).classList]).toEqual(
      expect.arrayContaining(["min-w-0", "flex-1"]),
    );
  });

  it("omits the toggle when no option carries a description", async () => {
    stubFetch(answered, noDescriptions);
    const view = renderCard(noDescriptions);

    await view.findByText("answered by");
    expect(view.queryByText("show option descriptions")).toBeNull();
  });

  it("lets the footer wrap, and pins what must not be split", async () => {
    stubFetch(answered);
    const view = renderCard();

    // happy-dom has no layout engine and measures every box at zero, so what
    // is asserted here is the mechanism; the widths it produces are measured
    // in a browser and recorded on T-362's spec.
    const meta = await view.findByText("answered by");
    const row = meta.parentElement as HTMLElement;
    expect([...row.classList]).toContain("flex-wrap");
    expect([...meta.classList]).toContain("flex-wrap");
    expect([...(meta.lastElementChild as HTMLElement).classList]).toContain(
      "whitespace-nowrap",
    );
    expect([...(meta.querySelector("svg") as SVGElement).classList]).toContain(
      "shrink-0",
    );
  });

  // Scoped to the "answered by" group, not the card: the answers below carry
  // no chip today, but a card-wide query would stop being about this one the
  // moment they did.
  it("links the answerer, with a name a screen reader can read (T-391)", async () => {
    stubFetch(answered);
    const view = renderCard();

    const meta = await view.findByText("answered by");
    const link = meta.querySelector('a[href^="/users/"]');
    expect(link?.getAttribute("href")).toBe("/users/user");
    // A compact chip is a bare avatar with an empty `alt`; without the label
    // its accessible name degrades to the fallback initials.
    expect(link?.getAttribute("aria-label")).toBe("User");
  });
});

describe("QuestionsCard (withdrawn)", () => {
  it("says who withdrew it and why, and takes no answer", async () => {
    stubFetch(null, component, withdrawal);
    const view = renderCard();

    const meta = await view.findByText("withdrawn by");
    // The reason is literal: its ref, mention and emphasis stay text, in an
    // element of its own beside the withdrawer's chip.
    const reason = [...meta.children].find(
      (child) => child.textContent === `— ${withdrawal.reason}`,
    );
    expect(reason).toBeDefined();
    expect(reason?.children).toHaveLength(0);
    expect(meta.querySelector("time")?.textContent).toBe(
      formatTimestamp(withdrawal.created_at),
    );
    expect(view.getByText("Where does the payload live?")).toBeTruthy();
    expect(view.queryByText("declined to answer")).toBeNull();
    expect(view.queryByText("awaiting answer")).toBeNull();
    expect(
      view.queryByRole("button", {
        name: /^(Submit answers|Answer all to submit|Skip unanswered…)$/,
      }),
    ).toBeNull();
    expect(view.getByText("Inline").closest("button")).toBeNull();
    // Nobody picked anything, so no option is marked picked.
    expect(view.container.querySelector(".bg-primary\\/10")).toBeNull();
    expect(view.getByText("show option descriptions")).toBeTruthy();
  });
});

describe("QuestionsCard while the verdict is unknown (T-365)", () => {
  it("says nothing while /questions is still in flight", async () => {
    const stub = deferredFetch();
    const view = renderCard();

    // Neutral state: the questions are readable, but no "awaiting answer"
    // invitation and no submit — the answer status is not established yet.
    await view.findByText("Where does the payload live?");
    expect(view.queryByText("awaiting answer")).toBeNull();
    expect(view.queryByText("Submit answers")).toBeNull();

    await act(async () => stub.resolveGet(answered));
    await view.findByText("answered by");
  });

  it("keeps a just-submitted answer while /questions catches up", async () => {
    const stub = deferredFetch();
    const view = renderCard();
    await view.findByText("Where does the payload live?");
    await act(async () => stub.resolveGet(null));
    await view.findByText("awaiting answer");

    fireEvent.click(optionButton(view, "Inline"));
    fireEvent.click(optionButton(view, "dev"));
    const submit = await view.findByText("Submit answers");
    await waitFor(() =>
      expect((submit.closest("button") as HTMLButtonElement).disabled).toBe(
        false,
      ),
    );
    fireEvent.click(submit);
    await act(async () =>
      stub.resolvePost({
        type: "event",
        id: 7,
        event_type: "question_answered",
        actor: user,
        payload: { comment_id: 42, answers: answered.answers },
        created_at: "2026-08-12T01:00:00Z",
        agent_context: null,
      }),
    );

    // /questions has not delivered the invalidated data yet (its promise
    // resolves to the old unanswered state); the POST's own event must hold
    // the answered screen until it does.
    expect(view.queryByText("Submit answers")).toBeNull();
    await view.findByText("answered by");
  });
});

describe("QuestionsCard when /questions fails (T-376)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("re-asks /questions when Retry is clicked, and settles on the answer", async () => {
    const gets: string[] = [];
    let failed = false;
    vi.stubGlobal("fetch", async (input: unknown, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      if (method === "GET" && url.includes("/questions")) {
        gets.push(url);
        if (failed) {
          // The shared client reads body.error.message; a bare string
          // would degrade the message to the HTTP status.
          return Response.json(
            { error: { code: "internal", message: "questions gone" } },
            { status: 500 },
          );
        }
        return Response.json({ items: [item(answered, component)], open: 0 });
      }
      throw new Error(`unexpected fetch: ${method} ${url}`);
    });
    failed = true;
    const view = renderCard();

    expect(
      (await view.findByText("Failed to load answer status.")).closest(
        '[role="status"]',
      )?.className,
    ).toContain("text-xs");
    expect(view.getByRole("button", { name: "Retry" })).toBeTruthy();
    // The query is still enabled here (the verdict is unknown), so the
    // retry is a real refetch, not a disabled control.
    failed = false;
    fireEvent.click(view.getByRole("button", { name: "Retry" }));
    await view.findByText("answered by");
    expect(gets.length).toBeGreaterThanOrEqual(2);
  });
});

/**
 * A Document Picture-in-Picture window (T-530) as far as the card can tell:
 * its own document, `close()`, and the `pagehide` the browser fires however
 * the window goes away.
 */
function stubPip() {
  // A whole second window, not `createHTMLDocument`: a document without a
  // `defaultView` is one testing-library cannot query or fire events into.
  const win = new HappyWindow();
  const close = vi
    .spyOn(win, "close")
    .mockImplementation(() => win.dispatchEvent(new win.Event("pagehide")));
  const requestWindow = vi.fn(async () => win as unknown as Window);
  vi.stubGlobal("documentPictureInPicture", { requestWindow });
  return { doc: win.document as unknown as Document, win, close };
}

const POP_OUT = "Answer in a floating window";

describe("QuestionsCard (floating window)", () => {
  it("offers no pop-out where the browser has no Document PiP", async () => {
    stubFetch();
    const view = renderCard();
    await view.findByText("awaiting answer");
    expect(view.queryByRole("button", { name: POP_OUT })).toBeNull();
  });

  it("moves the form into the window and back, drafts intact", async () => {
    stubFetch();
    const pip = stubPip();
    const view = renderCard();
    await view.findByText("awaiting answer");

    fireEvent.click(optionButton(view, "Inline"));
    fireEvent.click(view.getByRole("button", { name: POP_OUT }));
    const inPip = within(pip.doc.body);
    await inPip.findByText("awaiting answer");

    // One form, and it is the window's: the page keeps only the placeholder.
    expect(view.queryByText("awaiting answer")).toBeNull();
    view.getByText("Answering in a floating window");
    expect(inPip.queryByRole("button", { name: POP_OUT })).toBeNull();
    expect(optionButton(inPip, "Inline").getAttribute("aria-pressed")).toBe(
      "true",
    );

    // Answered inside the window, then the user closes it.
    fireEvent.click(optionButton(inPip, "dev"));
    act(() => {
      pip.win.dispatchEvent(new pip.win.Event("pagehide"));
    });
    await view.findByText("awaiting answer");
    expect(pip.doc.body.textContent).toBe("");
    expect(optionButton(view, "Inline").getAttribute("aria-pressed")).toBe(
      "true",
    );
    expect(optionButton(view, "dev").getAttribute("aria-pressed")).toBe("true");
  });

  it("Bring back closes the window", async () => {
    stubFetch();
    const pip = stubPip();
    const view = renderCard();
    await view.findByText("awaiting answer");

    fireEvent.click(view.getByRole("button", { name: POP_OUT }));
    await within(pip.doc.body).findByText("awaiting answer");
    fireEvent.click(view.getByRole("button", { name: "Bring back" }));

    await view.findByText("awaiting answer");
    expect(pip.close).toHaveBeenCalled();
  });

  it("opens the skip confirmation inside the window", async () => {
    stubFetch();
    const pip = stubPip();
    const view = renderCard();
    await view.findByText("awaiting answer");

    fireEvent.click(view.getByRole("button", { name: POP_OUT }));
    const inPip = within(pip.doc.body);
    fireEvent.click(
      await inPip.findByRole("button", { name: "Skip unanswered…" }),
    );

    await inPip.findByRole("dialog");
    expect(view.queryByRole("dialog")).toBeNull();
  });

  it("closes the window once its submission lands", async () => {
    const stub = deferredFetch();
    const pip = stubPip();
    const view = renderCard();
    await act(async () => stub.resolveGet(null));
    await view.findByText("awaiting answer");

    fireEvent.click(view.getByRole("button", { name: POP_OUT }));
    const inPip = within(pip.doc.body);
    await inPip.findByText("awaiting answer");
    fireEvent.click(optionButton(inPip, "Inline"));
    fireEvent.click(optionButton(inPip, "prod"));
    fireEvent.click(inPip.getByRole("button", { name: "Submit answers" }));
    // Still pending: the window holds until the answer is established.
    await inPip.findByRole("button", { name: "Submitting…" });
    expect(pip.close).not.toHaveBeenCalled();

    await act(async () =>
      stub.resolvePost({
        type: "event",
        id: 7,
        event_type: "question_answered",
        actor: user,
        payload: { comment_id: 42, answers: answered.answers },
        created_at: "2026-08-12T01:00:00Z",
        agent_context: null,
      }),
    );
    await view.findByText("answered by");
    expect(stub.posts).toHaveLength(1);
    expect(pip.close).toHaveBeenCalled();
    expect(view.queryByText("Answering in a floating window")).toBeNull();
  });
});

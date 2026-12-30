import { formatTimestamp } from "@orz/ui/components/timestamp";
import { sel } from "@orz/ui/names";
import {
  act,
  fireEvent,
  type RenderResult,
  render,
  waitFor,
  within,
} from "@testing-library/react";
import type { InboxPage, QuestionsComponent } from "@todou/shared";
import { Window as HappyWindow } from "happy-dom";
import { toast } from "sonner";
import { afterEach, describe, expect, it, vi } from "vitest";
import { inboxQuery } from "../src/api/inbox.ts";
import { OpenQuestionsContext } from "../src/components/timeline/open-questions.tsx";
import { QuestionsCard } from "../src/components/timeline/questions-card.tsx";
import {
  dropDraft,
  questionsDraftKey,
  readDraft,
  writeDraft,
} from "../src/lib/drafts.ts";
import { cmPressKey, cmSetValue } from "./cm.ts";
import { FakeResizeObserver, resizePage } from "./fake-resize-observer.ts";
import { partOf } from "./orz-part.ts";
import { renderWithProviders, testQueryClient } from "./render.tsx";
import { todouLook } from "./todou-look.ts";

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
  throw new Error("no flex row above this .orz-markdown");
}

const markdownBodyOf = (
  view: { getByText: (t: string) => HTMLElement },
  text: string,
): Element => {
  const body = view.getByText(text).closest(".orz-markdown");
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

function renderCard(comp: QuestionsComponent = component, canAnswer = true) {
  return renderWithProviders(
    <QuestionsCard
      slug="p"
      issueNumber={19}
      commentId={42}
      component={comp}
      canAnswer={canAnswer}
    />,
  );
}

type Finder = {
  getByText: (t: string) => HTMLElement;
  getAllByText: (t: string) => HTMLElement[];
};

/** The row an option is drawn in: its control, its label, its description. */
const optionRow = (view: Finder, label: string) =>
  view.getByText(label).closest("[data-option-row]") as HTMLElement;

/** An option's control: a radio for a single choice, a checkbox for many. */
const optionButton = (view: Finder, label: string) =>
  optionRow(view, label).querySelector(
    '[role="radio"], [role="checkbox"]',
  ) as HTMLButtonElement;

/** The label naming an option, which is what a reader's click lands on. */
const optionLabel = (view: Finder, label: string) =>
  optionRow(view, label).querySelector("label") as HTMLLabelElement;

/** The first question's "Decline to answer" row and its control. */
const declineRow = (view: Finder) =>
  view
    .getAllByText("Decline to answer")[0]
    ?.closest("[data-option-row]") as HTMLElement;
const declineButton = (view: Finder) =>
  declineRow(view).querySelector(
    '[role="radio"], [role="checkbox"]',
  ) as HTMLButtonElement;

/** The row a settled card, or one not known to be, names an option in. */
const answerRow = (view: Finder, label: string) =>
  view.getByText(label).closest(".todou-question-answer") as HTMLElement;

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

/** The settled box's toggle, found by its name in either state. */
const descriptionsToggle = (view: RenderResult) =>
  view.getByRole("button", { name: /^(Show|Hide) option descriptions$/ });

it("keeps a fence inside its option or picked answer on a phone (T-1085)", async () => {
  const look = await todouLook();
  const { container } = render(
    <div className="todou-comment-body">
      <div className="orz-markdown-fence" />
      <div className="todou-questions-card-body">
        <div className="todou-question">
          <div className="orz-markdown-fence" />
        </div>
      </div>
    </div>,
  );
  const [loose, asked] = container.querySelectorAll(".orz-markdown-fence");
  expect(look.on(loose as Element, { width: 390 })).toMatchObject(
    look.words("-mx-2"),
  );
  expect(look.on(asked as Element, { width: 390 })).toMatchObject(
    look.words("mx-0"),
  );
});

describe("QuestionsCard (unanswered)", () => {
  it("gates submit until every question is resolved", async () => {
    stubFetch();
    const view = renderCard();
    await view.findByText("Awaiting your answer");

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
    await view.findByText("Awaiting your answer");

    // Radio semantics: the second pick replaces the first.
    fireEvent.click(optionButton(view, "New entity"));
    fireEvent.click(optionButton(view, "Inline"));
    expect(optionButton(view, "New entity").getAttribute("aria-checked")).toBe(
      "false",
    );
    expect(optionButton(view, "Inline").getAttribute("aria-checked")).toBe(
      "true",
    );

    // Declining clears the selection; re-selecting withdraws the decline.
    const declineBtn = declineButton(view);
    fireEvent.click(declineBtn);
    expect(declineBtn.getAttribute("aria-checked")).toBe("true");
    expect(optionButton(view, "Inline").getAttribute("aria-checked")).toBe(
      "false",
    );
    fireEvent.click(optionButton(view, "Inline"));
    expect(declineBtn.getAttribute("aria-checked")).toBe("false");
  });

  it("re-clicking a selected option clears it, back to unanswered", async () => {
    stubFetch();
    const view = renderCard();
    await view.findByText("Awaiting your answer");

    const submit = submitButton(view);

    // Both questions resolved, so the gate opens…
    fireEvent.click(optionButton(view, "New entity"));
    fireEvent.click(optionButton(view, "dev"));
    expect(optionButton(view, "New entity").getAttribute("aria-checked")).toBe(
      "true",
    );
    await waitFor(() =>
      expect(submit.getAttribute("aria-disabled")).toBe("false"),
    );

    // …and clearing the single-select pick closes it again (T-181).
    fireEvent.click(optionButton(view, "New entity"));
    expect(optionButton(view, "New entity").getAttribute("aria-checked")).toBe(
      "false",
    );
    await waitFor(() =>
      expect(submit.getAttribute("aria-disabled")).toBe("true"),
    );

    // Multi-select deselect keeps working.
    fireEvent.click(optionButton(view, "dev"));
    expect(optionButton(view, "dev").getAttribute("aria-checked")).toBe(
      "false",
    );

    // Clearing an option does not hand the question back to decline…
    const declineBtn = declineButton(view);
    fireEvent.click(declineBtn);
    fireEvent.click(optionButton(view, "Inline"));
    fireEvent.click(optionButton(view, "Inline"));
    expect(optionButton(view, "Inline").getAttribute("aria-checked")).toBe(
      "false",
    );
    expect(declineBtn.getAttribute("aria-checked")).toBe("false");
    // …it just stays available.
    fireEvent.click(declineBtn);
    expect(declineBtn.getAttribute("aria-checked")).toBe("true");
  });

  it("clears a single choice from wherever its row is pressed, Decline too", async () => {
    stubFetch();
    const view = renderCard();
    await view.findByText("Awaiting your answer");

    const checked = () =>
      within(
        view.container.querySelector(
          '[data-question-key="schema"]',
        ) as HTMLElement,
      )
        .getAllByRole("radio")
        .filter((radio) => radio.getAttribute("aria-checked") === "true");

    // The label forwards its press to the radio; the row takes it itself.
    for (const press of [
      () => fireEvent.click(optionLabel(view, "New entity")),
      () => fireEvent.click(optionRow(view, "New entity")),
    ]) {
      press();
      expect(
        optionButton(view, "New entity").getAttribute("aria-checked"),
      ).toBe("true");
      press();
      expect(checked()).toEqual([]);
    }

    for (const press of [
      () => fireEvent.click(declineButton(view)),
      () => fireEvent.click(declineRow(view).querySelector("label") as Element),
      () => fireEvent.click(declineRow(view)),
    ]) {
      press();
      expect(declineButton(view).getAttribute("aria-checked")).toBe("true");
      press();
      expect(checked()).toEqual([]);
    }
  });

  it("still moves a single choice with the arrow keys, never clearing it", async () => {
    stubFetch();
    const view = renderCard();
    await view.findByText("Awaiting your answer");

    // Radix checks the radio an arrow key lands on by clicking it, the same
    // click that clears the radio already checked.
    fireEvent.click(optionButton(view, "New entity"));
    act(() => optionButton(view, "New entity").focus());
    // Held down until the move lands: Radix moves the focus a task later,
    // and checks the radio only while the arrow key is still down.
    fireEvent.keyDown(optionButton(view, "New entity"), { key: "ArrowDown" });
    await waitFor(() =>
      expect(document.activeElement).toBe(optionButton(view, "Inline")),
    );
    fireEvent.keyUp(document.activeElement as Element, { key: "ArrowDown" });
    expect(optionButton(view, "Inline").getAttribute("aria-checked")).toBe(
      "true",
    );
    expect(optionButton(view, "New entity").getAttribute("aria-checked")).toBe(
      "false",
    );
  });

  it("submits everything at once, with other text and multi-select", async () => {
    const posts = stubFetch();
    const view = renderCard();
    await view.findByText("Awaiting your answer");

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

  it.each([
    ["over the buttons", 500, "Couldn't submit the answers.not now"],
    // What was answered meanwhile takes the form's place, and its words with it.
    ["in a toast when it is somebody's answer that stands", 409, null],
  ])("says answers were refused %s (T-1195)", async (_where, status, said) => {
    const failed = vi.spyOn(toast, "error").mockReturnValue("");
    vi.stubGlobal("fetch", async (input: unknown, init?: RequestInit) => {
      if (init?.method === "POST") {
        return Response.json(
          { error: { code: "refused", message: "not now" } },
          { status },
        );
      }
      if (!String(input).includes("/questions")) throw new Error("no answer");
      return Response.json({ items: [item(null, component)], open: 2 });
    });
    const view = renderCard();
    await view.findByText("Awaiting your answer");
    fireEvent.click(optionButton(view, "Inline"));
    fireEvent.click(optionButton(view, "dev"));
    fireEvent.click(submitButton(view));
    if (said === null) {
      await waitFor(() =>
        expect(failed).toHaveBeenCalledWith("Couldn't submit the answers", {
          description: "not now",
        }),
      );
      expect(view.queryByRole("alert")).toBeNull();
      return;
    }
    const alert = await view.findByRole("alert");
    expect(alert.textContent).toBe(said);
    expect(
      alert.compareDocumentPosition(submitButton(view)) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(failed).not.toHaveBeenCalled();
    // Nothing picked is lost.
    expect(optionButton(view, "Inline").getAttribute("aria-checked")).toBe(
      "true",
    );
  });

  it("says how many were answered only with another card to go on to (T-1189)", async () => {
    const said = vi.spyOn(toast, "success").mockReturnValue("");
    const answerAll = async (inbox: InboxPage) => {
      const posts = stubFetch();
      const client = testQueryClient();
      client.setQueryData(inboxQuery.queryKey, inbox);
      const view = renderWithProviders(
        <QuestionsCard
          slug="p"
          issueNumber={19}
          commentId={42}
          component={component}
          canAnswer
        />,
        client,
      );
      await view.findByText("Awaiting your answer");
      fireEvent.click(optionButton(view, "Inline"));
      fireEvent.click(optionButton(view, "dev"));
      fireEvent.click(submitButton(view));
      await waitFor(() => expect(posts).toHaveLength(1));
      await act(() => new Promise((done) => setTimeout(done, 20)));
      view.unmount();
    };
    const page = (...numbers: number[]) =>
      ({
        items: numbers.map((number) => ({
          number,
          title: `card ${number}`,
          status: { category: "open" },
          open_questions: 2,
          project: { slug: "p", ref_prefix: "T" },
        })),
      }) as InboxPage;

    await answerAll(page(19));
    expect(said).not.toHaveBeenCalled();
    await answerAll(page(19, 20));
    expect(said).toHaveBeenCalledTimes(1);
    expect(said.mock.calls[0]?.[0]).toBe("Answered 2 questions");
    said.mockRestore();
  });

  it("lets the option rows be selected for copying", async () => {
    stubFetch();
    const view = renderCard();
    await view.findByText("Awaiting your answer");

    // orz's Label is `select-none`, and the option's text is what a reader
    // drags across to copy (T-235).
    expect(optionLabel(view, "New entity").className).toContain("select-text");
    expect(declineRow(view).querySelector("label")?.className).toContain(
      "select-text",
    );
  });

  it("lays Decline's icon and words out as a block, not inline", async () => {
    stubFetch();
    const view = renderCard();
    await view.findByText("Awaiting your answer");

    // An inline-level flex box takes its first item's baseline, and an icon
    // has none but its bottom edge. Sat on the label's line by that edge, the
    // box rose above the line and left 3.75px empty beneath itself, lifting
    // the row's contents off centre (T-925). The geometry is measured in a
    // real browser; the numbers are on T-925's spec.
    const rows = view
      .getAllByText("Decline to answer")
      .map((words) => words.closest("[data-option-row]"));
    expect(rows).toHaveLength(2);
    for (const row of rows) {
      const classes = row?.querySelector("svg.lucide-circle-slash")
        ?.parentElement?.classList;
      expect(classes?.contains("flex")).toBe(true);
      expect(classes?.contains("inline-flex")).toBe(false);
    }
  });

  it("gives all four row states a hover, none of them while submitting", async () => {
    stubFetch();
    const view = renderCard();
    await view.findByText("Awaiting your answer");

    const look = await todouLook();
    const { words } = look;
    /** A row in each state it can be in, and what it says of itself. */
    const read = (row: HTMLElement) => ({
      selected: row.hasAttribute("data-selected"),
      rest: look.on(row),
      hover: look.on(row, { state: ":hover" }),
      held: look.on(row, { state: ":hover:active" }),
      touched: look.on(row, { state: ":hover", touch: true }),
    });
    /** A block that rises under the pointer, or a line that gets a ground. */
    const isUnpicked = (
      row: HTMLElement,
      drawn = {
        rest: "bg-card shadow-raised",
        hover: "bg-card shadow-raised-hover",
        held: "bg-raised-held shadow-raised-held",
      },
    ) => {
      const { selected, rest, hover, held, touched } = read(row);
      expect(selected).toBe(false);
      expect(rest).toMatchObject(words(`rounded-control ${drawn.rest}`));
      expect(hover).toMatchObject(words(`rounded-control ${drawn.hover}`));
      expect(held).toMatchObject(words(`rounded-control ${drawn.held}`));
      // Where nothing can hover, a tap leaves none behind.
      expect(touched).toEqual(rest);
    };
    const isUnpickedDecline = (row: HTMLElement) =>
      isUnpicked(row, {
        rest: "bg-transparent shadow-none",
        hover: "bg-tone-2 shadow-none",
        held: "bg-pressed shadow-pressed",
      });
    const isPicked = (row: HTMLElement, drawn: string) => {
      const { selected, rest, hover, held, touched } = read(row);
      expect(selected).toBe(true);
      // A ring of the primary round it, and nothing that would sink it: what
      // is picked is never drawn pressed (T-1085).
      expect(rest).toMatchObject(words(`shadow-none ring-2 ${drawn}`));
      expect(rest["box-shadow"]).not.toMatch(/inset|shadow-(?:groove|pressed)/);
      expect(rest["background-color"]).not.toMatch(/groove|pressed|held/);
      // The pointer changes nothing, so the words on it read the same under
      // it as at rest (T-889).
      expect(hover).toEqual(rest);
      expect(held).toEqual(rest);
      expect(touched).toEqual(rest);
    };

    isUnpicked(optionRow(view, "New entity"));
    isUnpickedDecline(declineRow(view));
    fireEvent.click(optionButton(view, "New entity"));
    isPicked(optionRow(view, "New entity"), "bg-background ring-primary");
    isUnpicked(optionRow(view, "Inline"));
    isUnpickedDecline(declineRow(view));

    // Exclusive with the selection above, which is why that is read first.
    fireEvent.click(declineButton(view));
    isPicked(declineRow(view), "bg-background ring-primary");
    isUnpicked(optionRow(view, "New entity"));

    // Its icon and its words leave the grey they had, as they do while the
    // pointer is on the row, and neither turns red: saying no is not what
    // deletes or fails (T-1192).
    const icon = "svg.lucide-circle-slash";
    const inkOf = (row: HTMLElement, state = "") => {
      const drawn = row.querySelector(icon) as SVGElement;
      const label = drawn.parentElement as HTMLElement;
      return [drawn, label].map((el) => look.on(el, { state, at: row }).color);
    };
    expect(inkOf(declineRow(view))).toEqual([undefined, undefined]);
    fireEvent.click(declineButton(view));
    expect(inkOf(declineRow(view))).toEqual([
      undefined,
      "var(--orz-muted-foreground)",
    ]);
    expect(inkOf(declineRow(view), ":hover")).toEqual([
      undefined,
      "var(--orz-foreground)",
    ]);
  });

  it("draws no hover on any row while the answers are being sent", async () => {
    const stub = deferredFetch();
    const view = renderCard();
    await act(async () => stub.resolveGet(null));
    await view.findByText("Awaiting your answer");
    fireEvent.click(declineButton(view));
    fireEvent.click(optionButton(view, "dev"));
    fireEvent.click(submitButton(view));
    await view.findByText("Submitting…");

    // The row is no button, so nothing stops `:hover` while the answer is in
    // flight but the row's own `data-disabled`.
    const look = await todouLook();
    const rows = [
      ...view.container.querySelectorAll<HTMLElement>("[data-option-row]"),
    ];
    expect(rows).toHaveLength(6);
    expect(rows.map((row) => row.hasAttribute("data-selected"))).toEqual([
      false,
      false,
      true,
      true,
      false,
      false,
    ]);
    for (const row of rows) {
      expect(row.hasAttribute("data-disabled")).toBe(true);
      expect(look.on(row, { state: ":hover" })).toEqual(look.on(row));
    }
  });

  it("does not toggle an option when the click ends a selection in the row", async () => {
    stubFetch();
    const view = renderCard();
    await view.findByText("Awaiting your answer");

    const textNode = view.getByText("New entity").firstChild as Node;
    window.getSelection()?.setBaseAndExtent(textNode, 0, textNode, 3);
    // Neither on the label the drag ended over nor on the row around it.
    fireEvent.click(optionLabel(view, "New entity"));
    fireEvent.click(optionRow(view, "New entity"));
    expect(optionButton(view, "New entity").getAttribute("aria-checked")).toBe(
      "false",
    );
  });

  it("still toggles on a plain click, and past a selection elsewhere", async () => {
    stubFetch();
    const view = renderCard();
    await view.findByText("Awaiting your answer");

    // A press anywhere on the row: its label, or the room around it.
    fireEvent.click(optionLabel(view, "dev"));
    expect(optionButton(view, "dev").getAttribute("aria-checked")).toBe("true");
    fireEvent.click(optionRow(view, "prod"));
    expect(optionButton(view, "prod").getAttribute("aria-checked")).toBe(
      "true",
    );

    // A selection left standing on the question text must not freeze the row:
    // the guard only fires for a selection that ends inside the row itself.
    const elsewhere = view.getByText("Where does the payload live?")
      .firstChild as Node;
    window.getSelection()?.setBaseAndExtent(elsewhere, 0, elsewhere, 5);
    fireEvent.click(optionLabel(view, "dev"));
    expect(optionButton(view, "dev").getAttribute("aria-checked")).toBe(
      "false",
    );
  });

  it("gives the option row's markdown the whole row width", async () => {
    stubFetch();
    const view = renderCard();
    await view.findByText("Awaiting your answer");

    // The flex item is the box around label and description, not the
    // InlineMarkdown wrapper inside it.
    expect([...flexItem(markdownBodyOf(view, "New entity")).classList]).toEqual(
      expect.arrayContaining(["min-w-0", "flex-1"]),
    );
  });

  it("double-clicking a word toggles exactly once", async () => {
    stubFetch();
    const view = renderCard();
    await view.findByText("Awaiting your answer");

    // A double click dispatches two clicks: the first before the word is
    // selected, the second with it — so the net effect matches one click.
    // On a checkbox, where a second counted click would undo the first.
    fireEvent.click(optionLabel(view, "dev"));
    const textNode = view.getByText("dev").firstChild as Node;
    window.getSelection()?.setBaseAndExtent(textNode, 0, textNode, 2);
    fireEvent.click(optionLabel(view, "dev"));
    expect(optionButton(view, "dev").getAttribute("aria-checked")).toBe("true");
  });

  it("submits the whole form from a question's Other box on Ctrl-Enter", async () => {
    const posts = stubFetch();
    const view = renderCard();
    await view.findByText("Awaiting your answer");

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
    await view.findByText("Awaiting your answer");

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

describe("QuestionsCard for a reader who may not answer (T-1092)", () => {
  /** Rendered with somewhere to report an open card to. */
  const renderFor = (canAnswer: boolean, comp = component) => {
    const register = vi.fn(() => () => {});
    const view = renderWithProviders(
      <OpenQuestionsContext.Provider value={{ register }}>
        <QuestionsCard
          slug="p"
          issueNumber={19}
          commentId={42}
          component={comp}
          canAnswer={canAnswer}
        />
      </OpenQuestionsContext.Provider>,
    );
    return { ...view, register };
  };
  const controls = (view: RenderResult) => [
    ...view.getAllByRole("radio"),
    ...view.getAllByRole("checkbox"),
  ];
  afterEach(() => localStorage.clear());

  it("says it awaits an answer, not theirs, in a frame that asks for nothing", async () => {
    stubFetch();
    const view = renderFor(false);
    const title = await view.findByText("Awaiting an answer");
    expect(view.queryByText("Awaiting your answer")).toBeNull();
    const lid = title.closest('[data-slot="frame-bar"]') as HTMLElement;
    expect(lid.textContent).toContain("Awaiting an answer · 2 questions");
    const frame = title.closest('[data-slot="frame"]') as HTMLElement;
    expect(partOf(frame, "frame").intent).not.toBe("warning");
  });

  it("asks everything the form does, and takes none of it", async () => {
    stubFetch();
    const view = renderFor(false);
    await view.findByText("Awaiting an answer");
    for (const text of [
      "Data model",
      "Where does the payload live?",
      "New entity",
      "A clean row per record, plus a migration.",
      "Inline",
      "No migration; queries can never filter on it.",
      "Which environments?",
      "dev",
      "Cheap to revert.",
      "prod",
    ]) {
      expect(view.getByText(text)).toBeTruthy();
    }
    expect(view.getAllByText("Decline to answer")).toHaveLength(2);
    expect(controls(view)).toHaveLength(6);

    for (const row of view.container.querySelectorAll("[data-option-row]")) {
      fireEvent.click(row);
      fireEvent.click(row.querySelector("label") as HTMLElement);
      expect(row.hasAttribute("data-selected")).toBe(false);
    }
    for (const control of controls(view)) {
      expect(control).toHaveProperty("disabled", true);
      expect(control.getAttribute("aria-checked")).toBe("false");
    }
  });

  it("answers the pointer with nothing, and leaves the words as dark as the form's", async () => {
    stubFetch();
    const look = await todouLook();
    const form = renderFor(true);
    await form.findByText("Awaiting your answer");
    const inks = (view: RenderResult) =>
      ["New entity", "A clean row per record, plus a migration."].map(
        (text) => {
          const own = look.on(
            view.getByText(text).closest(".orz-markdown") as Element,
          );
          const label = look.on(optionLabel(view, "New entity"));
          return [own.color, own.opacity, label.color, label.opacity];
        },
      );
    const live = inks(form);
    expect(look.on(optionLabel(form, "New entity")).cursor).toBe("pointer");
    form.unmount();

    const view = renderFor(false);
    await view.findByText("Awaiting an answer");
    expect(inks(view)).toEqual(live);
    expect(look.on(optionLabel(view, "New entity")).cursor).toBeUndefined();
    for (const row of view.container.querySelectorAll("[data-option-row]")) {
      expect(look.on(row, { state: ":hover" })).toEqual(look.on(row));
    }
  });

  it("has no box to write in, no submit, and no way to pop it out", async () => {
    stubFetch();
    vi.stubGlobal("documentPictureInPicture", { requestWindow: vi.fn() });
    const form = renderFor(true);
    await form.findByText("Awaiting your answer");
    expect(
      form.getByRole("button", { name: "Answer in a floating window" }),
    ).toBeTruthy();
    form.unmount();

    const view = renderFor(false);
    await view.findByText("Awaiting an answer");
    expect(view.queryAllByRole("textbox")).toEqual([]);
    expect(view.queryAllByRole("button")).toEqual([]);
  });

  it("leaves the page's Comment button where it is, as the form does not", async () => {
    stubFetch();
    const form = renderFor(true);
    await form.findByText("Awaiting your answer");
    expect(form.register).toHaveBeenCalled();
    form.unmount();
    const view = renderFor(false);
    await view.findByText("Awaiting an answer");
    expect(view.register).not.toHaveBeenCalled();
  });

  it("neither shows nor drops the answers this browser kept", async () => {
    stubFetch();
    const kept = {
      schema: { selected: [0], declined: false, other: "half a thought" },
    };
    writeDraft(questionsDraftKey(42), kept);
    const view = renderFor(false);
    await view.findByText("Awaiting an answer");
    expect(view.queryByText("half a thought")).toBeNull();
    expect(optionRow(view, "New entity").hasAttribute("data-selected")).toBe(
      false,
    );
    view.unmount();
    expect(readDraft(questionsDraftKey(42))).toEqual(kept);

    const back = renderFor(true);
    await back.findByText("Awaiting your answer");
    expect(optionRow(back, "New entity").hasAttribute("data-selected")).toBe(
      true,
    );
    // Begun, it is in the reader's hands, until nothing is picked or written.
    const inHand = () => back.container.querySelector("[data-in-hand]");
    expect(inHand()).not.toBeNull();
    fireEvent.click(optionRow(back, "New entity"));
    await waitFor(() => expect(inHand()?.textContent).toContain("half a"));
    back.unmount();
    dropDraft(questionsDraftKey(42));
    const blank = renderFor(true);
    await blank.findByText("Awaiting your answer");
    expect(blank.container.querySelector("[data-in-hand]")).toBeNull();
  });

  it("shows the answer once there is one, as everybody sees it", async () => {
    stubFetch(answered);
    const view = renderFor(false);
    await view.findByText("Answered by");
    expect(view.queryByText("Awaiting an answer")).toBeNull();
    expect(answerRow(view, "Inline").hasAttribute("data-selected")).toBe(true);
    expect(descriptionsToggle(view)).toBeTruthy();
  });
});

describe("QuestionsCard's warning frame (T-889)", () => {
  it("draws the open box as orz's warning frame, its lid counting the questions", async () => {
    stubFetch();
    const view = renderCard();
    const title = await view.findByText("Awaiting your answer");
    const frame = title.closest('[data-slot="frame"]') as HTMLElement;
    expect(partOf(frame, "frame").intent).toBe("warning");
    const lid = title.closest('[data-slot="frame-bar"]') as HTMLElement;
    expect(partOf(lid, "frame-bar").side).toBe("top");
    expect(lid.textContent).toContain("Awaiting your answer · 2 questions");
  });

  it("counts a lone question in the singular", async () => {
    stubFetch(null, noDescriptions);
    const view = renderCard(noDescriptions);
    const title = await view.findByText("Awaiting your answer");
    expect(title.closest('[data-slot="frame-bar"]')?.textContent).toContain(
      "Awaiting your answer · 1 question",
    );
    expect(title.closest('[data-slot="frame-bar"]')?.textContent).not.toContain(
      "questions",
    );
  });

  it("says how many of several are answered once one is, a decline among them (T-1183)", async () => {
    stubFetch();
    const view = renderCard();
    await view.findByText("Awaiting your answer");
    const lid = view.getByRole("toolbar", { name: "Questions" });
    const count = within(lid).getByRole("status");
    expect(count.textContent).toBe("2 questions");

    fireEvent.click(optionButton(view, "dev"));
    expect(count.textContent).toBe("1 of 2 answered");
    fireEvent.click(optionButton(view, "prod"));
    expect(count.textContent).toBe("1 of 2 answered");
    fireEvent.click(view.getByRole("radio", { name: "Decline to answer" }));
    expect(count.textContent).toBe("2 of 2 answered");

    fireEvent.click(optionButton(view, "dev"));
    fireEvent.click(optionButton(view, "prod"));
    fireEvent.click(view.getByRole("radio", { name: "Decline to answer" }));
    expect(count.textContent).toBe("2 questions");
  });

  it("sets Skip before the submit on the frame's foot, and Skip asks first", async () => {
    stubFetch();
    const view = renderCard();
    await view.findByText("Awaiting your answer");

    const foot = view.container.querySelector(
      sel("orz-frame-bar--side-bottom"),
    ) as HTMLElement;
    const skip = within(foot).getByRole("button", {
      name: "Skip unanswered…",
    });
    const submit = within(foot).getByRole("button", {
      name: "Answer all to submit",
    });
    expect(
      skip.compareDocumentPosition(submit) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();

    fireEvent.click(skip);
    expect(await view.findByRole("dialog")).toBeTruthy();
  });
});

describe("QuestionsCard gated submit (T-517)", () => {
  it("reveals the first unanswered question when the gated submit is pressed", async () => {
    const posts = stubFetch();
    const view = renderCard();
    await view.findByText("Awaiting your answer");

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
    await view.findByText("Awaiting your answer");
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
    await view.findByText("Awaiting your answer");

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
    await view.findByText("Awaiting your answer");

    fireEvent.click(view.getByRole("button", { name: "Skip unanswered…" }));
    fireEvent.click(view.getByRole("button", { name: "Keep answering" }));

    await act(async () => {});
    expect(posts).toEqual([]);
    // The gate still holds and the force button remains.
    expect(submitButton(view).getAttribute("aria-disabled")).toBe("true");
    expect(view.getByRole("button", { name: "Skip unanswered…" })).toBeTruthy();
  });
});

describe("QuestionsCard controls (T-800)", () => {
  it("asks a single choice with radios and a multiple one with checkboxes", async () => {
    stubFetch();
    const view = renderCard();
    await view.findByText("Awaiting your answer");

    // Toggle buttons read as "toggle button" whichever kind of question
    // they answered; a radio group and checkboxes say how many may be picked.
    const single = view.container.querySelector(
      '[data-question-key="schema"]',
    ) as HTMLElement;
    const group = within(single).getByRole("radiogroup");
    expect(group.getAttribute("aria-labelledby")).toBeTruthy();
    expect(
      within(group)
        .getAllByRole("radio")
        .map((radio) => radio.getAttribute("aria-checked")),
    ).toEqual(["false", "false", "false"]);
    expect(within(single).getByRole("radio", { name: "New entity" })).toBe(
      optionButton(view, "New entity"),
    );

    const multiple = view.container.querySelector(
      '[data-question-key="scope"]',
    ) as HTMLElement;
    expect(within(multiple).queryByRole("radiogroup")).toBeNull();
    expect(
      within(multiple)
        .getAllByRole("checkbox")
        .map((box) => box.getAttribute("aria-checked")),
    ).toEqual(["false", "false", "false"]);
    expect(within(multiple).queryByRole("button", { pressed: false })).toBe(
      null,
    );
  });

  it("keeps Decline exclusive with the picks of a multiple choice", async () => {
    stubFetch();
    const view = renderCard();
    await view.findByText("Awaiting your answer");

    const scope = within(
      view.container.querySelector(
        '[data-question-key="scope"]',
      ) as HTMLElement,
    );
    const decline = scope.getByRole("checkbox", { name: "Decline to answer" });
    fireEvent.click(optionButton(view, "dev"));
    fireEvent.click(optionButton(view, "prod"));
    fireEvent.click(decline);
    expect(decline.getAttribute("aria-checked")).toBe("true");
    expect(optionButton(view, "dev").getAttribute("aria-checked")).toBe(
      "false",
    );
    expect(optionButton(view, "prod").getAttribute("aria-checked")).toBe(
      "false",
    );
    fireEvent.click(optionButton(view, "prod"));
    expect(decline.getAttribute("aria-checked")).toBe("false");
  });

  it("draws no label over the Other box, whose placeholder already names it (T-900)", async () => {
    stubFetch();
    const view = renderCard();
    await view.findByText("Awaiting your answer");

    expect(
      view.container.querySelectorAll(
        '[aria-label="Other / additional thoughts"]',
      ),
    ).toHaveLength(2);
    expect(view.queryAllByText("Other")).toHaveLength(0);
  });

  it("keeps the Other box one line high until it is entered, and open from then on (T-1183)", async () => {
    stubFetch();
    const view = renderCard();
    await view.findByText("Awaiting your answer");
    const look = await todouLook();
    const [first, second] = view.getAllByRole("textbox", {
      name: "Other / additional thoughts",
    });
    const box = (input = first) =>
      input?.closest(".todou-question-editor") as HTMLElement;
    const height = (input?: HTMLElement) =>
      look.on(box(input))["min-height"] ?? "none";
    expect(height()).toBe("none");

    act(() => first?.focus());
    expect(height()).not.toBe("none");
    expect(height(second)).toBe("none");
    // Left empty: closing now would move the option that is being pressed.
    act(() => first?.blur());
    fireEvent.click(optionButton(view, "dev"));
    expect(height()).not.toBe("none");
  });

  it("opens the Other box that comes with words in it (T-1183)", async () => {
    stubFetch();
    writeDraft(questionsDraftKey(42), {
      schema: { selected: [], declined: false, other: "a third way" },
    });
    const view = renderCard();
    await view.findByText("a third way");
    const boxes = view.container.querySelectorAll(".todou-question-editor");
    expect(
      [...boxes].map((box) =>
        box.classList.contains("todou-question-editor--entered"),
      ),
    ).toEqual([true, false]);
  });

  it("draws an answered card's unpicked options in the muted colour, unfaded", async () => {
    stubFetch(answered);
    const view = renderCard();
    await view.findByText("Answered by");

    fireEvent.click(descriptionsToggle(view));
    const look = await todouLook();
    const unpicked = answerRow(view, "New entity");
    expect(unpicked.hasAttribute("data-selected")).toBe(false);
    expect(look.on(unpicked).color).toBe("var(--orz-muted-foreground)");
    // Faded on top of the muted colour, these fell to about 3.5:1.
    const inside = [...unpicked.querySelectorAll("*")];
    expect(inside.length).toBeGreaterThan(4);
    for (const node of [unpicked, ...inside]) {
      const { color, opacity } = look.on(node);
      expect(opacity).toBeUndefined();
      expect([undefined, "inherit", "var(--orz-muted-foreground)"]).toContain(
        color,
      );
    }
    // The picked one takes the page's own ink, its description with it.
    const picked = answerRow(view, "Inline");
    const words = [...picked.querySelectorAll("*")].filter(
      (node) => node.closest("svg") === null,
    );
    expect(words.length).toBeGreaterThan(4);
    for (const node of [picked, ...words]) {
      expect([undefined, "inherit"]).toContain(look.on(node).color);
    }
  });
});

describe("QuestionsCard (answered)", () => {
  it("renders read-only results with no way back in", async () => {
    stubFetch(answered);
    const view = renderCard();

    await view.findByText("Answered by");
    expect(view.queryByText("Submit answers")).toBeNull();
    expect(view.queryByText("Awaiting your answer")).toBeNull();
    // In the row a picked answer has, with its check (T-1192).
    const declined = answerRow(view, "declined to answer");
    const picked = answerRow(view, "Inline");
    const shape = (row: HTMLElement) => [
      row.className,
      row.hasAttribute("data-selected"),
      row.querySelector(".lucide-check") !== null,
    ];
    expect(shape(declined)).toEqual(shape(picked));
    expect(shape(declined).slice(1)).toEqual([true, true]);
    expect(declined.querySelector(".lucide-circle-slash")).toBeTruthy();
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

    await view.findByText("Answered by");
    expect(
      view.queryByText("A clean row per record, plus a migration."),
    ).toBeNull();
    const toggle = descriptionsToggle(view);
    expect(toggle.textContent).toBe("Show option descriptions");
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    // A command of the lid's, beside who answered.
    expect(toggle.closest('[data-slot="frame-bar"]')).toBe(
      view.getByText("Answered by").closest('[data-slot="frame-bar"]'),
    );
  });

  it("keeps the picked option marked while descriptions are expanded", async () => {
    stubFetch(answered);
    const view = renderCard();

    await view.findByText("Answered by");
    const look = await todouLook();
    // The question that was answered; the one that was declined has its own.
    const within = (selector: string) => [
      ...(
        answerRow(view, "Inline").parentElement as HTMLElement
      ).querySelectorAll<HTMLElement>(selector),
    ];
    const picked = () => within("[data-selected]");
    const checks = () => within("svg.lucide-check");
    const isMarked = () => {
      expect(picked()).toHaveLength(1);
      expect(picked()[0].textContent).toContain("Inline");
      expect(look.on(picked()[0])).toMatchObject(look.words("bg-chosen"));
      expect(checks()).toHaveLength(1);
      expect(picked()[0].contains(checks()[0])).toBe(true);
      expect(look.on(checks()[0])).toMatchObject(
        look.words("size-4 text-primary-ink"),
      );
    };
    isMarked();

    fireEvent.click(descriptionsToggle(view));
    expect(
      view.getByText("No migration; queries can never filter on it."),
    ).toBeTruthy();
    // The unpicked option keeps its description too, just dimmed with the row.
    expect(
      view.getByText("A clean row per record, plus a migration."),
    ).toBeTruthy();
    isMarked();
    const toggle = descriptionsToggle(view);
    expect(toggle.textContent).toBe("Hide option descriptions");
    expect(toggle.getAttribute("aria-expanded")).toBe("true");

    fireEvent.click(toggle);
    expect(
      view.queryByText("No migration; queries can never filter on it."),
    ).toBeNull();
  });

  it("gives a fenced answer the whole row width", async () => {
    stubFetch(answeredWithFence);
    const view = renderCard();

    await view.findByText("Answered by");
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

    await view.findByText("Answered by");
    expect(
      view.queryByRole("button", { name: /option descriptions/ }),
    ).toBeNull();
  });

  it("says who answered and when on the lid, in a neutral frame (T-889)", async () => {
    stubFetch(answered);
    const view = renderCard();

    const lid = (await view.findByText("Answered by")).closest(
      '[data-slot="frame-bar"]',
    ) as HTMLElement;
    expect(partOf(lid, "frame-bar").side).toBe("top");
    // An answer given is history, not a status waiting on anyone.
    expect(
      partOf(lid.closest('[data-slot="frame"]'), "frame").intent,
    ).toBeUndefined();
    // Short of room the words are cut, by orz's toolbar, rather than wrapped.
    const words = lid.querySelector(
      '[data-slot="toolbar-item-text"]',
    ) as HTMLElement;
    expect(words.querySelector('a[href="/users/user"]')).not.toBeNull();
    expect(words.querySelector("time")?.textContent).toBe(
      formatTimestamp(answered.created_at),
    );
  });

  // Scoped to the lid, not the card: the answers below carry no chip today,
  // but a card-wide query would stop being about this one the moment they did.
  it("links the answerer, with a name a screen reader can read (T-391)", async () => {
    stubFetch(answered);
    const view = renderCard();

    const lid = (await view.findByText("Answered by")).closest(
      '[data-slot="frame-bar"]',
    ) as HTMLElement;
    const link = lid.querySelector('a[href^="/users/"]');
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

    const lid = (await view.findByText("Withdrawn by")).closest(
      '[data-slot="frame-bar"]',
    ) as HTMLElement;
    expect(lid.querySelector("time")?.textContent).toBe(
      formatTimestamp(withdrawal.created_at),
    );
    expect(
      partOf(lid.closest('[data-slot="frame"]'), "frame").intent,
    ).toBeUndefined();
    // The reason is literal: its ref, mention and emphasis stay text. Too long
    // for the lid, it closes the box's content instead.
    const reason = view.getByText(`— ${withdrawal.reason}`);
    expect(reason.children).toHaveLength(0);
    expect(lid.contains(reason)).toBe(false);
    expect(reason.closest('[data-slot="frame"]')).toBe(
      lid.closest('[data-slot="frame"]'),
    );
    expect(view.getByText("Where does the payload live?")).toBeTruthy();
    expect(view.queryByText("declined to answer")).toBeNull();
    expect(view.queryByText("Awaiting your answer")).toBeNull();
    expect(
      view.queryByRole("button", {
        name: /^(Submit answers|Answer all to submit|Skip unanswered…)$/,
      }),
    ).toBeNull();
    expect(view.getByText("Inline").closest("button")).toBeNull();
    // Nobody picked anything, so no option is marked picked, or dimmed for
    // not having been.
    for (const label of ["New entity", "Inline", "dev", "prod"]) {
      const row = answerRow(view, label);
      expect(row.hasAttribute("data-known")).toBe(false);
      expect(row.hasAttribute("data-selected")).toBe(false);
    }
    expect(descriptionsToggle(view).textContent).toBe(
      "Show option descriptions",
    );
  });

  /*
   * happy-dom can only pin the classes down. In a browser, before this the
   * lid's truncating text cut the chip and the chip's line put the words 0.8px
   * above the label of the button beside them; afterwards the words sat on the
   * label's baseline, and the lid kept its height (T-889).
   */
  it("keeps an agent's chip on the lid a line tall and inside the clip", async () => {
    const agent = {
      id: 2,
      login: "claude-agent",
      display_name: "Claude Agent",
      kind: "machine" as const,
      avatar_url: null,
      owner: { id: 1, login: "user" },
    };
    stubFetch(null, component, { ...withdrawal, actor: agent });
    const view = renderCard();

    const words = (await view.findByText("Withdrawn by")).closest(
      '[data-slot="toolbar-item-text"]',
    ) as HTMLElement;
    const classes = words.className.split(/\s+/);
    expect(classes).toContain("-my-1.5");
    expect(classes).toContain("py-1.5");
    const chip = words.querySelector('a[href="/users/claude-agent"]');
    const room = chip?.parentElement?.className.split(/\s+/);
    expect(room).toContain("h-lh");
    expect(room).toContain("me-1");
  });

  it("leaves as much room after a person's chip as after an agent's (T-1085)", async () => {
    stubFetch(null, component, withdrawal);
    const view = renderCard();

    const words = (await view.findByText("Withdrawn by")).closest(
      '[data-slot="toolbar-item-text"]',
    ) as HTMLElement;
    const chip = words.querySelector('a[href="/users/user"]');
    // Still a line tall, so the words keep the label's baseline.
    const room = chip?.parentElement?.className.split(/\s+/);
    expect(room).toContain("h-lh");
    expect(room).toContain("me-1");
  });
});

describe("QuestionsCard while the verdict is unknown (T-365)", () => {
  it("says nothing while /questions is still in flight", async () => {
    const stub = deferredFetch();
    const view = renderCard();

    // Neutral state: the questions are readable, but no "Awaiting your answer"
    // invitation and no submit — the answer status is not established yet.
    await view.findByText("Where does the payload live?");
    expect(view.queryByText("Awaiting your answer")).toBeNull();
    expect(view.queryByText("Submit answers")).toBeNull();

    await act(async () => stub.resolveGet(answered));
    await view.findByText("Answered by");
  });

  it("keeps a just-submitted answer while /questions catches up", async () => {
    const stub = deferredFetch();
    const view = renderCard();
    await view.findByText("Where does the payload live?");
    await act(async () => stub.resolveGet(null));
    await view.findByText("Awaiting your answer");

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
    await view.findByText("Answered by");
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

    const failure = await view.findByText("Couldn't load answer status.");
    expect(
      partOf(failure.closest('[role="status"]'), "load-failure").size,
    ).toBe("xs");
    expect(view.getByRole("button", { name: "Retry" })).toBeTruthy();
    // Inside the box whose verdict it could not load, not in its place.
    expect(
      view
        .getByText("Couldn't load answer status.")
        .closest('[data-slot="frame"]')
        ?.contains(view.getByText("Where does the payload live?")),
    ).toBe(true);
    // The query is still enabled here (the verdict is unknown), so the
    // retry is a real refetch, not a disabled control.
    failed = false;
    fireEvent.click(view.getByRole("button", { name: "Retry" }));
    await view.findByText("Answered by");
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
    await view.findByText("Awaiting your answer");
    expect(view.queryByRole("button", { name: POP_OUT })).toBeNull();
  });

  it("moves the form into the window and back, drafts intact", async () => {
    stubFetch();
    const pip = stubPip();
    const view = renderCard();
    await view.findByText("Awaiting your answer");

    fireEvent.click(optionButton(view, "Inline"));
    fireEvent.click(view.getByRole("button", { name: POP_OUT }));
    const inPip = within(pip.doc.body);
    await inPip.findByText("Awaiting your answer");

    // One form, and it is the window's: the page keeps only the placeholder.
    expect(view.queryByText("Awaiting your answer")).toBeNull();
    view.getByText("Answering in a floating window");
    expect(inPip.queryByRole("button", { name: POP_OUT })).toBeNull();
    expect(optionButton(inPip, "Inline").getAttribute("aria-checked")).toBe(
      "true",
    );

    // Answered inside the window, then the user closes it.
    fireEvent.click(optionButton(inPip, "dev"));
    act(() => {
      pip.win.dispatchEvent(new pip.win.Event("pagehide"));
    });
    await view.findByText("Awaiting your answer");
    expect(pip.doc.body.textContent).toBe("");
    expect(optionButton(view, "Inline").getAttribute("aria-checked")).toBe(
      "true",
    );
    expect(optionButton(view, "dev").getAttribute("aria-checked")).toBe("true");
  });

  it("Bring back closes the window", async () => {
    stubFetch();
    const pip = stubPip();
    const view = renderCard();
    await view.findByText("Awaiting your answer");

    fireEvent.click(view.getByRole("button", { name: POP_OUT }));
    await within(pip.doc.body).findByText("Awaiting your answer");
    fireEvent.click(view.getByRole("button", { name: "Bring back" }));

    await view.findByText("Awaiting your answer");
    expect(pip.close).toHaveBeenCalled();
  });

  it("leaves a warning frame on the page, Bring back on its lid", async () => {
    stubFetch();
    const pip = stubPip();
    const view = renderCard();
    await view.findByText("Awaiting your answer");

    fireEvent.click(view.getByRole("button", { name: POP_OUT }));
    await within(pip.doc.body).findByText("Awaiting your answer");
    const note = view.getByText("Answering in a floating window");
    const box = note.closest('[data-slot="frame"]') as HTMLElement;
    expect(partOf(box, "frame").intent).toBe("warning");
    // It and the form in the window are both the card, to whoever draws one.
    const form = pip.doc.querySelector('[data-slot="frame"]');
    for (const card of [box, form]) {
      expect(card?.classList).toContain("todou-questions-card");
    }
    const look = await todouLook();
    expect(look.on(note)).toMatchObject(look.words("font-medium"));
    const lid = note.closest('[data-slot="frame-bar"]') as HTMLElement;
    fireEvent.click(within(lid).getByRole("button", { name: "Bring back" }));
    await view.findByText("Awaiting your answer");
    expect(pip.close).toHaveBeenCalled();
  });

  it("opens the skip confirmation inside the window", async () => {
    stubFetch();
    const pip = stubPip();
    const view = renderCard();
    await view.findByText("Awaiting your answer");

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
    await view.findByText("Awaiting your answer");

    fireEvent.click(view.getByRole("button", { name: POP_OUT }));
    const inPip = within(pip.doc.body);
    await inPip.findByText("Awaiting your answer");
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
    await view.findByText("Answered by");
    expect(stub.posts).toHaveLength(1);
    expect(pip.close).toHaveBeenCalled();
    expect(view.queryByText("Answering in a floating window")).toBeNull();
  });
});

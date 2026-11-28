import { act, fireEvent, waitFor, within } from "@testing-library/react";
import type { QuestionsComponent, TimelineComment } from "@todou/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { QuestionsCard } from "../src/components/timeline/questions-card.tsx";
import {
  commentDraftKey,
  dropDraft,
  MAX_AGE,
  questionsDraftKey,
  readDraft,
  writeDraft,
} from "../src/lib/drafts.ts";
import { cmGetValue, cmSetValue } from "./cm.ts";
import {
  FakeIntersectionObserver,
  happyDom,
  ISSUE_ID,
  pageUser,
  renderIssuePage,
} from "./issue-page.tsx";
import { renderWithProviders } from "./render.tsx";

/**
 * Drafts kept across a reload (T-800) and the floating Comment button that
 * stands aside over an unanswered question.
 *
 * `localStorage` is a stand-in installed with `vi.stubGlobal`: on happy-dom a
 * spy on the real one, on the prototype or the instance, never fires. Keys
 * that are not drafts go through to the real storage, so the theme and the
 * router read what they always do.
 */
let stored: Map<string, string>;

function installStorage() {
  const real = globalThis.localStorage;
  stored = new Map();
  const mine = (key: string) => key.startsWith("todou:draft:");
  vi.stubGlobal("localStorage", {
    getItem: (key: string) =>
      mine(key) ? (stored.get(key) ?? null) : real.getItem(key),
    setItem: (key: string, value: string) =>
      mine(key) ? stored.set(key, value) : real.setItem(key, value),
    removeItem: (key: string) =>
      mine(key) ? stored.delete(key) : real.removeItem(key),
    clear: () => stored.clear(),
    key: (i: number) => real.key(i),
    get length() {
      return real.length;
    },
  });
}

const put = (key: string, value: unknown, at = Date.now()) =>
  stored.set(key, JSON.stringify({ v: 1, at, value }));

beforeEach(installStorage);

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
  FakeIntersectionObserver.all = [];
  happyDom.happyDOM.setViewport({ width: 1024 });
});

describe("lib/drafts", () => {
  it("reads back what it wrote", () => {
    writeDraft("todou:draft:v1:comment:1", "hello");
    expect(readDraft("todou:draft:v1:comment:1")).toBe("hello");
    dropDraft("todou:draft:v1:comment:1");
    expect(readDraft("todou:draft:v1:comment:1")).toBeNull();
  });

  it("forgets a draft nobody touched for longer than its age, on reading it", () => {
    const now = Date.now();
    put("todou:draft:v1:comment:1", "old", now - MAX_AGE - 1);
    put("todou:draft:v1:comment:2", "recent", now - MAX_AGE + 60_000);
    expect(readDraft("todou:draft:v1:comment:1", now)).toBeNull();
    expect(stored.has("todou:draft:v1:comment:1")).toBe(false);
    expect(readDraft("todou:draft:v1:comment:2", now)).toBe("recent");
  });

  it("takes a value it cannot read for no draft, and removes it", () => {
    stored.set("todou:draft:v1:comment:1", "{not json");
    stored.set("todou:draft:v1:comment:2", JSON.stringify({ value: "x" }));
    expect(readDraft("todou:draft:v1:comment:1")).toBeNull();
    expect(readDraft("todou:draft:v1:comment:2")).toBeNull();
    expect(stored.size).toBe(0);
  });

  it("does nothing, and throws nothing, without a storage", () => {
    vi.stubGlobal("localStorage", undefined);
    expect(() => writeDraft("todou:draft:v1:comment:1", "x")).not.toThrow();
    expect(readDraft("todou:draft:v1:comment:1")).toBeNull();
    expect(() => dropDraft("todou:draft:v1:comment:1")).not.toThrow();
  });

  it("does nothing, and throws nothing, with a storage that refuses", () => {
    const refuse = () => {
      throw new Error("denied");
    };
    vi.stubGlobal("localStorage", {
      getItem: refuse,
      setItem: refuse,
      removeItem: refuse,
    });
    expect(() => writeDraft("todou:draft:v1:comment:1", "x")).not.toThrow();
    expect(readDraft("todou:draft:v1:comment:1")).toBeNull();
    expect(() => dropDraft("todou:draft:v1:comment:1")).not.toThrow();
  });
});

const QUESTIONS: QuestionsComponent = {
  type: "questions",
  questions: [
    {
      key: "scope",
      question: "Which environments?",
      multiple: true,
      options: [{ label: "dev" }, { label: "prod" }],
    },
  ],
};

const questionComment: TimelineComment = {
  type: "comment",
  id: 42,
  author: pageUser,
  body: "Before I start:",
  component: QUESTIONS,
  created_at: "2026-09-08T10:00:00Z",
  edited_at: null,
  resolved_at: null,
  hidden_at: null,
  agent_context: null,
};

const questionsItem = (answer: unknown) => ({
  comment_id: 42,
  author: pageUser,
  created_at: "2026-09-08T10:00:00Z",
  questions: QUESTIONS.questions,
  answer,
  withdrawal: null,
});

const ANSWER = {
  event_id: 7,
  actor: pageUser,
  created_at: "2026-09-08T11:00:00Z",
  answers: [
    {
      key: "scope",
      selected: [{ index: 1, label: "prod" }],
      other: null,
      declined: false,
    },
  ],
};

function stubQuestions(answer: unknown) {
  vi.stubGlobal("fetch", async (input: unknown) => {
    const url = String(input);
    if (url.includes("/questions")) {
      return Response.json({
        items: [questionsItem(answer)],
        open: answer === null ? 1 : 0,
      });
    }
    throw new Error(`unexpected fetch: ${url}`);
  });
}

const renderCard = () =>
  renderWithProviders(
    <QuestionsCard
      slug="p"
      issueNumber={7}
      commentId={42}
      component={QUESTIONS}
    />,
  );

const checkbox = (view: ReturnType<typeof renderCard>, name: string) =>
  view.getByRole("checkbox", { name });

describe("a question card's unsubmitted answers", () => {
  it("are kept a moment after a pick, and picked again on the next visit", async () => {
    stubQuestions(null);
    const first = renderCard();
    await first.findByText("awaiting answer");
    fireEvent.click(checkbox(first, "prod"));
    await waitFor(
      () =>
        expect(readDraft(questionsDraftKey(42))).toEqual({
          scope: { selected: [1], declined: false, other: "" },
        }),
      { timeout: 2000 },
    );
    first.unmount();

    const second = renderCard();
    await second.findByText("awaiting answer");
    expect(checkbox(second, "prod").getAttribute("aria-checked")).toBe("true");
    expect(checkbox(second, "dev").getAttribute("aria-checked")).toBe("false");
  });

  it("are thrown away, not shown, once somebody has answered", async () => {
    put(questionsDraftKey(42), {
      scope: { selected: [0], declined: false, other: "my take" },
    });
    stubQuestions(ANSWER);
    const view = renderCard();
    await view.findByText("answered by");
    await waitFor(() => expect(stored.has(questionsDraftKey(42))).toBe(false));
    expect(view.queryByText("my take")).toBeNull();
  });
});

describe("the comment box's draft, on the issue page", () => {
  it("comes back on the next visit, opened, without files that were only staged", async () => {
    put(
      commentDraftKey(ISSUE_ID),
      "half a thought ![shot.png](staged:1-abc) and the rest",
    );
    const view = renderIssuePage(1280);
    const box = await view.findByLabelText(
      "Write a comment",
      {},
      {
        timeout: 5000,
      },
    );
    const composer = box.closest("form")?.parentElement as HTMLElement;
    await waitFor(() =>
      expect(cmGetValue(composer)).toBe("half a thought and the rest"),
    );
    // A box holding a draft is open: its buttons are there unasked.
    expect(composer.hasAttribute("data-collapsed")).toBe(false);
  });

  it("is written while typing and gone once sent", async () => {
    const view = renderIssuePage(1280);
    const box = await view.findByLabelText(
      "Write a comment",
      {},
      {
        timeout: 5000,
      },
    );
    const composer = box.closest("form")?.parentElement as HTMLElement;
    cmSetValue(composer, "something to say");
    await waitFor(
      () =>
        expect(readDraft(commentDraftKey(ISSUE_ID))).toBe("something to say"),
      { timeout: 2000 },
    );
    fireEvent.click(within(composer).getByRole("button", { name: /Comment/ }));
    await waitFor(() =>
      expect(stored.has(commentDraftKey(ISSUE_ID))).toBe(false),
    );
  });
});

describe("the floating Comment button over an unanswered question", () => {
  const openCard = async (view: ReturnType<typeof renderIssuePage>) => {
    const badge = await view.findByText(
      "awaiting answer",
      {},
      {
        timeout: 5000,
      },
    );
    return badge.closest('[data-purpose="panel"]') as HTMLElement;
  };
  const opener = () =>
    document.querySelector("[data-composer-opener]")
      ?.parentElement as HTMLElement;

  it("stands aside while the question is on screen, and comes back after", async () => {
    vi.stubGlobal("IntersectionObserver", FakeIntersectionObserver);
    const view = renderIssuePage(390, {
      items: [questionComment],
      questions: { items: [questionsItem(null)], open: 1 },
    });
    const card = await openCard(view);
    await waitFor(() => expect(opener()).toBeTruthy());
    expect(opener().getAttribute("data-state")).toBe("shown");

    act(() => FakeIntersectionObserver.setOnScreen(card, true));
    expect(opener().getAttribute("data-state")).toBe("hidden");
    expect(opener().hasAttribute("inert")).toBe(true);

    act(() => FakeIntersectionObserver.setOnScreen(card, false));
    expect(opener().getAttribute("data-state")).toBe("shown");
    expect(opener().hasAttribute("inert")).toBe(false);
  });

  it("pays no attention to a question that is already answered", async () => {
    vi.stubGlobal("IntersectionObserver", FakeIntersectionObserver);
    const view = renderIssuePage(390, {
      items: [questionComment],
      questions: { items: [questionsItem(ANSWER)], open: 0 },
    });
    const answered = (
      await view.findByText("answered by", {}, { timeout: 5000 })
    ).closest('[data-purpose="panel"]') as HTMLElement;
    await waitFor(() => expect(opener()).toBeTruthy());
    expect(
      FakeIntersectionObserver.all.some((o) => o.watched.has(answered)),
    ).toBe(false);
    act(() => FakeIntersectionObserver.setOnScreen(answered, true));
    expect(opener().getAttribute("data-state")).toBe("shown");
  });
});

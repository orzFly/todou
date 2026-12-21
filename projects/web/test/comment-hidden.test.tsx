import { readPart } from "@orz/ui/names";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import type {
  CommentComponent,
  Issue,
  IssueQuestionsItem,
  TimelineComment,
  TimelineItem,
  TimelinePage,
} from "@todou/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import { IssueReturnRow } from "../src/components/issue/issue-return-row.tsx";
import { CommentItem } from "../src/components/timeline/comment-item.tsx";
import { groupTimeline } from "../src/components/timeline/group-events.ts";
import { RevealAllEye } from "../src/components/timeline/reveal-all-eye.tsx";
import { RevealedRunsProvider } from "../src/components/timeline/revealed-runs.tsx";
import { Timeline } from "../src/components/timeline/timeline.tsx";
import { TimelineDivider } from "../src/components/timeline/timeline-divider.tsx";
import { renderWithProviders, testQueryClient } from "./render.tsx";

vi.mock("sonner", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() }),
}));
const { toast } = await import("sonner");

/**
 * Hidden comments on the web (T-281): the placeholder, the four entries that
 * open one, and the two controls on a comment's own header.
 */

const author = {
  id: 1,
  login: "alice",
  display_name: "Alice",
  kind: "human" as const,
  avatar_url: null,
  owner: null,
};

const comment = (
  id: number,
  over: {
    hidden?: boolean;
    body?: string;
    component?: CommentComponent;
    resolved?: boolean;
    kind?: "comment" | "action";
  } = {},
): TimelineComment => ({
  type: "comment",
  id,
  author,
  body: over.body ?? `body ${id}`,
  component: over.component ?? null,
  ...(over.kind === undefined ? {} : { kind: over.kind }),
  created_at: "2026-09-08T10:00:00Z",
  edited_at: null,
  resolved_at: over.resolved === true ? "2026-09-08T10:45:00Z" : null,
  hidden_at: over.hidden === true ? "2026-09-08T11:00:00Z" : null,
  agent_context: null,
});

const asking = (count: number): CommentComponent => ({
  type: "questions",
  questions: Array.from({ length: count }, (_, at) => ({
    key: `q${at + 1}`,
    multiple: false,
    question: `Question ${at + 1}?`,
    options: [{ label: "Yes" }, { label: "No" }],
  })),
});

const ANNOTATION: CommentComponent = {
  type: "spec_comment",
  anchor: {
    path: "design.md",
    version: 1,
    line_start: 4,
    line_end: 4,
    col_start: null,
    col_end: null,
    quote: "a sentence",
  },
};

/** The `/questions` entry for comment 101, settled one way or not at all. */
const questionsItem = (
  settled: "answer" | "withdrawal" | null,
): IssueQuestionsItem => {
  const record = {
    event_id: 900,
    actor: author,
    created_at: "2026-09-08T10:40:00Z",
  };
  return {
    comment_id: 101,
    author,
    created_at: "2026-09-08T10:00:00Z",
    // Nothing reads them back: the card draws the comment's own component.
    questions: [],
    answer: settled === "answer" ? { ...record, answers: [] } : null,
    withdrawal: settled === "withdrawal" ? { ...record, reason: null } : null,
  };
};

const event = (id: number): TimelineItem => ({
  type: "event",
  id,
  event_type: "opened",
  actor: author,
  payload: {},
  created_at: "2026-09-08T10:30:00Z",
  agent_context: null,
});

const ISSUE: Issue = {
  id: 11,
  number: 7,
  title: "Fix the potato",
  body_preview: null,
  body: "",
  status: {
    id: 1,
    name: "Todo",
    category: "open",
    color: "#6b7280",
    position: 0,
    is_default: true,
    remind_once: false,
  },
  author,
  assignees: [],
  labels: [],
  created_at: "2026-09-08T09:00:00Z",
  updated_at: "2026-09-08T09:00:00Z",
  body_edited_at: null,
  open_questions: 0,
  spec_version: null,
  spec_review_status: null,
  spec_unresolved_comments: 0,
  deleted_at: null,
  deleted_by: null,
  unread: false,
  unread_comments: 0,
  unblocked: false,
  spec_review_reminded: false,
  questions_reminded: false,
  muted: null,
  blocked_by: [],
  blocks: [],
  moves: [],
};

type Call = { url: string; method?: string; body?: string };

/**
 * What `/questions` answers: the entries it lists, or a failure. The default
 * lists nothing, which settles nothing — a question comment reads as open.
 */
type QuestionsReply = IssueQuestionsItem[] | "fail";

/**
 * One timeline page per request, so the whole card arrives at once and the
 * fold block never appears — the two collapses are independent, and only the
 * hidden one is under test here.
 *
 * A hide or unhide lands in that page, so the refetch it triggers reads the
 * comment the way the server would hand it back.
 */
function stubFetch(
  items: TimelineItem[],
  total = items.length,
  questions: QuestionsReply = [],
): Call[] {
  const calls: Call[] = [];
  const page: TimelinePage = {
    items,
    prev_cursor: null,
    next_cursor: "c1",
    total_count: total,
  };
  vi.stubGlobal("fetch", (async (input: unknown, init?: RequestInit) => {
    const url = String(input);
    const body = init?.body === undefined ? undefined : String(init.body);
    calls.push({ url, method: init?.method, body });
    if (init?.method === "DELETE") return new Response(null, { status: 204 });
    if (url.includes("/questions") && questions === "fail") {
      return new Response(
        JSON.stringify({ error: { code: "internal", message: "boom" } }),
        { status: 500, headers: { "content-type": "application/json" } },
      );
    }
    if (url.includes("/comments/hide") && body !== undefined) {
      const write = JSON.parse(body) as {
        hidden: boolean;
        comment_ids: number[];
      };
      page.items = page.items.map((item) =>
        item.type === "comment" && write.comment_ids.includes(item.id)
          ? { ...item, hidden_at: write.hidden ? "2026-09-08T12:00:00Z" : null }
          : item,
      );
    }
    return new Response(JSON.stringify(replyFor(url, page, questions)), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch);
  return calls;
}

/** Everything a mounted comment and timeline read on the way to rendering. */
function replyFor(
  url: string,
  page: TimelinePage,
  questions: QuestionsReply,
): unknown {
  if (url.includes("/questions")) {
    const items = questions === "fail" ? [] : questions;
    return { items, open: 0 };
  }
  if (url.includes("/timeline")) return page;
  if (url.includes("/comments/hide")) return { hidden: [101], unchanged: [] };
  if (url.includes("/references/config")) {
    return { format: { prefix: "T", history: [] }, autolinks: [] };
  }
  if (url.includes("/reference-directory")) {
    return { entries: [], contested: [], slug_entries: [] };
  }
  if (url.endsWith("/api/projects")) return [];
  if (url.includes("/labels") || url.includes("/statuses")) return [];
  if (url.includes("/members")) return [];
  if (url.includes("/attachments")) return [];
  return ISSUE;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.mocked(toast).mockClear();
  vi.mocked(toast.error).mockClear();
});

/** The page as far as hiding is concerned: the bar, the rule, the timeline. */
function renderPage(items: TimelineItem[], hash = "") {
  const calls = stubFetch(items);
  const view = renderWithProviders(
    <RevealedRunsProvider card="p/7">
      <IssueReturnRow
        slug="p"
        issue={ISSUE}
        watchTarget={{ current: null }}
        mirror={<RevealAllEye />}
      />
      <TimelineDivider />
      <Timeline
        slug="p"
        issueNumber={7}
        pendingComments={[]}
        viewer={{ id: 1, isAdmin: false, role: "writer" }}
      />
    </RevealedRunsProvider>,
    testQueryClient(),
    { initialEntry: `/${hash}` },
  );
  return { ...view, calls };
}

const timelineCalls = (calls: Call[]) =>
  calls.filter((c) => c.url.includes("/timeline"));

describe("grouping hidden runs", () => {
  it("folds adjacent hidden comments and lets anything else break the run", () => {
    const units = groupTimeline([
      comment(101, { hidden: true }),
      comment(102, { hidden: true }),
      event(500),
      comment(103, { hidden: true }),
      comment(104),
    ]);
    expect(units.map((u) => u.kind)).toEqual([
      "hidden",
      "item",
      "hidden",
      "item",
    ]);
    expect(units[0]?.kind === "hidden" && units[0].comments.length).toBe(2);
    expect(units[2]?.kind === "hidden" && units[2].comments.length).toBe(1);
  });

  it("passes a revealed run through as ordinary items", () => {
    const items = [
      comment(101, { hidden: true }),
      comment(102, { hidden: true }),
      comment(103, { hidden: true }),
    ];
    // One run of three, keyed by its first comment.
    expect(groupTimeline(items, (key) => key === "hidden-101")).toEqual([
      { kind: "item", item: items[0] },
      { kind: "item", item: items[1] },
      { kind: "item", item: items[2] },
    ]);
  });

  it("reads a missing hidden_at as visible, not as hidden", () => {
    // Responses are cast, not parsed: a server predating T-281 sends no such
    // key, and every one of its comments must still render.
    const legacy = { ...comment(101) } as Record<string, unknown>;
    delete legacy.hidden_at;
    const units = groupTimeline([legacy as unknown as TimelineItem]);
    expect(units.map((u) => u.kind)).toEqual(["item"]);
  });
});

describe("the placeholder and the reveal entries", () => {
  it("renders one block per run and opens it without a request", async () => {
    const view = renderPage([
      comment(101, { hidden: true }),
      comment(102, { hidden: true }),
      event(500),
      comment(103, { hidden: true }),
      comment(104),
    ]);
    const blocks = await waitFor(() => {
      const found = view.container.querySelectorAll(
        "[data-testid='hidden-block']",
      );
      expect(found).toHaveLength(2);
      return found;
    });
    expect(blocks[0]?.textContent).toContain("2 hidden comments");
    expect(blocks[1]?.textContent).toContain("1 hidden comment");
    expect(view.queryByText("body 101")).toBeNull();

    const before = timelineCalls(view.calls).length;
    fireEvent.click(blocks[0]?.querySelector("button") as HTMLButtonElement);
    await waitFor(() => expect(view.getByText("body 101")).toBeTruthy());
    expect(view.getByText("body 102")).toBeTruthy();
    // Revealing is a view change; the bodies were already in hand.
    expect(timelineCalls(view.calls)).toHaveLength(before);
    // One-way: that placeholder is gone, the other stays.
    expect(
      view.container.querySelectorAll("[data-testid='hidden-block']"),
    ).toHaveLength(1);
  });

  it("asks the server for the bodies up front", async () => {
    const view = renderPage([comment(101, { hidden: true })]);
    await waitFor(() =>
      expect(timelineCalls(view.calls).length).toBeGreaterThan(0),
    );
    for (const call of timelineCalls(view.calls)) {
      expect(call.url).toContain("include_hidden=true");
    }
  });

  it("counts the card's hidden comments in the section rule and the bar", async () => {
    const view = renderPage([
      comment(101, { hidden: true }),
      event(500),
      comment(102, { hidden: true }),
      comment(103),
    ]);
    const rule = await waitFor(() => {
      const el = view.container.querySelector(
        "[data-testid='timeline-divider']",
      );
      expect(el).not.toBeNull();
      return el as HTMLElement;
    });
    expect(rule.textContent).toContain("timeline · 2 hidden comments");
    expect(view.getByTestId("reveal-all-eye").textContent).toContain("2");
  });

  it("keeps both out of the way on a card that hides nothing", async () => {
    const view = renderPage([comment(101), comment(102)]);
    await waitFor(() => expect(view.getByText("body 101")).toBeTruthy());
    expect(
      view.container.querySelector("[data-testid='timeline-divider']"),
    ).toBeNull();
    expect(view.queryByTestId("reveal-all-eye")).toBeNull();
  });

  it("opens every run from the section rule", async () => {
    const view = renderPage([
      comment(101, { hidden: true }),
      event(500),
      comment(102, { hidden: true }),
    ]);
    const rule = await waitFor(() =>
      view.getByRole("button", { name: "Reveal all" }),
    );
    fireEvent.click(rule);
    await waitFor(() => expect(view.getByText("body 101")).toBeTruthy());
    expect(view.getByText("body 102")).toBeTruthy();
    expect(
      view.container.querySelectorAll("[data-testid='hidden-block']"),
    ).toHaveLength(0);
  });

  it("opens every run from the bar without scrolling to the top", async () => {
    const view = renderPage([
      comment(101, { hidden: true }),
      event(500),
      comment(102, { hidden: true }),
    ]);
    const eye = await waitFor(() => view.getByTestId("reveal-all-eye"));
    const scrolled: unknown[] = [];
    vi.spyOn(window, "scrollTo").mockImplementation((...args: unknown[]) => {
      scrolled.push(args);
    });

    fireEvent.click(eye);
    await waitFor(() => expect(view.getByText("body 101")).toBeTruthy());
    expect(view.getByText("body 102")).toBeTruthy();
    // The whole bar scrolls the page up when clicked; this button must not.
    expect(scrolled).toEqual([]);
  });
});

describe("a #comment anchor landing in a hidden run", () => {
  it("opens the run holding it and centers the target", async () => {
    const centered: unknown[] = [];
    Element.prototype.scrollIntoView = function scrollIntoView(
      this: Element,
      ...args: unknown[]
    ) {
      centered.push({ id: this.id, args });
    } as typeof Element.prototype.scrollIntoView;

    const view = renderPage(
      [
        comment(101, { hidden: true }),
        comment(102, { hidden: true }),
        comment(103),
      ],
      "#comment-102",
    );

    // The body appearing at all is the reveal: nothing else opens that run.
    await waitFor(() => expect(view.getByText("body 102")).toBeTruthy());
    await waitFor(() => {
      const target = view.container.querySelector("#comment-102");
      expect(target).not.toBeNull();
      expect(
        centered.some((c) => (c as { id: string }).id === "comment-102"),
      ).toBe(true);
    });
  });

  it("chains the paging gap and the run when the target is behind both", async () => {
    Element.prototype.scrollIntoView =
      (() => {}) as typeof Element.prototype.scrollIntoView;
    // The target is neither loaded nor visible: the gap has to be expanded
    // first, which turns it into a placeholder, which then has to be opened.
    const tail: TimelinePage = {
      items: [comment(200)],
      prev_cursor: "P",
      next_cursor: "c1",
      total_count: 5,
    };
    const pages: Record<string, TimelinePage> = {
      tail,
      head: {
        items: [comment(101)],
        prev_cursor: null,
        next_cursor: "h1",
        total_count: 5,
      },
      "after=h1": {
        items: [comment(102, { hidden: true }), comment(103, { hidden: true })],
        prev_cursor: null,
        next_cursor: "h2",
        total_count: 5,
      },
    };
    vi.stubGlobal("fetch", (async (input: unknown) => {
      const url = String(input);
      const key = !url.includes("/timeline")
        ? null
        : url.includes("after=h1")
          ? "after=h1"
          : url.includes("last=1")
            ? "tail"
            : "head";
      const body = key === null ? replyFor(url, tail, []) : pages[key];
      return new Response(JSON.stringify(body), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }) as typeof fetch);

    const view = renderWithProviders(
      <RevealedRunsProvider card="p/7">
        <Timeline
          slug="p"
          issueNumber={7}
          pendingComments={[]}
          viewer={{ id: 1, isAdmin: false, role: "writer" }}
        />
      </RevealedRunsProvider>,
      testQueryClient(),
      { initialEntry: "/#comment-102" },
    );

    await waitFor(() => expect(view.getByText("body 102")).toBeTruthy());
    expect(view.container.querySelector("#comment-102")).not.toBeNull();
  });
});

describe("an anchor landing against the page's overlays (T-299)", () => {
  // A 1280×800 card page: shell header 57 + floating bar 40 + 8 of breathing
  // room above, collapsed composer 93 below.
  const INSETS = { top: 105, bottom: 93 };
  const stripHeight = () => window.innerHeight - INSETS.top - INSETS.bottom;

  afterEach(() => {
    vi.restoreAllMocks();
    document.documentElement.style.removeProperty("scroll-padding-top");
    document.documentElement.style.removeProperty("scroll-padding-bottom");
  });

  /**
   * How the anchor lands on a target of `height`. happy-dom has no layout
   * engine, so the alignment `scrollIntoView` is asked for is the only part of
   * the landing observable here — the geometry it produces is measured in a
   * browser instead.
   */
  async function landOn(height: number): Promise<ScrollIntoViewOptions[]> {
    document.documentElement.style.scrollPaddingTop = `${INSETS.top}px`;
    document.documentElement.style.scrollPaddingBottom = `${INSETS.bottom}px`;
    const landings: ScrollIntoViewOptions[] = [];
    vi.spyOn(Element.prototype, "scrollIntoView").mockImplementation(function (
      this: Element,
      options?: boolean | ScrollIntoViewOptions,
    ) {
      if (this.id === "comment-102" && typeof options === "object") {
        landings.push(options);
      }
    });
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(
      function (this: Element) {
        const own = this.id === "comment-102" ? height : 0;
        return {
          x: 0,
          y: 0,
          top: 0,
          left: 0,
          right: 0,
          bottom: own,
          width: 0,
          height: own,
        } as DOMRect;
      },
    );

    const view = renderPage(
      [comment(101), comment(102), comment(103)],
      "#comment-102",
    );
    await waitFor(() =>
      expect(view.container.querySelector("#comment-102")).not.toBeNull(),
    );
    await waitFor(() => expect(landings.length).toBeGreaterThan(0));
    return landings;
  }

  it("tops-aligns a comment taller than the strip", async () => {
    const landings = await landOn(stripHeight() + 1);
    expect(landings.at(-1)?.block).toBe("start");
  });

  it("centres a comment the strip has room for", async () => {
    const landings = await landOn(80);
    expect(landings.at(-1)?.block).toBe("center");
  });
});

describe("a comment's own hide controls", () => {
  const render = (
    over: { hidden?: boolean },
    role: "reader" | "reporter" | "writer",
  ) => {
    const calls = stubFetch([]);
    const view = renderWithProviders(
      <CommentItem
        slug="p"
        issueNumber={7}
        comment={comment(101, over)}
        viewer={{ id: 1, isAdmin: false, role }}
      />,
      testQueryClient(),
    );
    return { ...view, calls };
  };

  it("shows the crossed-out eye on a hidden comment", async () => {
    const view = render({ hidden: true }, "writer");
    expect(
      await view.findByRole("button", { name: "unhide comment" }),
    ).toBeTruthy();
  });

  it("shows no such button on a comment nobody hid", async () => {
    const view = render({}, "writer");
    // Scoped to this render: the queries default to document.body, which a
    // sibling case's still-mounted tree would answer from.
    await waitFor(() =>
      expect(
        within(view.container).getByRole("button", {
          name: "comment actions",
        }),
      ).toBeTruthy(),
    );
    expect(
      within(view.container).queryByRole("button", { name: "unhide comment" }),
    ).toBeNull();
  });

  it("unhides for everyone when that button is pressed", async () => {
    const view = render({ hidden: true }, "writer");
    const button = await view.findByRole("button", { name: "unhide comment" });
    fireEvent.click(button);

    const write = await waitFor(() => {
      const call = view.calls.find((c) => c.url.includes("/comments/hide"));
      expect(call).toBeDefined();
      return call as Call;
    });
    expect(write.method).toBe("POST");
    expect(JSON.parse(write.body ?? "{}")).toEqual({
      hidden: false,
      comment_ids: [101],
    });
  });

  it("leaves the button as a mark for a reader who may not write", async () => {
    const view = render({ hidden: true }, "reader");
    const button = await view.findByRole("button", { name: "unhide comment" });
    expect(button.hasAttribute("disabled")).toBe(true);
    fireEvent.click(button);
    expect(view.calls.filter((c) => c.url.includes("/hide"))).toEqual([]);
  });

  /** Radix opens on pointerdown, not on click. */
  const openMenu = async (view: ReturnType<typeof render>) => {
    const trigger = await waitFor(() =>
      within(view.container).getByRole("button", { name: "comment actions" }),
    );
    fireEvent.pointerDown(trigger, { button: 0, pointerType: "mouse" });
    await waitFor(() => expect(screen.getByRole("menu")).toBeTruthy());
    return trigger;
  };

  it("offers Hide in the menu to a writer", async () => {
    const view = render({}, "writer");
    await openMenu(view);
    expect(screen.getByRole("menuitem", { name: /Hide comment/ })).toBeTruthy();
  });

  it("offers a reporter Delete but not Hide", async () => {
    // A reporter authoring their own comment still gets Edit and Delete —
    // hiding is the one entry the role decides.
    const view = render({}, "reporter");
    await openMenu(view);
    expect(
      screen.getByRole("menuitem", { name: /Delete comment/ }),
    ).toBeTruthy();
    expect(screen.queryByRole("menuitem", { name: /Hide comment/ })).toBeNull();
  });

  it("hides for everyone from the menu", async () => {
    const view = render({}, "writer");
    await openMenu(view);
    fireEvent.click(screen.getByRole("menuitem", { name: /Hide comment/ }));

    const write = await waitFor(() => {
      const call = view.calls.find((c) => c.url.includes("/comments/hide"));
      expect(call).toBeDefined();
      return call as Call;
    });
    expect(JSON.parse(write.body ?? "{}")).toEqual({
      hidden: true,
      comment_ids: [101],
    });
  });

  it("confirms a delete, points at Hide, and hands focus back", async () => {
    const view = render({}, "writer");
    const trigger = await openMenu(view);
    fireEvent.click(screen.getByRole("menuitem", { name: /Delete comment/ }));

    const dialog = await screen.findByText(/cannot be brought back/);
    expect(dialog.textContent).toContain("Hide");
    // Nothing is written until the dialog is confirmed.
    expect(view.calls.filter((c) => c.method === "DELETE")).toEqual([]);

    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    // Radix restores focus to the menu item, which is gone — the component
    // puts it back on the trigger a frame later.
    await waitFor(() => expect(document.activeElement).toBe(trigger));
  });
});

/**
 * A hide that settles something cannot be taken back by unhiding, so it asks
 * first; every other hide happens at once and offers Undo (T-858, after the
 * orz rule T-799 q7 chose).
 */
describe("what a hide settles, and the way back", () => {
  const mount = (
    over: Parameters<typeof comment>[1],
    questions: QuestionsReply = [],
  ) => {
    const calls = stubFetch([], 0, questions);
    const view = renderWithProviders(
      <CommentItem
        slug="p"
        issueNumber={7}
        comment={comment(101, over)}
        viewer={{ id: 1, isAdmin: false, role: "writer" }}
      />,
      testQueryClient(),
    );
    return { ...view, calls };
  };

  const hideWrites = (calls: Call[]) =>
    calls
      .filter((c) => c.url.includes("/comments/hide"))
      .map((c) => JSON.parse(c.body ?? "{}"));

  /** Radix opens on pointerdown, not on click. */
  const openMenu = async (
    view: ReturnType<typeof mount>,
    label = "comment actions",
  ) => {
    const trigger = await waitFor(() =>
      within(view.container).getByRole("button", { name: label }),
    );
    fireEvent.pointerDown(trigger, { button: 0, pointerType: "mouse" });
    await waitFor(() => expect(screen.getByRole("menu")).toBeTruthy());
    return trigger;
  };

  /** Exact names: a pattern would take `Hide comment` for `Hide comment…`. */
  const menuItem = (name: string) => screen.getByRole("menuitem", { name });

  const confirmBox = () => within(screen.getByRole("dialog"));

  /** The toast a direct hide raised, and its action. */
  const undoToast = async (message: string) => {
    const call = await waitFor(() => {
      const found = vi
        .mocked(toast)
        .mock.calls.find(([text]) => text === message);
      expect(found).toBeDefined();
      return found;
    });
    const options = call?.[1] as {
      action: { label: string; onClick: () => void };
    };
    return options.action;
  };

  it("asks before hiding unanswered questions, and Cancel writes nothing", async () => {
    const view = mount({ component: asking(3) });
    const trigger = await openMenu(view);
    fireEvent.click(menuItem("Hide comment…"));

    const box = confirmBox();
    expect(
      box.getByRole("heading", {
        name: "Hide this comment and decline its 3 questions?",
      }),
    ).toBeTruthy();
    expect(
      box.getByText(
        "Unhiding brings back only the comment: answers cannot be changed afterwards.",
      ),
    ).toBeTruthy();
    const confirm = box.getByRole("button", { name: "Hide and decline" });
    expect(readPart(confirm, "button")?.variant).toBe("destructive");
    expect(hideWrites(view.calls)).toEqual([]);

    fireEvent.click(box.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(trigger));
    expect(hideWrites(view.calls)).toEqual([]);
  });

  it("hides the questions comment once confirmed, with no Undo", async () => {
    const view = mount({ component: asking(3) });
    await openMenu(view);
    fireEvent.click(menuItem("Hide comment…"));
    fireEvent.click(
      confirmBox().getByRole("button", { name: "Hide and decline" }),
    );

    await waitFor(() =>
      expect(hideWrites(view.calls)).toEqual([
        { hidden: true, comment_ids: [101] },
      ]),
    );
    // Closed on success, which is after onSuccess had its chance to toast.
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(toast).not.toHaveBeenCalled();
  });

  it("counts a single question in the singular", async () => {
    const view = mount({ component: asking(1) });
    await openMenu(view);
    fireEvent.click(menuItem("Hide comment…"));
    expect(
      confirmBox().getByRole("heading", {
        name: "Hide this comment and decline its 1 question?",
      }),
    ).toBeTruthy();
  });

  it("asks when /questions cannot say whether they were answered", async () => {
    const view = mount({ component: asking(2) }, "fail");
    await waitFor(() =>
      expect(view.calls.some((c) => c.url.includes("/questions"))).toBe(true),
    );
    await openMenu(view);
    expect(menuItem("Hide comment…")).toBeTruthy();
  });

  it.each([
    ["answered", "answer"],
    ["withdrawn", "withdrawal"],
  ] as const)("hides %s questions at once", async (_name, settled) => {
    const view = mount({ component: asking(2) }, [questionsItem(settled)]);
    // The menu reads the settlement once /questions is in; before that it
    // has to assume the questions are open.
    await waitFor(() =>
      expect(view.getByText(/^(Answered|Withdrawn) by$/)).toBeTruthy(),
    );
    await openMenu(view);
    fireEvent.click(menuItem("Hide comment"));
    expect(screen.queryByRole("dialog")).toBeNull();
    await waitFor(() =>
      expect(hideWrites(view.calls)).toEqual([
        { hidden: true, comment_ids: [101] },
      ]),
    );
  });

  it("asks before resolving an open annotation", async () => {
    const view = mount({ component: ANNOTATION });
    await openMenu(view);
    fireEvent.click(menuItem("Hide comment…"));

    const box = confirmBox();
    expect(
      box.getByRole("heading", {
        name: "Hide this comment and resolve its annotation?",
      }),
    ).toBeTruthy();
    expect(
      box.getByText(
        "Unhiding brings back only the comment: a resolved annotation cannot be reopened.",
      ),
    ).toBeTruthy();
    const confirm = box.getByRole("button", { name: "Hide and resolve" });
    expect(readPart(confirm, "button")?.variant).toBe("destructive");
    expect(hideWrites(view.calls)).toEqual([]);

    fireEvent.click(confirm);
    await waitFor(() =>
      expect(hideWrites(view.calls)).toEqual([
        { hidden: true, comment_ids: [101] },
      ]),
    );
  });

  it("hides a resolved annotation at once", async () => {
    const view = mount({ component: ANNOTATION, resolved: true });
    await openMenu(view);
    fireEvent.click(menuItem("Hide comment"));
    expect(screen.queryByRole("dialog")).toBeNull();
    await waitFor(() =>
      expect(hideWrites(view.calls)).toEqual([
        { hidden: true, comment_ids: [101] },
      ]),
    );
  });

  it("hides a plain comment at once, and Undo unhides it", async () => {
    const view = mount({});
    await openMenu(view);
    fireEvent.click(menuItem("Hide comment"));

    const action = await undoToast("Comment hidden");
    expect(action.label).toBe("Undo");
    expect(hideWrites(view.calls)).toEqual([
      { hidden: true, comment_ids: [101] },
    ]);

    action.onClick();
    await waitFor(() =>
      expect(hideWrites(view.calls)).toEqual([
        { hidden: true, comment_ids: [101] },
        { hidden: false, comment_ids: [101] },
      ]),
    );
    // Undoing is not itself a hide: no second toast offering to undo it.
    expect(
      vi.mocked(toast).mock.calls.filter(([text]) => text === "Comment hidden"),
    ).toHaveLength(1);
  });

  it("still undoes after the hidden comment has folded away", async () => {
    // On the page a hidden comment folds into the placeholder and its
    // component unmounts; the toast's Undo outlives it.
    const view = renderPage([comment(101), comment(102)]);
    await waitFor(() => expect(view.getByText("body 101")).toBeTruthy());
    const article = view.getByText("body 101").closest("article");
    const trigger = within(article as HTMLElement).getByRole("button", {
      name: "comment actions",
    });
    fireEvent.pointerDown(trigger, { button: 0, pointerType: "mouse" });
    await waitFor(() => expect(screen.getByRole("menu")).toBeTruthy());
    fireEvent.click(menuItem("Hide comment"));

    const action = await undoToast("Comment hidden");
    await waitFor(() => expect(view.queryByText("body 101")).toBeNull());
    expect(
      view.container.querySelectorAll("[data-testid='hidden-block']"),
    ).toHaveLength(1);

    action.onClick();
    await waitFor(() => expect(view.getByText("body 101")).toBeTruthy());
    expect(
      view.container.querySelectorAll("[data-testid='hidden-block']"),
    ).toHaveLength(0);
    expect(hideWrites(view.calls)).toEqual([
      { hidden: true, comment_ids: [101] },
      { hidden: false, comment_ids: [101] },
    ]);
  });

  it("hides an action at once, and Undo unhides it", async () => {
    const view = mount({ kind: "action", body: "is digging" });
    await openMenu(view, "action actions");
    fireEvent.click(menuItem("Hide action"));
    expect(screen.queryByRole("dialog")).toBeNull();

    const action = await undoToast("Action hidden");
    expect(action.label).toBe("Undo");
    action.onClick();
    await waitFor(() =>
      expect(hideWrites(view.calls)).toEqual([
        { hidden: true, comment_ids: [101] },
        { hidden: false, comment_ids: [101] },
      ]),
    );
  });
});

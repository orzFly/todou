import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterContextProvider,
} from "@tanstack/react-router";
import {
  act,
  fireEvent,
  render,
  renderHook,
  waitFor,
} from "@testing-library/react";
import type {
  CommandInput,
  Label,
  Me,
  Member,
  MemberRole,
  Status,
  TimelineComment,
  TimelineItem,
  Watcher,
} from "@todou/shared";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { issueQuery } from "../src/api/issues.ts";
import {
  api,
  labelsQuery,
  membersQuery,
  meQuery,
  statusesQuery,
} from "../src/api/queries.ts";
import { referenceConfigQuery } from "../src/api/references.ts";
import { specQuery } from "../src/api/spec.ts";
import { allCommentsQuery } from "../src/api/timeline.ts";
import { VERDICT_DELAY_MS } from "../src/components/shared/command-errors.tsx";
import { setPlainTextEditor } from "../src/lib/plain-text-editor.ts";

vi.mock("sonner", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  toast: { success: vi.fn(), error: vi.fn() },
}));
const { toast } = await import("sonner");

import {
  Composer,
  commandSummary,
  submitLabel,
  type Target,
  useCommentComposer,
} from "../src/components/timeline/composer.tsx";
import {
  cmFocus,
  cmGetValue,
  cmPlaceholder,
  cmPressKey,
  cmSetValue,
  cmType,
  cmView,
} from "./cm.ts";
import { commandVerdictCases } from "./command-verdict-cases.tsx";
import { testQueryClient } from "./render.tsx";
import { todouLook } from "./todou-look.ts";
import { BOT, CLAUDE, watcher } from "./watcher-fixtures.ts";

describe("submitLabel", () => {
  const base = {
    uploading: false,
    running: false,
    broken: 0,
    commands: 0,
    withComment: true,
  };

  it("says Comment for a comment, with or without commands beside it", () => {
    expect(submitLabel(base)).toBe("Comment");
    expect(submitLabel({ ...base, commands: 2 })).toBe("Comment");
  });

  it("counts the commands of a commands-only draft", () => {
    expect(submitLabel({ ...base, commands: 1, withComment: false })).toBe(
      "Run the command",
    );
    expect(submitLabel({ ...base, commands: 2, withComment: false })).toBe(
      "Run 2 commands",
    );
  });

  it("says Post action for a /me line, with or without commands", () => {
    expect(submitLabel({ ...base, withComment: false, action: true })).toBe(
      "Post action",
    );
    expect(
      submitLabel({ ...base, commands: 1, withComment: false, action: true }),
    ).toBe("Post action");
  });

  it("asks for a fix instead of advertising a blocked action", () => {
    expect(submitLabel({ ...base, broken: 1, commands: 1 })).toBe(
      "Fix the command",
    );
    expect(
      submitLabel({ ...base, broken: 2, commands: 1, withComment: false }),
    ).toBe("Fix 2 commands");
  });

  it("reports work in flight ahead of everything else", () => {
    expect(submitLabel({ ...base, uploading: true, broken: 1 })).toBe(
      "Uploading…",
    );
    expect(
      submitLabel({ ...base, running: true, commands: 1, withComment: false }),
    ).toBe("Running…");
  });
});

describe("commandSummary (T-880)", () => {
  it("is null when there is nothing to describe", () => {
    expect(commandSummary([])).toBeNull();
  });

  it("joins the summaries into one sentence that starts with a capital", () => {
    expect(commandSummary(["close"])).toBe("Close");
    expect(commandSummary(["label bug", "close"])).toBe("Label bug and close");
    expect(commandSummary(["hide every comment", "label bug", "close"])).toBe(
      "Hide every comment, label bug and close",
    );
  });
});

const status = (
  id: number,
  name: string,
  category: "open" | "closed",
  position: number,
  is_default = false,
): Status => ({
  id,
  name,
  category,
  color: "#000000",
  position,
  is_default,
  remind_once: false,
});

const ME: Me = {
  id: 100,
  login: "alice",
  display_name: "Alice",
  kind: "human",
  avatar_url: null,
  owner: null,
  email: null,
  is_instance_admin: false,
  created_at: "2026-01-01T00:00:00.000Z",
};

const MEMBERS: Member[] = [
  { user: ME, role: "writer", created_at: "2026-01-01T00:00:00.000Z" },
];
const LABELS: Label[] = [{ id: 10, name: "bug", color: "#ff0000" }];
const STATUSES: Status[] = [
  status(1, "Todo", "open", 0, true),
  status(2, "In Progress", "open", 1),
  status(3, "Done", "closed", 2),
];

const OTHER = {
  id: 200,
  login: "bob",
  display_name: "Bob",
  kind: "human" as const,
  avatar_url: null,
  owner: null,
};

const comment = (
  id: number,
  over: {
    hidden?: boolean;
    component?: TimelineComment["component"];
    resolved_at?: string | null;
    author?: TimelineComment["author"];
  } = {},
): TimelineItem => ({
  type: "comment",
  id,
  author: over.author ?? ME,
  body: `body ${id}`,
  component: over.component ?? null,
  created_at: "2026-09-08T12:00:00.000Z",
  edited_at: null,
  resolved_at: over.resolved_at ?? null,
  hidden_at: over.hidden === true ? "2026-09-08T13:00:00.000Z" : null,
  agent_context: null,
});

const QUESTIONS: TimelineComment["component"] = {
  type: "questions",
  questions: [
    {
      key: "q1",
      multiple: false,
      question: "Which?",
      options: [{ label: "a" }, { label: "b" }],
    },
  ],
};

const ANCHOR: TimelineComment["component"] = {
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

function mount(
  handlers: {
    onSend?: (body: string, target: Target) => void;
    onSendWithCommands?: (
      body: string,
      commands: CommandInput[],
      target: Target,
    ) => Promise<unknown>;
    /** What the composer's timeline drain finds, seeded (T-307). */
    timeline?: TimelineItem[];
    atEnd?: boolean;
    watchers?: Watcher[];
    /**
     * The project's reference prefix, `null` for none; left out, the
     * project's reference settings are never read.
     */
    reference?: string | null;
    /** The card's spec, as the page has it cached; left out, none. */
    spec?: { version: number; pushedBy: number };
    /** What the reader is here; a writer, unless a case says. */
    role?: MemberRole;
  } = {},
) {
  const client = new QueryClient({
    defaultOptions: {
      // The drain is read through `fetchQuery` at submit time, which refetches
      // a stale entry; the seed below is the whole card as far as these tests
      // are concerned, and no fetch is wired up.
      queries: { retry: false, staleTime: Number.POSITIVE_INFINITY },
      mutations: { retry: false },
    },
  });
  client.setQueryData(statusesQuery("todou").queryKey, STATUSES);
  client.setQueryData(labelsQuery("todou").queryKey, LABELS);
  client.setQueryData(membersQuery("todou").queryKey, MEMBERS);
  client.setQueryData(meQuery.queryKey, ME);
  client.setQueryData(
    allCommentsQuery("todou", 7).queryKey,
    handlers.timeline ?? [],
  );
  if (handlers.spec !== undefined) {
    const { version, pushedBy } = handlers.spec;
    client.setQueryData(issueQuery("todou", 7).queryKey, {
      number: 7,
      spec_version: version,
      spec_review_status: "unreviewed",
    } as never);
    client.setQueryData(specQuery("todou", 7).queryKey, {
      current_version: version,
      review_status: "unreviewed",
      viewer_review: { user_id: ME.id, approved_in_current_round: false },
      versions: [{ number: version, author: { ...OTHER, id: pushedBy } }],
    } as never);
  }
  if (handlers.reference !== undefined) {
    client.setQueryData(referenceConfigQuery("todou").queryKey, {
      format: { prefix: handlers.reference, history: [] },
      autolinks: [],
    });
  }
  const onSend = handlers.onSend ?? vi.fn();
  const onSendWithCommands =
    handlers.onSendWithCommands ?? vi.fn(async () => undefined);
  // The watchers list names each session with a user chip, which is a link;
  // the context is all it needs, so no route renders around the composer.
  const router = createRouter({
    routeTree: createRootRoute(),
    history: createMemoryHistory(),
  });
  const tree = (issueNumber: number, atEnd = handlers.atEnd) => (
    <RouterContextProvider router={router}>
      <QueryClientProvider client={client}>
        <Composer
          // Exactly what issue-detail.tsx passes: the card number, so the
          // router's reused route subtree still gets a fresh composer.
          key={issueNumber}
          slug="todou"
          viewerRole={handlers.role ?? "writer"}
          issueNumber={issueNumber}
          onSend={onSend}
          onSendWithCommands={onSendWithCommands}
          failed={[]}
          onRetry={vi.fn()}
          openerHidden={atEnd}
          watchers={handlers.watchers}
        />
      </QueryClientProvider>
    </RouterContextProvider>
  );
  const view = render(tree(7));
  return { ...view, onSend, onSendWithCommands, tree };
}

const submitButton = (view: { container: HTMLElement }) => {
  const button = view.container.querySelector('button[type="submit"]');
  if (button === null) throw new Error("no submit button");
  return button as HTMLButtonElement;
};

/** The submit button's own words, without the space its icon leaves. */
const labelOf = (view: { container: HTMLElement }) =>
  submitButton(view).textContent?.trim();

/** Every line of the error block above the editor, whole (T-1013). */
const alerts = (view: { container: HTMLElement }) =>
  Array.from(
    view.container.querySelectorAll('[role="alert"]'),
    (alert) => alert.textContent,
  );

/**
 * The line above the submit button saying what the commands do (T-880),
 * reached the way a screen reader reaches it: through the button's
 * `aria-describedby`.
 */
const describedBy = (view: { container: HTMLElement }) => {
  const id = submitButton(view).getAttribute("aria-describedby");
  return id === null
    ? null
    : (document.getElementById(id)?.textContent ?? null);
};

/**
 * The card the composer was mounted on (T-321). Every submission carries it,
 * sealed in before the first `await`, so a send that outlives its composer
 * still names the card it was written on.
 */
const ON_CARD_7: Target = { slug: "todou", issueNumber: 7 };

describe("Composer with slash commands", () => {
  it("says what the submit is about to do", async () => {
    const view = mount();
    // Nothing typed yet, so the buttons are only there once the box is
    // entered; the submit can be pressed even so (T-800).
    cmFocus(view.container);
    await waitFor(() => expect(maybeSubmit(view)).not.toBeNull());
    expect(submitButton(view).disabled).toBe(false);
    expect(submitButton(view).textContent).toContain("Comment");

    cmSetValue(view.container, "just talking");
    await waitFor(() => expect(submitButton(view).disabled).toBe(false));
    expect(submitButton(view).textContent).toContain("Comment");

    // The button names the kind of submission; the line above it says what
    // the commands do (T-880).
    cmSetValue(view.container, "shipping this\n/close");
    await waitFor(() => expect(describedBy(view)).toBe("Close"));
    expect(labelOf(view)).toBe("Comment");

    cmSetValue(view.container, "/close");
    await waitFor(() => expect(labelOf(view)).toBe("Run the command"));
    expect(describedBy(view)).toBe("Close");

    cmSetValue(view.container, "/in-progress\n/label bug");
    await waitFor(() => expect(labelOf(view)).toBe("Run 2 commands"));
    expect(describedBy(view)).toBe("Move to In Progress and label bug");
  });

  it("points the button at the line, and drops both with the commands (T-880)", async () => {
    const view = mount();
    cmSetValue(view.container, "shipping this\n/label bug\n/close");
    const line = await view.findByText("Label bug and close");
    expect(line.id).not.toBe("");
    expect(submitButton(view).getAttribute("aria-describedby")).toBe(line.id);

    cmSetValue(view.container, "just talking");
    await waitFor(() =>
      expect(view.queryByText("Label bug and close")).toBeNull(),
    );
    expect(labelOf(view)).toBe("Comment");
    expect(submitButton(view).hasAttribute("aria-describedby")).toBe(false);
  });

  it("drops the line while a command is broken, as the button asks for the fix (T-880)", async () => {
    const view = mount();
    cmSetValue(view.container, "/close\n/label nope");
    await waitFor(() => expect(labelOf(view)).toBe("Fix the command"), {
      timeout: 3000,
    });
    expect(view.queryByText("Close")).toBeNull();
    expect(submitButton(view).hasAttribute("aria-describedby")).toBe(false);
  });

  it("sends a plain comment down the optimistic path", async () => {
    const view = mount();
    cmSetValue(view.container, "no commands here");
    await waitFor(() => expect(submitButton(view).disabled).toBe(false));
    submitButton(view).click();
    await waitFor(() =>
      expect(view.onSend).toHaveBeenCalledWith(
        "no commands here",
        ON_CARD_7,
        "comment",
      ),
    );
    expect(view.onSendWithCommands).not.toHaveBeenCalled();
  });

  it("strips the command lines out of the body it submits", async () => {
    const view = mount();
    cmSetValue(view.container, "shipping this\n/close\n/label bug");
    await waitFor(() => expect(submitButton(view).disabled).toBe(false));
    submitButton(view).click();
    await waitFor(() =>
      expect(view.onSendWithCommands).toHaveBeenCalledWith(
        "shipping this",
        [
          { type: "status", status_id: 3 },
          { type: "label_add", label_id: 10 },
        ],
        ON_CARD_7,
        "comment",
      ),
    );
    expect(view.onSend).not.toHaveBeenCalled();
  });

  it("submits commands with no body at all", async () => {
    const view = mount();
    cmSetValue(view.container, "/close");
    await waitFor(() => expect(submitButton(view).disabled).toBe(false));
    submitButton(view).click();
    await waitFor(() =>
      expect(view.onSendWithCommands).toHaveBeenCalledWith(
        "",
        [{ type: "status", status_id: 3 }],
        ON_CARD_7,
        "comment",
      ),
    );
  });

  it("posts a /me line as an action, with a preview of how it reads", async () => {
    const view = mount();
    cmSetValue(view.container, "/me is reviewing.");
    await waitFor(() => expect(submitButton(view).disabled).toBe(false));
    expect(submitButton(view).textContent).toContain("Post action");
    const preview = view.getByRole("status", { name: "action preview" });
    // The avatar's initial leads the name.
    expect(preview.textContent).toBe("AAliceis reviewing.");
    submitButton(view).click();
    await waitFor(() =>
      expect(view.onSend).toHaveBeenCalledWith(
        "is reviewing.",
        ON_CARD_7,
        "action",
      ),
    );
    expect(view.onSendWithCommands).not.toHaveBeenCalled();
  });

  it("posts a /me line and its commands in one submission", async () => {
    const view = mount();
    cmSetValue(view.container, "/me is reviewing.\n/in-progress");
    await waitFor(() => expect(describedBy(view)).toBe("Move to In Progress"));
    expect(labelOf(view)).toBe("Post action");
    submitButton(view).click();
    await waitFor(() =>
      expect(view.onSendWithCommands).toHaveBeenCalledWith(
        "is reviewing.",
        [{ type: "status", status_id: 2 }],
        ON_CARD_7,
        "action",
      ),
    );
    expect(view.onSend).not.toHaveBeenCalled();
  });

  it("blocks a /me line with prose beside it", async () => {
    const view = mount();
    cmSetValue(view.container, "/me is reviewing.\nalso this");
    await waitFor(() => expect(submitButton(view).disabled).toBe(true));
    expect(alerts(view)).toEqual([
      "/me is the whole message — post the rest as a comment",
    ]);
  });

  it("blocks the submit and says why when an argument names nothing", async () => {
    const view = mount();
    cmSetValue(view.container, "/label nope");
    await waitFor(() => expect(submitButton(view).disabled).toBe(true));
    expect(alerts(view)).toEqual(['/label: nothing named "nope"']);
    expect(submitButton(view).textContent).toContain("Fix the command");
    submitButton(view).click();
    expect(view.onSendWithCommands).not.toHaveBeenCalled();
    expect(view.onSend).not.toHaveBeenCalled();
  });

  it("keeps the draft verbatim when the server refuses", async () => {
    const view = mount({
      onSendWithCommands: vi.fn(async () => {
        throw new Error("no");
      }),
    });
    cmSetValue(view.container, "shipping this\n/close");
    await waitFor(() => expect(submitButton(view).disabled).toBe(false));
    submitButton(view).click();
    await waitFor(() => expect(view.onSendWithCommands).toHaveBeenCalled());
    // Command lines included — the draft is the only copy of the submission.
    expect(cmGetValue(view.container)).toBe("shipping this\n/close");
    // Said over the buttons until the draft is another one (T-1195).
    expect((await view.findByRole("alert")).textContent).toBe(
      "Couldn't run the commands.no",
    );
    expect(toast.error).not.toHaveBeenCalled();
    cmSetValue(view.container, "shipping this");
    await waitFor(() => expect(view.queryByRole("alert")).toBeNull());
  });

  it("clears the draft once the submission lands", async () => {
    const view = mount();
    cmSetValue(view.container, "shipping this\n/close");
    await waitFor(() => expect(submitButton(view).disabled).toBe(false));
    submitButton(view).click();
    await waitFor(() => expect(cmGetValue(view.container)).toBe(""));
  });

  it("highlights the command lines and leaves prose alone", async () => {
    const view = mount();
    cmSetValue(view.container, "prose\n/close\n/label nope\n```\n/close\n```");
    // A line an edit touched is drawn broken once the draft has been still
    // for orz's `brokenAfter`, a second.
    await waitFor(
      () =>
        expect(
          view.container.querySelectorAll(".cm-command-line-broken").length,
        ).toBeGreaterThan(0),
      { timeout: 3000 },
    );
    const lines = [...view.container.querySelectorAll(".cm-line")].map(
      (line) => ({
        text: line.textContent,
        command: line.classList.contains("cm-command-line"),
        broken: line.classList.contains("cm-command-line-broken"),
      }),
    );
    expect(lines.filter((l) => l.command).map((l) => l.text)).toEqual([
      "/close",
      "/label nope",
    ]);
    expect(lines.filter((l) => l.broken).map((l) => l.text)).toEqual([
      "/label nope",
    ]);
  });
});

/**
 * `/hide-all` (T-307). The ids come from a drain of the whole timeline, not
 * from the rendered items, because the page folds its middle away.
 */
describe("the / panel's spec verdicts (T-1002)", () => {
  /** The command rows the panel offers on a bare `/`. */
  async function panelRows(view: { container: HTMLElement }) {
    cmFocus(view.container);
    act(() => cmType(view.container, "/"));
    return waitFor(() => {
      const rows = [
        ...view.container.querySelectorAll(
          ".cm-tooltip-autocomplete li .cm-completionLabel",
        ),
      ].map((label) => label.textContent);
      expect(rows).toContain("/close");
      return rows;
    });
  }

  it("lists /approve and /request-changes on a card with a spec", async () => {
    const view = mount({ spec: { version: 3, pushedBy: OTHER.id } });
    const rows = await panelRows(view);
    expect(rows).toContain("/approve");
    expect(rows).toContain("/request-changes");
  });

  it("lists neither on a card without one", async () => {
    const view = mount();
    const rows = await panelRows(view);
    expect(rows).not.toContain("/approve");
    expect(rows).not.toContain("/request-changes");
  });

  it("says in the line above the button which version a verdict is on", async () => {
    const view = mount({ spec: { version: 3, pushedBy: OTHER.id } });
    cmFocus(view.container);
    cmSetValue(view.container, "/approve");
    await waitFor(() => expect(describedBy(view)).toBe("Approve spec v3"));
    cmSetValue(view.container, "/request-changes split it");
    await waitFor(() =>
      expect(describedBy(view)).toBe("Request changes on spec v3"),
    );
  });
});

describe("Composer hiding every comment", () => {
  /** Plain, unanswered questions, unresolved annotation by someone else. */
  const CARD = [
    comment(101),
    comment(102),
    comment(103, { component: QUESTIONS }),
    comment(104, { component: ANCHOR, author: OTHER }),
  ];

  it("keeps the unsettled comments back and says which, and why", async () => {
    const view = mount({ timeline: CARD });
    cmSetValue(view.container, "/hide-all");
    await waitFor(() =>
      expect(view.container.textContent).toContain("hides 2 comments"),
    );
    expect(view.container.textContent).toContain("keeps 2");
    expect(view.container.textContent).toContain("#comment-103");
    expect(view.container.textContent).toContain("question unanswered");
    expect(view.container.textContent).toContain("#comment-104");
    expect(view.container.textContent).toContain("spec annotation unresolved");

    submitButton(view).click();
    await waitFor(() =>
      expect(view.onSendWithCommands).toHaveBeenCalledWith(
        "",
        [{ type: "comments_hide", hidden: true, comment_ids: [101, 102] }],
        ON_CARD_7,
        "comment",
      ),
    );
  });

  it("names what force will settle, then hides those too", async () => {
    const view = mount({ timeline: CARD });
    cmSetValue(view.container, "/hide-all force");
    await waitFor(() =>
      expect(view.container.textContent).toContain("hides 4 comments"),
    );
    // The irreversible half, before the press — and the annotation is Bob's.
    expect(view.container.textContent).toContain(
      "declines 1 unanswered question",
    );
    expect(view.container.textContent).toContain("resolves 1 annotation");
    expect(view.container.textContent).not.toContain("keeps");

    submitButton(view).click();
    await waitFor(() =>
      expect(view.onSendWithCommands).toHaveBeenCalledWith(
        "",
        [
          {
            type: "comments_hide",
            hidden: true,
            comment_ids: [101, 102, 103, 104],
          },
        ],
        ON_CARD_7,
        "comment",
      ),
    );
  });

  it("puts back exactly what is hidden now", async () => {
    const view = mount({
      timeline: [
        comment(101, { hidden: true }),
        comment(102),
        comment(103, { hidden: true, component: QUESTIONS }),
      ],
    });
    cmSetValue(view.container, "/unhide-all");
    await waitFor(() =>
      expect(view.container.textContent).toContain("restores 2 comments"),
    );

    submitButton(view).click();
    await waitFor(() =>
      expect(view.onSendWithCommands).toHaveBeenCalledWith(
        "",
        [{ type: "comments_hide", hidden: false, comment_ids: [101, 103] }],
        ON_CARD_7,
        "comment",
      ),
    );
  });

  it("carries the prose and the other commands with it", async () => {
    const view = mount({ timeline: CARD });
    cmSetValue(view.container, "the conclusion\n/hide-all\n/close");
    await waitFor(() =>
      expect(describedBy(view)).toBe("Hide every comment and close"),
    );
    expect(labelOf(view)).toBe("Comment");
    expect(submitButton(view).disabled).toBe(false);

    submitButton(view).click();
    await waitFor(() =>
      expect(view.onSendWithCommands).toHaveBeenCalledWith(
        "the conclusion",
        [
          { type: "comments_hide", hidden: true, comment_ids: [101, 102] },
          { type: "status", status_id: 3 },
        ],
        ON_CARD_7,
        "comment",
      ),
    );
  });

  it("blocks the submit when there is nothing left to hide", async () => {
    const view = mount({
      timeline: [
        comment(101, { hidden: true }),
        comment(102, { hidden: true }),
      ],
    });
    cmSetValue(view.container, "/hide-all");
    await waitFor(() =>
      expect(view.container.querySelector('[role="alert"]')).not.toBeNull(),
    );
    // orz's field error, not a box painted by hand (T-910).
    expect(
      view.container.querySelector('[role="alert"]')?.getAttribute("data-slot"),
    ).toBe("field-error");
    expect(alerts(view)).toEqual([
      "/hide-all: nothing to hide — every comment here is already hidden or held back",
    ]);
    expect(submitButton(view).disabled).toBe(true);
    submitButton(view).click();
    expect(view.onSendWithCommands).not.toHaveBeenCalled();
  });

  it("says what the hide settled once the server has answered", async () => {
    const view = mount({
      timeline: CARD,
      onSendWithCommands: vi.fn(async () => ({
        comment: null,
        issue: {},
        hide: {
          hidden: [103, 104],
          unchanged: [],
          settled: { declined_questions: [103], resolved_annotations: [104] },
        },
      })),
    });
    cmSetValue(view.container, "/hide-all force");
    await waitFor(() => expect(submitButton(view).disabled).toBe(false));
    submitButton(view).click();
    await waitFor(() => expect(toast.success).toHaveBeenCalled());
    expect(vi.mocked(toast.success).mock.calls[0]?.[0]).toBe(
      "Hiding also declined 1 unanswered question and resolved 1 annotation.",
    );
  });
});

const attachButton = (view: { container: HTMLElement }) =>
  view.container.querySelector('button[aria-label="Attach files"]');
const maybeSubmit = (view: { container: HTMLElement }) =>
  view.container.querySelector('button[type="submit"]');
const actionRow = (view: { container: HTMLElement }) =>
  view.container.querySelector("form > .todou-composer-actions");

/** A DataTransfer stand-in complete enough for CodeMirror's own drop handler. */
const carrying = (...files: File[]) =>
  ({
    files,
    types: [],
    items: [],
    getData: () => "",
  }) as unknown as DataTransfer;

describe("Composer buttons", () => {
  it("shows neither button until the box is entered", () => {
    const view = mount();
    expect(maybeSubmit(view)).toBeNull();
    expect(attachButton(view)).toBeNull();
  });

  it("shows both on focus, the submit pressable while the box is empty", async () => {
    const view = mount();
    cmFocus(view.container);
    await waitFor(() => expect(maybeSubmit(view)).not.toBeNull());
    expect(attachButton(view)).not.toBeNull();
    // A greyed button said nothing about why (T-800); the press says it.
    expect(submitButton(view).disabled).toBe(false);
  });

  it("says what is missing when the empty box is sent, and sends nothing", async () => {
    const view = mount();
    cmFocus(view.container);
    await waitFor(() => expect(maybeSubmit(view)).not.toBeNull());
    expect(view.queryByRole("alert")).toBeNull();

    submitButton(view).click();
    const alert = await view.findByRole("alert");
    expect(alert.textContent).toBe("Write a comment first.");
    expect(view.onSend).not.toHaveBeenCalled();
    expect(view.onSendWithCommands).not.toHaveBeenCalled();
    // Back in the box, where the missing words go.
    await waitFor(() =>
      expect(
        document.activeElement?.closest("[aria-label='Write a comment']"),
      ).not.toBeNull(),
    );

    // Typing is the answer, and takes the message away.
    cmSetValue(view.container, "now with words");
    await waitFor(() => expect(view.queryByRole("alert")).toBeNull());
  });

  it("keeps them after a submission while the caret is still in the box", async () => {
    const view = mount();
    cmFocus(view.container);
    cmSetValue(view.container, "hello");
    await waitFor(() => expect(submitButton(view).disabled).toBe(false));
    submitButton(view).click();
    await waitFor(() => expect(view.onSend).toHaveBeenCalled());
    expect(cmGetValue(view.container)).toBe("");
    expect(maybeSubmit(view)).not.toBeNull();
  });

  it("keeps them when the submission is refused", async () => {
    const view = mount({
      onSendWithCommands: vi.fn(async () => {
        throw new Error("no");
      }),
    });
    cmFocus(view.container);
    cmSetValue(view.container, "x\n/close");
    await waitFor(() => expect(submitButton(view).disabled).toBe(false));
    submitButton(view).click();
    await waitFor(() => expect(view.onSendWithCommands).toHaveBeenCalled());
    expect(maybeSubmit(view)).not.toBeNull();
    expect(cmGetValue(view.container)).toBe("x\n/close");
  });

  it("shows them for a file dropped in, which never focuses anything", async () => {
    const view = mount();
    fireEvent.drop(cmView(view.container).contentDOM, {
      dataTransfer: carrying(
        new File(["bytes"], "shot.png", { type: "image/png" }),
      ),
    });
    await waitFor(() => expect(maybeSubmit(view)).not.toBeNull());
    expect(attachButton(view)).not.toBeNull();
  });

  it("arrives empty on the next card, which reuses this route", async () => {
    const view = mount();
    cmFocus(view.container);
    await waitFor(() => expect(maybeSubmit(view)).not.toBeNull());
    // What `issue-detail.tsx` puts on the Composer: the card number, so a
    // changed param mounts a fresh one rather than reusing this instance.
    view.rerender(view.tree(8));
    expect(maybeSubmit(view)).toBeNull();
    expect(attachButton(view)).toBeNull();
  });

  it("sends the draft and the tray with the buttons on the next card", async () => {
    const view = mount();
    cmFocus(view.container);
    fireEvent.drop(cmView(view.container).contentDOM, {
      dataTransfer: carrying(
        new File(["bytes"], "shot.png", { type: "image/png" }),
      ),
    });
    cmSetValue(view.container, "a reply for card 7");
    await waitFor(() => expect(submitButton(view).disabled).toBe(false));

    view.rerender(view.tree(8));
    // Card 7's own text must not sit in card 8's box, one click from being
    // posted to the wrong card.
    expect(cmGetValue(view.container)).toBe("");
    expect(attachButton(view)).toBeNull();

    // Card 8's own draft is its own: typing here is unaffected.
    cmFocus(view.container);
    cmSetValue(view.container, "for card 8");
    await waitFor(() => expect(submitButton(view).disabled).toBe(false));
    expect(cmGetValue(view.container)).toBe("for card 8");
  });

  it("keeps the draft while it is still the same card", async () => {
    const view = mount();
    cmFocus(view.container);
    cmSetValue(view.container, "still card 7");
    await waitFor(() => expect(submitButton(view).disabled).toBe(false));
    view.rerender(view.tree(7));
    expect(cmGetValue(view.container)).toBe("still card 7");
  });

  it("never leaves a command error standing on its own", async () => {
    const view = mount();
    cmFocus(view.container);
    cmSetValue(view.container, "/label nope");
    await waitFor(() =>
      expect(view.container.querySelector('[role="alert"]')).not.toBeNull(),
    );
    // A broken line parses to neither body nor command, so it is the one way
    // the error block can outlive the buttons that explain what to do about
    // it — and a broken line is text on this card, which the next card drops.
    view.rerender(view.tree(8));
    expect(view.container.querySelector('[role="alert"]')).toBeNull();
    expect(maybeSubmit(view)).toBeNull();
  });

  it("gives the buttons their own row at every width", async () => {
    const view = mount();
    cmFocus(view.container);
    await waitFor(() => expect(maybeSubmit(view)).not.toBeNull());
    const form = view.container.querySelector("form");
    expect(form?.className).not.toContain("sm:flex-row");
    const row = actionRow(view) as Element;
    expect(row.className).not.toContain("sm:contents");
    // On the floor of the groove, under the field and not beside it (T-1085).
    expect(row).toBe(form?.lastElementChild);
    expect(row.contains(maybeSubmit(view))).toBe(true);
    const box = row.closest(".todou-composer") as Element;
    const { on, words } = await todouLook();
    expect(on(box)).toMatchObject(words("bg-groove p-lip shadow-groove"));
    // Their corners are the field's, the groove's less its lip (T-1184).
    expect(on(row)["--orz-radius-chip"]).toBe("var(--orz-radius-control)");
    for (const el of [row, form as Element]) {
      expect(on(el)["background-color"]).toBeUndefined();
    }
  });

  it("grows the row in rather than snapping it open", async () => {
    const view = mount();
    cmFocus(view.container);
    await waitFor(() => expect(maybeSubmit(view)).not.toBeNull());
    const row = actionRow(view) as Element;
    const { on } = await todouLook();
    expect(on(row).animation).toBe("composer-actions-in 120ms ease-out");
    expect(on(row, { reducedMotion: true }).animation).toBe("none");
  });
});

const folded = (view: { container: HTMLElement }) =>
  view.container.querySelector("[data-collapsed]") !== null;
const opener = (view: { container: HTMLElement }) =>
  view.container.querySelector<HTMLButtonElement>("[data-composer-opener]");

/**
 * T-532: the box unfolds on entry and folds back only once it is empty and
 * focus has left the whole composer — never because focus moved to one of the
 * composer's own controls.
 */
describe("Composer folding", () => {
  // happy-dom's answer is not the browser's; each test says which it means.
  const windowFocused = (focused: boolean) =>
    vi.spyOn(document, "hasFocus").mockReturnValue(focused);
  let outside: HTMLButtonElement;
  beforeEach(() => {
    windowFocused(true);
    outside = document.createElement("button");
    outside.textContent = "elsewhere";
    document.body.append(outside);
  });
  afterEach(() => {
    outside.remove();
    vi.restoreAllMocks();
  });

  const tick = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

  /** Focus leaving the editor for `next`, as the browser reports it. */
  const leaveFor = (view: { container: HTMLElement }, next: Element | null) => {
    if (next instanceof HTMLElement) next.focus();
    else (document.activeElement as HTMLElement | null)?.blur();
    fireEvent.focusOut(cmView(view.container).contentDOM, {
      relatedTarget: next,
    });
  };

  it("starts folded, with only the opener for a phone", () => {
    const view = mount();
    expect(folded(view)).toBe(true);
    expect(opener(view)).not.toBeNull();
    expect(maybeSubmit(view)).toBeNull();
  });

  it("never swaps the folded box for the opener, only fades the opener (T-538, T-585)", () => {
    const hidden = (view: { container: HTMLElement }) =>
      view.container.querySelector('[class*="sr-only"]') !== null;
    const layer = (view: { container: HTMLElement }) =>
      opener(view)?.closest<HTMLElement>("[data-state]");
    const view = mount({ atEnd: true });
    expect(folded(view)).toBe(true);
    // At the page end the box is on screen, so the opener stands aside —
    // still mounted, so nothing appears or vanishes in the box's place.
    expect(layer(view)?.dataset.state).toBe("hidden");
    expect(layer(view)?.hasAttribute("inert")).toBe(true);
    expect(hidden(view)).toBe(false);
    view.rerender(view.tree(7, false));
    expect(layer(view)?.dataset.state).toBe("shown");
    expect(layer(view)?.hasAttribute("inert")).toBe(false);
    // The box itself looks the same either way: it is ordinary content.
    expect(hidden(view)).toBe(false);
  });

  it("unfolds on entry and folds again once focus leaves an empty box", async () => {
    const view = mount();
    cmFocus(view.container);
    await waitFor(() => expect(folded(view)).toBe(false));
    expect(opener(view)).toBeNull();
    leaveFor(view, outside);
    await waitFor(() => expect(folded(view)).toBe(true));
    expect(maybeSubmit(view)).toBeNull();
  });

  it("folds when focus goes nowhere, as a click on blank page does", async () => {
    const view = mount();
    cmFocus(view.container);
    await waitFor(() => expect(folded(view)).toBe(false));
    fireEvent.pointerDown(document.body);
    leaveFor(view, null);
    fireEvent.pointerUp(document.body);
    await waitFor(() => expect(folded(view)).toBe(true));
  });

  describe("holds still until the press that left it has had its click (T-717)", () => {
    const foldedAtClick = (view: { container: HTMLElement }) => {
      const seen: boolean[] = [];
      outside.addEventListener("click", () => seen.push(folded(view)));
      return seen;
    };
    it("for a mouse, which moves focus while the button is still down", async () => {
      const view = mount();
      cmFocus(view.container);
      await waitFor(() => expect(folded(view)).toBe(false));
      const seen = foldedAtClick(view);
      fireEvent.pointerDown(outside);
      leaveFor(view, outside);
      await tick();
      expect(folded(view)).toBe(false);
      fireEvent.pointerUp(outside);
      outside.click();
      expect(seen).toEqual([false]);
      await waitFor(() => expect(folded(view)).toBe(true));
    });

    it("for a tap, which moves focus only after the finger has lifted", async () => {
      const view = mount();
      cmFocus(view.container);
      await waitFor(() => expect(folded(view)).toBe(false));
      const seen = foldedAtClick(view);
      fireEvent.pointerDown(outside);
      fireEvent.pointerUp(outside);
      // A tap's mousedown and click share one task: a fold rendered from the
      // blur's microtasks would be in place before the click, and one from a
      // timer would not. `act` drains microtasks on `setImmediate`, which
      // stays real.
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      try {
        await act(async () => leaveFor(view, outside));
        outside.click();
        expect(seen).toEqual([false]);
        act(() => vi.runOnlyPendingTimers());
      } finally {
        vi.useRealTimers();
      }
      expect(folded(view)).toBe(true);
    });

    it("for a press after a Safari blur, which folds from the press itself", async () => {
      const view = mount();
      cmFocus(view.container);
      await waitFor(() => expect(attachButton(view)).not.toBeNull());
      const attach = attachButton(view) as HTMLButtonElement;
      fireEvent.pointerDown(attach);
      leaveFor(view, null);
      fireEvent.pointerUp(attach);
      const seen = foldedAtClick(view);
      fireEvent.pointerDown(outside);
      await tick();
      expect(folded(view)).toBe(false);
      fireEvent.pointerUp(outside);
      outside.click();
      expect(seen).toEqual([false]);
      await waitFor(() => expect(folded(view)).toBe(true));
    });
  });

  it("stays open while Tab moves focus to the attach button", async () => {
    const view = mount();
    cmFocus(view.container);
    await waitFor(() => expect(attachButton(view)).not.toBeNull());
    const attach = attachButton(view) as HTMLButtonElement;
    leaveFor(view, attach);
    expect(folded(view)).toBe(false);
    expect(attachButton(view)).toBe(attach);
  });

  it("stays open through a Safari press, which focuses nothing", async () => {
    const view = mount();
    cmFocus(view.container);
    await waitFor(() => expect(attachButton(view)).not.toBeNull());
    const attach = attachButton(view) as HTMLButtonElement;
    // Safari blurs the editor to nowhere on a button press.
    fireEvent.pointerDown(attach);
    leaveFor(view, null);
    fireEvent.pointerUp(attach);
    expect(folded(view)).toBe(false);

    // Nothing inside holds focus now, so no blur will come: a press elsewhere
    // is the only signal that the reader has left.
    fireEvent.pointerDown(outside);
    fireEvent.pointerUp(outside);
    await waitFor(() => expect(folded(view)).toBe(true));
  });

  it("stays open through an iOS tap, which blurs after the finger has lifted (T-1220)", async () => {
    const view = mount();
    cmFocus(view.container);
    await waitFor(() => expect(attachButton(view)).not.toBeNull());
    const attach = attachButton(view) as HTMLButtonElement;
    fireEvent.pointerDown(attach);
    fireEvent.pointerUp(attach);
    fireEvent.mouseDown(attach);
    leaveFor(view, null);
    fireEvent.mouseUp(attach);
    // Past the fold a blur sets off, and the render that shows it.
    await act(tick);
    // The picker the tap opened reports to the input beside the button.
    expect(folded(view)).toBe(false);
    expect(attachButton(view)).toBe(attach);

    fireEvent.pointerDown(outside);
    fireEvent.pointerUp(outside);
    fireEvent.mouseDown(outside);
    fireEvent.mouseUp(outside);
    await waitFor(() => expect(folded(view)).toBe(true));
  });

  it("folds when the keyboard is put away after a tap inside (T-1220)", async () => {
    const view = mount();
    const text = cmView(view.container).contentDOM;
    fireEvent.pointerDown(text);
    fireEvent.pointerUp(text);
    fireEvent.mouseDown(text);
    cmFocus(view.container);
    fireEvent.mouseUp(text);
    await waitFor(() => expect(folded(view)).toBe(false));
    leaveFor(view, null);
    await waitFor(() => expect(folded(view)).toBe(true));
  });

  it("stays open when a press outside moves no focus, as a scroll does", async () => {
    const view = mount();
    cmFocus(view.container);
    await waitFor(() => expect(folded(view)).toBe(false));
    fireEvent.pointerDown(outside);
    fireEvent.pointerUp(outside);
    expect(folded(view)).toBe(false);
  });

  it("stays open when the whole window loses focus", async () => {
    const view = mount();
    cmFocus(view.container);
    await waitFor(() => expect(folded(view)).toBe(false));
    windowFocused(false);
    fireEvent.focusOut(cmView(view.container).contentDOM, {
      relatedTarget: null,
    });
    expect(folded(view)).toBe(false);
  });

  it("stays open with a draft in it after focus leaves", async () => {
    const view = mount();
    cmFocus(view.container);
    cmSetValue(view.container, "half a thought");
    await waitFor(() => expect(submitButton(view).disabled).toBe(false));
    leaveFor(view, outside);
    expect(folded(view)).toBe(false);
    expect(maybeSubmit(view)).not.toBeNull();
  });

  it("stays open with only a staged file in it after focus leaves", async () => {
    const view = mount();
    cmFocus(view.container);
    fireEvent.drop(cmView(view.container).contentDOM, {
      dataTransfer: carrying(
        new File(["bytes"], "shot.png", { type: "image/png" }),
      ),
    });
    await waitFor(() => expect(submitButton(view).disabled).toBe(false));
    leaveFor(view, outside);
    expect(folded(view)).toBe(false);
  });

  it("folds once a submission empties it and focus then leaves", async () => {
    const view = mount();
    cmFocus(view.container);
    cmSetValue(view.container, "hello");
    await waitFor(() => expect(submitButton(view).disabled).toBe(false));
    submitButton(view).click();
    await waitFor(() => expect(view.onSend).toHaveBeenCalled());
    expect(folded(view)).toBe(false);
    leaveFor(view, outside);
    await waitFor(() => expect(folded(view)).toBe(true));
  });

  it("keeps the shortcut help open, and folds once focus leaves it (T-580)", async () => {
    const view = mount();
    cmFocus(view.container);
    await waitFor(() => expect(folded(view)).toBe(false));
    const help = view.container.querySelector<HTMLButtonElement>(
      'button[aria-label="Keyboard shortcuts"]',
    ) as HTMLButtonElement;
    fireEvent.pointerDown(help);
    leaveFor(view, help);
    fireEvent.pointerUp(help);
    // Radix hands focus to the popover the moment it opens.
    act(() => help.click());
    const content = await waitFor(() => {
      const found = document.querySelector<HTMLElement>(
        '[data-slot="popover-content"]',
      );
      expect(found).not.toBeNull();
      expect(found?.contains(document.activeElement)).toBe(true);
      return found as HTMLElement;
    });
    expect(folded(view)).toBe(false);

    // A press on the popover is a press on the composer, even where the
    // press focuses nothing.
    const row = content.querySelector("tr") as HTMLElement;
    fireEvent.pointerDown(row);
    fireEvent.pointerUp(row);
    expect(folded(view)).toBe(false);
    expect(content.isConnected).toBe(true);

    fireEvent.pointerDown(outside);
    outside.focus();
    fireEvent.focusOut(content, { relatedTarget: outside });
    fireEvent.pointerUp(outside);
    await waitFor(() => expect(folded(view)).toBe(true));
  });

  it("stays open when a focused control leaves the DOM (T-580)", async () => {
    const view = mount();
    cmFocus(view.container);
    await waitFor(() => expect(folded(view)).toBe(false));
    const help = view.container.querySelector<HTMLButtonElement>(
      'button[aria-label="Keyboard shortcuts"]',
    ) as HTMLButtonElement;
    leaveFor(view, help);
    // Chromium blurs a node on its way out, as a popover closed by Escape is;
    // what it hands focus back to must still be there.
    fireEvent.focusOut(help, { relatedTarget: null });
    help.remove();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(folded(view)).toBe(false);

    // Nothing inside holds focus now, so the next press outside is the leave.
    fireEvent.pointerDown(outside);
    fireEvent.pointerUp(outside);
    await waitFor(() => expect(folded(view)).toBe(true));
  });

  it("opens from the opener's click, not from the press that focuses it", async () => {
    const view = mount();
    const button = opener(view) as HTMLButtonElement;
    // The press focuses the opener first; unfolding then would remove it
    // before its click could arrive.
    fireEvent.pointerDown(button);
    button.focus();
    fireEvent.focusIn(button);
    expect(folded(view)).toBe(true);
    fireEvent.pointerUp(button);
    button.click();
    await waitFor(() => expect(folded(view)).toBe(false));
    expect(document.activeElement).toBe(cmView(view.container).contentDOM);
  });

  it("unfolds before it focuses, and folds back if the focus never lands (T-585)", async () => {
    const view = mount();
    const content = cmView(view.container).contentDOM;
    // Folded on a phone the box is static at the page end: a focus that
    // reached it there would scroll the page down to it.
    let foldedAtFocus: boolean | null = null;
    const focus = vi.spyOn(content, "focus").mockImplementation(() => {
      foldedAtFocus = folded(view);
    });
    (opener(view) as HTMLButtonElement).click();
    expect(focus).toHaveBeenCalled();
    expect(foldedAtFocus).toBe(false);
    // The mocked focus went nowhere, so nothing engaged the box.
    await waitFor(() => expect(folded(view)).toBe(true));
  });

  it("leaves the box as it was when the watchers list opens (T-586)", async () => {
    const view = mount({ atEnd: true, watchers: [watcher(CLAUDE)] });
    const line = view.container.querySelector(
      "[data-composer-watchers] button",
    ) as HTMLButtonElement;
    const openList = async () => {
      fireEvent.pointerDown(line);
      fireEvent.pointerUp(line);
      // Radix hands focus to the list the moment it opens.
      act(() => line.click());
      return waitFor(() => {
        const found = document.querySelector<HTMLElement>(
          '[data-slot="popover-content"]',
        );
        expect(found?.contains(document.activeElement)).toBe(true);
        return found as HTMLElement;
      });
    };

    // Unfolding under the list would move the line it hangs from.
    await openList();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(folded(view)).toBe(true);
    act(() => line.click());
    await waitFor(() =>
      expect(
        document.querySelector('[data-slot="popover-content"]'),
      ).toBeNull(),
    );

    cmFocus(view.container);
    await waitFor(() => expect(folded(view)).toBe(false));
    leaveFor(view, line);
    await openList();
    expect(folded(view)).toBe(false);
  });
});

/**
 * `useCommentComposer` belongs to the page, above the keyed `Composer`, so the
 * key cannot reach its `pending` list. A failure from card 7 that survived the
 * jump would render its "sending failed" row on card 8 with a Retry that posts
 * card 7's body to card 8 (T-317).
 */
describe("a failed comment across a card change", () => {
  it("does not follow the reader to the next card", async () => {
    const createComment = vi
      .spyOn(api, "createComment")
      .mockRejectedValue(new Error("offline"));
    const hook = renderHook(
      ({ issueNumber }: { issueNumber: number }) =>
        useCommentComposer("p", issueNumber, ME),
      {
        initialProps: { issueNumber: 7 },
        wrapper: ({ children }) => (
          <QueryClientProvider client={testQueryClient()}>
            {children}
          </QueryClientProvider>
        ),
      },
    );

    act(() =>
      hook.result.current.send("a comment for card 7", {
        slug: "p",
        issueNumber: 7,
      }),
    );
    await waitFor(() =>
      expect(hook.result.current.pending[0]?.failed).toBe(true),
    );

    hook.rerender({ issueNumber: 8 });
    expect(hook.result.current.pending).toEqual([]);

    // And there is nothing left to retry into the wrong card.
    createComment.mockClear();
    act(() => hook.result.current.retry(0));
    expect(createComment).not.toHaveBeenCalled();
  });
});

/** What the timeline lands on the end for, wherever the reader was (T-917). */
describe("the composer's count of submissions", () => {
  it("counts a comment, its retry, and a slash-command submission", async () => {
    vi.spyOn(api, "createComment").mockRejectedValue(new Error("offline"));
    vi.spyOn(api, "submitCommands").mockResolvedValue({} as never);
    const hook = renderHook(() => useCommentComposer("p", 7, ME), {
      wrapper: ({ children }) => (
        <QueryClientProvider client={testQueryClient()}>
          {children}
        </QueryClientProvider>
      ),
    });
    const target = { slug: "p", issueNumber: 7 };
    expect(hook.result.current.sent).toBe(0);

    act(() => hook.result.current.send("a comment", target));
    expect(hook.result.current.sent).toBe(1);
    await waitFor(() =>
      expect(hook.result.current.pending[0]?.failed).toBe(true),
    );

    const key = hook.result.current.pending[0]?.key ?? -1;
    act(() => hook.result.current.retry(key));
    expect(hook.result.current.sent).toBe(2);
    // A retry with nothing behind it sends nothing.
    act(() => hook.result.current.retry(-1));
    expect(hook.result.current.sent).toBe(2);

    await act(() =>
      hook.result.current.sendWithCommands(
        "",
        [{ type: "status", status_id: 3 }],
        target,
      ),
    );
    expect(hook.result.current.sent).toBe(3);
  });
});

/** T-540: the line above the box, and the phone opener that carries it. */
describe("Composer watchers", () => {
  const line = (view: { container: HTMLElement }) =>
    view.container.querySelector("[data-composer-watchers]");

  it("shows the line in the folded state, and labels the opener", () => {
    const view = mount({ watchers: [watcher(CLAUDE), watcher(CLAUDE)] });
    expect(folded(view)).toBe(true);
    expect(line(view)?.textContent).toContain(
      "Claude Agent (2 sessions) is watching this card",
    );
    expect(opener(view)?.getAttribute("aria-label")).toBe(
      "Comment — watched by Claude Agent (2 sessions)",
    );
  });

  it("keeps the line once the box unfolds", async () => {
    const view = mount({ watchers: [watcher(CLAUDE), watcher(BOT)] });
    cmFocus(view.container);
    await waitFor(() => expect(folded(view)).toBe(false));
    expect(line(view)?.textContent).toContain(
      "Claude Agent and Bot One are watching this card",
    );
  });

  it("shows the line at the page end, where the opener stands aside", () => {
    const view = mount({ atEnd: true, watchers: [watcher(BOT)] });
    expect(
      opener(view)?.closest("[data-state]")?.getAttribute("data-state"),
    ).toBe("hidden");
    expect(line(view)?.textContent).toContain("Bot One is watching this card");
  });

  it("renders no line, and the plain opener, without watchers", () => {
    const view = mount();
    expect(line(view)).toBeNull();
    expect(opener(view)?.hasAttribute("aria-label")).toBe(false);
    expect(opener(view)?.textContent).toBe(" Comment");
  });
});

describe("the comment box's report on a broken command (T-805)", () => {
  commandVerdictCases(async () => {
    const view = mount();
    await waitFor(() => expect(cmView(view.container)).toBeDefined());
    return {
      container: view.container,
      submit: () => submitButton(view),
      sent: () =>
        (view.onSend as ReturnType<typeof vi.fn>).mock.calls.length +
        (view.onSendWithCommands as ReturnType<typeof vi.fn>).mock.calls.length,
    };
  });
});

describe("a command the reader's role does not run (T-1092)", () => {
  const REASON = "/close: you can't run this command in this project";
  const sends = (view: ReturnType<typeof mount>) =>
    (view.onSend as ReturnType<typeof vi.fn>).mock.calls.length +
    (view.onSendWithCommands as ReturnType<typeof vi.fn>).mock.calls.length;
  afterEach(() => vi.useRealTimers());

  it("is reported once the draft is still, and the button asks for the fix", async () => {
    const view = mount({ role: "reporter" });
    await waitFor(() => expect(cmView(view.container)).toBeDefined());
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    act(() => cmSetValue(view.container, "Thanks!\n/close"));
    expect(alerts(view)).toEqual([]);
    act(() => vi.advanceTimersByTime(VERDICT_DELAY_MS));
    expect(alerts(view)).toEqual([REASON]);
    expect(submitButton(view).disabled).toBe(true);
    expect(labelOf(view)).toBe("Fix the command");
    // Said nowhere as something the press would do.
    expect(describedBy(view)).toBeNull();
  });

  it("stops a send at once, with the words kept, and lets the rest go", async () => {
    const view = mount({ role: "reporter" });
    cmSetValue(view.container, "Thanks!\n/close");
    await waitFor(() => expect(labelOf(view)).toBe("Comment"));
    act(() => cmPressKey(view.container, "Enter", { ctrlKey: true }));
    await waitFor(() => expect(alerts(view)).toEqual([REASON]));
    expect(sends(view)).toBe(0);
    expect(cmGetValue(view.container)).toBe("Thanks!\n/close");

    cmSetValue(view.container, "Thanks!");
    await waitFor(() => expect(labelOf(view)).toBe("Comment"));
    fireEvent.click(submitButton(view));
    await waitFor(() =>
      expect(view.onSend).toHaveBeenCalledWith("Thanks!", ON_CARD_7, "comment"),
    );
  });

  it("leaves /me, which is a way to comment", async () => {
    const view = mount({ role: "reporter" });
    cmSetValue(view.container, "/me is looking");
    await waitFor(() => expect(labelOf(view)).toBe("Post action"));
    fireEvent.click(submitButton(view));
    await waitFor(() =>
      expect(view.onSend).toHaveBeenCalledWith(
        "is looking",
        ON_CARD_7,
        "action",
      ),
    );
  });
});

describe("the comment box's placeholder (T-805)", () => {
  afterEach(() => vi.restoreAllMocks());

  const openedPlaceholder = async (view: { container: HTMLElement }) => {
    cmFocus(view.container);
    await waitFor(() => expect(folded(view)).toBe(false));
    return cmPlaceholder(view.container);
  };

  it("spells a reference this project's way, under a prefix", async () => {
    const view = mount({ reference: "ALP" });
    expect(await openedPlaceholder(view)).toBe(
      "Write a comment… (ALP-N references other issues, / runs a command)",
    );
  });

  it("spells it #N without one", async () => {
    const view = mount({ reference: null });
    expect(await openedPlaceholder(view)).toBe(
      "Write a comment… (#N references other issues, / runs a command)",
    );
  });

  it("says only Write a comment… until the project's spelling is read", async () => {
    vi.spyOn(api, "getReferenceConfig").mockReturnValue(new Promise(() => {}));
    const view = mount();
    expect(await openedPlaceholder(view)).toBe("Write a comment…");
    // Still nothing to read a moment later: the wait is the spelling's.
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(cmPlaceholder(view.container)).toBe("Write a comment…");
  });

  it("says no more than Write a comment… to a role that runs no command (T-1092)", async () => {
    for (const role of ["reporter", "guest"] as const) {
      const view = mount({ reference: "ALP", role });
      expect(await openedPlaceholder(view)).toBe("Write a comment…");
      view.unmount();
    }
  });

  it("says only Write a comment… while folded", () => {
    const view = mount({ reference: "ALP" });
    expect(folded(view)).toBe(true);
    expect(cmPlaceholder(view.container)).toBe("Write a comment…");
  });
});

describe("the shortcut help under the plain text box (T-805)", () => {
  afterEach(() => setPlainTextEditor(false));

  const help = (view: { container: HTMLElement }) =>
    view.container.querySelector('button[aria-label="Keyboard shortcuts"]');

  it("is not drawn for a textarea, whose keys it would not be", async () => {
    setPlainTextEditor(true);
    const view = mount();
    const box = view.container.querySelector("textarea");
    expect(box).not.toBeNull();
    fireEvent.focusIn(box as HTMLTextAreaElement);
    await waitFor(() => expect(folded(view)).toBe(false));
    expect(
      view.container.querySelector('button[type="submit"]'),
    ).not.toBeNull();
    expect(help(view)).toBeNull();
  });

  it("is back once the setting is off and the box mounts again", async () => {
    setPlainTextEditor(true);
    const first = mount();
    first.unmount();
    setPlainTextEditor(false);
    const view = mount();
    cmFocus(view.container);
    await waitFor(() => expect(folded(view)).toBe(false));
    expect(help(view)).not.toBeNull();
  });
});

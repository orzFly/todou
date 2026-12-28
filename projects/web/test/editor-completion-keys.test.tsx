import {
  type CompletionContext,
  completionStatus,
  selectedCompletion,
  startCompletion,
} from "@codemirror/autocomplete";
import { QueryClient } from "@tanstack/react-query";
import { act, render, waitFor } from "@testing-library/react";
import type {
  IssueListItem,
  IssueListPage,
  Label,
  Member,
  Project,
  ReferenceConfig,
  ReferenceDirectory,
  Status,
} from "@todou/shared";
import { describe, expect, it, vi } from "vitest";
import { issueCompletionQuery } from "../src/api/issues.ts";
import { membersQuery, projectsQuery } from "../src/api/queries.ts";
import {
  referenceConfigQuery,
  referenceDirectoryQuery,
} from "../src/api/references.ts";
import { MarkdownEditor } from "../src/components/shared/markdown-editor.tsx";
import { ReviewSubmitDialog } from "../src/components/spec/review-submit.tsx";
import { mentionCompletionSource } from "../src/lib/editor/mention-completion.ts";
import {
  editorCompletion,
  refCompletionSource,
} from "../src/lib/editor/ref-completion.ts";
import { commandCompletion } from "../src/lib/editor/slash-commands.ts";
import { buildCommandRegistry } from "../src/lib/slash-commands.ts";
import { cmGetValue, cmInput, cmPressKey, cmType, cmView } from "./cm.ts";
import { renderWithProviders } from "./render.tsx";

/**
 * Which keys the completion panel owns, and which ones it leaves to the
 * browser. Asserted through `defaultPrevented`, because focus movement is a
 * browser default action that happy-dom does not perform.
 */

const item = (number: number, title: string): IssueListItem => ({
  number,
  id: number,
  title,
  body_preview: null,
  status: {
    id: 1,
    name: "Todo",
    category: "open",
    color: "#000000",
    position: 0,
    is_default: true,
    remind_once: false,
  },
  author: {
    id: 1,
    login: "alice",
    display_name: "Alice",
    kind: "human",
    avatar_url: null,
    owner: null,
  },
  assignees: [],
  labels: [],
  created_at: "2026-01-01T00:00:00.000Z",
  updated_at: "2026-01-01T00:00:00.000Z",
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
});

function seededClient(): QueryClient {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const config: ReferenceConfig = {
    format: { prefix: "T", history: [] },
    autolinks: [],
  };
  const directory: ReferenceDirectory = {
    entries: [
      {
        prefix: "M",
        slug: "mirror",
        from: "2020-01-01T00:00:00.000Z",
        to: null,
      },
    ],
    contested: [],
  };
  for (const slug of ["todou", "mirror"]) {
    client.setQueryData(referenceConfigQuery(slug).queryKey, config);
    client.setQueryData(issueCompletionQuery(slug).queryKey, {
      items: [item(1, "First")],
      next_cursor: null,
    } satisfies IssueListPage);
  }
  client.setQueryData(referenceDirectoryQuery.queryKey, directory);
  client.setQueryData(
    projectsQuery.queryKey,
    ["todou", "mirror"].map(
      (slug): Project => ({
        id: 1,
        slug,
        name: `The ${slug} project`,
        description: "",
        created_at: "2026-01-01T00:00:00.000Z",
      }),
    ),
  );
  return client;
}

const editor = () => {
  const client = seededClient();
  return render(
    <MarkdownEditor
      ariaLabel="Body"
      extensions={editorCompletion([refCompletionSource("todou", client)])}
    />,
  );
};

/**
 * Long enough to cover both of upstream's delays: `activateOnTypingDelay`
 * before the panel opens, and the `interactionDelay` within which
 * `acceptCompletion` refuses so that a fast typist accepts nothing by
 * accident.
 */
const UPSTREAM_DELAYS = 200;

const settle = () =>
  new Promise((resolve) => setTimeout(resolve, UPSTREAM_DELAYS));

async function panelFor(root: ParentNode, text: string): Promise<void> {
  act(() => cmType(root, text));
  await waitFor(() =>
    expect(completionStatus(cmView(root).state)).toBe("active"),
  );
  await settle();
}

describe("the completion panel's keys", () => {
  it("accepts a card candidate on Tab", async () => {
    const view = editor();
    await panelFor(view.container, "see T-");
    const event = cmPressKey(view.container, "Tab");
    expect(cmGetValue(view.container)).toBe("see T-1 ");
    expect(event.defaultPrevented).toBe(true);
  });

  it("keeps the pending space through completion's effect transactions", async () => {
    const view = editor();
    await panelFor(view.container, "see T-");
    cmPressKey(view.container, "Tab");
    await waitFor(() =>
      expect(completionStatus(cmView(view.container).state)).toBeNull(),
    );
    await settle();
    startCompletion(cmView(view.container));

    const handled = cmInput(view.container, "，");
    expect(cmGetValue(view.container)).toBe("see T-1，");
    expect(handled).toBe(true);
  });

  it("leaves Tab to the browser with no panel open", async () => {
    const view = editor();
    cmType(view.container, "plain prose");
    // Waiting out the delays first, so this is a source that ran and found
    // nothing rather than one that had not started yet.
    await settle();
    expect(completionStatus(cmView(view.container).state)).toBeNull();
    const event = cmPressKey(view.container, "Tab");
    expect(cmGetValue(view.container)).toBe("plain prose");
    expect(event.defaultPrevented).toBe(false);
  });

  it("leaves Shift-Tab alone, so focus still walks backwards", async () => {
    const view = editor();
    await panelFor(view.container, "see T-");
    const event = cmPressKey(view.container, "Tab", { shiftKey: true });
    expect(cmGetValue(view.container)).toBe("see T-");
    expect(event.defaultPrevented).toBe(false);
  });

  it("keeps the project row space-free and reopens on mirror's cards", async () => {
    const view = editor();
    await panelFor(view.container, "see mir");
    cmPressKey(view.container, "Tab");
    expect(cmGetValue(view.container)).toBe("see mirror/");
    await waitFor(() =>
      expect(completionStatus(cmView(view.container).state)).toBe("active"),
    );
    await settle();
    cmPressKey(view.container, "Enter");
    expect(cmGetValue(view.container)).toBe("see mirror/1 ");
  });

  // A sentence that ends in a word naming a project opens the project panel;
  // Enter there ends the line, and the project is Tab's or a click's.
  it("ends the line on Enter after a word that names a project", async () => {
    const view = editor();
    await panelFor(view.container, "…and the mirror");
    expect(selectedCompletion(cmView(view.container).state)?.type).toBe(
      "project-ref",
    );
    cmPressKey(view.container, "Enter");
    expect(cmGetValue(view.container)).toBe("…and the mirror\n");
    expect(completionStatus(cmView(view.container).state)).toBeNull();
  });

  it("still takes the project on Tab there, and opens its cards", async () => {
    const view = editor();
    await panelFor(view.container, "…and the mirror");
    cmPressKey(view.container, "Tab");
    expect(cmGetValue(view.container)).toBe("…and the mirror/");
    await waitFor(() =>
      expect(completionStatus(cmView(view.container).state)).toBe("active"),
    );
  });

  it("takes a card on Enter in a panel a prefix opened", async () => {
    const view = editor();
    await panelFor(view.container, "see M-");
    cmPressKey(view.container, "Enter");
    expect(cmGetValue(view.container)).toBe("see M-1 ");
  });

  it("takes a person on Enter in the @ panel", async () => {
    const client = seededClient();
    client.setQueryData(membersQuery("todou").queryKey, [
      {
        user: {
          id: 2,
          login: "alice",
          display_name: "Alice",
          kind: "human",
          avatar_url: null,
          owner: null,
        },
        role: "writer",
        created_at: "2026-01-01T00:00:00.000Z",
      },
    ] satisfies Member[]);
    const view = render(
      <MarkdownEditor
        ariaLabel="Body"
        extensions={editorCompletion([
          mentionCompletionSource("todou", client),
        ])}
      />,
    );
    await panelFor(view.container, "thanks @al");
    cmPressKey(view.container, "Enter");
    expect(cmGetValue(view.container)).toBe("thanks @alice ");
  });

  it("lets the open panel consume Enter without inserting a newline", async () => {
    const view = editor();
    await panelFor(view.container, "see T-");
    const event = cmPressKey(view.container, "Enter");
    expect(event.defaultPrevented).toBe(true);
    expect(cmGetValue(view.container)).toBe("see T-1 ");
    expect(cmGetValue(view.container)).not.toContain("\n");
    cmPressKey(view.container, "Enter");
    expect(cmGetValue(view.container)).toBe("see T-1\n");
  });

  it("spends the first Escape on the panel, not on the dialog around it", async () => {
    const onClose = vi.fn();
    const view = renderWithProviders(
      <ReviewSubmitDialog
        slug="todou"
        issueNumber={23}
        currentVersion={3}
        drafts={[]}
        open
        onClose={onClose}
        onSubmitted={() => {}}
      />,
      seededClient(),
    );
    await view.findByRole("button", { name: "Comment" });
    await panelFor(view.baseElement, "see T-");

    cmPressKey(view.baseElement, "Escape");
    expect(onClose).not.toHaveBeenCalled();
    expect(cmGetValue(view.baseElement)).toBe("see T-");
    expect(completionStatus(cmView(view.baseElement).state)).toBeNull();

    cmPressKey(view.baseElement, "Escape");
    expect(onClose).toHaveBeenCalledOnce();
  });
});

const commandRegistry = buildCommandRegistry({
  statuses: [
    {
      id: 1,
      name: "Todo",
      category: "open",
      color: "#000000",
      position: 0,
      is_default: true,
      remind_once: false,
    } satisfies Status,
    {
      id: 2,
      name: "Done",
      category: "closed",
      color: "#000000",
      position: 1,
      is_default: false,
      remind_once: false,
    } satisfies Status,
  ],
  labels: [] as Label[],
  members: [] as Member[],
  me: undefined,
  surface: "comment",
  role: "writer",
});

const commandExtensions = editorCompletion([
  commandCompletion(() => commandRegistry),
]);

describe("a box left before its panel came (T-1254)", () => {
  /** `#` typed in a box whose cards answer only once `answer` is called. */
  async function asked() {
    let answer: () => void = () => {};
    const answered = new Promise<void>((resolve) => {
      answer = resolve;
    });
    const source = vi.fn(async (context: CompletionContext) => {
      const word = context.matchBefore(/#\d*$/);
      await answered;
      return word && { from: word.from, options: [{ label: "#17" }] };
    });
    const { container } = render(
      <MarkdownEditor extensions={editorCompletion([source])} />,
    );
    const view = cmView(container);
    view.focus();
    act(() => cmType(container, "你好#"));
    const settled = () =>
      act(() => new Promise((done) => setTimeout(done, 40)));
    return { container, view, source, answer, settled };
  }

  it("opens nothing with an answer that comes after", async () => {
    const { container, view, source, answer, settled } = await asked();
    await waitFor(() => expect(source).toHaveBeenCalled());
    view.contentDOM.blur();
    await settled();
    answer();
    await settled();
    expect(completionStatus(view.state)).toBeNull();
    view.focus();
    cmPressKey(container, "Enter");
    expect(cmGetValue(container)).toBe("你好#\n");
  });

  it("does not ask for one it was about to ask for", async () => {
    const { view, source } = await asked();
    expect(completionStatus(view.state)).toBe("pending");
    view.contentDOM.blur();
    await act(() => new Promise((done) => setTimeout(done, 200)));
    expect(source).not.toHaveBeenCalled();
    expect(completionStatus(view.state)).toBeNull();
  });

  it("still opens one in a box the focus came straight back to", async () => {
    const { view, source, answer, settled } = await asked();
    await waitFor(() => expect(source).toHaveBeenCalled());
    view.contentDOM.blur();
    view.focus();
    await settled();
    answer();
    await waitFor(() => expect(completionStatus(view.state)).toBe("active"));
  });
});

describe("the slash panel's keys", () => {
  it("ends the command on Enter rather than reaching force", async () => {
    const view = render(
      <MarkdownEditor ariaLabel="Body" extensions={commandExtensions} />,
    );
    await panelFor(view.container, "/hide-all ");
    cmPressKey(view.container, "Enter");
    expect(cmGetValue(view.container)).toBe("/hide-all \n");
  });

  it("reaches force one row down, so nothing was dropped", async () => {
    const view = render(
      <MarkdownEditor ariaLabel="Body" extensions={commandExtensions} />,
    );
    await panelFor(view.container, "/hide-all ");
    cmPressKey(view.container, "ArrowDown");
    cmPressKey(view.container, "Enter");
    expect(cmGetValue(view.container)).toBe("/hide-all force");
  });

  it("takes a command name on Enter", async () => {
    const view = render(
      <MarkdownEditor ariaLabel="Body" extensions={commandExtensions} />,
    );
    await panelFor(view.container, "/unhi");
    cmPressKey(view.container, "Enter");
    expect(cmGetValue(view.container)).toBe("/unhide-all\n");
  });
});

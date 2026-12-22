import type { QueryClient } from "@tanstack/react-query";
import { act, cleanup, fireEvent, waitFor } from "@testing-library/react";
import type {
  Attachment,
  Issue,
  IssueListItem,
  MePrefs,
  ReferenceConfig,
  ReferenceDirectory,
  SpecCommentItem,
  TimelineComment,
  TimelineEvent,
} from "@todou/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  attachmentsQuery,
  attachmentTextQuery,
} from "../src/api/attachments.ts";
import {
  commentRefQuery,
  issueRefQuery,
  type ResolvedCommentRef,
} from "../src/api/issue-refs.ts";
import { issueQuery } from "../src/api/issues.ts";
import { prefsQuery } from "../src/api/prefs.ts";
import {
  labelsQuery,
  membersQuery,
  projectsQuery,
  statusesQuery,
} from "../src/api/queries.ts";
import {
  referenceConfigQuery,
  referenceDirectoryQuery,
} from "../src/api/references.ts";
import { specCommentsQuery } from "../src/api/spec.ts";
import { MarkdownView } from "../src/components/shared/markdown-view.tsx";
import { EventGroup } from "../src/components/timeline/event-group.tsx";
import { EventRow } from "../src/components/timeline/event-row.tsx";
import { renderWithProviders, testQueryClient } from "./render.tsx";

// A `.txt` document card renders through CodeBlock, whose real pierre CodeView
// is lazy and paints into a shadow root.
vi.mock("@pierre/diffs/react", () => ({
  CodeView: ({ items }: { items: Array<{ file: { contents: string } }> }) => (
    <pre>
      <code>{items.map((item) => item.file.contents).join("\n")}</code>
    </pre>
  ),
  MultiFileDiff: () => null,
}));

const author = {
  id: 1,
  login: "alice",
  display_name: "Alice",
  kind: "human" as const,
  avatar_url: null,
  owner: null,
};

const refItem = (number: number, title: string): IssueListItem => ({
  id: number,
  number,
  title,
  body_preview: null,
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
  created_at: "2026-08-12T00:00:00Z",
  updated_at: "2026-08-12T00:00:00Z",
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

const commentOf = (
  id: number,
  body: string,
  hiddenAt: string | null = null,
): TimelineComment => ({
  type: "comment",
  id,
  author,
  body,
  created_at: "2026-08-12T00:00:00Z",
  component: null,
  edited_at: null,
  resolved_at: null,
  hidden_at: hiddenAt,
  agent_context: null,
});

const config: ReferenceConfig = {
  format: { prefix: "T", history: [] },
  autolinks: [],
};

const PREFS: MePrefs = {
  show_weak_unread: true,
  ref_placement_list: "before",
  ref_placement_board: "own_line",
  ref_placement_detail: "before",
  ref_placement_reference: "before",
  boxed_ref_links: true,
  truncate_ref_title: true,
  show_repeated_ref_title: false,
  open_external_links_in_new_tab: false,
  project_icon_fallback: "colorful_text",
  user_avatar_fallback: "monochrome_text",
  board_column_tint: "header",
  load_external_images: false,
  html_network_access: false,
};

const BODY = "the preview body, in full";

const directory: ReferenceDirectory = { entries: [], contested: [] };

const clients: QueryClient[] = [];

afterEach(() => {
  cleanup();
  for (const client of clients.splice(0)) client.clear();
  vi.restoreAllMocks();
});

function seeded(comment: TimelineComment = commentOf(42, BODY)): QueryClient {
  const client = testQueryClient();
  clients.push(client);
  client.setQueryData(referenceConfigQuery("todou").queryKey, config);
  // Every query the preview's own MarkdownView mounts, so a cache miss cannot
  // be mistaken for a request the hover itself made.
  client.setQueryData<ReferenceDirectory>(
    referenceDirectoryQuery.queryKey,
    directory,
  );
  client.setQueryData(projectsQuery.queryKey, [
    {
      id: 1,
      slug: "todou",
      name: "todou",
      description: "",
      created_at: "2026-08-12T00:00:00Z",
    },
  ]);
  client.setQueryData(issueRefQuery("todou", 7).queryKey, refItem(7, "Target"));
  client.setQueryData<ResolvedCommentRef | null>(
    commentRefQuery("todou", 7, comment.id).queryKey,
    () => ({
      ...comment,
      at: { slug: "todou", number: 7, commentId: comment.id },
    }),
  );
  client.setQueryData(prefsQuery.queryKey, PREFS);
  client.setQueryData(labelsQuery("todou").queryKey, []);
  client.setQueryData(statusesQuery("todou").queryKey, [
    refItem(7, "Target").status,
  ]);
  client.setQueryData(membersQuery("todou").queryKey, []);
  const pageKey = issueQuery("todou", 1).queryKey;
  client.setQueryDefaults(pageKey, { staleTime: 60_000 });
  client.setQueryData<Issue>(pageKey, {
    ...refItem(1, "Reading page"),
    body: "",
  });
  return client;
}

function expectCommentIdentity(trigger: Element) {
  const refs = trigger.querySelectorAll("[data-comment-ref]");
  expect(refs).toHaveLength(1);
  const ref = refs[0] as HTMLElement;
  const parts = [...ref.querySelectorAll("[data-ref-part]")];
  expect(parts.map((part) => part.textContent).join("")).toBe("T-7#comment-42");
  for (const part of parts) {
    expect(
      part.closest("[hidden], [aria-hidden='true'], .hidden, .sr-only"),
    ).toBeNull();
    expect(getComputedStyle(part).display).not.toBe("none");
    expect(getComputedStyle(part).visibility).not.toBe("hidden");
    expect(getComputedStyle(part).visibility).not.toBe("collapse");
  }
  expect(
    ref.closest("[hidden], [aria-hidden='true'], .hidden, .sr-only"),
  ).toBeNull();
  expect(getComputedStyle(ref).display).not.toBe("none");
  expect(getComputedStyle(ref).visibility).not.toBe("hidden");
  const authors = trigger.querySelectorAll("[data-comment-author]");
  expect(authors).toHaveLength(1);
  expect(authors[0]?.textContent).toBe(" by Alice");
  expect(ref.contains(authors[0] ?? null)).toBe(false);
  expect(authors[0]?.contains(ref)).toBe(false);
  expect([...trigger.querySelectorAll("[data-ref-part]")]).toEqual(parts);
  expect(trigger.textContent?.match(/#comment-\d+/g)).toEqual(["#comment-42"]);
  expect(trigger.textContent).not.toContain("comment by");
  expect(trigger.getAttribute("href")).toBe(
    "/projects/todou/issues/7#comment-42",
  );
}

// React synthesizes onPointerEnter from the pointerover/pointerout pair, so
// firing `pointerEnter` itself reaches no handler.
const hover = (el: Element, pointerType: "mouse" | "touch" = "mouse") => {
  fireEvent.pointerOver(el, { pointerType, bubbles: true });
};

/** The card is portalled out of the render container. */
const cards = () =>
  document.querySelectorAll("[data-slot='hover-card-content']");

/**
 * Real timers throughout: the open delay is a Radix `setTimeout`, and a fake
 * clock has to be advanced from outside the `waitFor` that is watching for
 * the result, which deadlocks the two against each other.
 */
const opened = () =>
  waitFor(() => {
    const el = cards()[0];
    expect(el).toBeDefined();
    return el as HTMLElement;
  });

/** Long enough that an open would have happened, for the negative cases. */
const pastTheDelay = () =>
  act(() => new Promise<void>((resolve) => setTimeout(resolve, 700)));

describe("comment hover card (T-371)", () => {
  it("previews the comment on hover", async () => {
    const view = renderWithProviders(
      <MarkdownView source={null} slug="todou">
        {"see [T-7#comment-42](/projects/todou/issues/7#comment-42)"}
      </MarkdownView>,
      seeded(),
    );
    const trigger = await waitFor(() => {
      const el = view.container.querySelector("a[data-comment-link='42']");
      expect(el).not.toBeNull();
      return el as HTMLElement;
    });
    expectCommentIdentity(trigger);
    hover(trigger);
    const card = await opened();
    expect(card.textContent).toContain(BODY);
    expect(card.textContent).toContain("Alice");
  });

  // The card's own header, not the card: the preview body can hold @mentions,
  // which render user links of their own and would answer for this one.
  // Nesting is not a worry here — the content is portalled out of the trigger
  // (T-391).
  it("links the previewed comment's author", async () => {
    const view = renderWithProviders(
      <MarkdownView source={null} slug="todou">
        {"see [T-7#comment-42](/projects/todou/issues/7#comment-42)"}
      </MarkdownView>,
      seeded(),
    );
    const trigger = await waitFor(() => {
      const el = view.container.querySelector("a[data-comment-link='42']");
      expect(el).not.toBeNull();
      return el as HTMLElement;
    });
    hover(trigger);
    const header = (await opened()).firstElementChild as HTMLElement;

    expect(
      [...header.querySelectorAll('a[href^="/users/"]')].map((a) =>
        a.getAttribute("href"),
      ),
    ).toEqual(["/users/alice"]);
  });

  it("asks the server for nothing the link had not already fetched", async () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const view = renderWithProviders(
      <MarkdownView source={null} slug="todou">
        {"see [T-7#comment-42](/projects/todou/issues/7#comment-42)"}
      </MarkdownView>,
      seeded(),
    );
    const trigger = await waitFor(() => {
      const el = view.container.querySelector("a[data-comment-link='42']");
      expect(el).not.toBeNull();
      return el as HTMLElement;
    });
    expectCommentIdentity(trigger);
    const before = fetchSpy.mock.calls.map((call) => String(call[0]));
    hover(trigger);
    const card = await opened();
    expect(card.textContent).toContain(BODY);
    expect(card.textContent).toContain("Alice");
    expect(fetchSpy.mock.calls.map((call) => String(call[0]))).toEqual(before);
    fetchSpy.mockRestore();
  });

  it("does not open for a touch pointer", async () => {
    const view = renderWithProviders(
      <MarkdownView source={null} slug="todou">
        {"see [T-7#comment-42](/projects/todou/issues/7#comment-42)"}
      </MarkdownView>,
      seeded(),
    );
    const trigger = await waitFor(() => {
      const el = view.container.querySelector("a[data-comment-link='42']");
      expect(el).not.toBeNull();
      return el as HTMLElement;
    });
    hover(trigger, "touch");
    await pastTheDelay();
    expect(cards()).toHaveLength(0);
  });

  it.each([
    ["hidden", true, false],
    ["resolved", false, true],
    ["hidden and resolved", true, true],
  ] as const)(
    "retains the full ID for a readable %s comment and preserves hover privacy",
    async (_state, hidden, resolved) => {
      const body = "The confirmed comment's full body";
      const note: TimelineComment = {
        ...commentOf(42, body, hidden ? "2026-08-13T00:00:00Z" : null),
        resolved_at: resolved ? "2026-08-13T01:00:00Z" : null,
      };
      const client = seeded(note);
      const fetchSpy = vi.spyOn(globalThis, "fetch");
      const view = renderWithProviders(
        <MarkdownView source={null} slug="todou">
          {"see [T-7#comment-42](/projects/todou/issues/7#comment-42)"}
        </MarkdownView>,
        client,
      );
      const trigger = await waitFor(() => {
        const el = view.container.querySelector("a[data-comment-link='42']");
        expect(el).not.toBeNull();
        return el as HTMLElement;
      });
      expectCommentIdentity(trigger);
      for (const key of [
        issueRefQuery("todou", 7).queryKey,
        commentRefQuery("todou", 7, 42).queryKey,
      ]) {
        const state = client.getQueryState(key);
        expect(state).toMatchObject({
          status: "success",
          fetchStatus: "idle",
          isInvalidated: false,
        });
        expect(Date.now() - (state?.dataUpdatedAt ?? 0)).toBeLessThan(60_000);
      }
      hover(trigger);
      const card = await opened();
      expect(card.textContent).toContain("Alice");
      expect(
        card.querySelector('a[href="/projects/todou/issues/7#comment-42"]'),
      ).not.toBeNull();
      if (hidden) {
        expect(card.textContent).toContain("This comment is hidden.");
        expect(document.body.textContent).not.toContain(body);
      } else {
        expect(card.textContent).toContain(body);
        expect(card.textContent).not.toContain("This comment is hidden.");
      }
      expectCommentIdentity(trigger);
      expect(fetchSpy).not.toHaveBeenCalled();
    },
  );

  it("stops at one level: the preview's own comment link is not a trigger", async () => {
    const view = renderWithProviders(
      <MarkdownView source={null} slug="todou">
        {"see [T-7#comment-42](/projects/todou/issues/7#comment-42)"}
      </MarkdownView>,
      seeded(
        commentOf(
          42,
          "again [T-7#comment-42](/projects/todou/issues/7#comment-42)",
        ),
      ),
    );
    const trigger = await waitFor(() => {
      const el = view.container.querySelector("a[data-comment-link='42']");
      expect(el).not.toBeNull();
      return el as HTMLElement;
    });
    hover(trigger);
    const card = await opened();
    const inner = card.querySelector("a[data-comment-link='42']");
    expect(inner).not.toBeNull();
    expect(inner?.getAttribute("data-state")).toBeNull();
    hover(inner as HTMLElement);
    await pastTheDelay();
    expect(cards()).toHaveLength(1);
  });

  it("works on a timeline event row's comment reference", async () => {
    const event: TimelineEvent = {
      type: "event",
      id: 1,
      event_type: "referenced",
      actor: author,
      agent_context: null,
      payload: {
        by_project: "todou",
        by_project_id: 1,
        by_issue: 7,
        by_comment: 42,
      },
      created_at: "2026-08-12T00:00:00Z",
    };
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    const view = renderWithProviders(
      <EventRow event={event} slug="todou" />,
      seeded(),
    );
    const trigger = await waitFor(() => {
      const el = view.container.querySelector("a[data-comment-link='42']");
      expect(el).not.toBeNull();
      return el as HTMLElement;
    });
    expectCommentIdentity(trigger);
    expect(trigger.className).toBe("font-medium hover:underline");
    expect(
      trigger.querySelector(".inline-flex, .border, .truncate, .flex-none"),
    ).toBeNull();
    hover(trigger);
    const card = await opened();
    expect(card.textContent).toContain(BODY);
    expect(
      card.querySelector('a[href="/projects/todou/issues/7#comment-42"]'),
    ).not.toBeNull();
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it("draws a text document embed as a link, not a broken image", async () => {
    const EMBED =
      "![notes.txt](/api/projects/todou/attachments/9/download/notes.txt)";
    const client = seeded(commentOf(42, EMBED));
    const view = renderWithProviders(
      <MarkdownView source={null} slug="todou">
        {"see [T-7#comment-42](/projects/todou/issues/7#comment-42)"}
      </MarkdownView>,
      client,
    );
    const trigger = await waitFor(() => {
      const el = view.container.querySelector("a[data-comment-link='42']");
      expect(el).not.toBeNull();
      return el as HTMLElement;
    });
    hover(trigger);
    const card = await opened();

    expect(card.querySelector("img")).toBeNull();
    const link = card.querySelector("a[href$='notes.txt']");
    expect(link).not.toBeNull();
    expect(link?.textContent).toBe("notes.txt");
  });

  it("still renders the same embed as a document card in the body", async () => {
    const EMBED =
      "![notes.txt](/api/projects/todou/attachments/9/download/notes.txt)";
    const url = "/api/projects/todou/attachments/9/download/notes.txt";
    const client = seeded();
    client.setQueryData(attachmentsQuery("todou", 7).queryKey, [
      {
        id: 9,
        filename: "notes.txt",
        content_type: "text/plain",
        size: 12,
        url,
        uploader: author,
        created_at: "2026-08-12T00:00:00Z",
        aliases: [],
      } satisfies Attachment,
    ]);
    client.setQueryData(attachmentTextQuery(url).queryKey, "the document");
    const view = renderWithProviders(
      <MarkdownView source={null} slug="todou" issueNumber={7}>
        {EMBED}
      </MarkdownView>,
      client,
    );

    await waitFor(() => {
      expect(
        view.container.querySelector('[data-slot="content-frame"]'),
      ).not.toBeNull();
    });
    expect(view.container.querySelector("img")).toBeNull();
  });
});

describe("spec annotation hover card (T-406)", () => {
  const QUOTE = "one read-time count";
  const REVIEW = "why not a column, though?";

  const annotationOf = (hiddenAt: string | null = null): SpecCommentItem => ({
    comment_id: 4631,
    author,
    created_at: "2026-08-13T11:00:00Z",
    body: REVIEW,
    hidden_at: hiddenAt,
    anchor: {
      path: "design.md",
      version: 2,
      line_start: 42,
      line_end: 48,
      col_start: null,
      col_end: null,
      quote: QUOTE,
    },
    resolved: null,
    outdated: false,
    current_line_start: 42,
    current_line_end: 48,
  });

  const resolvedEvent = (via?: "hide"): TimelineEvent => ({
    type: "event",
    id: 1,
    event_type: "spec_comments_resolved",
    actor: author,
    agent_context: null,
    payload: {
      comment_ids: [4631],
      paths: ["design.md"],
      ...(via === undefined ? {} : { via }),
    },
    created_at: "2026-08-13T12:00:00Z",
  });

  const specSeeded = (item: SpecCommentItem): QueryClient => {
    const client = seeded();
    client.setQueryData(issueQuery("todou", 7).queryKey, {
      spec_version: 2,
    } as Issue);
    client.setQueryData(specCommentsQuery("todou", 7).queryKey, {
      current_version: 2,
      items: [item],
    });
    return client;
  };

  /** The row's anchor, opening the hidden block first when it is in there. */
  const rowTrigger = async (item: SpecCommentItem, via?: "hide") => {
    const view = renderWithProviders(
      <EventGroup
        family="spec_resolved"
        events={[resolvedEvent(via)]}
        slug="todou"
        issueNumber={7}
      />,
      specSeeded(item),
    );
    const toggle = await waitFor(() => {
      const group = view.container.querySelector('[data-testid="event-group"]');
      expect(group).not.toBeNull();
      return group?.querySelector('[data-testid="spec-hidden-toggle"]');
    });
    if (toggle) fireEvent.click(toggle);
    return await waitFor(() => {
      const el = view.container.querySelector("ul li a");
      expect(el).not.toBeNull();
      return el as HTMLElement;
    });
  };

  it("previews the reviewer's words beside the source they point at", async () => {
    hover(await rowTrigger(annotationOf()));
    const card = await opened();
    expect(card.textContent).toContain("design.md");
    expect(card.textContent).toContain("L42–48");
    expect(card.textContent).toContain(QUOTE);
    expect(card.textContent).toContain(REVIEW);
  });

  it("withholds a hidden annotation's body, keeping anchor and source", async () => {
    hover(await rowTrigger(annotationOf("2026-08-13T12:30:00Z"), "hide"));
    const card = await opened();
    // The pair that occurs in practice: hiding the comment is what settled
    // the annotation, and the listing is what says it is hidden.
    expect(card.textContent).not.toContain(REVIEW);
    expect(card.textContent).toContain("hidden");
    expect(card.textContent).toContain("design.md");
    expect(card.textContent).toContain(QUOTE);
  });
});

describe("referenced-by rows carry the issue preview (T-408)", () => {
  it("opens a card off a referenced by row", async () => {
    const event: TimelineEvent = {
      type: "event",
      id: 1,
      event_type: "referenced",
      actor: author,
      agent_context: null,
      payload: { by_issue: 7 },
      created_at: "2026-08-12T00:00:00Z",
    };
    const view = renderWithProviders(
      <EventGroup
        family="referenced"
        events={[event]}
        slug="todou"
        issueNumber={1}
      />,
      seeded(),
    );
    const trigger = await waitFor(() => {
      const el = view.container.querySelector("ul li a[data-issue-link='7']");
      expect(el).not.toBeNull();
      return el as HTMLElement;
    });
    hover(trigger);
    const card = await opened();
    expect(card.textContent).toContain("Target");
  });
});

/**
 * The chip names the author and nothing more; the preview it opens carries
 * the timeline header's pill (T-871), whichever of the two places the
 * reference sits in.
 */
describe("a comment preview carries the agent pill (T-871)", () => {
  const byAgent: TimelineComment = {
    ...commentOf(42, BODY),
    agent_context: {
      agent: "claude-code",
      model: "claude-opus-5-5",
      session_id: "sess-123",
    },
  };

  const expectPill = (card: HTMLElement) => {
    const header = card.firstElementChild as HTMLElement;
    const pills = header.querySelectorAll(
      "[data-testid='agent-context-badge']",
    );
    expect(pills).toHaveLength(1);
    expect(
      pills[0]?.querySelector("[data-testid='harness-icon-claude-code']"),
    ).not.toBeNull();
    expect(pills[0]?.textContent).toBe("claude-opus-5-5");
  };

  const expectBareChip = (trigger: HTMLElement) => {
    expectCommentIdentity(trigger);
    expect(
      trigger.querySelector(
        "[data-testid='agent-context-badge'], [data-testid^='harness-icon-']",
      ),
    ).toBeNull();
  };

  it("on a reference in a body", async () => {
    const view = renderWithProviders(
      <MarkdownView source={null} slug="todou">
        {"see [T-7#comment-42](/projects/todou/issues/7#comment-42)"}
      </MarkdownView>,
      seeded(byAgent),
    );
    const trigger = await waitFor(() => {
      const el = view.container.querySelector("a[data-comment-link='42']");
      expect(el).not.toBeNull();
      return el as HTMLElement;
    });
    expectBareChip(trigger);
    hover(trigger);
    expectPill(await opened());
  });

  it("on a timeline event row's reference", async () => {
    const event: TimelineEvent = {
      type: "event",
      id: 1,
      event_type: "referenced",
      actor: author,
      agent_context: null,
      payload: {
        by_project: "todou",
        by_project_id: 1,
        by_issue: 7,
        by_comment: 42,
      },
      created_at: "2026-08-12T00:00:00Z",
    };
    const view = renderWithProviders(
      <EventRow event={event} slug="todou" />,
      seeded(byAgent),
    );
    const trigger = await waitFor(() => {
      const el = view.container.querySelector("a[data-comment-link='42']");
      expect(el).not.toBeNull();
      return el as HTMLElement;
    });
    expectBareChip(trigger);
    hover(trigger);
    expectPill(await opened());
  });
});

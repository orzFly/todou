import { formatTimestamp } from "@orz/ui/components/timestamp";
import { QueryClient } from "@tanstack/react-query";
import { fireEvent, waitFor } from "@testing-library/react";
import type {
  AgentContext,
  Issue,
  IssueListItem,
  Project,
  ReferenceConfig,
  ReferenceDirectory,
  SpecCommentItem,
  TimelineComment,
  TimelineEvent,
  UserRef,
} from "@todou/shared";
import { MePrefs } from "@todou/shared";
import { useState } from "react";
import { describe, expect, it } from "vitest";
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
import { EventGroup } from "../src/components/timeline/event-group.tsx";
import { EventRow } from "../src/components/timeline/event-row.tsx";
import type { GroupFold } from "../src/components/timeline/group-events.ts";
import { expectPlainRef } from "./plain-ref.ts";
import { renderWithProviders } from "./render.tsx";
import { todouLook } from "./todou-look.ts";

const look = await todouLook();

const bot: UserRef = {
  id: 2,
  login: "bot-one",
  display_name: "Bot One",
  kind: "machine",
  avatar_url: null,
  owner: { id: 1, login: "alice" },
};

const session: AgentContext = {
  agent: "claude-code",
  model: "model-alpha",
  session_id: "session-a",
};

let nextId = 100;
function event(overrides: Partial<TimelineEvent>): TimelineEvent {
  return {
    type: "event",
    id: nextId++,
    event_type: "label_added",
    actor: bot,
    payload: { label: { id: 1, name: "bug", color: "#f00" } },
    created_at: "2026-08-13T12:00:00.000Z",
    agent_context: session,
    ...overrides,
  };
}

let nextLabelId = 1;
const label = (name: string, type: "label_added" | "label_removed") =>
  event({
    event_type: type,
    payload: { label: { id: nextLabelId++, name, color: "#0f0" } },
  });

const alice: UserRef = {
  id: 1,
  login: "alice",
  display_name: "Alice",
  kind: "human",
  avatar_url: null,
  owner: null,
};

const agent: UserRef = {
  id: 3,
  login: "claude-agent",
  display_name: "Claude Agent",
  kind: "machine",
  avatar_url: null,
  owner: { id: 1, login: "alice" },
};

const newcomer: UserRef = {
  id: 4,
  login: "newcomer",
  display_name: "Newcomer",
  kind: "human",
  avatar_url: null,
  owner: null,
};

/** Assignment payloads carry `{id, login}`, so the display name on screen
    can only come from the member list. */
const assign = (type: "assigned" | "unassigned", user: UserRef, at: string) =>
  event({
    event_type: type,
    payload: { user: { id: user.id, login: user.login } },
    created_at: at,
  });

/** The gesture the card reported: the middle assignee is picked and taken
    back off, leaving one person out and one person in. */
const handOff = () => [
  assign("unassigned", alice, "2026-08-13T12:00:32.000Z"),
  assign("assigned", agent, "2026-08-13T12:00:32.500Z"),
  assign("unassigned", agent, "2026-08-13T12:00:33.000Z"),
  assign("assigned", newcomer, "2026-08-13T12:00:34.000Z"),
];

const move = (from: [number, string], to: [number, string], at: string) =>
  event({
    event_type: "status_changed",
    payload: {
      from: { id: from[0], name: from[1] },
      to: { id: to[0], name: to[1] },
    },
    created_at: at,
  });

let nextFileId = 50;
const file = (filename: string) =>
  event({
    event_type: "attachment_added",
    payload: { attachment: { id: nextFileId++, filename } },
  });

/**
 * lucide puts the icon's identity in its own `lucide-*` class, and "where it
 * sits" is what the rest declare. Read off `classList`, never off the joined
 * string: `lucide-file-text` contains `lucide-file`, and a substring test
 * would let the fallback icon's assertion pass on a text file.
 */
const identityOf = (icon: Element | null | undefined) =>
  [...(icon?.classList ?? [])].find((c) => c.startsWith("lucide-")) ?? null;

const geometryOf = (icon: Element) => {
  // A reference's glyph is drawn in its status's colour.
  return Object.fromEntries(
    Object.entries(look.on(icon)).filter(
      ([name]) => name !== "color" && !name.startsWith("--rich-chip-"),
    ),
  );
};

const refItem = (number: number, title: string): IssueListItem => ({
  id: number,
  number,
  title,
  body_preview: null,
  status: {
    id: 1,
    name: "In Progress",
    category: "open",
    color: "#bf8700",
    position: 2,
    is_default: false,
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

const refComment = (id: number): TimelineComment => ({
  type: "comment",
  id,
  author: alice,
  body: "Comment body",
  created_at: "2026-08-12T00:00:00Z",
  edited_at: null,
  resolved_at: null,
  hidden_at: null,
  component: null,
  agent_context: null,
});

function seedComment(
  client: QueryClient,
  slug: string,
  number: number,
  id: number,
) {
  client.setQueryData<ResolvedCommentRef | null>(
    commentRefQuery(slug, number, id).queryKey,
    () => ({
      ...refComment(id),
      at: { slug, number, commentId: id },
    }),
  );
}

function expectCommentSource(link: HTMLAnchorElement, spelling: string) {
  const tokens = link.querySelectorAll("[data-comment-ref]");
  expect(tokens).toHaveLength(1);
  const token = tokens[0] as HTMLElement;
  const parts = [...token.querySelectorAll("[data-ref-part]")];
  expect(parts.map((part) => part.textContent).join("")).toBe(spelling);
  for (const part of parts) {
    expect(
      part.closest("[hidden], [aria-hidden='true'], .hidden, .sr-only"),
    ).toBeNull();
    expect(getComputedStyle(part).display).not.toBe("none");
    expect(getComputedStyle(part).visibility).not.toBe("hidden");
    expect(getComputedStyle(part).visibility).not.toBe("collapse");
  }
  expect(
    token.closest("[hidden], [aria-hidden='true'], .hidden, .sr-only"),
  ).toBeNull();
  expect(getComputedStyle(token).display).not.toBe("none");
  expect(getComputedStyle(token).visibility).not.toBe("hidden");
  const authors = link.querySelectorAll("[data-comment-author]");
  expect(authors).toHaveLength(1);
  expect(authors[0]?.textContent).toBe(" by Alice");
  expect(token.contains(authors[0] ?? null)).toBe(false);
  expect(authors[0]?.contains(token)).toBe(false);
  expect([...link.querySelectorAll("[data-ref-part]")]).toEqual(parts);
  expect(link.textContent?.match(/#comment-\d+/g)).toEqual([
    spelling.match(/#comment-\d+$/)?.[0],
  ]);
  expect(link.textContent).not.toContain("comment by");
  expectPlainRef(link, look);
}

const SINCE = "2026-08-01T00:00:00.000Z";

const configOf = (prefix: string): ReferenceConfig => ({
  format: { prefix, history: [{ prefix, effective_from: SINCE }] },
  autolinks: [],
});

const directory: ReferenceDirectory = {
  entries: [{ prefix: "M", slug: "mirror", from: SINCE, to: null }],
  contested: [],
};

const project = (id: number, slug: string): Project => ({
  id,
  slug,
  name: slug,
  description: "",
  created_at: SINCE,
});

/**
 * A viewer on `todou` who may also read `mirror` (project id 2, the
 * by_project_id the payloads carry), with `targets` seeding the batched
 * lookups each IssueLink makes.
 */
function crossClient(
  targets: Array<[string, IssueListItem]> = [],
): QueryClient {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  client.setQueryData(referenceConfigQuery("todou").queryKey, configOf("T"));
  client.setQueryData(referenceConfigQuery("mirror").queryKey, configOf("M"));
  client.setQueryData<ReferenceDirectory>(
    referenceDirectoryQuery.queryKey,
    directory,
  );
  client.setQueryData(projectsQuery.queryKey, [
    project(1, "todou"),
    project(2, "mirror"),
  ]);
  client.setQueryData(
    prefsQuery.queryKey,
    MePrefs.parse({
      ref_placement_reference: "before",
      truncate_ref_title: true,
    }),
  );
  client.setQueryData(labelsQuery("todou").queryKey, []);
  client.setQueryData(statusesQuery("todou").queryKey, [
    refItem(1, "Reading page").status,
  ]);
  client.setQueryData(membersQuery("todou").queryKey, []);
  const pageKey = issueQuery("todou", 1).queryKey;
  client.setQueryDefaults(pageKey, { staleTime: 60_000 });
  client.setQueryData<Issue>(pageKey, {
    ...refItem(1, "Reading page"),
    body: "",
  });
  for (const [slug, item] of targets) {
    client.setQueryData(issueRefQuery(slug, item.number).queryKey, item);
  }
  return client;
}

let nextAnnotationId = 4600;
const annotation = (
  over: Partial<SpecCommentItem> & { path?: string; line?: number } = {},
): SpecCommentItem => {
  const { path = "design.md", line = 42, ...rest } = over;
  return {
    comment_id: nextAnnotationId++,
    author: alice,
    created_at: "2026-08-13T11:00:00.000Z",
    body: "why not a column?",
    hidden_at: null,
    anchor: {
      path,
      version: 2,
      line_start: line,
      line_end: line,
      col_start: null,
      col_end: null,
      quote: "one read-time count",
    },
    resolved: null,
    outdated: false,
    current_line_start: line,
    current_line_end: line,
    ...rest,
  };
};

/** One resolve call, settling the annotations it is given. */
const resolveEvent = (items: SpecCommentItem[]) =>
  event({
    event_type: "spec_comments_resolved",
    payload: {
      comment_ids: items.map((i) => i.comment_id),
      paths: items.map((i) => i.anchor.path),
    },
  });

/** An issue whose spec listing the annotation rows can read. */
function specClient(items: SpecCommentItem[]): QueryClient {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  client.setQueryData(issueQuery("p", 1).queryKey, {
    spec_version: 2,
  } as Issue);
  client.setQueryData(specCommentsQuery("p", 1).queryKey, {
    current_version: 2,
    items,
  });
  return client;
}

/** A project whose assignees the member list can put a name to. */
function memberClient(): QueryClient {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  client.setQueryData(
    membersQuery("p").queryKey,
    [alice, agent, newcomer].map((user) => ({
      user,
      role: "writer",
      created_at: SINCE,
    })),
  );
  return client;
}

/**
 * The words of a collapsed group's sentence, the faces and dots left out.
 * None of it is cut short, so there is no tooltip to read it from (T-1097).
 */
const sentenceOf = (group: Element) => {
  const sentence = group.querySelector(".todou-event-head-row-sentence");
  const copy = sentence?.cloneNode(true) as Element;
  for (const picture of copy.querySelectorAll("[aria-hidden]"))
    picture.remove();
  return copy.textContent;
};

/** The sentences of the raw rows under an expanded group's header. */
const rowsUnder = (group: Element) =>
  [
    ...group.querySelectorAll(
      ".todou-event-group-run [data-slot='event-head-row']",
    ),
  ].map(sentenceOf);

/**
 * Whether `el` sits in a group drawn as having changed nothing: the group
 * takes its foreground away, so everything in it reads in the muted colour.
 */
const dimmed = (el: Element) => {
  const group = el.closest("[data-testid='event-group']");
  const drawn =
    group !== null &&
    look.on(group)["--orz-foreground"] === "var(--orz-muted-foreground)";
  expect(group?.hasAttribute("data-dim")).toBe(drawn);
  return drawn;
};

describe("EventGroup", () => {
  it("summarizes a mixed labels run GitHub-style", async () => {
    const { findByTestId, getByTitle, getAllByTitle } = renderWithProviders(
      <EventGroup
        family="labels"
        events={[
          label("area:infra", "label_added"),
          label("area:docs", "label_added"),
          label("kind:legacy", "label_removed"),
        ]}
        slug="p"
        issueNumber={1}
      />,
    );
    const group = await findByTestId("event-group");
    expect(group.textContent).toContain("3 items");
    // The summary itself is chips now; its plain-text mirror still spells
    // the names out for the truncation tooltip.
    expect(
      getByTitle(
        "added labels area:docs, area:infra · removed label kind:legacy",
      ),
    ).toBeTruthy();
    // Same prefix grouping as the list: one muted "area:" over value chips.
    for (const name of ["area:infra", "area:docs", "kind:legacy"]) {
      expect(getAllByTitle(name).length).toBeGreaterThan(0);
    }
    expect(getByTitle("area:infra").textContent).toBe("infra");
  });

  it("names added labels unscoped first, in the text and the chips (T-996)", async () => {
    const { findByTitle } = renderWithProviders(
      <EventGroup
        family="labels"
        events={[
          label("area:web", "label_added"),
          label("urgent", "label_added"),
        ]}
        slug="p"
        issueNumber={1}
      />,
    );
    const summary = await findByTitle("added labels urgent, area:web");
    expect(
      [...summary.querySelectorAll('[data-slot="badge"]')].map((n) =>
        n.getAttribute("title"),
      ),
    ).toEqual(["urgent", "area:web"]);
  });

  it("pills every hop of a status summary (T-171)", async () => {
    const { findByTestId } = renderWithProviders(
      <EventGroup
        family="status"
        events={[
          move([1, "Todo"], [2, "Next"], "2026-08-13T12:00:11.000Z"),
          move([2, "Next"], [3, "In Progress"], "2026-08-13T12:02:47.000Z"),
        ]}
        slug="p"
        issueNumber={1}
      />,
    );
    const group = await findByTestId("event-group");
    expect(sentenceOf(group)).toBe("moved Todo→In Progress");
    // One glyph per pill; the arrow between them is plain text.
    expect(
      group.querySelectorAll(".todou-event-group-names .todou-status-glyph"),
    ).toHaveLength(2);
  });

  it("collapses a status chain to its net transition", async () => {
    const { findByTestId } = renderWithProviders(
      <EventGroup
        family="status"
        events={[
          move([1, "Todo"], [2, "Next"], "2026-08-13T12:00:11.000Z"),
          move([2, "Next"], [3, "In Progress"], "2026-08-13T12:02:47.000Z"),
        ]}
        slug="p"
        issueNumber={1}
      />,
    );
    const group = await findByTestId("event-group");
    expect(sentenceOf(group)).toBe("moved Todo→In Progress");
    expect(dimmed(group)).toBe(false);
  });

  it("prints a noop chain in full, dimmed", async () => {
    const { findByTestId } = renderWithProviders(
      <EventGroup
        family="status"
        events={[
          move(
            [3, "In Progress"],
            [4, "Ready to Ship"],
            "2026-08-13T12:00:00.000Z",
          ),
          move(
            [4, "Ready to Ship"],
            [3, "In Progress"],
            "2026-08-13T12:01:00.000Z",
          ),
        ]}
        slug="p"
        issueNumber={1}
      />,
    );
    const group = await findByTestId("event-group");
    expect(sentenceOf(group)).toBe(
      "moved In Progress→Ready to Ship→In Progress",
    );
    expect(dimmed(group)).toBe(true);
  });

  // A sub-row is now a sentence around a chip, so its plain-text mirror
  // (the truncation tooltip) is what identifies it, not a single text node.
  it("expands to raw rows without repeating the actor", async () => {
    const { findByTestId, getByTestId, getAllByText } = renderWithProviders(
      <EventGroup
        family="labels"
        events={[
          label("area:infra", "label_added"),
          label("area:docs", "label_added"),
        ]}
        slug="p"
        issueNumber={1}
      />,
    );
    const group = await findByTestId("event-group");
    expect(rowsUnder(group)).toEqual([]);

    const toggle = getByTestId("event-group-toggle");
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");

    await waitFor(() =>
      expect(rowsUnder(group)).toEqual([
        "added label area:infra",
        "added label area:docs",
      ]),
    );
    // The header names the actor once; expanded sub-rows must not repeat it.
    expect(getAllByText("Bot One")).toHaveLength(1);

    fireEvent.click(toggle);
    await waitFor(() => expect(rowsUnder(group)).toEqual([]));
  });

  it("mounts expanded when the anchored event is inside", async () => {
    const events = [
      label("area:infra", "label_added"),
      label("area:docs", "label_added"),
    ];
    const { findByTestId } = renderWithProviders(
      <EventGroup
        family="labels"
        events={events}
        slug="p"
        issueNumber={1}
        anchorEventId={events[1]?.id}
      />,
    );
    expect(rowsUnder(await findByTestId("event-group"))).toContain(
      "added label area:docs",
    );
  });

  it("expands when the hash target arrives after mount", async () => {
    const events = [
      label("area:infra", "label_added"),
      label("area:docs", "label_added"),
    ];
    // In the app the hash flips via router state; a local harness stands in
    // for that so the test exercises the same prop transition.
    function Harness() {
      const [anchor, setAnchor] = useState<number | undefined>(undefined);
      return (
        <>
          <button
            type="button"
            data-testid="set-anchor"
            onClick={() => setAnchor(events[1]?.id)}
          >
            go
          </button>
          <EventGroup
            family="labels"
            events={events}
            slug="p"
            issueNumber={1}
            anchorEventId={anchor}
          />
        </>
      );
    }
    const { findByTestId, getByTestId } = renderWithProviders(<Harness />);
    const group = await findByTestId("event-group");
    expect(rowsUnder(group)).toEqual([]);

    fireEvent.click(getByTestId("set-anchor"));
    await waitFor(() =>
      expect(rowsUnder(group)).toContain("added label area:docs"),
    );
  });

  it("stamps the header with the first event's time and permalink", async () => {
    const first = move([1, "Todo"], [2, "Next"], "2026-08-13T12:00:11.000Z");
    const last = move(
      [2, "Next"],
      [3, "In Progress"],
      "2026-08-13T12:02:47.000Z",
    );
    const { findByTestId, container } = renderWithProviders(
      <EventGroup
        family="status"
        events={[first, last]}
        slug="p"
        issueNumber={1}
      />,
    );
    await findByTestId("event-group");
    const stamp = container.querySelector(
      `a[href*="event-${first.id}"]`,
    ) as HTMLAnchorElement | null;
    expect(stamp).toBeTruthy();
    // The first event's time; its `<time>` carries the full instant, and the
    // link adds no title of its own (T-800).
    expect(stamp?.title).toBe("");
    expect(stamp?.textContent).toBe(formatTimestamp(first.created_at));
    expect(stamp?.querySelector("time")?.title).toBeTruthy();
  });

  it("renders references as a resident block list, no expander (T-99)", async () => {
    const first = event({
      event_type: "referenced",
      payload: {
        by_project: "todou",
        by_project_id: 1,
        by_issue: 7,
        by_comment: 42,
      },
      created_at: "2026-08-13T08:00:00.000Z",
    });
    const last = event({
      event_type: "referenced",
      payload: { by_issue: 9 },
      created_at: "2026-08-13T14:30:00.000Z",
    });
    const client = crossClient([
      ["todou", refItem(7, "First source")],
      ["todou", refItem(9, "Last source")],
    ]);
    seedComment(client, "todou", 7, 42);
    const { findByTestId, queryByTestId, container } = renderWithProviders(
      <EventGroup
        family="referenced"
        events={[first, last]}
        slug="todou"
        issueNumber={1}
      />,
      client,
    );
    const group = await findByTestId("event-group");
    expect(group.textContent).toContain("referenced 2 times");
    expect(queryByTestId("event-group-toggle")).toBeNull();

    // Anchors sit on the resident list rows — `#event-N` deep links land
    // without any expansion — and each row's created_at is its tooltip,
    // written as a time on screen is rather than as the server's ISO (T-756).
    for (const e of [first, last]) {
      const row = container.querySelector(`li[id="event-${e.id}"]`);
      expect(row).toBeTruthy();
      expect(row?.getAttribute("title")).toBe(formatTimestamp(e.created_at));
    }
    await waitFor(() => {
      expect(container.querySelector('[data-issue-link="7"]')).toBeTruthy();
      expect(container.querySelector('[data-issue-link="9"]')).toBeTruthy();
      expect(container.querySelector('[data-comment-link="42"]')).toBeTruthy();
    });
    const commentLink = container.querySelector(
      'a[data-comment-link="42"]',
    ) as HTMLAnchorElement;
    expectCommentSource(commentLink, "T-7#comment-42");
    expect(commentLink.textContent).toBe(
      "T-7 First source · #comment-42 by Alice",
    );
    expect(commentLink.getAttribute("href")).toBe(
      "/projects/todou/issues/7#comment-42",
    );
    const issueLink = container.querySelector('a[data-issue-link="9"]');
    expect(issueLink?.textContent).toBe("T-9 Last source");
    expect(issueLink?.getAttribute("href")).toBe("/projects/todou/issues/9");
    expect(issueLink?.querySelector("[data-comment-ref]")).toBeNull();
    expect(issueLink?.querySelector("[data-comment-author]")).toBeNull();
    expect(issueLink?.querySelector("svg")).not.toBeNull();

    // Header stamp: the first event's permalink and time.
    const stamp = container.querySelector(
      `a[href*="event-${first.id}"]`,
    ) as HTMLAnchorElement | null;
    expect(stamp?.textContent).toBe(formatTimestamp(first.created_at));
  });

  it("renders a lone reference through the same block list (T-99)", async () => {
    const only = event({
      event_type: "referenced",
      payload: { by_issue: 7, by_comment: 42 },
      created_at: "2026-08-13T08:00:00.000Z",
    });
    const client = crossClient([["todou", refItem(7, "Only source")]]);
    seedComment(client, "todou", 7, 42);
    const { findByTestId, queryByTestId, container } = renderWithProviders(
      <EventGroup
        family="referenced"
        events={[only]}
        slug="todou"
        issueNumber={1}
      />,
      client,
    );
    const group = await findByTestId("event-group");
    expect(group.textContent).toContain("referenced 1 time");
    expect(group.textContent).not.toContain("1 times");
    expect(queryByTestId("event-group-toggle")).toBeNull();
    expect(container.querySelector(`li[id="event-${only.id}"]`)).toBeTruthy();
    const link = await waitFor(() => {
      const anchor = container.querySelector('a[data-comment-link="42"]');
      expect(anchor).not.toBeNull();
      return anchor as HTMLAnchorElement;
    });
    expectCommentSource(link, "T-7#comment-42");
    expect(link.textContent).toBe("T-7 Only source · #comment-42 by Alice");
    expect(link.getAttribute("href")).toBe(
      "/projects/todou/issues/7#comment-42",
    );
    const stamp = container.querySelector(
      `a[href*="event-${only.id}"]`,
    ) as HTMLAnchorElement | null;
    expect(stamp?.textContent).toBe(formatTimestamp(only.created_at));
  });

  it("points each source at its own project (T-256)", async () => {
    const local = event({
      event_type: "referenced",
      payload: { by_issue: 7 },
    });
    const cross = event({
      event_type: "cross_referenced",
      payload: { by_project: "mirror", by_project_id: 2, by_issue: 3 },
    });
    const { findByTestId, container } = renderWithProviders(
      <EventGroup
        family="referenced"
        events={[local, cross]}
        slug="todou"
        issueNumber={1}
      />,
      crossClient([
        ["todou", refItem(7, "Local source")],
        ["mirror", refItem(3, "Mirror source")],
      ]),
    );
    const group = await findByTestId("event-group");
    expect(group.textContent).toContain("referenced 2 times");

    const localLink = await waitFor(() => {
      const el = container.querySelector('a[data-issue-link="7"]');
      expect(el).not.toBeNull();
      return el as HTMLAnchorElement;
    });
    expect(localLink.getAttribute("href")).toBe("/projects/todou/issues/7");
    expect(localLink.textContent).toBe("T-7 Local source");
    expect(localLink.querySelector("[data-comment-ref]")).toBeNull();
    expect(localLink.querySelector("[data-comment-author]")).toBeNull();

    // The guard on the list row's own resolution: spelling by_issue in this
    // project's terms lands on todou#3, a real card and therefore a wrong
    // link nothing later can catch.
    const crossLink = await waitFor(() => {
      const el = container.querySelector('a[data-issue-project="mirror"]');
      expect(el).not.toBeNull();
      return el as HTMLAnchorElement;
    });
    expect(crossLink.getAttribute("href")).toBe("/projects/mirror/issues/3");
    expect(crossLink.textContent).toContain("Mirror source");
    expect(crossLink.textContent).toBe("mirror/M-3 Mirror source");
    expect(crossLink.querySelector("[data-comment-ref]")).toBeNull();
    expect(crossLink.querySelector("[data-comment-author]")).toBeNull();
  });

  it("keeps a source it cannot name in the list, unlinked", async () => {
    // A row whose project the reader's directory does not answer for. The
    // SQL predicate normally keeps such a row out entirely; what is left
    // here is the window while the directory is still loading, and the row
    // must render as something rather than crash the group.
    const unnamed = event({
      event_type: "referenced",
      payload: { by_project_id: 987654, by_issue: 3 },
    });
    const { findByTestId, container } = renderWithProviders(
      <EventGroup
        family="referenced"
        events={[unnamed]}
        slug="todou"
        issueNumber={1}
      />,
      crossClient(),
    );
    await findByTestId("event-group");
    const row = container.querySelector(`li[id="event-${unnamed.id}"]`);
    expect(row).toBeTruthy();
    // `#3` would read as this project's card 3 (T-757).
    expect(row?.textContent).toContain("another card");
    expect(row?.textContent).not.toContain("#3");
    expect(row?.querySelector("a")).toBeNull();
  });

  it("names a move's dropped labels unscoped first (T-996)", async () => {
    // Events written before T-996 kept whatever order the move read.
    const movedIn = event({
      event_type: "moved_in",
      payload: {
        from_project: "mirror",
        from_project_id: 2,
        from_number: 3,
        status_from: "Todo",
        status_to: "Todo",
        dropped_labels: ["kind:x", "solo"],
      },
    });
    const { container } = renderWithProviders(
      <EventRow event={movedIn} slug="todou" />,
      crossClient([["mirror", refItem(3, "Mirror source")]]),
    );
    await waitFor(() =>
      expect(container.textContent).toContain("dropped labels: solo, kind:x"),
    );
  });

  it("names a lone reference it cannot place as another card (T-757)", async () => {
    const unnamed = event({
      event_type: "referenced",
      payload: { by_project_id: 987654, by_issue: 3 },
    });
    const { container } = renderWithProviders(
      <EventRow event={unnamed} slug="todou" />,
      crossClient(),
    );
    await waitFor(() =>
      expect(container.textContent).toContain("referenced by another card"),
    );
    expect(container.textContent).not.toContain("#3");
    expect(container.querySelector("a[data-issue-link]")).toBeNull();
  });

  it.each(["referenced", "cross_referenced"] as const)(
    "shows a complete cross-project comment identity in a %s group",
    async (eventType) => {
      const cross = event({
        event_type: eventType,
        payload: {
          by_project: "mirror",
          by_project_id: 2,
          by_issue: 3,
          by_comment: 42,
        },
      });
      const client = crossClient([["mirror", refItem(3, "Mirror source")]]);
      seedComment(client, "mirror", 3, 42);
      const { container } = renderWithProviders(
        <EventGroup
          family="referenced"
          events={[cross]}
          slug="todou"
          issueNumber={1}
        />,
        client,
      );
      const link = await waitFor(() => {
        const el = container.querySelector('a[data-comment-link="42"]');
        expect(el).not.toBeNull();
        return el as HTMLAnchorElement;
      });
      expect(link.getAttribute("data-issue-link")).toBe("3");
      expect(link.getAttribute("data-issue-project")).toBe("mirror");
      expect(link.getAttribute("href")).toBe(
        "/projects/mirror/issues/3#comment-42",
      );
      expectCommentSource(link, "mirror/M-3#comment-42");
      expect(link.textContent).toBe(
        "mirror/M-3 Mirror source · #comment-42 by Alice",
      );
      for (const key of [
        issueRefQuery("mirror", 3).queryKey,
        commentRefQuery("mirror", 3, 42).queryKey,
      ]) {
        const state = client.getQueryState(key);
        expect(state).toMatchObject({
          status: "success",
          fetchStatus: "idle",
          isInvalidated: false,
        });
        expect(Date.now() - (state?.dataUpdatedAt ?? 0)).toBeLessThan(60_000);
      }
    },
  );

  it("gives every attached file a row and a permalink of its own", async () => {
    const fileEvents = [
      event({
        event_type: "attachment_added",
        payload: { attachment: { id: 5, filename: "before.png" } },
      }),
      event({
        event_type: "attachment_added",
        payload: { attachment: { id: 6, filename: "after.png" } },
      }),
    ];
    const { findByTestId, queryByTestId } = renderWithProviders(
      <EventGroup
        family="attachments"
        events={fileEvents}
        slug="p"
        issueNumber={1}
      />,
    );
    const group = await findByTestId("event-group");
    expect(group.textContent).toContain("attached 2 files");

    const rows = [...group.querySelectorAll("li")];
    expect(rows.map((li) => li.textContent)).toEqual([
      "before.png",
      "after.png",
    ]);
    // The `#event-N` targets sit on the rows, so a permalink lands on the
    // file itself with nothing left to expand — and nothing to expand with.
    expect(rows.map((li) => li.id)).toEqual(
      fileEvents.map((e) => `event-${e.id}`),
    );
    expect(queryByTestId("event-group-toggle")).toBeNull();
  });

  it("renders a lone attachment exactly like several", async () => {
    const lone = event({
      event_type: "attachment_added",
      payload: { attachment: { id: 7, filename: "only.png" } },
    });
    const { findByTestId } = renderWithProviders(
      <EventGroup
        family="attachments"
        events={[lone]}
        slug="p"
        issueNumber={1}
      />,
    );
    const group = await findByTestId("event-group");
    expect(group.textContent).toContain("attached 1 file");
    const rows = [...group.querySelectorAll("li")];
    expect(rows).toHaveLength(1);
    expect(rows[0]?.textContent).toBe("only.png");
    expect(rows[0]?.id).toBe(`event-${lone.id}`);
  });

  it("lists deleted files under one header, unlinked (T-700)", async () => {
    const deletions = [
      event({
        event_type: "attachment_deleted",
        payload: { attachment: { id: 5, filename: "report.html" } },
      }),
      event({
        event_type: "attachment_deleted",
        payload: { attachment: { id: 6, filename: "report.xlsx" } },
      }),
    ];
    const { findByTestId } = renderWithProviders(
      <EventGroup
        family="attachments_deleted"
        events={deletions}
        slug="p"
        issueNumber={1}
      />,
    );
    const group = await findByTestId("event-group");
    expect(group.textContent).toContain("deleted 2 files");
    const rows = [...group.querySelectorAll("li")];
    expect(rows.map((li) => li.textContent)).toEqual([
      "report.html",
      "report.xlsx",
    ]);
    expect(rows.map((li) => li.id)).toEqual(
      deletions.map((e) => `event-${e.id}`),
    );
    expect(group.querySelectorAll("li a, li button")).toHaveLength(0);
  });

  it("reads a hand-off as an arrow between the two who net out", async () => {
    const { findByTestId, getByTestId } = renderWithProviders(
      <EventGroup
        family="assignees"
        events={handOff()}
        slug="p"
        issueNumber={1}
      />,
      memberClient(),
    );
    const group = await findByTestId("event-group");
    expect(sentenceOf(group)).toBe("reassigned Alice→Newcomer");
    // The assignee who was picked and dropped is cancelled from the summary,
    // and the expander is where it stays readable.
    expect(group.textContent).not.toContain("Claude Agent");

    fireEvent.click(getByTestId("event-group-toggle"));
    await waitFor(() => {
      expect(rowsUnder(group)).toContain("assigned Claude Agent");
      expect(rowsUnder(group)).toContain("unassigned Claude Agent");
    });
  });

  it("spells both halves out when the net is not one for one", async () => {
    const { findByTestId } = renderWithProviders(
      <EventGroup
        family="assignees"
        events={[
          assign("unassigned", alice, "2026-08-13T12:00:32.000Z"),
          assign("assigned", agent, "2026-08-13T12:00:33.000Z"),
          assign("assigned", newcomer, "2026-08-13T12:00:34.000Z"),
        ]}
        slug="p"
        issueNumber={1}
      />,
      memberClient(),
    );
    expect(sentenceOf(await findByTestId("event-group"))).toBe(
      "assigned Claude AgentNewcomer · unassigned Alice",
    );
  });

  it("leaves out the half with nobody in it", async () => {
    const { findByTestId } = renderWithProviders(
      <EventGroup
        family="assignees"
        events={[
          assign("assigned", agent, "2026-08-13T12:00:33.000Z"),
          assign("assigned", newcomer, "2026-08-13T12:00:34.000Z"),
        ]}
        slug="p"
        issueNumber={1}
      />,
      memberClient(),
    );
    expect(sentenceOf(await findByTestId("event-group"))).toBe(
      "assigned Claude AgentNewcomer",
    );
  });

  // Cut to one line, it was the arrow and the one it points to that went
  // (T-1097). What wraps has no tooltip, and nothing to say in one.
  it("cuts neither the hand-off nor the move short", async () => {
    for (const [family, events] of [
      ["assignees", handOff()],
      [
        "status",
        [
          move([1, "Todo"], [2, "Next"], "2026-08-13T12:00:11.000Z"),
          move([2, "Next"], [3, "In Progress"], "2026-08-13T12:02:47.000Z"),
        ],
      ],
    ] as const) {
      const view = renderWithProviders(
        <EventGroup
          family={family}
          events={[...events]}
          slug="p"
          issueNumber={1}
        />,
        memberClient(),
      );
      const group = await view.findByTestId("event-group");
      const sentence = group.querySelector(".todou-event-head-row-sentence");
      expect(sentence?.className).toContain("sm:flex-wrap");
      expect(sentence?.textContent).toContain("→");
      // Where the line breaks, the arrow stays with what it leaves.
      expect(
        sentence?.querySelector(".todou-event-row-from")?.textContent,
      ).toMatch(/→$/);
      expect(group.querySelector(".sm\\:truncate")).toBeNull();
      // No tooltip for the whole of it; a status has one, for its own name.
      expect(
        group.querySelector("span[title]:not(.todou-status-pill)"),
      ).toBeNull();
      view.unmount();
    }
  });

  it("prints a run that cancels out in full, dimmed", async () => {
    const { findByTestId } = renderWithProviders(
      <EventGroup
        family="assignees"
        events={[
          assign("assigned", agent, "2026-08-13T12:00:33.000Z"),
          assign("unassigned", agent, "2026-08-13T12:00:34.000Z"),
        ]}
        slug="p"
        issueNumber={1}
      />,
      memberClient(),
    );
    const group = await findByTestId("event-group");
    expect(sentenceOf(group)).toBe(
      "assigned Claude Agent · unassigned Claude Agent",
    );
    expect(dimmed(group)).toBe(true);
  });

  it("takes the header icon from the summary, not the first event", async () => {
    // The hand-off opens with an unassigned event, so the first event's icon
    // would contradict the sentence beside it.
    const { findByTestId, container } = renderWithProviders(
      <EventGroup
        family="assignees"
        events={handOff()}
        slug="p"
        issueNumber={1}
      />,
      memberClient(),
    );
    await findByTestId("event-group");
    expect(container.querySelectorAll("svg.lucide-user-plus")).toHaveLength(1);
    expect(container.querySelector("svg.lucide-user-minus")).toBeNull();
  });

  it("keeps the leaving icon when the net only lets people go", async () => {
    const { findByTestId, container } = renderWithProviders(
      <EventGroup
        family="assignees"
        events={[
          assign("unassigned", alice, "2026-08-13T12:00:33.000Z"),
          assign("unassigned", newcomer, "2026-08-13T12:00:34.000Z"),
        ]}
        slug="p"
        issueNumber={1}
      />,
      memberClient(),
    );
    await findByTestId("event-group");
    expect(container.querySelectorAll("svg.lucide-user-minus")).toHaveLength(1);
    expect(container.querySelector("svg.lucide-user-plus")).toBeNull();
  });

  it("gives every attached row one icon, inside its link (T-401)", async () => {
    const { findByTestId } = renderWithProviders(
      <EventGroup
        family="attachments"
        events={[file("before.png"), file("notes.md")]}
        slug="p"
        issueNumber={1}
      />,
    );
    const group = await findByTestId("event-group");
    const rows = [...group.querySelectorAll("li")];
    expect(rows).toHaveLength(2);
    for (const row of rows) {
      // Inside the anchor, so the icon is part of the click target and of
      // what a copied link visually belongs to.
      const icons = [...row.querySelectorAll("a svg")];
      expect(icons).toHaveLength(1);
      const plain = document.createElementNS(
        "http://www.w3.org/2000/svg",
        "svg",
      );
      plain.setAttribute("class", "mr-0.5 inline size-3.5 align-[-0.185em]");
      // Alone it would be the root, which has rules of its own.
      document.createElement("a").append(plain);
      expect(geometryOf(icons[0] as Element)).toEqual(geometryOf(plain));
      expect(geometryOf(plain)).toHaveProperty("width");
    }
  });

  it("draws each attached row from its own file type (T-401)", async () => {
    const { findByTestId } = renderWithProviders(
      <EventGroup
        family="attachments"
        events={[
          file("shot.png"),
          file("notes.md"),
          file("bundle.zip"),
          // The older tiers get the first look: `.ts` is TypeScript here,
          // not the MPEG transport stream the video tier would claim.
          file("index.ts"),
        ]}
        slug="p"
        issueNumber={1}
      />,
    );
    const group = await findByTestId("event-group");
    const rows = [...group.querySelectorAll("li")];
    expect(rows.map((row) => identityOf(row.querySelector("a svg")))).toEqual([
      "lucide-image",
      "lucide-file-text",
      "lucide-file-archive",
      "lucide-file-code-corner",
    ]);
  });

  it("leaves the paperclip on the attached group's header (T-401)", async () => {
    const { findByTestId } = renderWithProviders(
      <EventGroup
        family="attachments"
        events={[file("shot.png"), file("bundle.zip")]}
        slug="p"
        issueNumber={1}
      />,
    );
    const group = await findByTestId("event-group");
    // The header's own icon slot: the actor chip and the harness badge before
    // it also draw an svg up there.
    const headerIcon = group.querySelector(".todou-event-head-row-icon svg");
    expect(identityOf(headerIcon)).toBe("lucide-paperclip");
    // The division of labour: the header says "an attachment event", the
    // rows say which file. Neither one repeats the other.
    expect([...group.querySelectorAll("ul li a svg")].map(identityOf)).toEqual([
      "lucide-image",
      "lucide-file-archive",
    ]);
  });

  it("sits an attached row's icon where a referenced row's sits (T-401)", async () => {
    const referenced = event({
      event_type: "referenced",
      payload: { by_issue: 7 },
    });
    const { container } = renderWithProviders(
      <>
        <EventGroup
          family="referenced"
          events={[referenced]}
          slug="todou"
          issueNumber={1}
        />
        <EventGroup
          family="attachments"
          events={[file("shot.png")]}
          slug="todou"
          issueNumber={1}
        />
      </>,
      crossClient([["todou", refItem(7, "Local source")]]),
    );
    const rowIconOf = (groupIndex: number) =>
      waitFor(() => {
        const groups = container.querySelectorAll(
          '[data-testid="event-group"]',
        );
        expect(groups).toHaveLength(2);
        const icon = groups[groupIndex]?.querySelector("ul li a svg");
        expect(icon).not.toBeNull();
        return geometryOf(icon as Element);
      });
    const onReferences = await rowIconOf(0);
    const onAttachments = await rowIconOf(1);
    // Two icons carrying no geometry at all would also be "equal", and the
    // absolute values are pinned one test above.
    expect(onReferences).toHaveProperty("width");
    for (const same of ["display", "height", "vertical-align"])
      expect(onAttachments[same], same).toBe(onReferences[same]);
    // A status's glyph is narrower than a file's icon, and stands further
    // from its words (T-1222): the words of both start at one place.
    const room = (icon: Record<string, string>) =>
      ["width", "margin-right"]
        .map((side) =>
          Number(
            /^calc\(var\(--spacing\) \* ([\d.]+)\)$/.exec(
              icon[side] ?? "",
            )?.[1] ?? 1,
          ),
        )
        .reduce((sum, steps) => sum + steps);
    expect(room(onReferences)).toBe(4);
    expect(room(onAttachments)).toBe(4);
  });

  it("gives every resolved annotation a row, counting annotations", async () => {
    const a = annotation({ line: 42, body: "why not a column?" });
    const b = annotation({ line: 91, body: "this reads two ways" });
    const c = annotation({ path: "plan.md", line: 7, body: "no verification" });
    const events = [resolveEvent([a, b]), resolveEvent([c])];
    const { findByTestId } = renderWithProviders(
      <EventGroup
        family="spec_resolved"
        events={events}
        slug="p"
        issueNumber={1}
      />,
      specClient([a, b, c]),
    );
    const group = await findByTestId("event-group");
    // Two events, three annotations: the header counts what the rows are.
    expect(group.textContent).toContain("resolved 3 spec comments");
    const rows = [...group.querySelectorAll("li")];
    expect(rows.map((li) => li.textContent)).toEqual([
      "design.md L42“why not a column?”",
      "design.md L91“this reads two ways”",
      "plan.md L7“no verification”",
    ]);
  });

  it("starts resolved rows with a decorative comment icon, including revealed rows", async () => {
    const shown = annotation();
    const hidden = annotation({ hidden_at: "2026-08-13T12:30:00.000Z" });
    const { findByTestId } = renderWithProviders(
      <EventGroup
        family="spec_resolved"
        events={[resolveEvent([shown, hidden])]}
        slug="p"
        issueNumber={1}
      />,
      specClient([shown, hidden]),
    );
    const group = await findByTestId("event-group");
    fireEvent.click(await findByTestId("spec-hidden-toggle"));
    await waitFor(() => expect(group.querySelectorAll("li a")).toHaveLength(2));
    for (const link of group.querySelectorAll("li a")) {
      const icon = link.parentElement?.firstElementChild as Element;
      expect(identityOf(icon)).toBe("lucide-message-square-text");
      expect(icon.getAttribute("aria-hidden")).toBe("true");
      expect(look.on(icon)).toMatchObject(look.words("size-3.5"));
      expect(icon.classList.contains("shrink-0")).toBe(true);
      expect(link.parentElement?.classList.contains("items-center")).toBe(true);
    }
  });

  it.each([
    [
      "Chinese",
      "很长的中文标题".repeat(20),
      "这条批注的摘要需要保持一行".repeat(10),
    ],
    [
      "English",
      "UnbrokenEnglishFilename".repeat(20),
      "UnbrokenEnglishWord".repeat(20),
    ],
  ])(
    "clips only resolved text leaves for long %s rows",
    async (_, path, body) => {
      // happy-dom checks the CSS/DOM contract, not actual layout or clipping.
      const item = annotation({ path, body });
      const { findByTestId } = renderWithProviders(
        <EventGroup
          family="spec_resolved"
          events={[resolveEvent([item])]}
          slug="p"
          issueNumber={1}
        />,
        specClient([item]),
      );
      const group = await findByTestId("event-group");
      const li = group.querySelector("li");
      const link = li?.querySelector("a");
      expect(link?.getAttribute("href")).toBe(
        `/projects/p/issues/1#comment-${item.comment_id}`,
      );
      const row = link?.parentElement;
      const label = link?.firstElementChild;
      const snippet = row?.lastElementChild;
      expect(row?.classList.contains("flex")).toBe(true);
      expect(row?.classList.contains("min-w-0")).toBe(true);
      expect(link?.classList.contains("min-w-0")).toBe(true);
      expect(link?.classList.contains("max-w-1/2")).toBe(true);
      expect(link?.classList.contains("shrink-0")).toBe(true);
      expect(label?.classList.contains("block")).toBe(true);
      expect(label?.classList.contains("truncate")).toBe(true);
      expect(snippet?.classList.contains("min-w-0")).toBe(true);
      expect(snippet?.classList.contains("truncate")).toBe(true);
      // The link/hover trigger and icon stay outside the clipping text leaves.
      for (const node of [li, row, link]) {
        expect(node?.classList.contains("truncate")).toBe(false);
        expect(node?.classList.contains("overflow-hidden")).toBe(false);
      }
      expect(label?.textContent).toBe(`${path} L42`);
      expect(snippet?.textContent).toContain(body.slice(0, 60));
    },
  );

  it("puts each event's anchor on the first row it produced", async () => {
    const a = annotation({ line: 42 });
    const b = annotation({ line: 91 });
    const c = annotation({ path: "plan.md", line: 7 });
    const [first, second] = [resolveEvent([a, b]), resolveEvent([c])];
    if (!first || !second) throw new Error("no events");
    const { findByTestId } = renderWithProviders(
      <EventGroup
        family="spec_resolved"
        events={[first, second]}
        slug="p"
        issueNumber={1}
      />,
      specClient([a, b, c]),
    );
    const group = await findByTestId("event-group");
    const ids = [...group.querySelectorAll("li")].map((li) =>
      li.getAttribute("id"),
    );
    expect(ids).toEqual([`event-${first.id}`, null, `event-${second.id}`]);
  });

  it("folds hidden annotations into a closed block", async () => {
    const shown = [annotation({ line: 42 }), annotation({ line: 91 })];
    const buried = [7, 8, 9].map((line) =>
      annotation({ line, hidden_at: "2026-08-13T12:30:00.000Z" }),
    );
    const all = [...shown, ...buried];
    const { findByTestId, queryByText } = renderWithProviders(
      <EventGroup
        family="spec_resolved"
        events={[resolveEvent(all)]}
        slug="p"
        issueNumber={1}
      />,
      specClient(all),
    );
    const group = await findByTestId("event-group");
    expect(group.textContent).toContain("resolved 5 spec comments");
    const rowsOf = () =>
      [...group.querySelectorAll("li")].map((li) => li.textContent);
    expect(rowsOf()).toEqual([
      "design.md L42“why not a column?”",
      "design.md L91“why not a column?”",
      "3 hidden comments",
    ]);
    // Closed means absent, not merely unstyled: a hidden annotation's anchor
    // must not be readable off the DOM before the reader asks for it.
    expect(queryByText("design.md L7")).toBeNull();

    fireEvent.click(await findByTestId("spec-hidden-toggle"));
    await waitFor(() => {
      expect(rowsOf()).toEqual([
        "design.md L42“why not a column?”",
        "design.md L91“why not a column?”",
        "3 hidden comments",
        "design.md L7",
        "design.md L8",
        "design.md L9",
      ]);
    });
    // Revealed as anchors only — the body the hide took away stays away.
    const revealed = [...group.querySelectorAll("li")].slice(3);
    for (const li of revealed) {
      expect(li.textContent).not.toContain("why not a column?");
      expect(li.querySelector("a")).not.toBeNull();
    }
  });

  it("names an annotation by id when the event predates paths", async () => {
    // The group is the only face this family draws, so the degrade has to be
    // asserted here: renderEvent's own fallback is never what the app shows.
    const old = event({
      event_type: "spec_comments_resolved",
      payload: { comment_ids: [4601] },
    });
    const { findByTestId } = renderWithProviders(
      <EventGroup
        family="spec_resolved"
        events={[old]}
        slug="p"
        issueNumber={1}
      />,
      specClient([]),
    );
    const group = await findByTestId("event-group");
    const rows = [...group.querySelectorAll("li")];
    expect(rows).toHaveLength(1);
    expect(rows[0]?.textContent).toContain("spec comment #4601");
    // The permalink is what a rejected payload used to lose outright.
    expect(rows[0]?.getAttribute("id")).toBe(`event-${old.id}`);
  });

  it("keeps drawing a payload that carries a key the schema has no name for", async () => {
    // `paths` is present, so this case turns on strictness alone: the sibling
    // case above turns on `paths` being optional, and a mutation that changes
    // both at once would look like either one had been guarded.
    const odd = event({
      event_type: "spec_comments_resolved",
      payload: {
        comment_ids: [4601],
        paths: ["design.md"],
        settled_by: "cleanup",
      },
    });
    const { findByTestId } = renderWithProviders(
      <EventGroup
        family="spec_resolved"
        events={[odd]}
        slug="p"
        issueNumber={1}
      />,
      specClient([]),
    );
    const group = await findByTestId("event-group");
    const rows = [...group.querySelectorAll("li")];
    expect(rows).toHaveLength(1);
    expect(rows[0]?.textContent).toContain("design.md");
    expect(rows[0]?.getAttribute("id")).toBe(`event-${odd.id}`);
  });

  it("opens the hidden block for an #event-N anchor inside it", async () => {
    const buried = annotation({
      line: 7,
      hidden_at: "2026-08-13T12:30:00.000Z",
    });
    const only = resolveEvent([buried]);
    const { findByTestId } = renderWithProviders(
      <EventGroup
        family="spec_resolved"
        events={[only]}
        slug="p"
        issueNumber={1}
        anchorEventId={only.id}
      />,
      specClient([buried]),
    );
    const group = await findByTestId("event-group");
    await waitFor(() => {
      const rows = [...group.querySelectorAll("li")];
      // Singular, and the anchored row is out where the hash can reach it.
      expect(rows.map((li) => li.textContent)).toEqual([
        "1 hidden comment",
        "design.md L7",
      ]);
      expect(rows[1]?.getAttribute("id")).toBe(`event-${only.id}`);
    });
  });
});

describe("a group header's actor links to their page (T-391)", () => {
  // The header only — the expanded rows and the resident block list are
  // siblings of it, so a chip down there cannot answer for the header's.
  const headerLinksIn = (group: HTMLElement) =>
    [
      ...(group.firstElementChild as HTMLElement).querySelectorAll(
        'a[href^="/users/"]',
      ),
    ].map((a) => a.getAttribute("href"));

  it("links it on a summarized run", async () => {
    const { findByTestId } = renderWithProviders(
      <EventGroup
        family="labels"
        events={[
          label("area:infra", "label_added"),
          label("kind:legacy", "label_removed"),
        ]}
        slug="p"
        issueNumber={1}
      />,
    );
    const group = await findByTestId("event-group");
    expect(headerLinksIn(group)).toEqual(["/users/bot-one"]);
  });

  it("links it on a resident block list", async () => {
    const { findByTestId } = renderWithProviders(
      <EventGroup
        family="referenced"
        events={[
          event({ event_type: "referenced", payload: { by_issue: 7 } }),
          event({ event_type: "referenced", payload: { by_issue: 9 } }),
        ]}
        slug="p"
        issueNumber={1}
      />,
      crossClient(),
    );
    const group = await findByTestId("event-group");
    expect(headerLinksIn(group)).toEqual(["/users/bot-one"]);
  });
});

describe("the assignment summary names people you can reach (T-391)", () => {
  it("links each person the summary sentence names", async () => {
    const { findByTestId } = renderWithProviders(
      <EventGroup
        family="assignees"
        events={handOff()}
        slug="p"
        issueNumber={1}
      />,
      memberClient(),
    );
    const group = await findByTestId("event-group");

    // The summary sentence alone. The group header's actor chip is an anchor
    // of its own sitting right beside it, and would answer for these if the
    // whole header were searched. Two different logins for the same reason.
    const summary = group.querySelector(
      ".todou-event-head-row-sentence",
    ) as Element;
    expect(
      [...summary.querySelectorAll('a[href^="/users/"]')].map((a) =>
        a.getAttribute("href"),
      ),
    ).toEqual(["/users/alice", "/users/newcomer"]);
  });
});

describe("block groups (T-598)", () => {
  const block = (
    type: TimelineEvent["event_type"],
    role: string,
    other: number,
    projectId: number | null = 1,
  ) =>
    event({
      event_type: type,
      payload: {
        edge_id: 9000 + other,
        role,
        other_project_id: projectId,
        other_number: projectId === null ? null : other,
      },
    });

  const clear = (type: "block_cleared" | "block_reblocked", blocker: number) =>
    event({
      event_type: type,
      payload: {
        edge_id: 9000 + blocker,
        blocker_project_id: 1,
        blocker_number: blocker,
      },
    });

  const reference = (byIssue: number, byComment?: number) =>
    event({
      event_type: "referenced",
      payload:
        byComment === undefined
          ? { by_issue: byIssue }
          : { by_issue: byIssue, by_comment: byComment },
    });

  /** The fold a group carries for one host, as groupTimelineSides builds it. */
  const foldOf = (
    host: TimelineEvent,
    absorbed: { references?: TimelineEvent[]; undone?: TimelineEvent[] },
    expanded = false,
  ): GroupFold => {
    const fold = {
      references: absorbed.references ?? [],
      undone: absorbed.undone ?? [],
    };
    return {
      ...fold,
      expanded,
      collapsed: expanded ? 0 : fold.references.length + fold.undone.length,
      hosts: new Map([[host.id, fold]]),
    };
  };

  it.each([
    ["block_added", "blocked", "marked this blocked by"],
    ["block_added", "blocker", "marked this a blocker of"],
    ["block_removed", "blocked", "removed the block by"],
    ["block_removed", "blocker", "removed this card's block on"],
  ] as const)("heads %s/%s with its verb once", async (type, role, verb) => {
    const events = [block(type, role, 5), block(type, role, 6)];
    const { findByTestId, container } = renderWithProviders(
      <EventGroup family={type} events={events} slug="todou" issueNumber={1} />,
      crossClient([
        ["todou", refItem(5, "Five")],
        ["todou", refItem(6, "Six")],
      ]),
    );
    const group = await findByTestId("event-group");
    expect(group.textContent?.split(verb)).toHaveLength(2);
    const rows = container.querySelectorAll("li");
    expect([...rows].map((r) => r.id)).toEqual(
      events.map((e) => `event-${e.id}`),
    );
    await waitFor(() => {
      expect(container.querySelector('[data-issue-link="5"]')).toBeTruthy();
      expect(container.querySelector('[data-issue-link="6"]')).toBeTruthy();
    });
  });

  it.each([
    ["block_cleared", "cleared the block by"],
    ["block_reblocked", "re-applied the block by"],
  ] as const)("heads %s with its verb", async (type, verb) => {
    const { findByTestId, container } = renderWithProviders(
      <EventGroup
        family={type}
        events={[clear(type, 5)]}
        slug="todou"
        issueNumber={1}
      />,
      crossClient([["todou", refItem(5, "Five")]]),
    );
    expect((await findByTestId("event-group")).textContent).toContain(verb);
    await waitFor(() =>
      expect(container.querySelector('[data-issue-link="5"]')).toBeTruthy(),
    );
  });

  it("draws a lone block event as a header and one row", async () => {
    const only = block("block_added", "blocked", 5);
    const { findByTestId, container } = renderWithProviders(
      <EventGroup
        family="block_added"
        events={[only]}
        slug="todou"
        issueNumber={1}
      />,
      crossClient([["todou", refItem(5, "Five")]]),
    );
    await findByTestId("event-group");
    expect(container.querySelectorAll("li")).toHaveLength(1);
    expect(container.querySelector("li")?.title).toBe(
      formatTimestamp(only.created_at),
    );
  });

  it("keeps a card the reader cannot see as a row", async () => {
    const { findByTestId } = renderWithProviders(
      <EventGroup
        family="block_added"
        events={[block("block_added", "blocked", 5, null)]}
        slug="todou"
        issueNumber={1}
      />,
      crossClient(),
    );
    expect((await findByTestId("event-group")).textContent).toContain(
      "a card you cannot see",
    );
  });

  it("has no toggle when nothing was folded", async () => {
    const { findByTestId, queryByTestId } = renderWithProviders(
      <EventGroup
        family="block_added"
        events={[block("block_added", "blocked", 5)]}
        slug="todou"
        issueNumber={1}
      />,
      crossClient(),
    );
    await findByTestId("event-group");
    expect(queryByTestId("fold-toggle")).toBeNull();
  });

  it.each([
    [{ references: 1, undone: 0 }, "+1 reference"],
    [{ references: 4, undone: 0 }, "+4 references"],
    [{ references: 0, undone: 2 }, "+2 undone"],
    [{ references: 3, undone: 2 }, "+3 references · +2 undone"],
  ])("labels the toggle %o as %s", async (counts, label) => {
    const host = block("block_added", "blocked", 5);
    const folded = foldOf(host, {
      references: Array.from({ length: counts.references }, (_, i) =>
        reference(20 + i),
      ),
      undone: Array.from({ length: counts.undone }, (_, i) =>
        block(i % 2 ? "block_removed" : "block_added", "blocked", 30),
      ),
    });
    const { findByTestId } = renderWithProviders(
      <EventGroup
        family="block_added"
        events={[host]}
        slug="todou"
        issueNumber={1}
        folded={folded}
      />,
      crossClient(),
    );
    const toggle = await findByTestId("fold-toggle");
    expect(toggle.tagName).toBe("BUTTON");
    expect(toggle.textContent).toBe(label);
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
  });

  it("draws a folded comment reference as its reference row does (T-718)", async () => {
    const host = block("block_added", "blocked", 5);
    const other = block("block_added", "blocked", 6);
    const absorbed = reference(5, 77);
    const client = crossClient([
      ["todou", refItem(5, "Five")],
      ["todou", refItem(6, "Six")],
    ]);
    seedComment(client, "todou", 5, 77);
    const commentLink = async (container: HTMLElement) =>
      waitFor(() => {
        const anchors = container.querySelectorAll('a[data-comment-link="77"]');
        expect(anchors).toHaveLength(1);
        return anchors[0] as HTMLAnchorElement;
      });

    const folded = renderWithProviders(
      <EventGroup
        family="block_added"
        events={[host, other]}
        slug="todou"
        issueNumber={1}
        folded={foldOf(host, { references: [absorbed] })}
      />,
      client,
    );
    const inFold = await commentLink(folded.container);
    expect(inFold.closest("li")?.id).toBe(`event-${host.id}`);
    expect(folded.queryAllByTestId("fold-reference")).toHaveLength(1);
    expect(inFold.textContent).toBe("T-5 Five · #comment-77 by Alice");
    // The fold takes the block row's own link's place, not a second one.
    expect(inFold.closest("li")?.querySelectorAll("a")).toHaveLength(1);
    // A comment's title is in the link's own ink, as a bare card's is.
    const title = inFold.querySelector("[data-comment-title]") as Element;
    expect(look.on(title)).toMatchObject({
      color: "inherit",
      "font-weight": "inherit",
    });
    const faceInFold = inFold.outerHTML;
    folded.unmount();

    const referenced = renderWithProviders(
      <EventGroup
        family="referenced"
        events={[absorbed]}
        slug="todou"
        issueNumber={1}
      />,
      client,
    );
    expect((await commentLink(referenced.container)).outerHTML).toBe(
      faceInFold,
    );
  });

  it("leaves a reference from a card body as the bare block row", async () => {
    const host = block("block_added", "blocked", 5);
    const { findByTestId, queryByTestId, container } = renderWithProviders(
      <EventGroup
        family="block_added"
        events={[host]}
        slug="todou"
        issueNumber={1}
        folded={foldOf(host, { references: [reference(5)] })}
      />,
      crossClient(),
    );
    await findByTestId("event-group");
    expect(queryByTestId("fold-reference")).toBeNull();
    expect(container.querySelector("li a")?.getAttribute("href")).toBe(
      "/projects/todou/issues/5",
    );
  });

  it("draws the bare block row once opened", async () => {
    const host = block("block_added", "blocked", 5);
    const folded = foldOf(host, { references: [reference(5, 77)] }, true);
    const { findByTestId, queryByTestId } = renderWithProviders(
      <EventGroup
        family="block_added"
        events={[host]}
        slug="todou"
        issueNumber={1}
        folded={folded}
      />,
      crossClient(),
    );
    const toggle = await findByTestId("fold-toggle");
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(queryByTestId("fold-reference")).toBeNull();
  });

  it("asks its owner to toggle", async () => {
    const host = block("block_added", "blocked", 5);
    let toggled = 0;
    const { findByTestId } = renderWithProviders(
      <EventGroup
        family="block_added"
        events={[host]}
        slug="todou"
        issueNumber={1}
        folded={foldOf(host, { references: [reference(5)] })}
        onToggleFold={() => toggled++}
      />,
      crossClient(),
    );
    fireEvent.click(await findByTestId("fold-toggle"));
    expect(toggled).toBe(1);
  });

  describe("a round trip with no host (T-613)", () => {
    it.each([
      ["blocked", "added and removed the block by"],
      ["blocker", "added and removed this card's block on"],
    ] as const)("heads %s with one dimmed verb", async (role, verb) => {
      const adds = [
        block("block_added", role, 5),
        block("block_added", role, 6),
      ];
      const removes = [
        block("block_removed", role, 6),
        block("block_removed", role, 5),
      ];
      const { findByTestId, container } = renderWithProviders(
        <EventGroup
          family="block_round_trip"
          events={adds}
          undoneBy={
            new Map([
              [adds[0]?.id ?? 0, removes[1] as TimelineEvent],
              [adds[1]?.id ?? 0, removes[0] as TimelineEvent],
            ])
          }
          slug="todou"
          issueNumber={1}
        />,
        crossClient([
          ["todou", refItem(5, "Five")],
          ["todou", refItem(6, "Six")],
        ]),
      );
      const group = await findByTestId("event-group");
      expect(group.textContent?.split(verb)).toHaveLength(2);
      // The whole group, rows and headline alike.
      expect(dimmed(container.querySelector("ul") as Element)).toBe(true);
      const headline = [...group.querySelectorAll("span")].find(
        (span) => span.textContent === verb,
      );
      expect(dimmed(headline as Element)).toBe(true);
      expect(group.querySelector('[data-testid="fold-toggle"]')).toBeNull();
    });

    it("lands either event's anchor on its card's row", async () => {
      const add = block("block_added", "blocked", 5);
      const remove = block("block_removed", "blocked", 5);
      const { findByTestId, container } = renderWithProviders(
        <EventGroup
          family="block_round_trip"
          events={[add]}
          undoneBy={new Map([[add.id, remove]])}
          slug="todou"
          issueNumber={1}
        />,
        crossClient([["todou", refItem(5, "Five")]]),
      );
      await findByTestId("event-group");
      const row = container.querySelector("li");
      expect(row?.id).toBe(`event-${add.id}`);
      expect(row?.querySelector(`#event-${remove.id}`)).toBeTruthy();
      expect(row?.title).toBe(
        `added ${formatTimestamp(add.created_at)} · removed ${formatTimestamp(remove.created_at)}`,
      );
      await waitFor(() =>
        expect(row?.querySelector('[data-issue-link="5"]')).toBeTruthy(),
      );
    });
  });
});

import { QueryClient } from "@tanstack/react-query";
import type {
  Issue,
  IssueQuestions,
  IssueQuestionsItem,
  Me,
  Member,
  Project,
  QuestionsComponent,
  TimelineComment,
  TimelineItem,
  TimelinePage,
} from "@todou/shared";
import { vi } from "vitest";

/**
 * One card, p/7, served at the HTTP boundary for the T-971 suites: every read
 * a card opened from its collection may send, each answerable by name, held
 * until the case lets it go, or answered with a failure.
 */

export const SLUG = "p";
export const NUMBER = 7;

const user = {
  id: 1,
  login: "user",
  display_name: "User",
  kind: "human" as const,
  avatar_url: null,
  owner: null,
};
export const timestamp = (second: number) =>
  new Date(Date.UTC(2026, 8, 10, 10, 0, second)).toISOString();
export const me: Me = {
  ...user,
  email: null,
  is_instance_admin: false,
  created_at: timestamp(0),
};
const status = {
  id: 1,
  name: "Todo",
  category: "open" as const,
  color: "#6b7280",
  position: 0,
  is_default: true,
  remind_once: false,
};
export const project: Project = {
  id: 1,
  slug: SLUG,
  name: SLUG,
  description: "",
  created_at: timestamp(0),
  viewer_role: "writer",
};
export const statuses = [status];
export const members: Member[] = [
  { user, role: "writer", created_at: timestamp(0) },
];

export function issue(overrides: Partial<Issue> = {}): Issue {
  return {
    id: NUMBER,
    number: NUMBER,
    title: `Card ${NUMBER}`,
    body_preview: null,
    body: "",
    status,
    author: user,
    assignees: [],
    labels: [],
    created_at: timestamp(0),
    updated_at: timestamp(300),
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
    ...overrides,
  };
}

export const comment = (id: number): TimelineComment => ({
  type: "comment",
  id,
  author: user,
  body: `comment body ${id}`,
  component: null,
  created_at: timestamp(id),
  edited_at: null,
  resolved_at: null,
  hidden_at: null,
  agent_context: null,
});

export function question(id: number): IssueQuestionsItem {
  return {
    comment_id: id,
    author: user,
    created_at: timestamp(id),
    questions: [
      {
        key: "q1",
        multiple: false,
        question: `Decision ${id}?`,
        options: [{ label: "Proceed" }, { label: "Wait" }],
      },
    ],
    answer: null,
    withdrawal: null,
  };
}

export const questionComment = (item: IssueQuestionsItem): TimelineComment => ({
  ...comment(item.comment_id),
  component: {
    type: "questions",
    questions: item.questions,
  } satisfies QuestionsComponent,
});

export const questionsOf = (items: IssueQuestionsItem[]): IssueQuestions => ({
  items,
  open: items.filter((item) => item.answer === null && item.withdrawal === null)
    .length,
});

/** The server's paging, by the request's `last` and `after`. */
function timelinePage(
  items: TimelineItem[],
  url: URL,
  pageSize: number,
): TimelinePage {
  const after = url.searchParams.get("after");
  const start = url.searchParams.has("last")
    ? Math.max(0, items.length - pageSize)
    : after === null
      ? 0
      : Number(/^cursor-(\d+)$/.exec(after)?.[1]);
  const slice = items.slice(start, start + pageSize);
  return {
    items: slice,
    prev_cursor: start === 0 ? null : `before-${start}`,
    next_cursor: slice.length === 0 ? null : `cursor-${start + slice.length}`,
    total_count: items.length,
  };
}

/** The reads `readOpeningCard` may send, by what they read. */
export type Read =
  | "issue"
  | "project"
  | "statuses"
  | "labels"
  | "members"
  | "tail"
  | "head"
  | "attachments"
  | "metadata"
  | "questions"
  | "spec"
  | "latest-push";

export type Call = {
  method: string;
  url: URL;
  /** Which read, where it is one of `Read`; else the method and path. */
  name: string;
};

const json = (body: unknown, statusCode = 200) =>
  Response.json(body, { status: statusCode });

export const failure = (statusCode: number) =>
  json({ error: { code: "failed", message: "failed" } }, statusCode);

const base = `/api/projects/${SLUG}`;
const card = `${base}/issues/${NUMBER}`;

function nameOf(method: string, url: URL): string {
  const path = url.pathname;
  if (method === "GET") {
    if (path === card) return "issue";
    if (path === base) return "project";
    if (path === `${base}/statuses`) return "statuses";
    if (path === `${base}/labels`) return "labels";
    if (path === `${base}/members`) return "members";
    if (path === `${card}/questions`) return "questions";
    if (path === `${card}/metadata`) return "metadata";
    if (path === `${card}/spec`) return "spec";
    if (
      path === `${base}/attachments` &&
      url.searchParams.get("issue_number") === String(NUMBER)
    ) {
      return "attachments";
    }
    if (path === `${card}/timeline`) {
      if (url.searchParams.get("types") === "spec_pushed") return "latest-push";
      if (url.searchParams.has("last")) return "tail";
      if (!url.searchParams.has("after") && !url.searchParams.has("before")) {
        return "head";
      }
    }
  }
  return `${method} ${path}${url.search}`;
}

export type CardModel = {
  issue?: Partial<Issue>;
  items?: TimelineItem[];
  questions?: IssueQuestions;
  pageSize?: number;
  /** Answers in place of the model's, by read. */
  replies?: Partial<Record<Read, () => Response>>;
  /**
   * The page's own incidental requests, answered here when the case allows
   * them; anything else is unexpected and fails with its address.
   */
  extra?: (call: Call) => Response | undefined;
};

type Pending = { promise: Promise<void>; release: () => void };

export function serveCard(model: CardModel = {}) {
  const calls: Call[] = [];
  const log: string[] = [];
  const unexpected: string[] = [];
  const held = new Map<string, Pending>();
  const items = model.items ?? [comment(1)];
  const pageSize = model.pageSize ?? 50;

  const answer = (call: Call): Response => {
    const reply = model.replies?.[call.name as Read];
    if (reply !== undefined) return reply();
    switch (call.name) {
      case "issue":
        return json(issue(model.issue));
      case "project":
        return json(project);
      case "statuses":
        return json(statuses);
      case "labels":
        return json([]);
      case "members":
        return json(members);
      case "questions":
        return json(model.questions ?? questionsOf([]));
      case "metadata":
        return json({ entries: [] });
      case "attachments":
        return json([]);
      case "spec":
        return json({ current_version: 3 });
      case "latest-push":
        return json({ items: [], prev_cursor: null, next_cursor: null });
      case "tail":
      case "head":
        return json(timelinePage(items, call.url, pageSize));
    }
    const extra = model.extra?.(call);
    if (extra !== undefined) return extra;
    const message = `Unexpected fetch: ${call.name}`;
    unexpected.push(message);
    throw new Error(message);
  };

  vi.stubGlobal(
    "fetch",
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(
        input instanceof Request ? input.url : String(input),
        "http://todou.example",
      );
      const method = init?.method ?? "GET";
      const call = { method, url, name: nameOf(method, url) };
      calls.push(call);
      log.push(call.name);
      const pending = held.get(call.name);
      if (pending !== undefined) await pending.promise;
      return answer(call);
    },
  );

  return {
    calls,
    /** Request names in order; a case spying on `api.flush` adds its calls. */
    log,
    unexpected,
    requested: (name: string) =>
      calls.filter((call) => call.name === name).length,
    /** Holds every answer to `name` until the returned release is called. */
    hold(name: Read): () => void {
      let release!: () => void;
      const promise = new Promise<void>((resolve) => {
        release = resolve;
      });
      held.set(name, { promise, release });
      return () => {
        held.delete(name);
        release();
      };
    },
  };
}

/** The app's client settings: a 5s staleTime, so a mount does not reread. */
export function cardQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: { staleTime: 5_000, retry: false },
      mutations: { retry: false },
    },
  });
}

/**
 * Whether `promise` ends within a few tasks: time enough for every answer the
 * case is not holding to arrive and be read. Real timers only.
 */
export async function endsSoon(promise: Promise<unknown>): Promise<boolean> {
  let done = false;
  void promise.then(
    () => {
      done = true;
    },
    () => {
      done = true;
    },
  );
  for (let i = 0; i < 10 && !done; i++) {
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  return done;
}

import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { render } from "@testing-library/react";
import type { Label, MemberRole, TimelineItem, UserRef } from "@todou/shared";
import { type ReactNode, Suspense } from "react";
import { vi } from "vitest";
import { IssueDetailPage } from "../src/pages/issue-detail.tsx";
import { IssueRouteError } from "../src/pages/issue-route-error.tsx";
import { testQueryClient } from "./render.tsx";

/**
 * The real issue page on the real route, over a stubbed server: card 7 of
 * project `p`, with what each case gives it. For the page-level behaviour —
 * where the details live, the floating Comment button, drafts — that a
 * component mounted alone cannot show, since it is the page that wires them.
 *
 * happy-dom answers `matchMedia` from its viewport, so the width is set
 * before the page renders; reset it to 1024 after each case.
 */

export const happyDom = globalThis as unknown as {
  happyDOM: { setViewport: (viewport: { width?: number }) => void };
};

export const pageUser = {
  id: 1,
  login: "user",
  display_name: "User",
  kind: "human" as const,
  avatar_url: null,
  owner: null,
};

export type PageCard = {
  assignees?: UserRef[];
  trashed?: boolean;
  body?: string;
  /** The timeline's items, oldest first. */
  items?: TimelineItem[];
  /** What `/questions` answers. */
  questions?: unknown;
  /** The card is not there for this reader: its read answers 404. */
  missing?: boolean;
  /** Who opened it; the reader, unless a case says otherwise. */
  author?: UserRef;
  labels?: Label[];
  /** What the reader is in the project; an admin, unless a case says. */
  role?: MemberRole;
  /** Asked first, for a case whose server keeps what it is sent. */
  respond?: (url: string, init?: RequestInit) => Promise<Response> | undefined;
};

export const ISSUE_ID = 4207;

export const pageIssue = ({
  assignees = [],
  trashed = false,
  body = "",
  author = pageUser,
  labels = [],
}: PageCard) => ({
  id: ISSUE_ID,
  number: 7,
  title: "Card 7",
  body,
  status: {
    id: 1,
    name: "Todo",
    category: "open",
    color: "#6b7280",
    position: 0,
    is_default: true,
  },
  author,
  assignees,
  labels,
  created_at: "2026-09-08T09:00:00Z",
  updated_at: "2026-09-08T09:00:00Z",
  body_edited_at: null,
  open_questions: 0,
  spec_version: null,
  spec_review_status: null,
  spec_unresolved_comments: 0,
  deleted_at: trashed ? "2026-09-09T09:00:00Z" : null,
  deleted_by: trashed ? pageUser : null,
  unread: false,
  unread_comments: 0,
  moves: [],
  blocked_by: [],
  blocks: [],
});

const json = (body: unknown) =>
  new Response(JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json" },
  });

const alice = { ...pageUser, id: 2, login: "alice", display_name: "Alice Liu" };

function stubPage(card: PageCard) {
  vi.stubGlobal("fetch", (async (input: unknown, init?: RequestInit) => {
    const url = String(input);
    const own = card.respond?.(url, init);
    if (own !== undefined) return own;
    if (url.endsWith("/api/me")) return json(pageUser);
    if (url.endsWith("/api/projects")) {
      return json([{ id: 1, slug: "p", name: "p" }]);
    }
    if (url.includes("/attachments")) return json([]);
    if (url.includes("/metadata")) return json({ entries: [] });
    if (url.includes("/prefs")) return json({});
    if (url.includes("/references/config")) {
      return json({ format: { prefix: "T", history: [] }, autolinks: [] });
    }
    if (url.includes("/reference-directory")) {
      return json({ entries: [], contested: [], slug_entries: [] });
    }
    if (url.includes("/questions")) {
      return json(card.questions ?? { items: [], open: 0 });
    }
    if (url.includes("/timeline")) {
      const items = card.items ?? [];
      return json({
        items,
        prev_cursor: null,
        next_cursor: null,
        total_count: items.length,
      });
    }
    if (/\/issues\/7$/.test(url)) {
      return card.missing
        ? new Response(JSON.stringify({ error: "not_found" }), {
            status: 404,
            headers: { "content-type": "application/json" },
          })
        : json(pageIssue(card));
    }
    if (url.endsWith("/labels") || url.endsWith("/statuses")) return json([]);
    // As the server has it: a guest is refused the member list (T-788).
    if (url.endsWith("/members") && card.role === "guest") {
      return new Response(
        JSON.stringify({ error: { code: "forbidden", message: "no" } }),
        { status: 403, headers: { "content-type": "application/json" } },
      );
    }
    if (url.endsWith("/members")) {
      return json(
        [pageUser, alice].map((u) => ({
          user: u,
          role: "writer",
          created_at: "2026-01-01T00:00:00Z",
        })),
      );
    }
    if (url.includes("/projects/p")) {
      return json({
        id: 1,
        slug: "p",
        name: "p",
        viewer_role: card.role ?? "admin",
      });
    }
    return json([]);
  }) as unknown as typeof fetch);
}

export function renderIssuePage(
  width: number,
  card: PageCard = {},
  {
    wrap = (page) => page,
    entry = "/projects/p/issues/7",
  }: {
    /** Providers around the page, as the shell puts them around `<main>`. */
    wrap?: (page: ReactNode) => ReactNode;
    /** The card's address, which may name the collection it was opened from. */
    entry?: string;
  } = {},
) {
  happyDom.happyDOM.setViewport({ width });
  stubPage(card);
  const client = testQueryClient();
  const rootRoute = createRootRoute();
  const authedRoute = createRoute({
    getParentRoute: () => rootRoute,
    id: "authed",
  });
  const projectRoute = createRoute({
    getParentRoute: () => authedRoute,
    path: "/projects/$slug",
  });
  const issuesRoute = createRoute({
    getParentRoute: () => projectRoute,
    path: "issues/$number",
    component: () => (
      <Suspense fallback={<div>loading</div>}>
        <IssueDetailPage />
      </Suspense>
    ),
    errorComponent: IssueRouteError,
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([
      authedRoute.addChildren([projectRoute.addChildren([issuesRoute])]),
    ]),
    history: createMemoryHistory({ initialEntries: [entry] }),
  });
  return render(
    <QueryClientProvider client={client}>
      {wrap(<RouterProvider router={router} />)}
    </QueryClientProvider>,
  );
}

/**
 * An `IntersectionObserver` the case drives by hand: every element any
 * observer watches starts off screen, and `setOnScreen` moves one in or out,
 * reporting to every observer watching it.
 */
export class FakeIntersectionObserver {
  static all: FakeIntersectionObserver[] = [];
  readonly watched = new Set<Element>();
  readonly callback: IntersectionObserverCallback;
  constructor(callback: IntersectionObserverCallback) {
    this.callback = callback;
    FakeIntersectionObserver.all.push(this);
  }
  observe(element: Element) {
    this.watched.add(element);
  }
  unobserve(element: Element) {
    this.watched.delete(element);
  }
  disconnect() {
    this.watched.clear();
  }
  takeRecords() {
    return [];
  }
  static setOnScreen(element: Element, onScreen: boolean) {
    for (const observer of FakeIntersectionObserver.all) {
      if (!observer.watched.has(element)) continue;
      observer.callback(
        [
          {
            target: element,
            isIntersecting: onScreen,
          } as IntersectionObserverEntry,
        ],
        observer as unknown as IntersectionObserver,
      );
    }
  }
}

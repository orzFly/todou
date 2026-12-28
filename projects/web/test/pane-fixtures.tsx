import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { render } from "@testing-library/react";
import type {
  IssueCounts,
  IssueListItem,
  IssueListPage,
  Me,
  Member,
  Project,
  Status,
} from "@todou/shared";
import { useContext } from "react";
import { vi } from "vitest";
import { issueSearchSchema } from "../src/api/issues.ts";
import { CardLink } from "../src/components/shared/card-link.tsx";
import { useReturnLinkState } from "../src/components/shared/return-context.tsx";
import { CollectionCloseLink } from "../src/components/shared/return-link.tsx";
import { AppShell } from "../src/components/shell.tsx";
import {
  ContentWidthContext,
  useLayoutContext,
} from "../src/lib/content-width.tsx";
import { parseSpecSearch } from "../src/lib/spec-search.ts";
import { parseViewerSearch } from "../src/lib/viewer-history.ts";
import { IssueListPage as ListRoute } from "../src/pages/issue-list.tsx";
import { testQueryClient } from "./render.tsx";

/**
 * A project's list in the shell's pane, and a card beside it or alone
 * (T-936, T-965): the app's own route ids under a pathless `authed` layer,
 * the real list route, and a card that is only its close control and a link
 * to the next card, which is all the layout reads of it.
 */

export const me: Me = {
  id: 1,
  login: "user",
  display_name: "User",
  kind: "human",
  avatar_url: null,
  owner: null,
  email: null,
  is_instance_admin: true,
  created_at: "2026-01-01T00:00:00Z",
};

const project: Project = {
  id: 1,
  slug: "alpha",
  name: "Alpha",
  description: "",
  created_at: "2026-01-01T00:00:00Z",
  viewer_role: "admin",
};

const members: Member[] = [
  {
    user: {
      id: me.id,
      login: me.login,
      display_name: me.display_name,
      kind: "human",
      avatar_url: null,
      owner: null,
    },
    role: "admin",
    created_at: "2026-01-01T00:00:00Z",
  },
];

const todo: Status = {
  id: 2,
  name: "Todo",
  category: "open",
  color: "#123456",
  position: 1,
  is_default: true,
  remind_once: false,
};

export function listItem(number: number, title: string): IssueListItem {
  return {
    id: number,
    number,
    title,
    body_preview: null,
    status: todo,
    author: members[0].user,
    assignees: [],
    labels: [],
    created_at: "2026-08-11T00:00:00Z",
    updated_at: "2026-08-11T00:00:00Z",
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
}

export const ROWS = [
  listItem(1, "plant the potatoes"),
  listItem(2, "water the potatoes"),
  listItem(3, "dig up the potatoes"),
];

const COUNTS: IssueCounts = { open: 3, closed: 0, by_status: { "2": 3 } };

const json = (body: unknown) =>
  new Response(JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json" },
  });

const serve = (async (input: RequestInfo | URL): Promise<Response> => {
  const url = new URL(String(input), "http://test");
  if (url.pathname.endsWith("/issues/counts")) return json(COUNTS);
  if (url.pathname.endsWith("/issues")) {
    const page: IssueListPage = { items: ROWS, next_cursor: null };
    return json(page);
  }
  if (url.pathname.endsWith("/watchers")) return json({ issues: {} });
  return new Response("{}", { status: 404 });
}) as typeof fetch;

/**
 * The card: what closes it beside the collection, where it leads next, and
 * the width of the box it is laid out in, `null` where it asks the window.
 */
function CardShim() {
  const { collection, card } = useLayoutContext();
  const state = useReturnLinkState();
  const box = useContext(ContentWidthContext);
  return (
    <div data-testid="card" data-content-width={String(box)}>
      a card
      {card === "beside" && collection !== null && (
        <CollectionCloseLink collection={collection} />
      )}
      <CardLink slug="alpha" number={3} state={state}>
        the next card
      </CardLink>
    </div>
  );
}

/** The card's spec: it is drawn, and it can be closed. */
function SpecShim() {
  const { collection, card } = useLayoutContext();
  return (
    <div data-testid="spec">
      a spec
      {card === "beside" && collection !== null && (
        <CollectionCloseLink collection={collection} />
      )}
    </div>
  );
}

export function mountPane(
  initialEntries: string[],
  width: number,
  /** `undefined` is an account not answered for yet: the pane only waits. */
  { account }: { account: Me | undefined } = { account: me },
) {
  vi.stubGlobal("fetch", serve);
  (
    window as unknown as {
      happyDOM: { setViewport: (viewport: { width: number }) => void };
    }
  ).happyDOM.setViewport({ width });
  const client = testQueryClient();
  client.setQueryData(["auth-mode"], { mode: "single" });
  if (account !== undefined) client.setQueryData(["me"], account);
  client.setQueryData(["project", "alpha"], project);
  client.setQueryData(["statuses", "alpha"], [todo]);
  client.setQueryData(["labels", "alpha"], []);
  client.setQueryData(["members", "alpha"], members);

  const rootRoute = createRootRoute({ component: () => <Outlet /> });
  const authedRoute = createRoute({
    getParentRoute: () => rootRoute,
    id: "authed",
    component: () => (
      <AppShell me={account}>
        <Outlet />
      </AppShell>
    ),
  });
  const projectRoute = createRoute({
    getParentRoute: () => authedRoute,
    path: "/projects/$slug",
    component: () => <Outlet />,
  });
  const listRoute = createRoute({
    getParentRoute: () => projectRoute,
    path: "/",
    validateSearch: (search: Record<string, unknown>) =>
      issueSearchSchema.parse(search),
    component: ListRoute,
  });
  const issueRoute = createRoute({
    getParentRoute: () => projectRoute,
    path: "issues/$number",
    validateSearch: parseViewerSearch,
    component: CardShim,
  });
  const specRoute = createRoute({
    getParentRoute: () => projectRoute,
    path: "issues/$number/spec",
    validateSearch: parseSpecSearch,
    component: SpecShim,
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([
      authedRoute.addChildren([
        projectRoute.addChildren([listRoute, issueRoute, specRoute]),
      ]),
    ]),
    history: createMemoryHistory({ initialEntries }),
  });
  const view = render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return { ...view, router, client };
}

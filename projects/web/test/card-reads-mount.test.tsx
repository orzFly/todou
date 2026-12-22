import { type QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import {
  act,
  cleanup,
  fireEvent,
  render,
  waitFor,
  within,
} from "@testing-library/react";
import { StrictMode, Suspense } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { meQuery } from "../src/api/queries.ts";
import { UnsavedChangesGuard } from "../src/components/shared/unsaved-guard.tsx";
import { readOpeningCard } from "../src/lib/card-reads.ts";
import { parseViewerSearch } from "../src/lib/viewer-history.ts";
import { IssueDetailPage } from "../src/pages/issue-detail.tsx";
import { IssueRouteError } from "../src/pages/issue-route-error.tsx";
import {
  ProjectLayout,
  ProjectRouteError,
} from "../src/pages/project-layout.tsx";
import {
  type Call,
  type CardModel,
  cardQueryClient,
  comment,
  failure,
  me,
  NUMBER,
  project,
  question,
  questionComment,
  questionsOf,
  SLUG,
  serveCard,
} from "./card-reads-server.ts";
import { stubTimelineEnd } from "./timeline-end.ts";

/**
 * The card a transition opens has what it needs to stand on its landing the
 * moment it is rendered (T-971): mounted after `readOpeningCard`, the real
 * card route neither suspends nor draws its timeline's skeleton, and sends
 * none of the reads the opening already sent. A read the card comes to need
 * that `readOpeningCard` does not send turns this red.
 */

const { awaiting } = vi.hoisted(() => ({ awaiting: { value: false } }));
// Opening a card, the wait lasts 400ms; a mount in happy-dom can take longer,
// and the landing would stop finding the opening's read for a reason this
// suite is not about.
vi.mock("../src/lib/card-transition.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/lib/card-transition.ts")>()),
  awaitingSettle: () => awaiting.value,
}));

const LOCATE_FAILURE = "Couldn't locate questions.";
const CARD_READS = new Set([
  "issue",
  "project",
  "statuses",
  "labels",
  "members",
  "tail",
  "head",
  "questions",
  "attachments",
  "metadata",
]);
const TIMELINE = `/api/projects/${SLUG}/issues/${NUMBER}/timeline`;

/**
 * What the card asks for as it mounts that the opening does not read ahead,
 * each with why it need not be in before the switch. Anything else fails with
 * its address.
 */
function incidental(call: Call): Response | undefined {
  switch (call.name) {
    // Written, not read: the card marks itself read once it is shown.
    case `PUT /api/projects/${SLUG}/issues/${NUMBER}/read`:
      return new Response(null, { status: 204 });
    // The app's root reads it for the window title on every page, so it is in
    // before any card opens.
    case "GET /api/me/prefs":
      return Response.json({});
    // Account-wide, not this card's: only the bell of a muted card changes
    // when it comes, and the bell moves nothing.
    case "GET /api/me/mutes":
      return Response.json({ issues: [], projects: [] });
    // What the card's refs link to — other cards and projects, which the
    // opening leaves to arrive after the switch, as before.
    case "GET /api/me/reference-directory":
      return Response.json({ entries: [], contested: [], slug_entries: [] });
    case "GET /api/projects":
      return Response.json([project]);
    case `GET /api/projects/${SLUG}/references/config`:
      return Response.json({
        format: { prefix: "T", history: [] },
        autolinks: [],
      });
    // Presence, which never holds the page up.
    case `GET /api/projects/${SLUG}/watchers`:
      return Response.json({ project: [], issues: {} });
  }
  return undefined;
}

/** Eight comments, the last of them a question no one has answered. */
function model(overrides: Partial<CardModel> = {}): CardModel {
  const asked = question(8);
  return {
    issue: { open_questions: 1 },
    items: [
      ...Array.from({ length: 7 }, (_, index) => comment(index + 1)),
      questionComment(asked),
    ],
    questions: questionsOf([asked]),
    extra: incidental,
    ...overrides,
  };
}

const disposers: Array<() => void> = [];
const initialWindowUrl = window.location.href;

afterEach(() => {
  cleanup();
  for (const dispose of disposers.splice(0).reverse()) dispose();
  awaiting.value = false;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  window.history.replaceState(null, "", initialWindowUrl);
});

/** The opening's reads, sent and answered, before anything mounts. */
async function opened(
  server: ReturnType<typeof serveCard>,
  questions: boolean,
): Promise<QueryClient> {
  const client = cardQueryClient();
  disposers.push(() => client.clear());
  // Every page behind the login has it: `authedRoute`'s `beforeLoad`.
  client.setQueryData(meQuery.queryKey, me);
  await readOpeningCard(client, { slug: SLUG, number: NUMBER, questions });
  await waitFor(() => expect(client.isFetching()).toBe(0));
  server.calls.splice(0);
  return client;
}

/** Whether a fallback or a skeleton was ever drawn while the card mounted. */
function watchPlaceholders() {
  const seen = new Set<string>();
  const look = (node: Node) => {
    if (!(node instanceof Element)) return;
    for (const id of ["card-fallback", "timeline-skeleton"]) {
      const selector = `[data-testid="${id}"]`;
      if (node.matches(selector) || node.querySelector(selector) !== null) {
        seen.add(id);
      }
    }
  };
  const observer = new MutationObserver((records) => {
    for (const record of records) record.addedNodes.forEach(look);
  });
  observer.observe(document.body, { childList: true, subtree: true });
  disposers.push(() => observer.disconnect());
  return {
    seen: () => {
      for (const record of observer.takeRecords()) {
        record.addedNodes.forEach(look);
      }
      return [...seen];
    },
  };
}

function mount(client: QueryClient, url: string, strict = false) {
  const root = createRootRoute();
  const authed = createRoute({
    getParentRoute: () => root,
    id: "authed",
    component: () => (
      <>
        <UnsavedChangesGuard />
        <Outlet />
      </>
    ),
    errorComponent: ({ error }) => (
      <div>Unhandled route error: {error.message}</div>
    ),
  });
  const project = createRoute({
    getParentRoute: () => authed,
    path: "/projects/$slug",
    component: ProjectLayout,
    errorComponent: ProjectRouteError,
  });
  const detail = createRoute({
    getParentRoute: () => project,
    path: "issues/$number",
    component: () => (
      <Suspense fallback={<div data-testid="card-fallback" />}>
        <IssueDetailPage />
      </Suspense>
    ),
    validateSearch: parseViewerSearch,
    errorComponent: IssueRouteError,
    staticData: { resolvesProjectMiss: true },
  });
  const history = createMemoryHistory({ initialEntries: [url] });
  // The landing reads `window.location.hash` beside the router's state.
  window.history.replaceState(null, "", url);
  disposers.push(
    history.subscribe(({ location }) => {
      window.history.replaceState(null, "", location.href);
    }),
  );
  const router = createRouter({
    routeTree: root.addChildren([
      authed.addChildren([project.addChildren([detail])]),
    ]),
    history,
  });
  const app = (
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>
  );
  return { ...render(strict ? <StrictMode>{app}</StrictMode> : app), router };
}

/** happy-dom lays nothing out: record what the landing reveals instead. */
function reveals() {
  const revealed: string[] = [];
  vi.spyOn(window, "innerHeight", "get").mockReturnValue(800);
  vi.spyOn(document.documentElement, "scrollHeight", "get").mockReturnValue(
    10_000,
  );
  stubTimelineEnd(() => 10_000);
  vi.spyOn(window, "scrollTo").mockImplementation(() => {});
  vi.spyOn(window, "scrollBy").mockImplementation(() => {});
  vi.spyOn(Element.prototype, "scrollIntoView").mockImplementation(function (
    this: Element,
  ) {
    revealed.push(this.id);
  });
  return revealed;
}

/** The mount's requests the opening should already have sent. */
const cardReadsOf = (calls: Call[]) =>
  calls
    .filter(
      (call) => CARD_READS.has(call.name) || call.url.pathname === TIMELINE,
    )
    .map((call) => call.name);

describe("a card mounted after its opening's reads (T-971)", () => {
  it("neither suspends nor waits for its timeline, and reads nothing the opening read", async () => {
    const server = serveCard(model());
    const client = await opened(server, false);
    const placeholders = watchPlaceholders();
    const view = mount(client, `/projects/${SLUG}/issues/${NUMBER}`);

    // The title is drawn twice, the second for the bar that follows a scroll.
    await view.findAllByText("Card 7");
    await view.findByText("Decision 8?");
    await waitFor(() => expect(client.isFetching()).toBe(0));
    await act(async () => {});

    // Together, so a read gone missing shows both what it drew and what the
    // card then had to send for itself.
    expect({
      drawn: placeholders.seen(),
      sent: cardReadsOf(server.calls),
      unexpected: server.unexpected,
    }).toEqual({ drawn: [], sent: [], unexpected: [] });
  });

  it("lands on the question with the opening's read, through both of StrictMode's runs", async () => {
    awaiting.value = true;
    const server = serveCard(model());
    const client = await opened(server, true);
    const revealed = reveals();
    const view = mount(
      client,
      `/projects/${SLUG}/issues/${NUMBER}#unanswered-questions`,
      true,
    );

    await waitFor(() =>
      expect(view.router.state.location.hash).toBe("comment-8"),
    );
    await waitFor(() => expect(revealed).toContain("comment-8"));
    await waitFor(() => expect(client.isFetching()).toBe(0));
    expect({
      sent: cardReadsOf(server.calls),
      unexpected: server.unexpected,
    }).toEqual({ sent: [], unexpected: [] });
  });

  it("reads the questions again for a Retry, once the opening has stopped waiting", async () => {
    awaiting.value = true;
    const failing = model({ replies: { questions: () => failure(500) } });
    const server = serveCard(failing);
    const client = await opened(server, true);
    reveals();
    const view = mount(
      client,
      `/projects/${SLUG}/issues/${NUMBER}#unanswered-questions`,
    );

    const message = await view.findByText(LOCATE_FAILURE);
    await waitFor(() => expect(client.isFetching()).toBe(0));
    awaiting.value = false;
    failing.replies = {};
    const before = server.requested("questions");
    const box = message.closest('[role="status"]') as HTMLElement;
    fireEvent.click(within(box).getByRole("button", { name: "Retry" }));

    await waitFor(() =>
      expect(view.router.state.location.hash).toBe("comment-8"),
    );
    expect(server.requested("questions")).toBe(before + 1);
    expect(server.unexpected).toEqual([]);
  });
});

describe("a card opened by its own address (T-1022)", () => {
  it("asks for its files along with the reads it suspends on", async () => {
    const server = serveCard(model());
    const release = server.hold("members");
    const client = cardQueryClient();
    disposers.push(() => client.clear());
    client.setQueryData(meQuery.queryKey, me);
    const view = mount(client, `/projects/${SLUG}/issues/${NUMBER}`);

    await waitFor(() => expect(server.requested("members")).toBe(1));
    await waitFor(() => expect(server.requested("attachments")).toBe(1));
    // Still nothing of the card on screen: the list did not wait for it.
    expect(view.getByTestId("card-fallback")).toBeTruthy();

    release();
    await view.findByText("Decision 8?");
    expect(server.requested("attachments")).toBe(1);
  });
});

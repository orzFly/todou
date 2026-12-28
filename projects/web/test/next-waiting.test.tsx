import { QueryClientProvider } from "@tanstack/react-query";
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
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import type { InboxItem, InboxPage } from "@todou/shared";
import { Toaster, toast } from "sonner";
import { afterEach, describe, expect, it } from "vitest";
import {
  type DealtWith,
  inboxQuery,
  nextWaiting,
  waitingCards,
} from "../src/api/inbox.ts";
import { useSayDone } from "../src/components/shared/next-waiting.tsx";
import { LayoutContext } from "../src/lib/content-width.tsx";
import type { Layout } from "../src/lib/layout.ts";
import { testQueryClient } from "./render.tsx";

const asked = { open_questions: 2 };
const pushed = { pending_spec_review: true };

function row(
  slug: string,
  number: number,
  why: Partial<InboxItem> = {},
): InboxItem {
  return {
    id: number,
    number,
    title: `${slug} ${number}`,
    status: { id: 1, name: "Todo", category: "open", remind_once: false },
    open_questions: 0,
    unread: true,
    unread_comments: 1,
    pending_spec_review: false,
    spec_review_reminded: false,
    questions_reminded: false,
    mentions_you: false,
    last_activity_at: "2026-01-02T00:00:00Z",
    project: {
      id: 1,
      slug,
      name: slug,
      viewer_role: "writer",
      ref_prefix: slug === "alpha" ? "ALP" : null,
    },
    ...why,
  } as InboxItem;
}

const page = (items: InboxItem[]): InboxPage =>
  ({ items, truncated: false, unread_counts: {} }) as InboxPage;

/** As the inbox draws it: 2, 3 and 1 of alpha, then 5 of beta. */
const INBOX = [
  row("alpha", 9),
  row("alpha", 2, asked),
  row("beta", 5, asked),
  row("alpha", 3, pushed),
  row("alpha", 1, asked),
];
const all = waitingCards(page(INBOX));
const named = (item: InboxItem | null) =>
  item === null ? null : `${item.project.slug} ${item.number}`;

describe("nextWaiting (T-1189)", () => {
  const following = (
    slug: string,
    number: number,
    did: DealtWith = { answered: 2 },
    now = all,
  ) => named(nextWaiting(all, now, { slug, number }, did));
  const without = (...gone: number[]) =>
    all.filter(({ number }) => !gone.includes(number));

  it("goes down the inbox as it is drawn, and from its end to the top", () => {
    expect(all.map(named)).toEqual(["alpha 2", "alpha 3", "alpha 1", "beta 5"]);
    expect(following("alpha", 2)).toBe("alpha 3");
    expect(following("alpha", 1)).toBe("beta 5");
    expect(following("beta", 5)).toBe("alpha 2");
  });

  it("goes on from where the card stood, once the inbox has it no more", () => {
    expect(following("alpha", 3, { reviewed: true }, without(3))).toBe(
      "alpha 1",
    );
  });

  it("passes over one that waits no longer, and takes one that has come", () => {
    expect(following("alpha", 2, undefined, without(2, 3))).toBe("alpha 1");
    const come = row("beta", 7, asked);
    expect(following("alpha", 2, undefined, [come])).toBe("beta 7");
  });

  it("names none while the card itself still waits, nor without another", () => {
    expect(following("alpha", 2, { answered: 1 })).toBeNull();
    expect(following("alpha", 2, undefined, [])).toBeNull();
    const both = [row("alpha", 2, { ...asked, ...pushed }), ...all.slice(1)];
    const of = (did: DealtWith) =>
      named(nextWaiting(both, both, { slug: "alpha", number: 2 }, did));
    expect(of({ answered: 2 })).toBeNull();
    expect(of({ reviewed: true })).toBeNull();
  });

  it("starts at the top after a card the inbox does not have", () => {
    expect(following("gamma", 4)).toBe("alpha 2");
  });
});

const ALONE: Layout = {
  sidebar: false,
  collection: null,
  card: null,
  tier: "narrow",
};

async function open(
  { items = INBOX, layout = ALONE, alone = false } = {},
  number = 2,
) {
  const client = testQueryClient();
  client.setQueryData(inboxQuery.queryKey, page(items));
  function Card() {
    const sayDone = useSayDone("alpha", number);
    return (
      <button
        type="button"
        onClick={() => sayDone({ answered: 2 })("Done with it", { alone })}
      >
        Send
      </button>
    );
  }
  const root = createRootRoute({
    component: () => (
      <>
        <LayoutContext.Provider value={layout}>
          <Outlet />
        </LayoutContext.Provider>
        <Toaster />
      </>
    ),
  });
  const authed = createRoute({ getParentRoute: () => root, id: "authed" });
  const card = createRoute({
    getParentRoute: () => authed,
    path: "/projects/$slug/issues/$number",
    component: Card,
  });
  const spec = createRoute({
    getParentRoute: () => authed,
    path: "/projects/$slug/issues/$number/spec",
    component: () => "the spec",
  });
  const router = createRouter({
    routeTree: root.addChildren([authed.addChildren([card, spec])]),
    history: createMemoryHistory({
      initialEntries: [`/projects/alpha/issues/${number}?from=inbox`],
    }),
  });
  render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  fireEvent.click(await screen.findByRole("button", { name: "Send" }));
  return router;
}

const next = () => screen.queryByRole("link", { name: /^Next:/ });

// Sonner takes a toast off the page some time after it is dismissed, on a timer
// that would outlive the last case and the window with it.
afterEach(async () => {
  await act(async () => void toast.dismiss());
  await waitFor(() =>
    expect(document.querySelector("[data-sonner-toast]")).toBeNull(),
  );
});

describe("what the toast leads to (T-1189)", () => {
  it("opens the spec that waits for a review, and goes away with the press", async () => {
    const router = await open();
    await screen.findByText("Done with it");
    const link = next() as HTMLAnchorElement;
    expect(link.textContent).toBe("Next: ALP-3");
    expect(link.getAttribute("href")).toBe("/projects/alpha/issues/3/spec");
    fireEvent.click(link);
    await screen.findByText("the spec");
    // The collection the card was opened from goes along.
    expect(router.state.location.search).toEqual({ from: "inbox" });
    await waitFor(() => expect(next()).toBeNull());
  });

  it("stays for a click that opens it in another tab", async () => {
    await open();
    await screen.findByText("Done with it");
    fireEvent.click(next() as HTMLElement, { ctrlKey: true });
    await act(() => new Promise((done) => setTimeout(done, 300)));
    expect(next()).not.toBeNull();
  });

  it("opens a card with questions on the first without an answer", async () => {
    await open({}, 1);
    await screen.findByText("Done with it");
    expect(next()?.textContent).toBe("Next: #5");
    expect(next()?.getAttribute("href")).toBe(
      "/projects/beta/issues/5#unanswered-questions",
    );
  });

  it("is not there with the inbox beside the card, nor with nothing left", async () => {
    const beside: Layout = {
      ...ALONE,
      collection: { kind: "inbox" },
      card: "beside",
    };
    await open({ layout: beside });
    await act(() => new Promise((done) => setTimeout(done, 50)));
    expect(screen.queryByText("Done with it")).toBeNull();
  });

  it("says it all the same where that is asked for", async () => {
    await open({ items: [], alone: true });
    await screen.findByText("Done with it");
    expect(next()).toBeNull();
  });
});

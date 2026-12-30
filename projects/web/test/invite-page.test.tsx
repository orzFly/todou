import { focusManager, QueryClientProvider } from "@tanstack/react-query";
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
import type { AuthProvider, InvitePreview, Me } from "@todou/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TitleController } from "../src/components/title-controller.tsx";
import { InvitePage } from "../src/pages/invite.tsx";
import { testQueryClient } from "./render.tsx";

const TOKEN = "k3Vx9QmT2bWc8LrY5nHs7PdFz4JuGa1E";
const INVITE: InvitePreview = {
  project_name: "Home Lab",
  invited_by: "Alice Weber",
  role: "reporter",
};
const ME: Me = {
  id: 9,
  login: "dana",
  display_name: "Dana Okafor",
  kind: "human",
  avatar_url: null,
  owner: null,
  email: null,
  is_instance_admin: false,
  created_at: "2026-01-01T00:00:00Z",
};
const HOME: AuthProvider = { id: "oidc", label: "Home SSO" };
const CLOUD: AuthProvider = { id: "cloud", label: "Cloud SSO" };

type Answer = [status: number, body?: unknown];
const refusal = (status: number, message = `answered ${status}`): Answer => [
  status,
  { error: { code: "refused", message } },
];
const DEAD = refusal(404, "invite not found");

/**
 * A server that answers by path, each path with its answers in turn and the
 * last of them for good. Returns what was asked, with the token in a body.
 */
function serve(answers: Record<string, Answer | Answer[]>) {
  const asked: string[] = [];
  const left = new Map(
    Object.entries(answers).map(([path, answer]) => [
      path,
      (Array.isArray(answer[0]) ? [...answer] : [answer]) as Answer[],
    ]),
  );
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      const path = new URL(url, "http://localhost").pathname.slice(4);
      expect(url).not.toContain(TOKEN);
      // Long enough for the page to be drawn without the answer.
      await new Promise((done) => setTimeout(done, 5));
      asked.push(path);
      if (path.startsWith("/invites/")) {
        expect(JSON.parse(String(init?.body))).toEqual({ token: TOKEN });
      }
      const queue = left.get(path) ?? [refusal(404)];
      const [status, body] = (
        queue.length > 1 ? queue.shift() : queue[0]
      ) as Answer;
      return new Response(body === undefined ? null : JSON.stringify(body), {
        status,
        headers: { "content-type": "application/json" },
      });
    }),
  );
  return asked;
}

const signedIn = (over: Record<string, Answer | Answer[]> = {}) => ({
  "/me": [200, ME] as Answer,
  "/me/prefs": [200, {}] as Answer,
  "/auth/mode": [200, { mode: "oidc", providers: [HOME] }] as Answer,
  "/invites/open": [200, { invite: INVITE, member: null }] as Answer,
  ...over,
});
const stranger = (over: Record<string, Answer | Answer[]> = {}) => ({
  "/me": refusal(401),
  "/me/prefs": refusal(401),
  "/auth/mode": [200, { mode: "oidc", providers: [HOME] }] as Answer,
  "/invites/preview": [200, INVITE] as Answer,
  ...over,
});

function openInvite() {
  const rootRoute = createRootRoute({
    component: () => (
      <>
        <TitleController />
        <Outlet />
      </>
    ),
  });
  const at = (path: string) =>
    createRoute({
      getParentRoute: () => rootRoute,
      path,
      component: () => <div>at {path}</div>,
      validateSearch: (search: Record<string, unknown>) => search,
    });
  const router = createRouter({
    routeTree: rootRoute.addChildren([
      createRoute({
        getParentRoute: () => rootRoute,
        path: "/invite/$token",
        component: InvitePage,
      }),
      at("/login"),
      at("/projects/$slug"),
    ]),
    history: createMemoryHistory({ initialEntries: [`/invite/${TOKEN}`] }),
  });
  render(
    <QueryClientProvider client={testQueryClient()}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return router;
}

const title = (name: string) =>
  screen.findByRole("heading", { level: 1, name });
const invitation = () => title("Alice Weber invited you to Home Lab");
const redirectOf = (link: HTMLElement) => {
  const { pathname, searchParams } = new URL(link.getAttribute("href") ?? "");
  return [pathname, searchParams.get("redirect")];
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("an invite before signing in (T-674)", () => {
  it("says who invites into what and as what, and signs in with the one provider", async () => {
    const asked = serve(stranger());
    openInvite();
    await invitation();
    expect(screen.getByText("You")).toBeTruthy();
    expect(screen.getByText("reporter")).toBeTruthy();
    expect(screen.getByRole("button", { name: "What can each role do?" }));
    const link = screen.getByRole("link", { name: "Sign in to join" });
    expect(redirectOf(link)).toEqual([
      "/api/auth/login/oidc",
      `/invite/${TOKEN}`,
    ]);
    expect(screen.queryByRole("button", { name: /Join/ })).toBeNull();
    // `open` and `join` are for whoever is somebody already.
    expect(asked.filter((path) => path.startsWith("/invites/"))).toEqual([
      "/invites/preview",
    ]);
  });

  it("has a link for each of several providers", async () => {
    serve(
      stranger({
        "/auth/mode": [200, { mode: "oidc", providers: [HOME, CLOUD] }],
      }),
    );
    openInvite();
    await invitation();
    expect(
      screen.getAllByRole("link").map((l) => [l.textContent, ...redirectOf(l)]),
    ).toEqual([
      ["Sign in with Home SSO", "/api/auth/login/oidc", `/invite/${TOKEN}`],
      ["Sign in with Cloud SSO", "/api/auth/login/cloud", `/invite/${TOKEN}`],
    ]);
  });

  // The proxy signs people in; getting here without a name means that it did
  // not, and the login page is where that is said.
  it("goes to the login page where a proxy signs people in", async () => {
    serve(stranger({ "/auth/mode": [200, { mode: "forward" }] }));
    openInvite();
    const link = await screen.findByRole("link", { name: "Sign in to join" });
    expect(link.getAttribute("href")).toBe(
      `/login?redirect=${encodeURIComponent(`/invite/${TOKEN}`)}`,
    );
  });
});

describe("an invite once signed in", () => {
  it("asks which account joins, and goes to the project it joined", async () => {
    const asked = serve(signedIn({ "/invites/join": [200, { slug: "lab" }] }));
    const router = openInvite();
    await invitation();
    expect(screen.getByText("Dana Okafor")).toBeTruthy();
    expect(screen.getByText("@dana")).toBeTruthy();
    expect(asked).not.toContain("/invites/join");
    fireEvent.click(screen.getByRole("button", { name: "Join Home Lab" }));
    await screen.findByText("at /projects/$slug");
    expect(router.state.location.pathname).toBe("/projects/lab");
    // Back does not lead to a link that is used up.
    expect(router.history.length).toBe(1);
  });

  it("turns into the page of a dead link when it has just stopped working", async () => {
    serve(signedIn({ "/invites/join": DEAD }));
    openInvite();
    await invitation();
    fireEvent.click(screen.getByRole("button", { name: "Join Home Lab" }));
    await title("This invite link no longer works");
    expect(screen.queryByRole("button", { name: /Join/ })).toBeNull();
  });

  it("says why it could not join, over the button to try again", async () => {
    serve(
      signedIn({
        "/invites/join": [refusal(500, "out of order"), [200, { slug: "lab" }]],
      }),
    );
    openInvite();
    await invitation();
    const join = () => screen.getByRole("button", { name: "Join Home Lab" });
    fireEvent.click(join());
    expect((await screen.findByRole("alert")).textContent).toBe(
      "Couldn't join.out of order",
    );
    fireEvent.click(join());
    await screen.findByText("at /projects/$slug");
  });

  it("says they are in when somebody added them meanwhile", async () => {
    serve(
      signedIn({
        "/invites/open": [
          [200, { invite: INVITE, member: null }],
          [200, { invite: null, member: { slug: "lab", name: "Home Lab" } }],
        ],
        "/invites/join": refusal(409),
      }),
    );
    openInvite();
    await invitation();
    fireEvent.click(screen.getByRole("button", { name: "Join Home Lab" }));
    await title("You are already in Home Lab");
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("is a link to the project for a member of it", async () => {
    serve(
      signedIn({
        "/invites/open": [
          200,
          { invite: null, member: { slug: "lab", name: "Home Lab" } },
        ],
        "/projects/lab": [
          200,
          { slug: "lab", name: "Home Lab", ref_prefix: "HL" },
        ],
      }),
    );
    openInvite();
    await title("You are already in Home Lab");
    const link = screen.getByRole("link", { name: "Open Home Lab" });
    expect(link.getAttribute("href")).toBe("/projects/lab");
    // Its own prefix, which only a member is shown.
    expect(document.querySelector(".todou-fallback-glyph[aria-label=HL]"));
    expect(screen.queryByText("reporter")).toBeNull();
    expect(screen.queryByRole("button", { name: "Switch account" })).toBeNull();
  });

  it("switches account by way of the login page, and comes back", async () => {
    const asked = serve(signedIn({ "/auth/logout": [204] }));
    const router = openInvite();
    await invitation();
    fireEvent.click(screen.getByRole("button", { name: "Switch account" }));
    await screen.findByText("at /login");
    expect(asked).toContain("/auth/logout");
    expect(router.state.location.search).toEqual({
      logged_out: true,
      redirect: `/invite/${TOKEN}`,
    });
  });

  it("has no account to switch where a proxy holds the sign-in", async () => {
    serve(signedIn({ "/auth/mode": [200, { mode: "forward" }] }));
    openInvite();
    await invitation();
    expect(screen.queryByRole("button", { name: "Switch account" })).toBeNull();
  });
});

describe("an invite that shows nothing", () => {
  it.each([
    ["signed out", stranger({ "/invites/preview": DEAD })],
    ["signed in", signedIn({ "/invites/open": DEAD })],
    [
      "with an address no link has",
      stranger({ "/invites/preview": refusal(422) }),
    ],
  ])(
    "is one page for every link that does not work: %s",
    async (_who, answers) => {
      serve(answers);
      openInvite();
      await title("This invite link no longer works");
      expect(
        screen.getByText("Ask whoever sent it for a new one."),
      ).toBeTruthy();
      expect(screen.queryByRole("link")).toBeNull();
      expect(screen.queryByRole("button")).toBeNull();
    },
  );

  it.each([
    ["the account", signedIn({ "/me": [refusal(500), [200, ME]] })],
    [
      "how one signs in",
      stranger({
        "/auth/mode": [
          refusal(500),
          [200, { mode: "oidc", providers: [HOME] }],
        ],
      }),
    ],
    [
      "the invite",
      stranger({ "/invites/preview": [refusal(500), [200, INVITE]] }),
    ],
  ])("offers to read %s again when that failed", async (_what, answers) => {
    serve(answers);
    openInvite();
    expect(await screen.findByText("Couldn't load this invite")).toBeTruthy();
    expect(screen.queryByText("This invite link no longer works")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await invitation();
  });

  // Behind a proxy there is no login page to come back to with it (T-1300).
  it("tells whoever the deployment does not let in, and nothing of the invite", async () => {
    const asked = serve(
      signedIn({
        "/auth/mode": [200, { mode: "forward" }],
        "/me": [
          403,
          {
            error: {
              code: "provision_denied",
              message: "auto_create is disabled",
              details: { subject: "dana-7f3a" },
            },
          },
        ],
      }),
    );
    openInvite();
    await title("You do not have an account on todou");
    expect(screen.getByText("dana-7f3a")).toBeTruthy();
    expect(screen.queryByText("Couldn't load this invite")).toBeNull();
    expect(asked.filter((path) => path.startsWith("/invites/"))).toEqual([]);
  });

  // With nothing kept of it, a read that failed is one that never was as soon
  // as it is tried again, and the page would blink at every return to it.
  it.each([
    ["signed out", stranger(), "Alice Weber invited you to Home Lab"],
    [
      "dead",
      signedIn({ "/invites/open": DEAD }),
      "This invite link no longer works",
    ],
  ])(
    "stays as it is while it is read again: %s",
    async (_who, answers, heading) => {
      const asked = serve(answers);
      openInvite();
      await title(heading);
      const before = asked.length;
      const seen = new Set<string>();
      const watch = new MutationObserver(() => {
        seen.add(document.querySelector("h1")?.textContent ?? "nothing");
      });
      watch.observe(document.body, { childList: true, subtree: true });
      // As the window has the focus back.
      await act(async () => {
        focusManager.setFocused(false);
        focusManager.setFocused(true);
      });
      await waitFor(() => expect(asked.length).toBeGreaterThan(before));
      await act(() => new Promise((done) => setTimeout(done, 50)));
      watch.disconnect();
      focusManager.setFocused(undefined);
      expect([...seen].filter((h) => h !== heading)).toEqual([]);
    },
  );

  it("names the tab after the site and nothing of the invite", async () => {
    serve(stranger());
    openInvite();
    await invitation();
    await waitFor(() => expect(document.title).toBe("todou"));
  });
});

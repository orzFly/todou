import {
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { clearReturnMemory } from "../src/lib/return-view-history.ts";
import { router } from "../src/router.tsx";
import {
  renderOnTheAppRouter,
  restoreAppRouterPage,
  teardownAppRouter,
} from "./app-router.tsx";
import { testQueryClient } from "./render.tsx";

/**
 * A page that cannot be shown, on the app's own routes (T-1247): the page
 * gives way to a notice, and the header stays, with everything it leads to.
 */

const PROJECT = {
  id: 1,
  slug: "p",
  name: "Potato field",
  description: "",
  former_slugs: [],
  created_at: "2026-01-01T00:00:00Z",
};

/** The server as `role` finds it; `broken` decides what it cannot answer. */
function serve(role: string, broken: (path: string) => boolean = () => false) {
  const refused = role === "guest" ? 403 : 200;
  const table: Record<string, [status: number, body: unknown]> = {
    "/me": [
      200,
      {
        id: 9,
        login: "newcomer",
        display_name: "Newcomer",
        kind: "human",
        avatar_url: null,
        owner: null,
        email: null,
        is_instance_admin: role === "operator",
        created_at: "2026-01-01T00:00:00Z",
      },
    ],
    "/auth/mode": [200, { mode: "local" }],
    "/me/prefs": [200, {}],
    "/me/mutes": [200, { issues: [], projects: [] }],
    "/me/inbox": [200, { items: [], truncated: false, unread_counts: {} }],
    "/me/tokens": [200, []],
    "/me/macros": [200, []],
    "/agents": [200, []],
    "/admin/users": [200, []],
    "/projects": [200, [{ ...PROJECT, viewer_role: role }]],
    "/projects/p": [200, { ...PROJECT, viewer_role: role }],
    "/projects/p/statuses": [200, []],
    "/projects/p/labels": [200, []],
    "/projects/p/members": [refused, []],
    "/projects/p/access-denials": [refused, []],
    "/projects/p/insights/settings": [refused, { roles: [] }],
    "/projects/p/macros": [refused, []],
  };
  const asked: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const raw = input instanceof Request ? input.url : String(input);
      const path = new URL(raw, "http://localhost").pathname.replace(
        /^\/api/,
        "",
      );
      asked.push(path);
      const [status, body] = broken(path)
        ? [500, null]
        : (table[path] ?? [404, null]);
      const error =
        status === 200
          ? body
          : { error: { code: "failed", message: `${status} at ${path}` } };
      return new Response(JSON.stringify(error), {
        status,
        headers: { "content-type": "application/json" },
      });
    }),
  );
  return asked;
}

class NoopResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}

/**
 * Each at a hash of its own: the app's one router takes a navigation to the
 * address the last test left it at for no navigation at all.
 */
let opened = 0;
async function open(url: string) {
  opened++;
  vi.stubGlobal("ResizeObserver", NoopResizeObserver);
  void router
    .navigate({
      href: `${url}#test-${opened}`,
      replace: true,
      ignoreBlocker: true,
    })
    .catch(() => undefined);
  await new Promise((resolve) => setTimeout(resolve, 50));
  renderOnTheAppRouter(testQueryClient());
}

const header = () => document.querySelector("header") as HTMLElement;
const REFUSED = "You do not have access to this page";
const FAILED = "Couldn't load this page";

afterEach(() => {
  cleanup();
  restoreAppRouterPage();
  clearReturnMemory();
  vi.unstubAllGlobals();
});

afterAll(teardownAppRouter);

describe("a page of settings a guest may not read (T-1247)", () => {
  it.each(["members", "statuses", "macros"])(
    "%s says so at its own address, between the header and the categories left",
    async (page) => {
      serve("guest");
      await open(`/projects/p/settings/${page}`);
      const notice = await screen.findByRole("heading", { name: REFUSED });
      expect(header()).not.toBeNull();
      const nav = screen.getByRole("navigation", { name: "Project settings" });
      await waitFor(() =>
        expect(
          within(nav)
            .getAllByRole("link")
            .map((link) => link.textContent),
        ).toEqual(["General", "Labels", "References"]),
      );
      const out = notice.closest("[data-slot=empty-state]") as HTMLElement;
      expect(
        within(out)
          .getAllByRole("link")
          .map((link) => [link.textContent, link.getAttribute("href")]),
      ).toEqual([
        ["Issues", "/projects/p"],
        ["All projects", "/projects"],
      ]);
    },
  );

  it("is a page like any other to a reader", async () => {
    serve("reader");
    await open("/projects/p/settings/macros");
    await screen.findByRole("heading", { name: "Macros" });
    expect(screen.queryByText(REFUSED)).toBeNull();
  });
});

describe("a page whose read failed (T-1247)", () => {
  it.each([
    ["/projects", "/projects", "reader"],
    ["/settings/agents", "/agents", "reader"],
    ["/settings/tokens", "/me/tokens", "reader"],
    ["/settings/macros", "/me/macros", "reader"],
    ["/admin/users", "/admin/users", "operator"],
    ["/projects/p", "/projects/p", "reader"],
    ["/projects/p", "/projects/p/statuses", "reader"],
    ["/projects/p/board", "/projects/p/statuses", "reader"],
    ["/projects/p/issues/new", "/projects/p/labels", "writer"],
    ["/projects/p/issues/1", "/projects/p/issues/1", "reader"],
    ["/projects/p/issues/1/spec", "/projects/p/issues/1/spec", "reader"],
    ["/projects/p/settings/members", "/projects/p/members", "reader"],
    ["/projects/p/settings/labels", "/projects/p/labels", "reader"],
  ])("%s keeps the header where %s fails", async (url, path, role) => {
    serve(role, (asked) => asked === path);
    await open(url);
    const notice = await screen.findByText(FAILED);
    expect(document.body.textContent).toContain(`500 at ${path}`);
    expect(document.body.textContent).not.toContain("Something went wrong!");
    expect(header()).not.toBeNull();
    expect(within(header()).getByRole("link", { name: "todou" })).toBeTruthy();
    const state = notice.closest("[data-slot=empty-state]") as HTMLElement;
    within(state).getByRole("button", { name: "Retry" });
  });

  it("leaves the categories beside a page of settings", async () => {
    serve("reader", (path) => path === "/projects/p/members");
    await open("/projects/p/settings/members");
    await screen.findByText(FAILED);
    expect(
      screen.getByRole("navigation", { name: "Project settings" }),
    ).toBeTruthy();
  });

  it("asks again on Retry, and is the page once answered", async () => {
    let down = true;
    const asked = serve(
      "reader",
      (path) => down && path === "/projects/p/labels",
    );
    await open("/projects/p/settings/labels");
    const retry = await screen.findByRole("button", { name: "Retry" });
    const before = asked.filter((path) => path.endsWith("/labels")).length;

    fireEvent.click(retry);
    await waitFor(() =>
      expect(
        asked.filter((path) => path.endsWith("/labels")).length,
      ).toBeGreaterThan(before),
    );
    await screen.findByText(FAILED);

    down = false;
    fireEvent.click(await screen.findByRole("button", { name: "Retry" }));
    await screen.findByRole("heading", { name: "Labels" });
    expect(screen.queryByText(FAILED)).toBeNull();
  });

  // A failed read stays in the cache as failed, and a page suspending on it
  // throws without asking.
  it("asks again on a second visit, with no Retry", async () => {
    let down = true;
    serve("reader", (path) => down && path === "/projects/p/labels");
    await open("/projects/p/settings/labels");
    await screen.findByText(FAILED);

    fireEvent.click(screen.getByRole("link", { name: "General" }));
    await waitFor(() => expect(screen.queryByText(FAILED)).toBeNull());
    down = false;
    fireEvent.click(screen.getByRole("link", { name: "Labels" }));
    await screen.findByRole("heading", { name: "Labels" });
    expect(screen.queryByText(FAILED)).toBeNull();
  });
});

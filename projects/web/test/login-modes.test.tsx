import type { QueryClient } from "@tanstack/react-query";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "../src/api/queries.ts";
import {
  LoginPage,
  oidcErrorText,
  oidcLoginUrl,
  safeRedirect,
} from "../src/pages/login.tsx";
import { router } from "../src/router.tsx";
import { testQueryClient } from "./render.tsx";

/** LoginPage reads its own search params, so the shim mounts it at /login. */
function renderLogin(client: QueryClient, url: string) {
  const rootRoute = createRootRoute();
  const loginRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/login",
    component: LoginPage,
    validateSearch: (s) => s,
  });
  const projectsRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/projects",
    component: () => <div>projects-page</div>,
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([loginRoute, projectsRoute]),
    history: createMemoryHistory({ initialEntries: [url] }),
  });
  return render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
}

function clientWithMode(mode: "single" | "oidc" | "forward"): QueryClient {
  const client = testQueryClient();
  client.setQueryData(["auth-mode"], { mode });
  return client;
}

// One stub for the whole file: happy-dom would otherwise try to navigate.
const assign = vi.spyOn(window.location, "assign").mockImplementation(() => {});

afterEach(() => {
  assign.mockClear();
});

describe("safeRedirect", () => {
  it("accepts only same-site paths", () => {
    expect(safeRedirect("/cli-auth?port=1")).toBe("/cli-auth?port=1");
    expect(safeRedirect("//evil.example")).toBeUndefined();
    expect(safeRedirect("https://evil.example")).toBeUndefined();
    expect(safeRedirect(undefined)).toBeUndefined();
  });

  it("refuses paths the browser would resolve off-site (T-630)", () => {
    expect(safeRedirect("/\\evil.example")).toBeUndefined();
    expect(safeRedirect("/\\/evil.example")).toBeUndefined();
    expect(safeRedirect("/\t/evil.example")).toBeUndefined();
  });
});

describe("oidc helpers", () => {
  it("builds the API login URL with the resume path", () => {
    expect(oidcLoginUrl("/projects/todou")).toBe(
      `${window.location.origin}/api/auth/login?redirect=${encodeURIComponent(
        "/projects/todou",
      )}`,
    );
    expect(oidcLoginUrl(undefined)).toBe(
      `${window.location.origin}/api/auth/login`,
    );
  });

  it("has a message for every callback error code and a fallback", () => {
    for (const code of [
      "state_mismatch",
      "exchange_failed",
      "claim_missing",
      "admission_denied",
      "provision_denied",
      "never-heard-of-it",
    ]) {
      expect(oidcErrorText(code)).toBeTruthy();
    }
  });
});

describe("LoginPage per auth mode", () => {
  it("single: exchanges nothing for a session and moves on", async () => {
    const login = vi.spyOn(api, "login").mockResolvedValue({
      id: 1,
      login: "user",
      display_name: "User",
      kind: "human",
      avatar_url: null,
      owner: null,
      email: null,
      is_instance_admin: true,
      created_at: "2026-01-01T00:00:00Z",
    });
    const view = renderLogin(clientWithMode("single"), "/login");
    await view.findByText("projects-page");
    expect(login).toHaveBeenCalledTimes(1);
    login.mockRestore();
  });

  const me = {
    id: 1,
    login: "user",
    display_name: "User",
    kind: "human" as const,
    avatar_url: null,
    owner: null,
    email: null,
    is_instance_admin: true,
    created_at: "2026-01-01T00:00:00Z",
  };

  it("single: resumes an in-app return-to link", async () => {
    const login = vi.spyOn(api, "login").mockResolvedValue(me);
    renderLogin(
      clientWithMode("single"),
      `/login?redirect=${encodeURIComponent("/cli-auth?port=4711&state=abc")}`,
    );
    await waitFor(() => expect(assign).toHaveBeenCalledTimes(1));
    expect(assign).toHaveBeenCalledWith("/cli-auth?port=4711&state=abc");
    login.mockRestore();
  });

  it("single: lands in the app, not off-site, for /\\evil.example", async () => {
    const login = vi.spyOn(api, "login").mockResolvedValue(me);
    const view = renderLogin(
      clientWithMode("single"),
      `/login?redirect=${encodeURIComponent("/\\evil.example/x")}`,
    );
    await view.findByText("projects-page");
    expect(assign).not.toHaveBeenCalled();
    login.mockRestore();
  });

  it("oidc: drops an off-site return-to before going to the IdP", async () => {
    renderLogin(
      clientWithMode("oidc"),
      `/login?redirect=${encodeURIComponent("/\\evil.example/x")}`,
    );
    await waitFor(() => expect(assign).toHaveBeenCalledTimes(1));
    const target = new URL(assign.mock.calls[0]?.[0] as string);
    expect(target.pathname).toBe("/api/auth/login");
    expect(target.searchParams.has("redirect")).toBe(false);
  });

  it("oidc: navigates to the API login URL exactly once", async () => {
    renderLogin(clientWithMode("oidc"), "/login?redirect=/cli-auth");
    await waitFor(() => expect(assign).toHaveBeenCalledTimes(1));
    expect(assign).toHaveBeenCalledWith(
      expect.stringContaining("/api/auth/login?redirect=%2Fcli-auth"),
    );
  });

  it("oidc: renders a callback error with retry instead of looping", async () => {
    const view = renderLogin(
      clientWithMode("oidc"),
      "/login?error=claim_missing",
    );
    await view.findByText(oidcErrorText("claim_missing"));
    expect(assign).not.toHaveBeenCalled();
    expect(view.getByText("Try again")).toBeTruthy();
  });

  it("oidc: provision_denied shows the asserted subject for the admin", async () => {
    const view = renderLogin(
      clientWithMode("oidc"),
      "/login?error=provision_denied&subject=idp-sub-42",
    );
    await view.findByText(oidcErrorText("provision_denied"));
    expect(view.getByText("idp-sub-42")).toBeTruthy();
    expect(view.getByText(/send it to your administrator/)).toBeTruthy();
    expect(assign).not.toHaveBeenCalled();
  });

  // T-636: the IdP's session outlives ours, so heading straight back to it
  // would sign the account that just logged out in again.
  it("oidc: after a logout, waits for a click instead of going to the IdP", async () => {
    const view = renderLogin(clientWithMode("oidc"), "/login?logged_out=true");
    const link = await view.findByRole("link", { name: "Sign in" });
    expect(new URL((link as HTMLAnchorElement).href).pathname).toBe(
      "/api/auth/login",
    );
    expect(assign).not.toHaveBeenCalled();
  });

  it("oidc: the post-logout sign-in still carries a same-site return-to only", async () => {
    const kept = renderLogin(
      clientWithMode("oidc"),
      "/login?logged_out=true&redirect=/cli-auth",
    );
    const link = await kept.findByRole("link", { name: "Sign in" });
    expect((link as HTMLAnchorElement).href).toBe(oidcLoginUrl("/cli-auth"));
    kept.unmount();

    const dropped = renderLogin(
      clientWithMode("oidc"),
      `/login?logged_out=true&redirect=${encodeURIComponent("/\\evil.example")}`,
    );
    const bare = await dropped.findByRole("link", { name: "Sign in" });
    expect(
      new URL((bare as HTMLAnchorElement).href).searchParams.has("redirect"),
    ).toBe(false);
  });

  it("oidc: the logout flag survives the app router's URL round-trip", () => {
    // The shim above uses its own route; this is the app's, serialising what
    // the shell navigates with and handing the page what it compares against.
    const searchStr = router.options.stringifySearch({ logged_out: true });
    expect(searchStr).toBe("?logged_out=true");
    const parsed = router.options.parseSearch(searchStr);
    expect(router.matchRoutes("/login", parsed).at(-1)?.search).toEqual({
      logged_out: true,
    });
  });

  it("single: a logout flag changes nothing — there is no IdP to return to", async () => {
    const login = vi.spyOn(api, "login").mockResolvedValue(me);
    const view = renderLogin(
      clientWithMode("single"),
      "/login?logged_out=true",
    );
    await view.findByText("projects-page");
    expect(login).toHaveBeenCalledTimes(1);
    login.mockRestore();
  });

  it("forward: reaching the page at all reads as a proxy problem", async () => {
    const view = renderLogin(clientWithMode("forward"), "/login");
    await view.findByText(/identity header/);
    expect(assign).not.toHaveBeenCalled();
  });
});

describe("LoginPage when the mode query itself fails (T-376)", () => {
  it("offers the unified Retry control and re-issues the read", async () => {
    const mode = vi
      .spyOn(api, "authMode")
      .mockRejectedValueOnce(new Error("server unreachable"));
    const view = renderLogin(testQueryClient(), "/login");

    expect(
      await view.findByText(/Couldn't reach the todou server/),
    ).toBeTruthy();
    mode.mockResolvedValueOnce({ mode: "forward" });
    fireEvent.click(view.getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(mode).toHaveBeenCalledTimes(2));
    await view.findByText(/identity header/);
  });
});

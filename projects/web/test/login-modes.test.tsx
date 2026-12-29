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
import type { AuthProvider, RefusedSignIn } from "@todou/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api } from "../src/api/queries.ts";
import { setBranding } from "../src/lib/branding.ts";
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
  const homeRoute = createRoute({
    getParentRoute: () => rootRoute,
    path: "/",
    component: () => <div>home-page</div>,
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([loginRoute, homeRoute]),
    history: createMemoryHistory({ initialEntries: [url] }),
  });
  return render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
}

function clientWithMode(
  mode: "single" | "oidc" | "forward",
  providers?: AuthProvider[],
  refused?: RefusedSignIn,
): QueryClient {
  const client = testQueryClient();
  client.setQueryData(["auth-mode"], {
    mode,
    ...(providers ? { providers } : {}),
    ...(refused ? { refused_sign_in: refused } : {}),
  });
  return client;
}

const HOME: AuthProvider = { id: "oidc", label: "Home SSO" };
const CLOUD: AuthProvider = { id: "cloud", label: "Cloud SSO" };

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

  it("names the provider in the path when given one (T-675)", () => {
    expect(oidcLoginUrl("/cli-auth", "cloud")).toBe(
      `${window.location.origin}/api/auth/login/cloud?redirect=${encodeURIComponent(
        "/cli-auth",
      )}`,
    );
    expect(oidcLoginUrl(undefined, "cloud")).toBe(
      `${window.location.origin}/api/auth/login/cloud`,
    );
  });

  it("has a message for every callback error code and a fallback", () => {
    for (const code of [
      "state_mismatch",
      "exchange_failed",
      "claim_missing",
      "admission_denied",
      "provision_denied",
      "account_disabled",
      "provider_unavailable",
      "never-heard-of-it",
    ]) {
      expect(oidcErrorText(code)).toBeTruthy();
    }
  });

  it("names the provider it could not reach, and falls back without one", () => {
    expect(oidcErrorText("provider_unavailable", "Cloud SSO")).toBe(
      "Couldn't reach Cloud SSO.",
    );
    expect(oidcErrorText("provider_unavailable")).toBe(
      oidcErrorText("never-heard-of-it"),
    );
  });
});

describe("LoginPage of an instance with a name of its own (T-1203)", () => {
  const none = {
    name: null,
    luna: "light-on-white",
    opening: "potato",
    light: null,
    dark: null,
    mono: null,
  } as const;
  const open = async () => {
    const view = renderLogin(clientWithMode("oidc", [HOME, CLOUD]), "/login");
    await view.findByRole("link", { name: "Sign in with Home SSO" });
    return view;
  };
  afterEach(() => {
    setBranding(none);
  });

  it("says todou's by its picture alone", async () => {
    const view = await open();
    expect(view.getByRole("heading").textContent).toBe("Sign in to todou");
    expect(view.container.querySelector("svg.todou-site-logo")).toBeTruthy();
    expect(view.queryByText("todou")).toBeNull();
  });

  it("shows the logo and the name under it, and says them once", async () => {
    setBranding({ ...none, name: "Riverside", light: "/api/branding/light" });
    const view = await open();
    expect(view.getByRole("heading").textContent).toBe("Sign in to Riverside");
    const name = view.getByText("Riverside");
    expect(name.closest("[aria-hidden]")).toBeTruthy();
    expect(view.container.querySelector("img")?.getAttribute("src")).toBe(
      "/api/branding/light",
    );
  });
});

describe("LoginPage with several oidc providers (T-675)", () => {
  const HINT =
    "Already have an account? Sign in with another provider, then link this one under Settings → Sign-in.";

  const hrefOf = (link: HTMLElement) =>
    new URL((link as HTMLAnchorElement).href);

  it("one provider: goes straight to that provider's login", async () => {
    renderLogin(clientWithMode("oidc", [CLOUD]), "/login?redirect=/cli-auth");
    await waitFor(() => expect(assign).toHaveBeenCalledTimes(1));
    expect(assign).toHaveBeenCalledWith(oidcLoginUrl("/cli-auth", "cloud"));
  });

  it("two providers: waits for a choice, one link per provider carrying the return-to", async () => {
    const view = renderLogin(
      clientWithMode("oidc", [HOME, CLOUD]),
      "/login?redirect=/cli-auth",
    );
    const home = await view.findByRole("link", {
      name: "Sign in with Home SSO",
    });
    const cloud = view.getByRole("link", { name: "Sign in with Cloud SSO" });
    expect(hrefOf(home).pathname).toBe("/api/auth/login/oidc");
    expect(hrefOf(cloud).pathname).toBe("/api/auth/login/cloud");
    for (const link of [home, cloud]) {
      expect(hrefOf(link).searchParams.get("redirect")).toBe("/cli-auth");
    }
    expect(view.getAllByRole("link").map((link) => link.textContent)).toEqual([
      "Sign in with Home SSO",
      "Sign in with Cloud SSO",
    ]);
    expect(assign).not.toHaveBeenCalled();
  });

  it("two providers: an error offers the choice instead of Try again", async () => {
    const view = renderLogin(
      clientWithMode("oidc", [HOME, CLOUD]),
      "/login?error=claim_missing",
    );
    await view.findByText(oidcErrorText("claim_missing"));
    expect(view.getAllByRole("link")).toHaveLength(2);
    expect(view.queryByText("Try again")).toBeNull();
    expect(assign).not.toHaveBeenCalled();
  });

  it("two providers: after a logout, offers the choice instead of Sign in", async () => {
    const view = renderLogin(
      clientWithMode("oidc", [HOME, CLOUD]),
      "/login?logged_out=true",
    );
    await view.findByRole("link", { name: "Sign in with Cloud SSO" });
    expect(view.queryByRole("link", { name: "Sign in" })).toBeNull();
    expect(view.getAllByRole("link")).toHaveLength(2);
    expect(assign).not.toHaveBeenCalled();
  });

  it("names the provider it could not reach, by its label", async () => {
    const labelled = renderLogin(
      clientWithMode("oidc", [HOME, CLOUD]),
      "/login?error=provider_unavailable&provider=cloud",
    );
    await labelled.findByText("Couldn't reach Cloud SSO.");
  });

  it("names no provider that is not configured (T-1051)", async () => {
    const view = renderLogin(
      clientWithMode("oidc", [HOME, CLOUD]),
      "/login?error=provider_unavailable&provider=gone",
    );
    await view.findByText("Couldn't sign in.");
    expect(view.queryByText(/gone/)).toBeNull();
  });

  it("points a provision_denied at linking, only when there is another provider", async () => {
    const refused = { provider: "cloud", subject: "idp-sub-42" };
    const two = renderLogin(
      clientWithMode("oidc", [HOME, CLOUD], refused),
      "/login?error=provision_denied&provider=cloud",
    );
    await two.findByText("idp-sub-42");
    expect(two.getByText(HINT)).toBeTruthy();
    two.unmount();

    const one = renderLogin(
      clientWithMode("oidc", [CLOUD], refused),
      "/login?error=provision_denied&provider=cloud",
    );
    await one.findByText("idp-sub-42");
    expect(one.queryByText(HINT)).toBeNull();
    expect(one.getByText("Try again")).toBeTruthy();
    one.unmount();

    const other = renderLogin(
      clientWithMode("oidc", [HOME, CLOUD]),
      "/login?error=claim_missing&provider=cloud",
    );
    await other.findByText(oidcErrorText("claim_missing"));
    expect(other.queryByText(HINT)).toBeNull();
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
    await view.findByText("home-page");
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
    await view.findByText("home-page");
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

  it.each(["idp-sub-42", "104273519846120384756", "007", "true"])(
    "oidc: provision_denied shows the asserted subject %s for the admin",
    async (subject) => {
      const view = renderLogin(
        clientWithMode("oidc", [HOME], { provider: "oidc", subject }),
        "/login?error=provision_denied&provider=oidc",
      );
      await view.findByText(oidcErrorText("provision_denied"));
      expect(view.getByText(subject)).toBeTruthy();
      expect(view.getByText(/send it to your administrator/)).toBeTruthy();
      expect(assign).not.toHaveBeenCalled();
    },
  );

  it("oidc: the subject is the server's to name, not the address's (T-1051)", async () => {
    const refused = { provider: "cloud", subject: "idp-sub-42" };
    for (const [answered, search] of [
      [undefined, "error=provision_denied&provider=cloud&subject=other"],
      [refused, "error=provision_denied&provider=oidc&subject=other"],
      [refused, "error=provision_denied&subject=other"],
      [refused, "error=claim_missing&provider=cloud&subject=other"],
      [refused, "error=x&provider=cloud&subject=other"],
    ] as const) {
      const view = renderLogin(
        clientWithMode("oidc", [HOME, CLOUD], answered),
        `/login?${search}`,
      );
      await view.findByRole("link", { name: "Sign in with Home SSO" });
      expect(view.container.querySelector("code"), search).toBeNull();
      expect(view.queryByText(/send it to your administrator/)).toBeNull();
      expect(view.queryByText("other")).toBeNull();
      view.unmount();
    }

    const own = renderLogin(
      clientWithMode("oidc", [HOME, CLOUD], refused),
      "/login?error=provision_denied&provider=cloud&subject=other",
    );
    await own.findByText("idp-sub-42");
    expect(own.queryByText("other")).toBeNull();
  });

  it("oidc: account_disabled says so, with nothing about a subject (T-909)", async () => {
    const view = renderLogin(
      clientWithMode("oidc"),
      "/login?error=account_disabled",
    );
    await view.findByText("This account is deactivated.");
    expect(view.queryByText(/send it to your administrator/)).toBeNull();
    expect(view.container.querySelector("code")).toBeNull();
    expect(view.getByText("Try again")).toBeTruthy();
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
    await view.findByText("home-page");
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

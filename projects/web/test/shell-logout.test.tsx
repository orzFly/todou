import { fireEvent, screen, waitFor } from "@testing-library/react";
import type { AuthProvider, Me } from "@todou/shared";
import { describe, expect, it, vi } from "vitest";
import { api } from "../src/api/queries.ts";
import { AppShell } from "../src/components/shell.tsx";
import { renderWithProviders, testQueryClient } from "./render.tsx";

const me: Me = {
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

async function openUserMenu(
  mode: "single" | "oidc" | "forward",
  providers?: AuthProvider[],
) {
  const client = testQueryClient();
  client.setQueryData(["auth-mode"], {
    mode,
    ...(providers ? { providers } : {}),
  });
  const view = renderWithProviders(<AppShell me={me}>x</AppShell>, client);
  // The UserChip in the trigger renders the display name; the menu's own
  // label is the login (T-149).
  const trigger = await view.findByText("User");
  fireEvent.pointerDown(trigger.closest("button") ?? trigger, {
    button: 0,
    pointerType: "mouse",
  });
  // The menu content mounts in a portal; anchor on a link that is always there.
  await waitFor(() => expect(screen.getByText("Profile")).toBeTruthy());
  return view;
}

describe("AppShell logout visibility", () => {
  it("offers Log out under session-based modes", async () => {
    await openUserMenu("single");
    expect(screen.getByText("Log out")).toBeTruthy();
    expect(screen.getByText("@user")).toBeTruthy();
  });

  it("lands on /login flagged as logged out, so oidc does not bounce to the IdP (T-636)", async () => {
    const logout = vi.spyOn(api, "logout").mockResolvedValue(undefined);
    const { router } = await openUserMenu("oidc");
    fireEvent.click(screen.getByText("Log out"));
    await waitFor(() => expect(router.state.location.pathname).toBe("/login"));
    expect(router.state.location.search).toEqual({ logged_out: true });
    expect(logout).toHaveBeenCalledTimes(1);
    logout.mockRestore();
  });

  it("hides Log out in forward mode — the proxy owns the login state", async () => {
    await openUserMenu("forward");
    expect(screen.queryByText("Log out")).toBeNull();
  });

  it("renders the header before the account arrives, with no menu to open", async () => {
    const view = renderWithProviders(<AppShell>x</AppShell>);
    // The header is the point of T-265: it exists while /api/me is in flight.
    const header = await waitFor(() => {
      const found = view.container.querySelector("header");
      expect(found).not.toBeNull();
      return found as HTMLElement;
    });
    expect(header.querySelector("[data-slot=skeleton]")).not.toBeNull();
    // No account, so nothing to act on: the trigger must not be there at all
    // rather than open onto an empty menu.
    expect(screen.queryByText("User")).toBeNull();
    expect(screen.queryByText("@user")).toBeNull();
  });
});

describe("the account menu's Sign-in entry (T-675)", () => {
  const HOME = { id: "oidc", label: "Home SSO" };
  const CLOUD = { id: "cloud", label: "Cloud SSO" };

  it("leads the Access group under oidc with two providers", async () => {
    await openUserMenu("oidc", [HOME, CLOUD]);
    const items = screen
      .getAllByRole("menuitem")
      .map((item) => item.textContent);
    expect(
      items.slice(items.indexOf("Sign-in"), items.indexOf("Sign-in") + 3),
    ).toEqual(["Sign-in", "Agents", "Personal tokens"]);
    expect(
      screen.getByRole("menuitem", { name: "Sign-in" }).getAttribute("href"),
    ).toBe("/settings/sign-in");
  });

  it.each([
    ["one oidc provider", "oidc", [CLOUD]],
    ["single mode", "single", undefined],
    ["forward mode", "forward", undefined],
  ] as const)("is absent with %s", async (_label, mode, providers) => {
    await openUserMenu(mode, providers ? [...providers] : undefined);
    expect(screen.getByRole("menuitem", { name: "Agents" })).toBeTruthy();
    expect(screen.queryByRole("menuitem", { name: "Sign-in" })).toBeNull();
  });
});

describe("the header's account chip stays a menu trigger (T-391)", () => {
  it("puts no link inside the trigger button", async () => {
    const client = testQueryClient();
    client.setQueryData(["auth-mode"], { mode: "single" });
    const view = renderWithProviders(<AppShell me={me}>x</AppShell>, client);
    const trigger = (await view.findByText("User")).closest(
      "button",
    ) as HTMLElement;

    // The button's job is to open the account menu. An anchor inside it
    // would take the click instead — and the menu already carries Profile,
    // which is the way to this page.
    expect(trigger.querySelectorAll('a[href^="/users/"]')).toHaveLength(0);
    // Without this half, a trigger that rendered no chip would pass.
    expect(trigger.textContent).toContain("User");
  });
});

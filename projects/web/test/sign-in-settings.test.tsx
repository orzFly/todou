import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import type { AuthMode, AuthProvider, Identity } from "@todou/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api, authModeQuery } from "../src/api/queries.ts";
import { oidcErrorText } from "../src/pages/login.tsx";
import {
  linkErrorText,
  SignInSettingsPage,
} from "../src/pages/sign-in-settings.tsx";
import { renderWithProviders, testQueryClient } from "./render.tsx";

vi.mock("sonner", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  toast: { success: vi.fn(), error: vi.fn() },
}));
const { toast } = await import("sonner");

afterEach(() => vi.restoreAllMocks());

const HOME: AuthProvider = { id: "oidc", label: "Home SSO" };
const CLOUD: AuthProvider = { id: "cloud", label: "Cloud SSO" };

function identity(provider: string, upstream: string | null = null): Identity {
  return {
    provider,
    subject: `${provider}-sub`,
    upstream_name: upstream,
    linked_at: "2026-12-01T00:00:00Z",
  };
}

function renderPage(
  identities: Identity[],
  { initialEntry = "/", providers = [HOME, CLOUD] } = {},
) {
  const client = testQueryClient();
  client.setQueryData(authModeQuery.queryKey, { mode: "oidc", providers });
  const list = vi
    .spyOn(api, "listMyIdentities")
    .mockResolvedValue({ identities });
  const rendered = renderWithProviders(<SignInSettingsPage />, client, {
    initialEntry,
  });
  return { ...rendered, list };
}

/** The list's row for one provider, found by its label. */
async function rowOf(label: string) {
  const name = await screen.findByText(label);
  return within(name.closest("li") as HTMLElement);
}

describe("Sign-in settings page (T-675)", () => {
  it("shows a linked provider with its upstream name and Unlink, an unlinked one with Link", async () => {
    renderPage([identity("oidc", "alice")]);
    const home = await rowOf("Home SSO");
    expect(await home.findByText("alice")).toBeTruthy();
    // Named with the provider: a screen reader's list of links and buttons
    // would otherwise read "Link", "Unlink" with nothing to tell them apart.
    expect(home.getByRole("button", { name: "Unlink Home SSO" })).toBeTruthy();
    expect(home.queryByRole("link")).toBeNull();

    const cloud = await rowOf("Cloud SSO");
    expect(cloud.getByRole("link", { name: "Link Cloud SSO" })).toBeTruthy();
    expect(cloud.queryByRole("button", { name: /^Unlink / })).toBeNull();
  });

  it("shows no upstream name when the provider gave none", async () => {
    renderPage([identity("oidc", "alice"), identity("cloud")]);
    const cloud = await rowOf("Cloud SSO");
    await cloud.findByRole("button", { name: /^Unlink / });
    expect(screen.getByText("Cloud SSO").closest("li")?.textContent).toBe(
      "Cloud SSOUnlink",
    );
  });

  it("links an unlinked provider through the server's link endpoint", async () => {
    renderPage([identity("oidc", "alice")]);
    const cloud = await rowOf("Cloud SSO");
    const link = await cloud.findByRole("link", { name: /^Link / });
    expect((link as HTMLAnchorElement).href).toBe(
      `${window.location.origin}/api/auth/link/cloud`,
    );
    expect(cloud.queryByRole("button", { name: /^Unlink / })).toBeNull();
  });

  it("lists the providers in configuration order", async () => {
    renderPage([], { providers: [CLOUD, HOME] });
    await screen.findAllByRole("link", { name: /^Link / });
    expect(
      screen.getAllByRole("listitem").map((li) => li.firstChild?.textContent),
    ).toEqual(["Cloud SSO", "Home SSO"]);
  });

  it("greys Unlink on the last sign-in on a configured provider", async () => {
    renderPage([identity("oidc", "alice")]);
    const home = await rowOf("Home SSO");
    const unlink = await home.findByRole("button", { name: /^Unlink / });
    expect((unlink as HTMLButtonElement).disabled).toBe(true);
  });

  it("neither shows nor counts a sign-in left under a provider no longer configured", async () => {
    renderPage([identity("oidc", "alice"), identity("gone", "old-name")]);
    const home = await rowOf("Home SSO");
    const unlink = await home.findByRole("button", { name: /^Unlink / });
    expect((unlink as HTMLButtonElement).disabled).toBe(true);
    expect(screen.queryByText("old-name")).toBeNull();
    expect(screen.getAllByRole("listitem")).toHaveLength(2);
  });

  it("unlinks, refreshes the list, and clears an earlier link error", async () => {
    const { list, router } = renderPage(
      [identity("oidc", "alice"), identity("cloud", "a-cloud")],
      { initialEntry: "/?error=identity_taken&provider=cloud" },
    );
    const unlinkCall = vi
      .spyOn(api, "unlinkMyIdentity")
      .mockResolvedValue(undefined);
    await screen.findByText(linkErrorText("identity_taken", "Cloud SSO"));

    const home = await rowOf("Home SSO");
    const unlink = await home.findByRole("button", { name: /^Unlink / });
    expect((unlink as HTMLButtonElement).disabled).toBe(false);
    list.mockResolvedValue({ identities: [identity("cloud", "a-cloud")] });
    fireEvent.click(unlink);

    await waitFor(() => expect(unlinkCall).toHaveBeenCalledWith("oidc"));
    expect(await home.findByRole("link", { name: /^Link / })).toBeTruthy();
    expect(list).toHaveBeenCalledTimes(2);
    await waitFor(() => expect(router.state.location.search).toEqual({}));
    expect(
      screen.queryByText(linkErrorText("identity_taken", "Cloud SSO")),
    ).toBeNull();
  });

  it("toasts a failed unlink and keeps the row", async () => {
    renderPage([identity("oidc", "alice"), identity("cloud", "a-cloud")]);
    vi.spyOn(api, "unlinkMyIdentity").mockRejectedValue(new Error("boom"));
    const cloud = await rowOf("Cloud SSO");
    fireEvent.click(await cloud.findByRole("button", { name: /^Unlink / }));
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith("Couldn't unlink Cloud SSO", {
        description: "boom",
      }),
    );
    expect(cloud.getByRole("button", { name: /^Unlink / })).toBeTruthy();
  });

  it("shows a link error above the list, naming the provider by its label", async () => {
    renderPage([identity("oidc")], {
      initialEntry: "/?error=already_linked&provider=cloud",
    });
    const message = await screen.findByText(
      "This account is already linked to Cloud SSO.",
    );
    const list = screen.getByRole("list");
    expect(
      message.compareDocumentPosition(list) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it("names no provider that is not configured (T-1051)", async () => {
    for (const code of ["provider_unavailable", "identity_taken"]) {
      const { unmount } = renderPage([identity("oidc")], {
        initialEntry: `/?error=${code}&provider=gone`,
      });
      expect((await screen.findByRole("alert")).textContent).toBe(
        "Couldn't sign in.",
      );
      unmount();
    }
  });

  it("holds a link error back until it can name the provider (T-1051)", async () => {
    const client = testQueryClient();
    let answer = (_: AuthMode) => {};
    vi.spyOn(api, "authMode").mockReturnValue(
      new Promise((resolve) => {
        answer = resolve;
      }),
    );
    vi.spyOn(api, "listMyIdentities").mockResolvedValue({ identities: [] });
    renderWithProviders(<SignInSettingsPage />, client, {
      initialEntry: "/?error=already_linked&provider=cloud",
    });
    await screen.findByRole("heading", { name: "Sign-in" });
    expect(screen.queryByRole("alert")).toBeNull();
    answer({ mode: "oidc", providers: [HOME, CLOUD] });
    expect((await screen.findByRole("alert")).textContent).toBe(
      "This account is already linked to Cloud SSO.",
    );
  });

  it("offers Retry when the sign-ins cannot be loaded", async () => {
    const client = testQueryClient();
    client.setQueryData(authModeQuery.queryKey, {
      mode: "oidc",
      providers: [HOME, CLOUD],
    });
    const list = vi
      .spyOn(api, "listMyIdentities")
      .mockRejectedValueOnce(new Error("server unreachable"))
      .mockResolvedValue({ identities: [identity("oidc")] });
    renderWithProviders(<SignInSettingsPage />, client);
    expect(await screen.findByText("Couldn't load your sign-ins")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(list).toHaveBeenCalledTimes(2));
    expect(await screen.findByText("Home SSO")).toBeTruthy();
  });
});

describe("linkErrorText", () => {
  it.each([
    [
      "identity_taken",
      "That Cloud SSO account is already linked to another todou account.",
    ],
    ["already_linked", "This account is already linked to Cloud SSO."],
    [
      "session_changed",
      "Your todou session changed while linking Cloud SSO. Try again.",
    ],
    [
      "admission_denied",
      "Cloud SSO signed you in, but this deployment does not admit that account.",
    ],
    ["provider_unavailable", "Couldn't reach Cloud SSO."],
  ])("words %s", (code, text) => {
    expect(linkErrorText(code, "Cloud SSO")).toBe(text);
  });

  it.each(["state_mismatch", "exchange_failed", "claim_missing"])(
    "hands %s to the login page's wording",
    (code) => {
      expect(linkErrorText(code, "Cloud SSO")).toBe(oidcErrorText(code));
    },
  );

  it("falls back for a code it has never heard of", () => {
    expect(linkErrorText("never-heard-of-it", "Cloud SSO")).toBe(
      oidcErrorText("never-heard-of-it"),
    );
  });
});

import { cleanup, screen } from "@testing-library/react";
import type { AdminUser, AuthMode } from "@todou/shared";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { authModeQuery, queryClient } from "../src/api/queries.ts";
import {
  adminAccount,
  adminAgent,
  identity,
  mountAdminAt,
  serveAdmin,
} from "./admin-server.tsx";
import { restoreAppRouterPage, teardownAppRouter } from "./app-router.tsx";

afterEach(() => {
  cleanup();
  queryClient.clear();
  restoreAppRouterPage();
});
afterAll(() => teardownAppRouter());

const ME = adminAccount(1, "user", "Zoe", { is_instance_admin: true });
const BOB = adminAccount(2, "bob", "Bob");
const ALICE = adminAccount(3, "alice", "alice");
const ALICE_ZED = adminAgent(4, "zed-bot", "Zed bot", ALICE);
const ALICE_HELPER = adminAgent(5, "helper", "Helper", ALICE);
const BOB_BOT = adminAgent(6, "bob-bot", "Bob's bot", BOB);
const LONER = adminAgent(7, "loner", "Ci loner", null);

async function openList(
  accounts: AdminUser[],
  authMode: AuthMode = { mode: "single" },
) {
  serveAdmin({ me: ME, accounts: () => accounts, authMode });
  // Read before the rows draw, so a row without providers is one that
  // decided against them rather than one still waiting for the mode.
  queryClient.setQueryData(authModeQuery.queryKey, authMode);
  mountAdminAt("/admin/users", ME);
  await screen.findByRole("heading", { level: 1, name: "Users" });
  // The rows, not the category nav's Users, which has no login after it.
  return Array.from(
    document.querySelectorAll<HTMLAnchorElement>(
      'main li > a[href^="/admin/users/"]',
    ),
  );
}

const loginOf = (link: HTMLAnchorElement) =>
  link.getAttribute("href")?.slice("/admin/users/".length);
const isIndented = (link: HTMLAnchorElement) =>
  link.querySelector("span[aria-hidden].border-l") !== null;

describe("Administration → Users (T-909)", () => {
  it("lists people and owner-less agents by name, each person's agents indented under them", async () => {
    const links = await openList([
      ME,
      BOB,
      ALICE,
      ALICE_ZED,
      ALICE_HELPER,
      BOB_BOT,
      LONER,
    ]);
    expect(links.map(loginOf)).toEqual([
      "alice",
      "helper",
      "zed-bot",
      "bob",
      "bob-bot",
      "loner",
      "user",
    ]);
    expect(links.map(isIndented)).toEqual([
      false,
      true,
      true,
      false,
      true,
      false,
      false,
    ]);
  });

  it("makes each whole row one link to the account's page", async () => {
    const links = await openList([ME, BOB, BOB_BOT]);
    for (const link of links) {
      expect(link.getAttribute("href")).toBe(`/admin/users/${loginOf(link)}`);
      expect(link.closest("li")?.querySelectorAll("a")).toHaveLength(1);
    }
    expect(links.map(loginOf)).toEqual(["bob", "bob-bot", "user"]);
  });

  it("badges an instance admin and an account disabled itself, not an agent whose owner is", async () => {
    const off = adminAccount(8, "off", "Off", {
      disabled_at: "2026-02-01T00:00:00Z",
    });
    const offBot = adminAgent(9, "off-bot", "Off bot", off);
    const deadBot = adminAgent(10, "dead-bot", "Dead bot", BOB, {
      disabled_at: "2026-02-01T00:00:00Z",
    });
    const links = await openList([ME, BOB, off, offBot, deadBot]);
    const text = Object.fromEntries(
      links.map((link) => [loginOf(link), link.textContent ?? ""]),
    );
    expect(text.user).toContain("Instance admin");
    expect(text.bob).not.toContain("Instance admin");
    expect(text.bob).not.toContain("Deactivated");
    expect(text.off).toContain("Deactivated");
    expect(text["dead-bot"]).toContain("Deactivated");
    expect(text["off-bot"]).not.toContain("Deactivated");
  });

  describe("the providers each person holds a sign-in under", () => {
    const providers = [
      { id: "oidc", label: "Home SSO" },
      { id: "cloud", label: "Cloud SSO" },
    ];
    const both = adminAccount(11, "both", "Both", {
      // By provider, as the server sorts them: not the configuration order.
      identities: [identity("cloud", "c-1"), identity("oidc", "o-1")],
    });
    const homeOnly = adminAccount(12, "home-only", "Home only", {
      identities: [identity("oidc", "o-2"), identity("legacy", "l-2")],
    });

    const providerText = (link: HTMLAnchorElement | undefined) =>
      link?.querySelector(".text-muted-foreground.truncate")?.textContent ??
      null;

    it("lists them in configuration order under oidc with two providers", async () => {
      const links = await openList([ME, both, homeOnly], {
        mode: "oidc",
        providers,
      });
      const [bothRow, homeRow, meRow] = links;
      expect(loginOf(bothRow as HTMLAnchorElement)).toBe("both");
      expect(providerText(bothRow)).toBe("Home SSO · Cloud SSO");
      expect(providerText(homeRow)).toBe("Home SSO");
      expect(providerText(meRow)).toBeNull();
    });

    const quiet: [string, AuthMode][] = [
      ["one oidc provider", { mode: "oidc", providers: providers.slice(0, 1) }],
      ["forward", { mode: "forward" }],
      ["single", { mode: "single" }],
    ];
    it.each(quiet)("draws none under %s", async (_name, mode) => {
      const links = await openList([ME, both, homeOnly], mode);
      expect(links.map(providerText)).toEqual([null, null, null]);
      expect(links[0]?.textContent).not.toContain("SSO");
    });
  });
});

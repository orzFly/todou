import { hasUnsavedWork } from "@orz/ui/lib/unsaved-guard";
import {
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type {
  AdminUser,
  AuthMode,
  ProjectCreationSettings,
  UserProjectLimit,
} from "@todou/shared";
import { toast } from "sonner";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { authModeQuery, queryClient } from "../src/api/queries.ts";
import { router } from "../src/router.tsx";
import {
  adminAccount,
  adminAgent,
  identity,
  mountAdminAt,
  type Reply,
  type Sent,
  serveAdmin,
} from "./admin-server.tsx";
import { restoreAppRouterPage, teardownAppRouter } from "./app-router.tsx";
import { partOf } from "./orz-part.ts";

afterEach(() => {
  cleanup();
  queryClient.clear();
  restoreAppRouterPage();
  // Sonner keeps its toasts across mounts; one case's Undo is not the next's.
  toast.dismiss();
});
afterAll(() => teardownAppRouter());

const PROVIDERS = [
  { id: "oidc", label: "Home SSO" },
  { id: "cloud", label: "Cloud SSO" },
];
const OIDC: AuthMode = { mode: "oidc", providers: PROVIDERS };

const ME = adminAccount(1, "user", "Zoe", {
  is_instance_admin: true,
  identities: [identity("legacy", "me-old"), identity("oidc", "me-sub")],
});
const ALICE = adminAccount(2, "alice", "Alice Example", {
  email: "alice@example.com",
  identities: [
    identity("legacy", "0a7e1b"),
    identity("oidc", "3f2a9c", "alice"),
    identity("single", "builtin"),
  ],
});
const REVIEW = adminAgent(3, "review-bot", "Review Bot", ALICE);
const BOB = adminAccount(4, "bob", "Bob", {
  disabled_at: "2026-02-01T00:00:00Z",
});
const BOB_BOT = adminAgent(5, "bob-helper", "Bob's helper", BOB);
const EVERYONE = [ME, ALICE, REVIEW, BOB, BOB_BOT];

async function openAccount(
  login: string,
  {
    accounts = EVERYONE,
    authMode = OIDC,
    creation,
    limits,
    handle,
  }: {
    accounts?: AdminUser[];
    authMode?: AuthMode;
    creation?: ProjectCreationSettings;
    limits?: Record<number, UserProjectLimit>;
    handle?: (sent: Sent) => Reply | undefined;
  } = {},
) {
  let current = accounts;
  const sent = serveAdmin({
    me: ME,
    accounts: () => current,
    authMode,
    creation,
    limits,
    handle,
  });
  // Read before the page draws, so a group that is absent decided to be
  // rather than is still waiting for the mode.
  queryClient.setQueryData(authModeQuery.queryKey, authMode);
  mountAdminAt(`/admin/users/${login}`, ME);
  return {
    sent,
    writes: () => sent.filter((s) => s.method !== "GET"),
    setAccounts: (next: AdminUser[]) => {
      current = next;
    },
  };
}

const heading = () => screen.findByRole("heading", { level: 1 });
const adminSwitch = () =>
  screen.getByRole("switch", { name: "Instance admin" }) as HTMLButtonElement;
const signIn = () => screen.queryByRole("region", { name: "Sign-in" });
const projectLimit = () =>
  screen.queryByRole("region", { name: "Project limit" });
const radio = (name: string | RegExp) => screen.getByRole("radio", { name });
const isChecked = (element: HTMLElement) =>
  element.getAttribute("aria-checked") === "true";
const saveButton = () =>
  within(projectLimit() as HTMLElement).getByRole("button", {
    name: "Save",
  }) as HTMLButtonElement;

describe("a person's admin page (T-909)", () => {
  it("heads it with who they are and what they are", async () => {
    await openAccount("alice", {
      accounts: EVERYONE.map((a) =>
        a.id === ALICE.id ? { ...a, is_instance_admin: true } : a,
      ),
    });
    const h1 = await heading();
    expect(h1.textContent).toBe("Alice Example");
    expect(within(h1).getByRole("link").getAttribute("href")).toBe(
      "/users/alice",
    );
    const head = h1.closest(".space-y-4") as HTMLElement;
    expect(head.textContent).toContain("Instance admin");
    expect(head.textContent).toContain("@alice · alice@example.com");
    expect(head.textContent).not.toContain("Deactivated");
    expect(within(head).getByRole("button", { name: "Edit…" })).toBeTruthy();
    expect(
      within(head).queryByRole("button", { name: "Reactivate" }),
    ).toBeNull();
    // The way back, not the category nav's Users, which marks itself.
    expect(
      screen
        .getByRole("link", { name: "Users", current: false })
        .getAttribute("href"),
    ).toBe("/admin/users");
  });

  it("grants instance admin as the switch flips, and Undo takes it back", async () => {
    const { writes } = await openAccount("alice");
    await heading();
    expect(isChecked(adminSwitch())).toBe(false);
    fireEvent.click(adminSwitch());
    expect(
      await screen.findByText("Alice Example is now an instance admin"),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(writes()).toHaveLength(2));
    expect(writes()).toEqual([
      {
        method: "PUT",
        path: "/api/admin/users/2/instance-admin",
        body: { instance_admin: true },
      },
      {
        method: "PUT",
        path: "/api/admin/users/2/instance-admin",
        body: { instance_admin: false },
      },
    ]);
  });

  it("greys the switch and offers no Deactivate… on your own page", async () => {
    await openAccount("user");
    await heading();
    expect(isChecked(adminSwitch())).toBe(true);
    expect(adminSwitch().disabled).toBe(true);
    expect(screen.queryByRole("button", { name: "Deactivate…" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Reactivate" })).toBeNull();
  });

  it("greys the switch for a disabled person who is not an admin, and offers Reactivate instead of Deactivate…", async () => {
    const { writes } = await openAccount("bob");
    const h1 = await heading();
    expect(adminSwitch().disabled).toBe(true);
    const head = h1.closest(".space-y-4") as HTMLElement;
    expect(head.textContent).toContain("Deactivated");
    expect(screen.queryByRole("button", { name: "Deactivate…" })).toBeNull();
    fireEvent.click(within(head).getByRole("button", { name: "Reactivate" }));
    expect(await screen.findByText("bob reactivated")).toBeTruthy();
    expect(writes()).toEqual([
      { method: "POST", path: "/api/admin/users/4/enable", body: undefined },
    ]);
  });

  it("lists the person's agents, each a link to its own page", async () => {
    await openAccount("alice");
    const agents = await screen.findByRole("region", { name: "Agents" });
    const links = within(agents).getAllByRole("link");
    expect(links.map((a) => a.getAttribute("href"))).toEqual([
      "/admin/users/review-bot",
    ]);
  });

  it("says when no account has the login", async () => {
    await openAccount("nobody");
    expect(await screen.findByText("No account called @nobody")).toBeTruthy();
    expect(screen.queryByRole("heading", { level: 1 })).toBeNull();
  });
});

describe("the Sign-in group (T-909)", () => {
  const rows = () =>
    Array.from((signIn() as HTMLElement).querySelectorAll("li")).map(
      (li) => li,
    );

  it("has a row per configured provider in order, then what is left elsewhere, never single", async () => {
    await openAccount("alice");
    await heading();
    const [home, cloud, legacy, ...rest] = rows();
    expect(rest).toEqual([]);
    expect(home?.textContent).toContain("Home SSO");
    expect(home?.textContent).toContain("3f2a9c");
    expect(home?.textContent).toContain("alice");
    expect(
      within(home as HTMLElement).getByRole("button", {
        name: "Remove the Home SSO sign-in",
      }),
    ).toBeTruthy();
    expect(cloud?.textContent).toContain("Cloud SSO");
    expect(
      within(cloud as HTMLElement).getByRole("button", { name: "Add…" }),
    ).toBeTruthy();
    expect(legacy?.textContent).toContain("legacy");
    expect(legacy?.textContent).toContain("0a7e1b");
    expect(
      within(legacy as HTMLElement).queryByRole("button", { name: "Add…" }),
    ).toBeNull();
    expect(signIn()?.textContent).not.toContain("builtin");
  });

  it("greys removing your own last sign-in on a configured provider, not a leftover one", async () => {
    await openAccount("user");
    await heading();
    const home = screen.getByRole("button", {
      name: "Remove the Home SSO sign-in",
    }) as HTMLButtonElement;
    const legacy = screen.getByRole("button", {
      name: "Remove the legacy sign-in",
    }) as HTMLButtonElement;
    expect(home.disabled).toBe(true);
    expect(legacy.disabled).toBe(false);
  });

  it("is one forward row in forward mode", async () => {
    await openAccount("bob", { authMode: { mode: "forward" } });
    await heading();
    expect(rows().map((li) => li.textContent)).toEqual([
      expect.stringContaining("forward"),
    ]);
  });

  it("is absent in single mode", async () => {
    await openAccount("bob", { authMode: { mode: "single" } });
    await heading();
    expect(projectLimit()).not.toBeNull();
    expect(signIn()).toBeNull();
  });

  it("adds a sign-in from its dialog", async () => {
    const { writes } = await openAccount("alice");
    await heading();
    fireEvent.click(screen.getByRole("button", { name: "Add…" }));
    const dialog = await screen.findByRole("dialog", {
      name: "Add a Cloud SSO sign-in",
    });
    fireEvent.change(within(dialog).getByRole("textbox", { name: "Subject" }), {
      target: { value: "cloud-42" },
    });
    fireEvent.click(within(dialog).getByRole("button", { name: "Add" }));
    expect(await screen.findByText("Added the Cloud SSO sign-in")).toBeTruthy();
    expect(writes()).toEqual([
      {
        method: "PUT",
        path: "/api/admin/users/2/identities/cloud",
        body: { subject: "cloud-42" },
      },
    ]);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("keeps the dialog open and says why a subject someone else holds was refused", async () => {
    await openAccount("alice", {
      handle: ({ method, path }) =>
        method === "PUT" && path.endsWith("/identities/cloud")
          ? {
              status: 409,
              body: {
                error: {
                  code: "identity_taken",
                  message:
                    'cloud subject "cloud-42" already belongs to "bob"; remove it there first',
                  details: { holder: "bob" },
                },
              },
            }
          : undefined,
    });
    await heading();
    fireEvent.click(screen.getByRole("button", { name: "Add…" }));
    const dialog = await screen.findByRole("dialog");
    const subject = within(dialog).getByRole("textbox", { name: "Subject" });
    fireEvent.change(subject, { target: { value: "cloud-42" } });
    fireEvent.click(within(dialog).getByRole("button", { name: "Add" }));
    expect(
      await within(dialog).findByText(
        'cloud subject "cloud-42" already belongs to "bob"; remove it there first',
      ),
    ).toBeTruthy();
    expect(subject.getAttribute("aria-invalid")).toBe("true");
    expect(screen.getByRole("dialog")).toBe(dialog);
  });

  it("removes a sign-in at once, and Undo binds the same subject again", async () => {
    const { writes } = await openAccount("alice");
    await heading();
    fireEvent.click(
      screen.getByRole("button", { name: "Remove the Home SSO sign-in" }),
    );
    expect(
      await screen.findByText("Removed the Home SSO sign-in"),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Undo" }));
    await waitFor(() => expect(writes()).toHaveLength(2));
    expect(writes()).toEqual([
      {
        method: "DELETE",
        path: "/api/admin/users/2/identities/oidc",
        body: undefined,
      },
      {
        method: "PUT",
        path: "/api/admin/users/2/identities/oidc",
        body: { subject: "3f2a9c" },
      },
    ]);
  });
});

describe("the Project limit group (T-909)", () => {
  const limitField = () =>
    screen.getByRole("spinbutton", {
      name: "Project limit for alice",
    }) as HTMLInputElement;

  it.each<[string, UserProjectLimit, string]>([
    ["no override", { override: null }, "Deployment setting (no limit)"],
    ["an override of 20", { override: { limit: 20 } }, "Up to 20 projects"],
    ["an override of no limit", { override: { limit: null } }, "No limit"],
  ])("starts on what is stored: %s", async (_name, stored, checked) => {
    await openAccount("alice", { limits: { [ALICE.id]: stored } });
    await screen.findByRole("region", { name: "Project limit" });
    expect(isChecked(radio(checked))).toBe(true);
  });

  it.each<[ProjectCreationSettings, string]>([
    [{ who: "everyone", per_user_limit: 5 }, "up to 5 projects"],
    [{ who: "everyone", per_user_limit: null }, "no limit"],
    [{ who: "admins", per_user_limit: null }, "instance admins only"],
  ])("names the deployment's rule %o", async (creation, rule) => {
    await openAccount("alice", { creation });
    await screen.findByRole("region", { name: "Project limit" });
    expect(radio(`Deployment setting (${rule})`)).toBeTruthy();
  });

  it("prefills the deployment's number while nothing is picked", async () => {
    await openAccount("alice", {
      creation: { who: "everyone", per_user_limit: 7 },
    });
    await screen.findByRole("region", { name: "Project limit" });
    expect(limitField().value).toBe("7");
    expect(limitField().disabled).toBe(true);
  });

  it("prefills 10 where the deployment has no number", async () => {
    await openAccount("alice");
    await screen.findByRole("region", { name: "Project limit" });
    expect(limitField().value).toBe("10");
  });

  it("keeps the number while another choice is picked", async () => {
    await openAccount("alice", {
      limits: { [ALICE.id]: { override: { limit: 20 } } },
    });
    await screen.findByRole("region", { name: "Project limit" });
    expect(limitField().disabled).toBe(false);
    fireEvent.click(radio("No limit"));
    expect(limitField().disabled).toBe(true);
    expect(limitField().value).toBe("20");
  });

  it.each<[string, (field: () => HTMLInputElement) => void, UserProjectLimit]>([
    [
      "the deployment's",
      () => fireEvent.click(radio(/^Deployment setting/)),
      { override: null },
    ],
    [
      "a number",
      (field) => {
        fireEvent.click(radio(/^Up to/));
        fireEvent.focus(field());
        fireEvent.change(field(), { target: { value: "3" } });
        fireEvent.blur(field());
      },
      { override: { limit: 3 } },
    ],
    [
      "no limit",
      () => fireEvent.click(radio("No limit")),
      { override: { limit: null } },
    ],
  ])("saves %s with Save", async (_name, pick, body) => {
    // Started away from the choice under test, so picking it is a change.
    const start: UserProjectLimit =
      body.override === null ? { override: { limit: 20 } } : { override: null };
    const { writes } = await openAccount("alice", {
      limits: { [ALICE.id]: start },
    });
    await screen.findByRole("region", { name: "Project limit" });
    expect(saveButton().disabled).toBe(true);
    expect(hasUnsavedWork()).toBe(false);
    pick(limitField);
    expect(saveButton().disabled).toBe(false);
    expect(hasUnsavedWork()).toBe(true);
    fireEvent.click(saveButton());
    expect(await screen.findByText("Project limit updated")).toBeTruthy();
    expect(writes()).toEqual([
      {
        method: "PUT",
        path: "/api/admin/users/2/project-limit",
        body,
      },
    ]);
    await waitFor(() => expect(hasUnsavedWork()).toBe(false));
  });
});

describe("disabling (T-909)", () => {
  it("asks first for a person, in their own words, then disables", async () => {
    const { writes } = await openAccount("alice");
    await heading();
    const off = screen.getByRole("button", { name: "Deactivate…" });
    expect(off.nextElementSibling).toBe(
      screen.getByRole("button", { name: "Edit…" }),
    );
    fireEvent.click(off);
    const dialog = await screen.findByRole("dialog", {
      name: "Deactivate alice?",
    });
    expect(dialog.textContent).toContain(
      "They are signed out everywhere, and their agents stop working until they are reactivated.",
    );
    expect(writes()).toEqual([]);
    fireEvent.click(within(dialog).getByRole("button", { name: "Deactivate" }));
    expect(await screen.findByText("alice deactivated")).toBeTruthy();
    expect(writes()).toEqual([
      { method: "POST", path: "/api/admin/users/2/disable", body: undefined },
    ]);
  });

  it("asks first for an agent, in its own words", async () => {
    await openAccount("review-bot");
    await heading();
    fireEvent.click(screen.getByRole("button", { name: "Deactivate…" }));
    const dialog = await screen.findByRole("dialog", {
      name: "Deactivate review-bot?",
    });
    expect(dialog.textContent).toContain(
      "Deactivating revokes every token at once. Reactivating does not bring them back.",
    );
  });
});

describe("the edit dialog (T-909)", () => {
  async function openEdit(login: string, options = {}) {
    const opened = await openAccount(login, options);
    await heading();
    fireEvent.click(screen.getByRole("button", { name: "Edit…" }));
    const dialog = await screen.findByRole("dialog", {
      name: `Edit ${login}`,
    });
    return { ...opened, dialog };
  }

  it("says what a new login costs, and the rule it must follow", async () => {
    const { dialog } = await openEdit("alice");
    expect(dialog.textContent).toContain(
      "The old login stops working at once, and someone else can take it. Scripts and CLI commands that spell it out need updating.",
    );
    const login = within(dialog).getByRole("textbox", { name: "Login" });
    const rule = document.getElementById(
      login.getAttribute("aria-describedby") ?? "",
    );
    expect(rule?.textContent).toBe(
      "Lowercase letters, digits and dashes, not all digits.",
    );
  });

  it.each([
    ["alice", "circle"],
    ["review-bot", "hexagon"],
  ])(
    "draws %s's avatar as a %s, as everywhere else (T-1085)",
    async (login, shape) => {
      const { dialog } = await openEdit(login);
      const avatar = dialog.querySelector("[data-slot=avatar]");
      expect(partOf(avatar, "avatar").shape).toBe(shape);
    },
  );

  it("sends only the display name when only it changed", async () => {
    const { dialog, writes } = await openEdit("alice");
    fireEvent.change(
      within(dialog).getByRole("textbox", { name: "Display name" }),
      { target: { value: "Alice Liddell" } },
    );
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Save changes" }),
    );
    expect(await screen.findByText("Profile updated")).toBeTruthy();
    expect(writes()).toEqual([
      {
        method: "PATCH",
        path: "/api/admin/users/2",
        body: { display_name: "Alice Liddell" },
      },
    ]);
  });

  it("moves the page to the new login", async () => {
    const renamed = { ...ALICE, login: "alice-l" };
    let setAccounts: (next: AdminUser[]) => void = () => {};
    const opened = await openEdit("alice", {
      handle: ({ method }: Sent) => {
        if (method !== "PATCH") return undefined;
        // The list the page reads again after the save has the new login.
        setAccounts(EVERYONE.map((a) => (a.id === ALICE.id ? renamed : a)));
        return { status: 200, body: renamed };
      },
    });
    setAccounts = opened.setAccounts;
    const { dialog } = opened;
    fireEvent.change(within(dialog).getByRole("textbox", { name: "Login" }), {
      target: { value: "alice-l" },
    });
    fireEvent.click(
      within(dialog).getByRole("button", { name: "Save changes" }),
    );
    await waitFor(() =>
      expect(router.state.location.pathname).toBe("/admin/users/alice-l"),
    );
    expect((await heading()).textContent).toBe("Alice Example");
  });
});

describe("an agent's admin page (T-909)", () => {
  it("names its owner, a link to the owner's page, and nothing a person has", async () => {
    await openAccount("review-bot");
    const h1 = await heading();
    expect(h1.textContent).toBe("Review Bot");
    const owner = screen.getByText("Owner").parentElement as HTMLElement;
    expect(within(owner).getByRole("link").getAttribute("href")).toBe(
      "/admin/users/alice",
    );
    expect(owner.textContent).not.toContain("Deactivated");
    expect(screen.queryByRole("switch")).toBeNull();
    expect(signIn()).toBeNull();
    expect(projectLimit()).toBeNull();
    expect(screen.getByRole("button", { name: "Deactivate…" })).toBeTruthy();
  });

  it("badges an owner who is disabled", async () => {
    await openAccount("bob-helper");
    await heading();
    const owner = screen.getByText("Owner").parentElement as HTMLElement;
    expect(owner.textContent).toContain("Deactivated");
  });
});

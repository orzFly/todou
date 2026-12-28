import { hasUnsavedWork } from "@orz/ui/lib/unsaved-guard";
import { QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider } from "@tanstack/react-router";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type { AdminProject, Me, ProjectCreationSettings } from "@todou/shared";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { meQuery, queryClient } from "../src/api/queries.ts";
import { AppShell } from "../src/components/shell.tsx";
import { router } from "../src/router.tsx";
import { restoreAppRouterPage, teardownAppRouter } from "./app-router.tsx";
import { renderWithProviders, testQueryClient } from "./render.tsx";

const admin: Me = {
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
const member: Me = {
  ...admin,
  id: 2,
  login: "alice",
  is_instance_admin: false,
};

type Reply = { status: number; body?: unknown };

/**
 * The server the page talks to: `/api/me`, the setting and every project
 * (T-909), with every other path left to the suite's offline 404. Records
 * each request it is asked.
 */
function serve({
  me,
  stored = { who: "everyone", per_user_limit: null },
  put,
  projects = [],
}: {
  me: Me | Reply;
  stored?: ProjectCreationSettings;
  put?: (body: unknown) => Reply;
  projects?: AdminProject[];
}) {
  const requests: { method: string; path: string; body: unknown }[] = [];
  const reply = ({ status, body }: Reply) =>
    new Response(body === undefined ? null : JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json" },
    });
  globalThis.fetch = async (input, init) => {
    const url = new URL(
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.href
          : input.url,
      "http://localhost",
    );
    const method = (init?.method ?? "GET").toUpperCase();
    const body =
      typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
    requests.push({ method, path: url.pathname, body });
    if (url.pathname === "/api/me") {
      return "status" in me ? reply(me) : reply({ status: 200, body: me });
    }
    if (url.pathname === "/api/admin/project-creation") {
      if (method === "PUT") {
        return reply(put?.(body) ?? { status: 200, body });
      }
      return reply({ status: 200, body: stored });
    }
    if (url.pathname === "/api/admin/projects") {
      return reply({ status: 200, body: projects });
    }
    return reply({
      status: 404,
      body: { error: { code: "not_found", message: "not stubbed" } },
    });
  };
  return requests;
}

/**
 * The app's own router at `path`, on the module's query client: the one
 * `/admin`'s `beforeLoad` reads the account from, as `main.tsx` provides it.
 */
function mountAt(path: string, me?: Me) {
  if (me !== undefined) queryClient.setQueryData(meQuery.queryKey, me);
  const view = render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  void router.navigate({ href: path, replace: true }).catch(() => undefined);
  return view;
}

const radio = (name: string | RegExp) => screen.getByRole("radio", { name });
const isChecked = (element: HTMLElement) =>
  element.getAttribute("aria-checked") === "true";
const limitField = () =>
  screen.getByRole("spinbutton", {
    name: "Projects per person",
  }) as HTMLInputElement;
const saveButton = () =>
  screen.getByRole("button", { name: "Save" }) as HTMLButtonElement;

async function openPage(stored: ProjectCreationSettings, put?: Serve["put"]) {
  const requests = serve({ me: admin, stored, put });
  mountAt("/admin/projects", admin);
  await screen.findByRole("heading", { level: 1, name: "Projects" });
  return requests;
}
type Serve = Parameters<typeof serve>[0];

function typeLimit(value: string) {
  const field = limitField();
  fireEvent.focus(field);
  fireEvent.change(field, { target: { value } });
  fireEvent.blur(field);
}

afterEach(() => {
  cleanup();
  queryClient.clear();
  restoreAppRouterPage();
});
afterAll(() => teardownAppRouter());

describe("the Administration entry in the account menu (T-660)", () => {
  async function openMenu(me: Me) {
    const client = testQueryClient();
    client.setQueryData(["auth-mode"], { mode: "single" });
    const view = renderWithProviders(<AppShell me={me}>x</AppShell>, client);
    const trigger = await view.findByText("User");
    fireEvent.pointerDown(trigger.closest("button") ?? trigger, {
      button: 0,
      pointerType: "mouse",
    });
    await waitFor(() => expect(screen.getByText("Profile")).toBeTruthy());
  }

  it("is a link to /admin for an instance admin", async () => {
    await openMenu(admin);
    const item = screen.getByRole("menuitem", { name: "Administration" });
    expect(item.tagName).toBe("A");
    expect(item.getAttribute("href")).toBe("/admin");
  });

  it("is not there for anyone else", async () => {
    await openMenu(member);
    expect(screen.queryByText("Administration")).toBeNull();
    // The menu is open: an absence on an empty menu would prove nothing.
    expect(screen.getByText("Profile")).toBeTruthy();
  });
});

describe("/admin (T-660)", () => {
  it("opens on Projects", async () => {
    serve({ me: admin });
    mountAt("/admin", admin);
    await waitFor(() =>
      expect(router.state.location.pathname).toBe("/admin/projects"),
    );
    expect(
      await screen.findByRole("heading", { level: 1, name: "Projects" }),
    ).toBeTruthy();
    expect(
      screen.getByRole("navigation", { name: "Administration" }),
    ).toBeTruthy();
  });

  it("looks to anyone else like an address that does not exist", async () => {
    const drawn = async (container: HTMLElement) => {
      await within(container).findByRole("heading", {
        name: "This page does not exist, or you do not have access to it",
      });
      await waitFor(() => expect(router.state.status).toBe("idle"));
      await waitFor(() => expect(queryClient.isFetching()).toBe(0));
      // Each mount counts its ids on from the last one's.
      return container.innerHTML.replace(/\b(?:radix-)?_r_\w+_/g, "id");
    };
    serve({ me: member });
    const unknown = mountAt("/no-such-page", member);
    const expected = await drawn(unknown.container);
    expect(router.state.location.pathname).toBe("/no-such-page");
    const expectedTitle = document.title;
    cleanup();
    queryClient.clear();
    // Whatever the tab is named next was named by this page.
    document.title = "";

    const requests = serve({ me: member });
    const view = mountAt("/admin/projects", member);
    expect(await drawn(view.container)).toBe(expected);
    expect(router.state.location.pathname).toBe("/admin/projects");
    await waitFor(() => expect(document.title).not.toBe(""));
    expect(document.title).toBe(expectedTitle);
    expect(requests.filter((r) => r.path.startsWith("/api/admin/"))).toEqual(
      [],
    );
  });

  it("still sends a lost session to the login page", async () => {
    serve({
      me: {
        status: 401,
        body: { error: { code: "unauthorized", message: "no session" } },
      },
    });
    mountAt("/admin/projects");
    await waitFor(() => expect(router.state.location.pathname).toBe("/login"));
  });
});

describe("who can create projects (T-660)", () => {
  it("saves a limit picked over Everyone", async () => {
    const requests = await openPage({ who: "everyone", per_user_limit: null });
    expect(isChecked(radio("Everyone"))).toBe(true);
    expect(limitField().disabled).toBe(true);
    expect(limitField().value).toBe("10");

    fireEvent.click(radio(/^Everyone, up to/));
    expect(limitField().disabled).toBe(false);
    typeLimit("3");
    fireEvent.click(saveButton());

    expect(await screen.findByText("Project creation updated")).toBeTruthy();
    expect(
      requests.filter((r) => r.method === "PUT").map((r) => r.body),
    ).toEqual([{ who: "everyone", per_user_limit: 3 }]);
  });

  it("keeps the number while another choice is picked", async () => {
    const requests = await openPage({ who: "everyone", per_user_limit: 5 });
    expect(isChecked(radio(/^Everyone, up to/))).toBe(true);
    expect(limitField().value).toBe("5");

    fireEvent.click(radio("Instance admins only"));
    expect(limitField().disabled).toBe(true);
    expect(limitField().value).toBe("5");
    fireEvent.click(saveButton());

    expect(await screen.findByText("Project creation updated")).toBeTruthy();
    expect(
      requests.filter((r) => r.method === "PUT").map((r) => r.body),
    ).toEqual([{ who: "admins", per_user_limit: null }]);
  });

  it("offers Save only once something changed, and guards the change", async () => {
    await openPage({ who: "everyone", per_user_limit: null });
    expect(saveButton().disabled).toBe(true);
    expect(hasUnsavedWork()).toBe(false);

    fireEvent.click(radio("Instance admins only"));
    expect(saveButton().disabled).toBe(false);
    expect(hasUnsavedWork()).toBe(true);

    fireEvent.click(radio("Everyone"));
    expect(saveButton().disabled).toBe(true);
    expect(hasUnsavedWork()).toBe(false);
  });

  it("says why a save failed and keeps what was picked", async () => {
    await openPage({ who: "everyone", per_user_limit: null }, () => ({
      status: 422,
      body: {
        error: { code: "validation_failed", message: "the server said no" },
      },
    }));
    fireEvent.click(radio(/^Everyone, up to/));
    typeLimit("7");
    fireEvent.click(saveButton());

    expect(
      await screen.findByText("Couldn't save who can create projects."),
    ).toBeTruthy();
    expect(screen.getByText("the server said no")).toBeTruthy();
    expect(isChecked(radio(/^Everyone, up to/))).toBe(true);
    expect(limitField().value).toBe("7");
    expect(saveButton().disabled).toBe(false);
  });

  it("names the limited choice by the number in its field", async () => {
    await openPage({ who: "everyone", per_user_limit: null });
    expect(radio("Everyone, up to 10 projects each")).toBeTruthy();
    fireEvent.click(radio(/^Everyone, up to/));
    typeLimit("3");
    expect(radio("Everyone, up to 3 projects each")).toBeTruthy();
  });
});

describe("all projects (T-909)", () => {
  const carol = {
    id: 3,
    login: "carol",
    display_name: "Carol",
    kind: "human" as const,
    avatar_url: null,
    owner: null,
  };
  const project = (
    id: number,
    name: string,
    over: Partial<AdminProject> = {},
  ): AdminProject => ({
    id,
    slug: name.toLowerCase(),
    name,
    icon_url: null,
    created_at: "2026-03-04T05:06:07Z",
    created_by: carol,
    member_count: 2,
    ...over,
  });

  async function openAll(projects: AdminProject[]) {
    serve({ me: admin, projects });
    mountAt("/admin/projects", admin);
    return screen.findByRole("region", { name: "All projects" });
  }

  it("lists every project by name, each row a link to the project", async () => {
    const section = await openAll([
      project(1, "Zebra"),
      project(2, "apple"),
      project(3, "Mango"),
    ]);
    const links = Array.from(section.querySelectorAll("li > a"));
    expect(links.map((a) => a.getAttribute("href"))).toEqual([
      "/projects/apple",
      "/projects/mango",
      "/projects/zebra",
    ]);
  });

  it("says who created it, or — when nobody did, and counts the members", async () => {
    const section = await openAll([
      project(1, "Alpha", { member_count: 1 }),
      project(2, "Beta", { created_by: null, member_count: 2 }),
    ]);
    const [alpha, beta] = Array.from(section.querySelectorAll("li"));
    expect(alpha?.textContent).toContain("Carol");
    expect(alpha?.textContent).toContain("1 member");
    expect(alpha?.textContent).not.toContain("1 members");
    expect(beta?.textContent).toContain("—");
    expect(beta?.textContent).not.toContain("Carol");
    expect(beta?.textContent).toContain("2 members");
    expect(beta?.querySelector("time")?.getAttribute("datetime")).toBe(
      "2026-03-04T05:06:07.000Z",
    );
  });

  it("is only a title when there are no projects", async () => {
    const section = await openAll([]);
    expect(section.textContent).toContain("No projects yet");
    expect(section.querySelector("li")).toBeNull();
  });
});

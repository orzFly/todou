import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from "@orz/ui/components/dropdown-menu";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterContextProvider,
} from "@tanstack/react-router";
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type { Macro, Project } from "@todou/shared";
import type { ReactElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  macrosQuery,
  pickMacros,
  projectMacrosQuery,
} from "../src/api/macros.ts";
import { api, projectsQuery } from "../src/api/queries.ts";
import { MacroDialog } from "../src/components/macros/macro-dialog.tsx";
import { MacroMenuItems } from "../src/components/macros/macro-menu-items.tsx";
import { cmSetValue } from "./cm.ts";
import { testQueryClient } from "./render.tsx";

/** The menus and the dialog macros are offered and written through (T-1002). */

afterEach(() => {
  vi.restoreAllMocks();
});

const A = { id: 1, slug: "alpha", name: "Alpha" };
const B = { id: 2, slug: "beta", name: "Beta" };

let next = 1;
const macro = (over: Partial<Macro>): Macro => ({
  id: next++,
  kind: "comment",
  project: null,
  personal: true,
  name: "macro",
  title: null,
  body: "text",
  position: 0,
  created_at: "2026-01-01T00:00:00.000Z",
  updated_at: "2026-01-01T00:00:00.000Z",
  ...over,
});

const EVERYWHERE = macro({ name: "Everywhere", position: 1 });
const ONLY_A = macro({ name: "Only in Alpha", project: A, position: 0 });
const ONLY_B = macro({ name: "Only in Beta", project: B, position: 2 });
const ISSUE = macro({ name: "Weekly sync", kind: "issue", title: "Weekly" });
const SHARED_A = macro({ name: "Alpha's", project: A, personal: false });

function withRouter(ui: ReactElement, client = testQueryClient()) {
  const root = createRootRoute();
  const router = createRouter({
    routeTree: root.addChildren([
      createRoute({
        getParentRoute: () => root,
        path: "/projects/$slug/issues/new",
      }),
    ]),
    history: createMemoryHistory(),
  });
  return render(
    <RouterContextProvider router={router}>
      <QueryClientProvider client={client}>{ui}</QueryClientProvider>
    </RouterContextProvider>,
  );
}

function openMenu(
  slug: string,
  kind: "comment" | "issue",
  mine: Macro[],
  shared: Macro[],
  onPick = vi.fn(),
) {
  const client = testQueryClient();
  client.setQueryData(macrosQuery.queryKey, mine);
  client.setQueryData(projectMacrosQuery(slug).queryKey, shared);
  withRouter(
    <DropdownMenu open>
      <DropdownMenuTrigger>menu</DropdownMenuTrigger>
      <DropdownMenuContent>
        <MacroMenuItems slug={slug} kind={kind} onPick={onPick} />
      </DropdownMenuContent>
    </DropdownMenu>,
    client,
  );
  return onPick;
}

describe("pickMacros", () => {
  it("keeps the reader's every-project ones and this project's, in their order, then the shared", () => {
    const picked = pickMacros(
      [ONLY_B, EVERYWHERE, ISSUE, ONLY_A],
      [SHARED_A],
      "alpha",
      "comment",
    );
    expect(picked.mine.map((m) => m.name)).toEqual([
      "Only in Alpha",
      "Everywhere",
    ]);
    expect(picked.shared.map((m) => m.name)).toEqual(["Alpha's"]);
    expect(
      pickMacros([ONLY_B, EVERYWHERE, ONLY_A], [], "beta", "comment").mine.map(
        (m) => m.name,
      ),
    ).toEqual(["Everywhere", "Only in Beta"]);
    expect(
      pickMacros([EVERYWHERE, ISSUE], undefined, "alpha", "issue").mine,
    ).toEqual([ISSUE]);
  });
});

describe("MacroMenuItems", () => {
  it("names the two groups only when both are there", async () => {
    openMenu("alpha", "comment", [EVERYWHERE, ONLY_A], [SHARED_A]);
    const menu = await screen.findByRole("menu");
    expect(
      [...menu.querySelectorAll('[data-slot="dropdown-menu-label"]')].map(
        (label) => label.textContent,
      ),
    ).toEqual(["Yours", "Alpha"]);
    expect(
      within(menu)
        .getAllByRole("menuitem")
        .map((item) => item.textContent),
    ).toEqual(["Only in Alpha", "Everywhere", "Alpha's"]);
  });

  it("draws one list without a heading", async () => {
    openMenu("beta", "comment", [EVERYWHERE, ONLY_A], []);
    const menu = await screen.findByRole("menu");
    expect(menu.querySelector('[data-slot="dropdown-menu-label"]')).toBeNull();
    expect(
      within(menu)
        .getAllByRole("menuitem")
        .map((item) => item.textContent),
    ).toEqual(["Everywhere"]);
  });

  it("hands a comment macro to onPick", async () => {
    const onPick = openMenu("alpha", "comment", [EVERYWHERE], []);
    fireEvent.click(
      await screen.findByRole("menuitem", { name: "Everywhere" }),
    );
    expect(onPick).toHaveBeenCalledWith(EVERYWHERE);
  });

  it("makes an issue macro a link to the new-issue page it fills", async () => {
    openMenu("alpha", "issue", [ISSUE, EVERYWHERE], []);
    const item = await screen.findByRole("menuitem", { name: "Weekly sync" });
    expect(item.tagName).toBe("A");
    expect(item.getAttribute("href")).toBe(
      `/projects/alpha/issues/new?macro=${ISSUE.id}`,
    );
  });
});

describe("MacroDialog", () => {
  const PROJECTS = [A, B].map(
    (p) => ({ ...p, viewer_role: "writer" }) as unknown as Project,
  );

  function openDialog(props: Partial<Parameters<typeof MacroDialog>[0]> = {}) {
    const client = testQueryClient();
    client.setQueryData(projectsQuery.queryKey, PROJECTS);
    const onOpenChange = vi.fn();
    withRouter(
      <MacroDialog
        open
        onOpenChange={onOpenChange}
        kind="comment"
        owner={{ personal: true }}
        title="New macro"
        {...props}
      />,
      client,
    );
    return onOpenChange;
  }

  const where = async () => {
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(within(dialog).getByRole("combobox", { name: "Where" }));
    const list = await screen.findByRole("listbox");
    return within(list)
      .getAllByRole("option")
      .map((option) => option.textContent);
  };

  it("offers every project the reader can read, and sharing only when given", async () => {
    openDialog();
    expect(await where()).toEqual(["All projects", "Alpha only", "Beta only"]);
  });

  it("adds Shared in the card's project for a reader who keeps its shared macros", async () => {
    openDialog({
      owner: { personal: true, sharedIn: { slug: "alpha", name: "Alpha" } },
    });
    expect(await where()).toEqual([
      "All projects",
      "Alpha only",
      "Beta only",
      "Shared in Alpha",
    ]);
  });

  it("asks a shared macro nothing of where", async () => {
    openDialog({ owner: { personal: false, slug: "alpha" }, kind: "issue" });
    const dialog = await screen.findByRole("dialog");
    expect(
      within(dialog).queryByRole("combobox", { name: "Where" }),
    ).toBeNull();
    expect(within(dialog).getByRole("textbox", { name: "Title" })).toBeTruthy();
  });

  it("asks only an issue macro its title", async () => {
    openDialog({ owner: { personal: false, slug: "alpha" } });
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).queryByRole("textbox", { name: "Title" })).toBeNull();
  });

  it("saves one of the reader's own, for every project by default", async () => {
    const create = vi.spyOn(api, "createMyMacro").mockResolvedValue(EVERYWHERE);
    const onOpenChange = openDialog({
      initial: { name: "Ship it", body: "Ship it\n/close" },
    });
    const dialog = await screen.findByRole("dialog");
    expect(
      within(dialog).getByRole("textbox", { name: "Name" }),
    ).toHaveProperty("value", "Ship it");
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(create).toHaveBeenCalledWith({
        kind: "comment",
        project_id: null,
        name: "Ship it",
        body: "Ship it\n/close",
      }),
    );
    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
  });

  it("saves to the project's shared list when Shared is picked", async () => {
    const create = vi
      .spyOn(api, "createProjectMacro")
      .mockResolvedValue(SHARED_A);
    openDialog({
      owner: { personal: true, sharedIn: { slug: "alpha", name: "Alpha" } },
      initial: { name: "Ship it", body: "Ship it" },
    });
    await where();
    fireEvent.click(screen.getByRole("option", { name: "Shared in Alpha" }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(create).toHaveBeenCalledWith("alpha", {
        kind: "comment",
        name: "Ship it",
        body: "Ship it",
      }),
    );
  });

  it("edits a macro where it is, title and all", async () => {
    const update = vi.spyOn(api, "updateMyMacro").mockResolvedValue(ISSUE);
    openDialog({ kind: "issue", macro: { ...ISSUE, project: A } });
    const dialog = await screen.findByRole("dialog");
    fireEvent.change(within(dialog).getByRole("textbox", { name: "Title" }), {
      target: { value: "  Weekly sync  " },
    });
    cmSetValue(dialog, "/label kind:chore");
    fireEvent.click(within(dialog).getByRole("button", { name: "Save" }));
    await waitFor(() =>
      expect(update).toHaveBeenCalledWith(ISSUE.id, {
        project_id: A.id,
        name: "Weekly sync",
        title: "Weekly sync",
        body: "/label kind:chore",
      }),
    );
  });
});

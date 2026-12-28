import { undo } from "@codemirror/commands";
import { QueryClientProvider } from "@tanstack/react-query";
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
  within,
} from "@testing-library/react";
import type {
  Attachment,
  Issue,
  IssueCreateInput,
  Label,
  Me,
  Member,
  MemberRole,
  Project,
  Status,
} from "@todou/shared";
import { TodouError } from "@todou/shared";
import { toast } from "sonner";
import { afterEach, describe, expect, it, type MockInstance, vi } from "vitest";
import {
  api,
  labelsQuery,
  membersQuery,
  meQuery,
  projectQuery,
  statusesQuery,
} from "../src/api/queries.ts";
import { referenceConfigQuery } from "../src/api/references.ts";
import { UnsavedChangesGuard } from "../src/components/shared/unsaved-guard.tsx";
import { ContentWidthContext } from "../src/lib/content-width.tsx";
import { setPlainTextEditor } from "../src/lib/plain-text-editor.ts";
import { NewIssuePage } from "../src/pages/new-issue.tsx";
import {
  cmGetValue,
  cmPasteFiles,
  cmPlaceholder,
  cmPressKey,
  cmSetValue,
  cmView,
} from "./cm.ts";
import { commandVerdictCases } from "./command-verdict-cases.tsx";
import { testQueryClient } from "./render.tsx";
import { trayTitled } from "./staging.tsx";
import { todouLook } from "./todou-look.ts";

const SLUG = "todou";

const STATUSES: Status[] = [
  {
    id: 1,
    name: "Todo",
    category: "open",
    color: "#6b7280",
    position: 1,
    is_default: true,
    remind_once: false,
  },
  {
    id: 2,
    name: "Done",
    category: "closed",
    color: "#22c55e",
    position: 2,
    is_default: false,
    remind_once: false,
  },
];

const LABELS: Label[] = [{ id: 7, name: "bug", color: "#ef4444" }];

const MEMBERS: Member[] = [
  {
    user: {
      id: 1,
      login: "user",
      display_name: "User",
      kind: "human",
      avatar_url: null,
      owner: null,
    },
    role: "admin",
    created_at: "2026-08-01T00:00:00.000Z",
  },
];

const ME: Me = {
  id: 1,
  login: "user",
  display_name: "User",
  kind: "human",
  avatar_url: null,
  owner: null,
  email: null,
  is_instance_admin: false,
  created_at: "2026-08-01T00:00:00.000Z",
};

/** The new-issue page as seen by someone holding `role` here. */
function renderAs(
  role: MemberRole,
  extra: Partial<Project> = {},
  /**
   * The project's reference prefix, `null` for none; left out, the
   * project's reference settings are never read.
   */
  reference?: string | null,
  /** The width of the box the page is laid out in; left out, the window's. */
  contentWidth?: number,
) {
  const project: Project = {
    id: 1,
    slug: SLUG,
    name: "todou",
    description: "",
    created_at: "2026-08-01T00:00:00.000Z",
    viewer_role: role,
    ...extra,
  };
  const client = testQueryClient();
  client.setQueryData(projectQuery(SLUG).queryKey, project);
  client.setQueryData(statusesQuery(SLUG).queryKey, STATUSES);
  client.setQueryData(labelsQuery(SLUG).queryKey, LABELS);
  client.setQueryData(membersQuery(SLUG).queryKey, MEMBERS);
  client.setQueryData(meQuery.queryKey, ME);
  if (reference !== undefined) {
    client.setQueryData(referenceConfigQuery(SLUG).queryKey, {
      format: { prefix: reference, history: [] },
      autolinks: [],
    });
  }

  // The guard rather than `AppShell`, whose only contribution to leaving is to
  // render this: the shell would also open the user-level stream, fetch the
  // auth mode and put a Suspense boundary around the page, none of which the
  // navigation reads and each of which is another way for these tests to fail
  // for reasons that are not theirs.
  const rootRoute = createRootRoute({
    component: () => (
      <>
        <UnsavedChangesGuard />
        <Outlet />
      </>
    ),
  });
  const authedRoute = createRoute({
    getParentRoute: () => rootRoute,
    id: "authed",
  });
  const projectRoute = createRoute({
    getParentRoute: () => authedRoute,
    path: "/projects/$slug",
  });
  const projectIndexRoute = createRoute({
    getParentRoute: () => projectRoute,
    path: "/",
    component: () => <div>the project</div>,
  });
  const newIssueRoute = createRoute({
    getParentRoute: () => projectRoute,
    path: "issues/new",
    component: NewIssuePage,
  });
  const issueRoute = createRoute({
    getParentRoute: () => projectRoute,
    path: "issues/$number",
    component: () => <div>the card</div>,
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([
      authedRoute.addChildren([
        projectRoute.addChildren([
          projectIndexRoute,
          newIssueRoute,
          issueRoute,
        ]),
      ]),
    ]),
    history: createMemoryHistory({
      initialEntries: [`/projects/${SLUG}/issues/new`],
    }),
  });
  const view = render(
    <QueryClientProvider client={client}>
      <ContentWidthContext.Provider value={contentWidth ?? null}>
        {/* biome-ignore lint/suspicious/noExplicitAny: shim route tree */}
        <RouterProvider router={router as any} />
      </ContentWidthContext.Provider>
    </QueryClientProvider>,
  );
  return {
    ...view,
    setRole: (next: MemberRole) => {
      act(() => {
        client.setQueryData(projectQuery(SLUG).queryKey, {
          ...project,
          viewer_role: next,
        });
      });
    },
  };
}

/** The field's value, which reads "Add labels" while it holds none (T-891). */
const LABELS_VALUE = /^(Labels\b|Add labels$)/;
const ASSIGNEES_VALUE = /^(Assignees\b|Add assignees$)/;

const triageControls = () => ({
  status: screen.queryByRole("heading", { name: "Status" }),
  labels: screen.queryByRole("heading", { name: "Labels" }),
  assignees: screen.queryByRole("heading", { name: "Assignees" }),
  editLabels: screen.queryByRole("button", { name: LABELS_VALUE }),
  editAssignees: screen.queryByRole("button", { name: ASSIGNEES_VALUE }),
});

const sectionsOf = (container: HTMLElement) =>
  [...container.querySelectorAll("[data-sidebar-section]")].map((el) =>
    el.getAttribute("data-sidebar-section"),
  );

describe("the new-issue sidebar", () => {
  it("is hidden from a reporter, who may not set those fields", async () => {
    const view = renderAs("reporter");
    // The form itself must be there — otherwise this asserts nothing.
    await screen.findByLabelText("Title");

    const controls = triageControls();
    expect(controls.status).toBeNull();
    expect(controls.labels).toBeNull();
    expect(controls.assignees).toBeNull();
    expect(controls.editLabels).toBeNull();
    expect(controls.editAssignees).toBeNull();
    // Notifications asks for no capability at all, and it still does not
    // appear: the sidebar it lives in is what a reporter does not get, and
    // that is the whole of what this role's page changed (T-458).
    expect(
      screen.queryByRole("button", { name: /^Notifications:/ }),
    ).toBeNull();
    expect(screen.queryByRole("button", { name: "More actions" })).toBeNull();
    expect(sectionsOf(view.container)).toEqual([]);
  });

  it("is shown to a writer", async () => {
    renderAs("writer");
    await screen.findByLabelText("Title");

    await waitFor(() => {
      const controls = triageControls();
      expect(controls.status).not.toBeNull();
      expect(controls.labels).not.toBeNull();
      expect(controls.assignees).not.toBeNull();
      expect(controls.editLabels).not.toBeNull();
      expect(controls.editAssignees).not.toBeNull();
    });
  });

  it("is shown to an admin", async () => {
    renderAs("admin");
    await screen.findByLabelText("Title");
    await waitFor(() => {
      expect(triageControls().status).not.toBeNull();
    });
  });

  /**
   * The alignment T-458 asked for, stated as the thing a reader can check:
   * the same sections, under the same names, in the same order as the card
   * page's — which sidebar-order.test.tsx pins from the other end. The two
   * lists are written out separately on purpose; a shared constant would let
   * both move at once and never disagree.
   */
  it("runs the card page's own sections, in the card page's order", async () => {
    const view = renderAs("writer");
    await screen.findByLabelText("Title");
    await waitFor(() => expect(triageControls().status).not.toBeNull());
    // Nothing staged: the first group alone (T-891).
    expect(sectionsOf(view.container)).toEqual([
      "status",
      "labels",
      "assignees",
    ]);
    expect(view.container.querySelector('[data-slot="separator"]')).toBeNull();
    expect(screen.getByRole("button", { name: "Add labels" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Add assignees" })).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Notifications: Notifying" }),
    ).toBeTruthy();

    // The ⋯ holds the two adds and nothing else: no card to act on yet.
    fireEvent.pointerDown(
      screen.getByRole("button", { name: "More actions" }),
      { button: 0, pointerType: "mouse" },
    );
    const menu = await screen.findByRole("menu");
    expect(
      within(menu)
        .getAllByRole("menuitem")
        .map((item) => item.getAttribute("aria-label")),
    ).toEqual(["Add a blocked by entry", "Add a blocks entry"]);
    expect(within(menu).queryByRole("separator")).toBeNull();
  });

  it("stages a block from ⋯, after the first group, parted by room alone", async () => {
    const view = renderAs("writer");
    await screen.findByLabelText("Title");
    await stageEdge("blocks", "#405");
    expect(sectionsOf(view.container)).toEqual([
      "status",
      "labels",
      "assignees",
      "blocks",
    ]);
    // As the card's sidebar parts its own (T-1085).
    expect(
      view.container.querySelector('[data-slot="separator"], hr'),
    ).toBeNull();
    const look = await todouLook();
    const block = view.container.querySelector(
      '[data-sidebar-section="blocks"]',
    ) as Element;
    const group = block.previousElementSibling as Element;
    expect(look.on(group)["margin-bottom"]).toContain("* 6");
    // Its own Add from here on; the ⋯ offers only the other one.
    expect(
      screen.getByRole("button", { name: "Add a blocks entry" }),
    ).toBeTruthy();
    fireEvent.pointerDown(
      screen.getByRole("button", { name: "More actions" }),
      { button: 0, pointerType: "mouse" },
    );
    const menu = await screen.findByRole("menu");
    expect(
      within(menu)
        .getAllByRole("menuitem")
        .map((item) => item.getAttribute("aria-label")),
    ).toEqual(["Add a blocked by entry"]);
  });

  it("takes the block away again, focus on ⋯, when nothing was picked", async () => {
    const view = renderAs("writer");
    await screen.findByLabelText("Title");
    fireEvent.pointerDown(
      screen.getByRole("button", { name: "More actions" }),
      { button: 0, pointerType: "mouse" },
    );
    fireEvent.click(
      await screen.findByRole("menuitem", { name: "Add a blocked by entry" }),
    );
    const input = await screen.findByPlaceholderText("#12 or other-project#12");
    expect(sectionsOf(view.container)).toContain("blocked-by");
    await waitFor(() => expect(document.activeElement).toBe(input));
    fireEvent.keyDown(input, { key: "Escape" });
    await waitFor(() =>
      expect(sectionsOf(view.container)).not.toContain("blocked-by"),
    );
    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByRole("button", { name: "More actions" }),
      ),
    );
  });
});

/**
 * Slash commands on the page that opens the card (T-307). Same registry as
 * the composer's, minus the two that need a card to already exist.
 */
describe("the new-issue sidebar beside the app's sidebar (T-973)", () => {
  const happyDom = globalThis as unknown as {
    happyDOM: { setViewport: (viewport: { width?: number }) => void };
  };
  afterEach(() => happyDom.happyDOM.setViewport({ width: 1024 }));

  /** The grid the form, the details and the buttons stand in. */
  async function layOut(contentWidth: number) {
    // A window wide enough for the details beside the form, so only the
    // page's own box can say otherwise.
    happyDom.happyDOM.setViewport({ width: 1600 });
    renderAs("writer", {}, undefined, contentWidth);
    const status = await screen.findByRole("heading", { name: "Status" });
    const details = status.closest("aside") as HTMLElement;
    return { details, grid: details.parentElement as HTMLElement };
  }

  it("puts the details under the description in a box too narrow for both", async () => {
    const { details, grid } = await layOut(752);
    const description = screen.getByRole("textbox", { name: "Description" });
    const create = screen.getByRole("button", { name: "Create issue" });
    expect(
      description.compareDocumentPosition(details) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      details.compareDocumentPosition(create) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    // Under any variant: an `lg:` one would answer the 1600px window.
    expect(grid.className).not.toContain("grid-cols-[1fr_240px]");
    expect(details.className).not.toContain("col-start-2");
  });

  it("puts the details beside the form in a box wide enough", async () => {
    const { details, grid } = await layOut(1120);
    expect(grid.className.split(" ")).toContain("grid-cols-[1fr_240px]");
    expect(details.className.split(" ")).toContain("col-start-2");
  });
});

describe("the new-issue page's slash commands", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  const created = { id: 1, number: 12, body: "" } as Issue;

  const start = (role: MemberRole) => {
    const createIssue = vi.spyOn(api, "createIssue").mockResolvedValue(created);
    const view = renderAs(role);
    return { view, createIssue };
  };

  const fillTitle = async () => {
    const title = await screen.findByLabelText("Title");
    fireEvent.change(title, { target: { value: "Dig up the potatoes" } });
  };

  const submitButton = () => screen.getByRole("button", { name: /Create|Fix/ });

  it("labels the issue and drops the line from the body", async () => {
    const { view, createIssue } = start("admin");
    await fillTitle();
    cmSetValue(view.container, "the potatoes sprouted\n/label bug");
    // The sidebar folding the line in is what proves it parsed; pressing
    // before that sends `/label bug` as prose.
    await waitFor(() => expect(sidebarText("Labels")).toContain("bug"));
    // The sidebar is where the command shows; the button names none (T-880).
    expect(submitButton().textContent).toBe("Create issue");
    expect(screen.queryByText("Label bug")).toBeNull();

    submitButton().click();
    await waitFor(() => expect(createIssue).toHaveBeenCalled());
    expect(createIssue.mock.calls[0]?.[1]).toMatchObject({
      title: "Dig up the potatoes",
      body: "the potatoes sprouted",
      label_ids: [7],
    });
  });

  it("counts a label the sidebar already holds only once", async () => {
    const { view, createIssue } = start("admin");
    await fillTitle();
    // The sidebar's own pick, then the same label named in a command.
    (await screen.findByRole("button", { name: LABELS_VALUE })).click();
    (await screen.findByRole("option", { name: /bug/ })).click();
    // Proven picked, or the command below would be the only source and this
    // would assert nothing about the two agreeing.
    await waitFor(() =>
      expect(
        screen
          .getByRole("option", { name: /bug/ })
          .getAttribute("aria-checked"),
      ).toBe("true"),
    );
    cmSetValue(view.container, "/label bug");
    // The sidebar held `bug` before the line was typed, so only the editor
    // can say the line parsed.
    await waitFor(() =>
      expect(view.container.querySelector(".cm-command-line")).not.toBeNull(),
    );
    expect(submitButton().textContent).toBe("Create issue");

    submitButton().click();
    await waitFor(() => expect(createIssue).toHaveBeenCalled());
    expect(createIssue.mock.calls[0]?.[1]).toMatchObject({
      body: "",
      label_ids: [7],
    });
  });

  it("offers no /hide-all here, so the line stays prose", async () => {
    const { view, createIssue } = start("admin");
    await fillTitle();
    cmSetValue(view.container, "before this\n/hide-all");
    await waitFor(() =>
      expect(submitButton().textContent).toBe("Create issue"),
    );

    submitButton().click();
    await waitFor(() => expect(createIssue).toHaveBeenCalled());
    expect(createIssue.mock.calls[0]?.[1]?.body).toBe("before this\n/hide-all");
  });

  it("blocks the submit when an argument names nothing", async () => {
    const { view, createIssue } = start("admin");
    await fillTitle();
    cmSetValue(view.container, "/label nope");
    await waitFor(() => expect(screen.queryByRole("alert")).not.toBeNull());
    expect(screen.getByRole("alert").textContent).toBe(
      '/label: nothing named "nope"',
    );
    expect(submitButton().textContent).toBe("Fix the command");
    submitButton().click();
    expect(createIssue).not.toHaveBeenCalled();
  });

  it("stops a reporter, who holds none of the fields, at the line (T-1092)", async () => {
    const { view, createIssue } = start("reporter");
    await fillTitle();
    cmSetValue(view.container, "please\n/label bug");
    // The line is marked as one, and nothing completes it.
    await waitFor(() =>
      expect(view.container.querySelector(".cm-command-line")).not.toBeNull(),
    );
    expect(document.querySelector(".cm-tooltip-autocomplete")).toBeNull();
    act(() => cmPressKey(view.container, "Enter", { ctrlKey: true }));
    await waitFor(() =>
      expect(screen.getByRole("alert").textContent).toBe(
        "/label: you can't run this command in this project",
      ),
    );
    expect(submitButton().textContent).toBe("Fix the command");
    expect(submitButton()).toHaveProperty("disabled", true);
    expect(createIssue).not.toHaveBeenCalled();

    cmSetValue(view.container, "please");
    await waitFor(() =>
      expect(submitButton().textContent).toBe("Create issue"),
    );
    submitButton().click();
    await waitFor(() => expect(createIssue).toHaveBeenCalled());
    expect(createIssue.mock.calls[0]?.[1]).toMatchObject({
      body: "please",
      label_ids: [],
    });
  });
});

/**
 * The guard must not stop the navigation that follows a successful creation
 * (T-317). The predicates read the title and the body, and nothing resets
 * them before the `navigate()` call — so without `ignoreBlocker` the page
 * that just committed the issue asks the reader whether to discard it, and
 * "Keep editing" strands them on a form whose Create button will not post
 * again (`createdRef`).
 */
describe("the guard after a created issue", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  const created = { id: 1, number: 12, body: "" } as Issue;

  const start = () => {
    const createIssue = vi.spyOn(api, "createIssue").mockResolvedValue(created);
    return { createIssue, view: renderAs("admin") };
  };

  it("lands on the new card instead of asking to discard it", async () => {
    const { view, createIssue } = start();
    fireEvent.change(await screen.findByLabelText("Title"), {
      target: { value: "Dig up the potatoes" },
    });

    submitButtonFor().click();
    await waitFor(() => expect(createIssue).toHaveBeenCalledOnce());

    // Arrival is the assertion that fails when the guard stops this: a blocked
    // navigation leaves the form standing and the card unreached.
    expect(await screen.findByText("the card")).toBeTruthy();
    expect(screen.queryByText("Leave with unsaved changes?")).toBeNull();
    expect(view.container.querySelector("form")).toBeNull();
  });

  /**
   * The other half of the test above: it asserts an absence, which is only
   * worth anything while the guard really is in this tree. Cancel is the
   * control on this page that navigates without `ignoreBlocker` (T-317), so
   * one confirmation here proves the fixture can produce one at all.
   */
  it("still asks when Cancel drops the same unsaved form", async () => {
    start();
    fireEvent.change(await screen.findByLabelText("Title"), {
      target: { value: "Dig up the potatoes" },
    });

    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));

    expect(await screen.findByText("Leave with unsaved changes?")).toBeTruthy();
    expect(screen.queryByText("the project")).toBeNull();
  });
});

const submitButtonFor = () =>
  screen.getByRole("button", { name: /Create|Fix/ });

describe("the new-issue page's Ctrl-Enter", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  const created = { id: 1, number: 12, body: "" } as Issue;

  const start = () => {
    const createIssue = vi.spyOn(api, "createIssue").mockResolvedValue(created);
    return { view: renderAs("admin"), createIssue };
  };

  it("creates the issue from the description box", async () => {
    const { view, createIssue } = start();
    const title = await screen.findByLabelText("Title");
    fireEvent.change(title, { target: { value: "Dig up the potatoes" } });
    cmSetValue(view.container, "the potatoes sprouted");
    cmPressKey(view.container, "Enter", { ctrlKey: true });

    await waitFor(() => expect(createIssue).toHaveBeenCalledOnce());
    expect(createIssue.mock.calls[0]?.[1]).toMatchObject({
      title: "Dig up the potatoes",
      body: "the potatoes sprouted",
    });
  });

  it("creates nothing when the title is empty", async () => {
    const { view, createIssue } = start();
    await screen.findByLabelText("Title");
    cmSetValue(view.container, "a body with no title");
    cmPressKey(view.container, "Enter", { ctrlKey: true });

    await act(async () => {});
    expect(createIssue).not.toHaveBeenCalled();
  });
});

/**
 * Edges and a mute picked before the card exists (T-458). Both are replayed
 * onto the number the server hands back, which makes a half-finished submit
 * the case worth pinning: the card is written by then, so pressing Create
 * again has to finish the job rather than file a second one.
 */
describe("the new-issue sidebar's staged edges and mute", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  const created = { id: 1, number: 12, body: "" } as Issue;

  const fillTitle = async () => {
    fireEvent.change(await screen.findByLabelText("Title"), {
      target: { value: "Dig up the potatoes" },
    });
  };

  /**
   * Typed rather than picked off the candidate list: this fixture seeds no
   * reference config, so the picker offers only its as-typed row — which is
   * also the row whose ref reaches the server unresolved.
   */
  const stageBlockedBy = async (ref: string) => {
    await screen.findByLabelText("Title");
    await openEdgePicker("blocked by");
    const input = await screen.findByPlaceholderText("#12 or other-project#12");
    fireEvent.change(input, { target: { value: ref } });
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => expect(screen.queryByText(ref)).not.toBeNull());
  };

  it("sets a typed ref in monospace at the sidebar's size (T-757)", async () => {
    renderAs("admin");
    await stageBlockedBy("#404");
    const section = screen
      .getByRole("heading", { name: "Blocked by" })
      .closest("[data-sidebar-section]") as HTMLElement;
    const ref = [...section.querySelectorAll("li span")].find(
      (el) => el.textContent === "#404" && el.children.length === 0,
    );
    const look = await todouLook();
    const drawn = look.on(ref as Element);
    expect(drawn).toMatchObject(look.words("font-mono"));
    expect(drawn).not.toHaveProperty("font-size");
  });

  it("hangs a staged edge on the card it just created", async () => {
    const createIssue = vi.spyOn(api, "createIssue").mockResolvedValue(created);
    const addBlockedBy = vi
      .spyOn(api, "addIssueBlockedBy")
      .mockResolvedValue({ blocked_by: [] });
    renderAs("admin");
    await fillTitle();
    await stageBlockedBy("#404");

    submitButtonFor().click();

    expect(await screen.findByText("the card")).toBeTruthy();
    expect(createIssue).toHaveBeenCalledOnce();
    expect(addBlockedBy).toHaveBeenCalledWith(SLUG, 12, "#404");
  });

  it("keeps the one card when the edge fails, and finishes it on the next press", async () => {
    const createIssue = vi.spyOn(api, "createIssue").mockResolvedValue(created);
    const addBlockedBy = vi
      .spyOn(api, "addIssueBlockedBy")
      .mockRejectedValueOnce(new Error("no such card"))
      .mockResolvedValue({ blocked_by: [] });
    renderAs("admin");
    await fillTitle();
    await stageBlockedBy("#404");

    submitButtonFor().click();
    await waitFor(() => expect(addBlockedBy).toHaveBeenCalledTimes(1));
    // The form is still standing — the card exists, its edge does not, and
    // the button is the only thing that can still close that gap.
    expect(screen.queryByText("the card")).toBeNull();
    expect(createIssue).toHaveBeenCalledOnce();

    submitButtonFor().click();

    expect(await screen.findByText("the card")).toBeTruthy();
    // The whole point of `createdRef`: a second press must not file a second
    // card, only retry what is left.
    expect(createIssue).toHaveBeenCalledOnce();
    expect(addBlockedBy).toHaveBeenCalledTimes(2);
  });

  it("re-sends only the edge that failed", async () => {
    vi.spyOn(api, "createIssue").mockResolvedValue(created);
    const addBlockedBy = vi
      .spyOn(api, "addIssueBlockedBy")
      .mockResolvedValueOnce({ blocked_by: [] })
      .mockRejectedValueOnce(new Error("no such card"))
      .mockResolvedValue({ blocked_by: [] });
    renderAs("admin");
    await fillTitle();
    await stageBlockedBy("#404");
    await stageBlockedBy("#405");

    submitButtonFor().click();
    await waitFor(() => expect(addBlockedBy).toHaveBeenCalledTimes(2));
    // The one that landed is gone from the tray; only the failure is left to
    // look at, and only it goes out again.
    expect(screen.queryByText("#404")).toBeNull();
    expect(screen.queryByText("#405")).not.toBeNull();

    submitButtonFor().click();

    expect(await screen.findByText("the card")).toBeTruthy();
    expect(addBlockedBy.mock.calls.map((call) => call[2])).toEqual([
      "#404",
      "#405",
      "#405",
    ]);
  });

  it("applies a picked mute to the created card", async () => {
    vi.spyOn(api, "createIssue").mockResolvedValue(created);
    const muteIssue = vi.spyOn(api, "muteIssue").mockResolvedValue(undefined);
    renderAs("admin");
    await fillTitle();

    fireEvent.pointerDown(
      await screen.findByRole("button", { name: "Notifications: Notifying" }),
      { button: 0, pointerType: "mouse" },
    );
    fireEvent.click(await screen.findByRole("menuitemradio", { name: "Mute" }));
    await waitFor(() =>
      expect(
        screen.queryByRole("button", { name: "Notifications: Muted" }),
      ).not.toBeNull(),
    );

    submitButtonFor().click();

    expect(await screen.findByText("the card")).toBeTruthy();
    expect(muteIssue).toHaveBeenCalledWith(SLUG, 12, { mode: "forever" });
  });

  it("sends no mute when the pick is left where it starts", async () => {
    vi.spyOn(api, "createIssue").mockResolvedValue(created);
    const muteIssue = vi.spyOn(api, "muteIssue").mockResolvedValue(undefined);
    renderAs("admin");
    await fillTitle();

    submitButtonFor().click();

    expect(await screen.findByText("the card")).toBeTruthy();
    // Notifying is what a card with no mute row already does; writing one
    // saying so would be a row the reader never asked for.
    expect(muteIssue).not.toHaveBeenCalled();
  });
});

describe("the new-issue sidebar's picked assignees (T-391)", () => {
  it("echoes the pick without linking it — there is no card yet", async () => {
    renderAs("admin");
    await screen.findByLabelText("Title");

    fireEvent.click(
      await screen.findByRole("button", { name: ASSIGNEES_VALUE }),
    );
    fireEvent.click(await screen.findByRole("option", { name: /User/ }));
    // The picker stays open on purpose (several people in a row); closed
    // here so the section this case is about is the only thing being read.
    fireEvent.keyDown(screen.getByRole("combobox", { name: "Filter people" }), {
      key: "Escape",
    });
    await waitFor(() =>
      expect(
        screen.queryByRole("combobox", { name: "Filter people" }),
      ).toBeNull(),
    );

    // The echo lives in the Assignees section, under the heading row that
    // carries the picker. It restates a choice the reader just made on a card
    // that does not exist yet, so it is a readout, not a way to anybody's
    // page.
    const heading = await screen.findByRole("heading", { name: "Assignees" });
    const echo = (heading.closest("[data-sidebar-section]") as HTMLElement)
      .children[1] as HTMLElement;
    expect(echo.querySelectorAll('a[href^="/users/"]')).toHaveLength(0);
    // The other half: an echo that rendered nothing would pass the line above.
    expect(echo.textContent).toContain("User");
  });
});

// These helpers use the rendered pickers, so the navigation cases exercise
// the same state changes as a reader with an otherwise empty form.
async function pickStatus(name: "Todo" | "Done") {
  const trigger = () =>
    within(
      screen
        .getByRole("heading", { name: "Status" })
        .closest("[data-sidebar-section]") as HTMLElement,
    ).getByRole("button");
  fireEvent.pointerDown(trigger(), { button: 0, pointerType: "mouse" });
  fireEvent.click(await screen.findByRole("menuitemradio", { name }));
  await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
  expect(trigger().textContent).toContain(name);
}

async function toggleBug() {
  fireEvent.click(screen.getByRole("button", { name: LABELS_VALUE }));
  fireEvent.click(await screen.findByRole("option", { name: /bug/ }));
  fireEvent.keyDown(screen.getByRole("combobox", { name: "Filter labels" }), {
    key: "Escape",
  });
  await waitFor(() =>
    expect(
      screen.queryByRole("combobox", { name: "Filter labels" }),
    ).toBeNull(),
  );
}

async function toggleUser() {
  fireEvent.click(screen.getByRole("button", { name: ASSIGNEES_VALUE }));
  fireEvent.click(await screen.findByRole("option", { name: /User/ }));
  fireEvent.keyDown(screen.getByRole("combobox", { name: "Filter people" }), {
    key: "Escape",
  });
  await waitFor(() =>
    expect(
      screen.queryByRole("combobox", { name: "Filter people" }),
    ).toBeNull(),
  );
}

async function pickNotifications(quiet: boolean) {
  fireEvent.pointerDown(
    screen.getByRole("button", {
      name: quiet ? "Notifications: Notifying" : "Notifications: Muted",
    }),
    { button: 0, pointerType: "mouse" },
  );
  fireEvent.click(
    await screen.findByRole("menuitemradio", {
      name: quiet ? "Mute" : "Notify",
    }),
  );
  await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
}

/**
 * Open the picker for `direction`'s block: its own Add once it holds a row,
 * the ⋯'s entry while it holds none (T-891).
 */
async function openEdgePicker(direction: "blocked by" | "blocks") {
  const name = `Add a ${direction} entry`;
  const own = screen.queryByRole("button", { name });
  if (own !== null) {
    fireEvent.click(own);
    return;
  }
  fireEvent.pointerDown(screen.getByRole("button", { name: "More actions" }), {
    button: 0,
    pointerType: "mouse",
  });
  fireEvent.click(await screen.findByRole("menuitem", { name }));
}

async function stageEdge(direction: "blocked by" | "blocks", ref: string) {
  await openEdgePicker(direction);
  // As in the T-458 cases, no reference config is seeded: Enter chooses the
  // as-typed reference rather than fetching an issue candidate.
  const input = await screen.findByPlaceholderText("#12 or other-project#12");
  fireEvent.change(input, { target: { value: ref } });
  fireEvent.keyDown(input, { key: "Enter" });
  await waitFor(() => expect(screen.queryByText(ref)).not.toBeNull());
}

/** A section's text by its heading; the bell, which has none, by its name. */
function sidebarText(name: string) {
  if (name === "Notifications") {
    return screen
      .getByRole("button", { name: /^Notifications:/ })
      .getAttribute("aria-label");
  }
  return screen.getByRole("heading", { name }).closest("[data-sidebar-section]")
    ?.textContent;
}

/** The field holds nothing: its value is the "+ Labels" that adds some. */
function expectEmpty(field: "Labels" | "Assignees") {
  expect(
    screen.getByRole("button", { name: `Add ${field.toLowerCase()}` }),
  ).toBeTruthy();
}

function expectHolding(field: "Labels" | "Assignees") {
  expect(
    screen.queryByRole("button", { name: `Add ${field.toLowerCase()}` }),
  ).toBeNull();
}

async function stageNotes(container: HTMLElement) {
  const file = new File(["notes"], "notes.txt", { type: "text/plain" });
  const input = container.querySelector<HTMLInputElement>('input[type="file"]');
  if (!input) throw new Error("missing attachment input");
  fireEvent.change(input, { target: { files: [file] } });
  await screen.findByRole("button", { name: "remove notes.txt" });
  return file;
}

describe("the new-issue page's edited retries (T-477)", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  const original: Issue = {
    id: 1,
    number: 12,
    title: "Teh potatos",
    body_preview: null,
    body: "",
    status: STATUSES[0] as Status,
    author: ME,
    assignees: [],
    labels: [],
    created_at: "2026-08-01T00:00:00.000Z",
    updated_at: "2026-08-01T00:00:00.000Z",
    body_edited_at: null,
    open_questions: 0,
    spec_version: null,
    spec_review_status: null,
    spec_unresolved_comments: 0,
    deleted_at: null,
    deleted_by: null,
    unread: false,
    unread_comments: 0,
    unblocked: false,
    spec_review_reminded: false,
    questions_reminded: false,
    muted: null,
    blocked_by: [],
    blocks: [],
    moves: [],
  };
  const attachment: Attachment = {
    id: 20,
    filename: "notes.txt",
    content_type: "text/plain",
    size: 5,
    url: "/attachments/notes.txt",
    uploader: ME,
    created_at: original.created_at,
    aliases: [],
  };
  const marker = "[notes.txt](/attachments/notes.txt)";

  const start = (serverIssue = original) => {
    // Return fresh server snapshots reflecting writes. Returning the same
    // incomplete Issue for every PATCH would hide a stale retry baseline.
    let stored = serverIssue;
    const apply = (fields: Parameters<typeof api.updateIssue>[2]) => {
      stored = {
        ...stored,
        title: fields.title ?? stored.title,
        body: fields.body ?? stored.body,
        status:
          STATUSES.find((status) => status.id === fields.status_id) ??
          stored.status,
        labels:
          fields.label_ids === undefined
            ? stored.labels
            : LABELS.filter((label) => fields.label_ids?.includes(label.id)),
        assignees:
          fields.assignee_ids === undefined
            ? stored.assignees
            : MEMBERS.filter((member) =>
                fields.assignee_ids?.includes(member.user.id),
              ).map((member) => member.user),
      };
      return stored;
    };
    const createIssue = vi
      .spyOn(api, "createIssue")
      .mockImplementation(async (_slug, fields) => apply(fields));
    const updateIssue = vi
      .spyOn(api, "updateIssue")
      .mockImplementation(async (_slug, _number, fields) => apply(fields));
    const addBlockedBy = vi
      .spyOn(api, "addIssueBlockedBy")
      .mockRejectedValueOnce(new Error("edge unavailable"))
      .mockResolvedValue({ blocked_by: [] });
    const error = vi.spyOn(toast, "error").mockReturnValue("retry-error");
    return {
      view: renderAs("admin"),
      createIssue,
      updateIssue,
      addBlockedBy,
      error,
    };
  };

  const prepare = async () => {
    fireEvent.change(await screen.findByLabelText("Title"), {
      target: { value: "Teh potatos" },
    });
    await stageEdge("blocked by", "#404");
  };

  const submit = () => {
    fireEvent.click(submitButtonFor());
  };

  // Every failure here comes after the create, so the card exists and the
  // form must not read as though nothing was made (T-859).
  const expectFailure = async (
    error: MockInstance<typeof toast.error>,
    message: string,
  ) => {
    await waitFor(() =>
      expect(screen.getByRole("alert").textContent).toBe(
        `Couldn't finish creating the issue.${
          message.startsWith("edge ") ? `#404: ${message}` : message
        }`,
      ),
    );
    expect(error).not.toHaveBeenCalled();
    await waitFor(() =>
      expect((submitButtonFor() as HTMLButtonElement).disabled).toBe(false),
    );
    expect(screen.queryByText("the card")).toBeNull();
    expect(screen.getByLabelText("Title")).toBeTruthy();
  };

  const editFields = async (container: HTMLElement) => {
    fireEvent.change(screen.getByLabelText("Title"), {
      target: { value: "The potatoes" },
    });
    cmSetValue(container, "They have sprouted.");
    await pickStatus("Done");
    await toggleBug();
    await toggleUser();
  };

  const changes = {
    title: "The potatoes",
    body: "They have sprouted.",
    status_id: 2,
    label_ids: [7],
    assignee_ids: [1],
  };

  it("omits triage after a downgrade and preserves its saved baseline until permission returns", async () => {
    const { view, createIssue, updateIssue, error } = start();
    const upload = vi
      .spyOn(api, "uploadAttachment")
      .mockResolvedValue(attachment);
    const mute = vi
      .spyOn(api, "muteIssue")
      .mockRejectedValueOnce(new Error("mute unavailable"))
      .mockRejectedValueOnce(new Error("mute unavailable"))
      .mockResolvedValue(undefined);
    fireEvent.change(await screen.findByLabelText("Title"), {
      target: { value: "Teh potatos" },
    });
    await pickStatus("Done");
    await toggleBug();
    await toggleUser();
    await pickNotifications(true);
    await stageNotes(view.container);
    submit();
    await expectFailure(error, "mute unavailable");
    expect(createIssue).toHaveBeenCalledExactlyOnceWith(SLUG, {
      title: "Teh potatos",
      body: marker,
      status_id: 2,
      label_ids: [7],
      assignee_ids: [1],
    });

    // These edits remain unsent while the triage controls are hidden.
    await pickStatus("Todo");
    await toggleBug();
    await toggleUser();
    view.setRole("reporter");
    await waitFor(() => expect(triageControls().status).toBeNull());
    expect(triageControls().editLabels).toBeNull();
    expect(triageControls().editAssignees).toBeNull();
    act(() => {
      cmView(view.container).dispatch({
        changes: { from: 0, insert: "Notes: " },
        userEvent: "input.type",
      });
    });
    submit();
    // The body goes out alone; the mute failing again keeps the form here
    // so restoring permission can exercise the saved triage checkpoint.
    await expectFailure(error, "mute unavailable");
    expect(updateIssue).toHaveBeenCalledExactlyOnceWith(SLUG, 12, {
      body: `Notes: ${marker}`,
    });

    view.setRole("admin");
    await screen.findByRole("heading", { name: "Status" });
    submit();
    expect(await screen.findByText("the card")).toBeTruthy();
    expect(updateIssue.mock.calls).toEqual([
      [SLUG, 12, { body: `Notes: ${marker}` }],
      [SLUG, 12, { status_id: 1, label_ids: [], assignee_ids: [] }],
    ]);
    expect(createIssue).toHaveBeenCalledOnce();
    expect(upload).toHaveBeenCalledOnce();
    expect(mute).toHaveBeenCalledTimes(3);
  });

  it("keeps the server's implicit default through retries when the cached default is stale", async () => {
    const { createIssue, updateIssue, error } = start({
      ...original,
      status: STATUSES[1] as Status,
    });
    await prepare();
    submit();
    await expectFailure(error, "edge unavailable");
    expect(sidebarText("Status")).toContain("Done");
    expect(updateIssue).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText("Title"), {
      target: { value: "The potatoes" },
    });
    submit();
    expect(await screen.findByText("the card")).toBeTruthy();
    expect(createIssue).toHaveBeenCalledOnce();
    expect(updateIssue).toHaveBeenCalledExactlyOnceWith(SLUG, 12, {
      title: "The potatoes",
    });
  });

  it("restores default status after removing /status Done and clears saved labels and assignees on retry", async () => {
    const { view, createIssue, updateIssue, addBlockedBy, error } = start();
    await prepare();
    cmSetValue(view.container, "/status Done");
    await toggleBug();
    await toggleUser();
    submit();
    await expectFailure(error, "edge unavailable");
    expect(createIssue).toHaveBeenCalledExactlyOnceWith(SLUG, {
      title: "Teh potatos",
      body: "",
      status_id: 2,
      label_ids: [7],
      assignee_ids: [1],
    });

    cmSetValue(view.container, "");
    await toggleBug();
    await toggleUser();
    expect(sidebarText("Status")).toContain("Todo");
    expect(sidebarText("Labels")).not.toContain("bug");
    expect(sidebarText("Assignees")).not.toContain("User");
    submit();

    expect(await screen.findByText("the card")).toBeTruthy();
    expect(updateIssue).toHaveBeenCalledExactlyOnceWith(SLUG, 12, {
      status_id: 1,
      label_ids: [],
      assignee_ids: [],
    });
    expect(createIssue).toHaveBeenCalledOnce();
    expect(addBlockedBy).toHaveBeenCalledTimes(2);
  });

  it("patches the corrected title, body and triage before retrying the failed edge", async () => {
    const { view, createIssue, updateIssue, addBlockedBy, error } = start();
    await prepare();
    submit();
    await expectFailure(error, "edge unavailable");
    expect(createIssue).toHaveBeenCalledWith(
      SLUG,
      expect.objectContaining({ title: "Teh potatos", body: "" }),
    );
    expect(updateIssue).not.toHaveBeenCalled();

    await editFields(view.container);
    submit();

    expect(await screen.findByText("the card")).toBeTruthy();
    expect(createIssue).toHaveBeenCalledOnce();
    expect(updateIssue).toHaveBeenCalledExactlyOnceWith(SLUG, 12, changes);
    expect(addBlockedBy).toHaveBeenCalledTimes(2);
    expect(updateIssue.mock.invocationCallOrder[0]).toBeLessThan(
      addBlockedBy.mock.invocationCallOrder[1] as number,
    );
    expect(screen.queryByText("Leave with unsaved changes?")).toBeNull();
  });

  it("keeps edited fields after a failed PATCH and retries no edge until the PATCH succeeds", async () => {
    const { view, createIssue, updateIssue, addBlockedBy, error } = start();
    updateIssue.mockRejectedValueOnce(new Error("update unavailable"));
    await prepare();
    submit();
    await expectFailure(error, "edge unavailable");
    await editFields(view.container);
    submit();
    await expectFailure(error, "update unavailable");

    expect(updateIssue).toHaveBeenCalledExactlyOnceWith(SLUG, 12, changes);
    expect(addBlockedBy).toHaveBeenCalledTimes(1);
    expect(createIssue).toHaveBeenCalledOnce();
    expect((screen.getByLabelText("Title") as HTMLInputElement).value).toBe(
      "The potatoes",
    );
    expect(cmGetValue(view.container)).toBe(changes.body);
    expect(sidebarText("Status")).toContain("Done");
    expect(sidebarText("Labels")).toContain("bug");
    expect(sidebarText("Assignees")).toContain("User");
    expect(screen.getByText("#404")).toBeTruthy();

    submit();
    expect(await screen.findByText("the card")).toBeTruthy();
    expect(createIssue).toHaveBeenCalledOnce();
    expect(updateIssue.mock.calls).toEqual([
      [SLUG, 12, changes],
      [SLUG, 12, changes],
    ]);
    expect(addBlockedBy).toHaveBeenCalledTimes(2);
    expect(updateIssue.mock.invocationCallOrder[1]).toBeLessThan(
      addBlockedBy.mock.invocationCallOrder[1] as number,
    );
  });

  it("retries an unchanged form without a PATCH", async () => {
    const { createIssue, updateIssue, addBlockedBy, error } = start();
    await prepare();
    submit();
    await expectFailure(error, "edge unavailable");
    submit();

    expect(await screen.findByText("the card")).toBeTruthy();
    expect(createIssue).toHaveBeenCalledOnce();
    expect(updateIssue).not.toHaveBeenCalled();
    expect(addBlockedBy.mock.calls).toEqual([
      [SLUG, 12, "#404"],
      [SLUG, 12, "#404"],
    ]);
  });

  it("preserves uploaded attachment markers when the body changes after an edge failure", async () => {
    const { view, createIssue, updateIssue, addBlockedBy, error } = start();
    const upload = vi
      .spyOn(api, "uploadAttachment")
      .mockResolvedValue(attachment);
    await prepare();
    cmSetValue(view.container, "Before the retry.");
    const file = await stageNotes(view.container);
    submit();
    await expectFailure(error, "edge unavailable");
    expect(createIssue).toHaveBeenCalledExactlyOnceWith(
      SLUG,
      expect.objectContaining({ body: `Before the retry. ${marker}` }),
    );
    expect(updateIssue).not.toHaveBeenCalled();

    // Only the text around the file's token changes.
    act(() => {
      cmView(view.container).dispatch({
        changes: { from: 0, to: "Before".length, insert: "After" },
        userEvent: "input.type",
      });
    });
    submit();
    expect(await screen.findByText("the card")).toBeTruthy();
    expect(updateIssue.mock.calls).toEqual([
      [SLUG, 12, { body: `After the retry. ${marker}` }],
    ]);
    expect(upload).toHaveBeenCalledExactlyOnceWith(SLUG, null, file, {
      draft: true,
    });
    expect(createIssue).toHaveBeenCalledOnce();
    expect(addBlockedBy).toHaveBeenCalledTimes(2);
  });

  it("uploads a file added after the card exists onto that card", async () => {
    const { view, createIssue, updateIssue, error } = start();
    const upload = vi
      .spyOn(api, "uploadAttachment")
      .mockResolvedValue(attachment);
    await prepare();
    cmSetValue(view.container, "Before the retry.");
    submit();
    await expectFailure(error, "edge unavailable");
    expect(upload).not.toHaveBeenCalled();

    const file = await stageNotes(view.container);
    submit();
    expect(await screen.findByText("the card")).toBeTruthy();
    expect(upload).toHaveBeenCalledExactlyOnceWith(SLUG, 12, file, {
      draft: true,
    });
    expect(updateIssue).toHaveBeenCalledExactlyOnceWith(SLUG, 12, {
      body: `Before the retry. ${marker}`,
    });
    expect(createIssue).toHaveBeenCalledOnce();
  });

  it("deletes an uploaded attachment whose token went before the retry", async () => {
    const { view, updateIssue, error } = start();
    vi.spyOn(api, "uploadAttachment").mockResolvedValue(attachment);
    const remove = vi.spyOn(api, "deleteAttachment").mockResolvedValue();
    await prepare();
    cmSetValue(view.container, "Before the retry.");
    await stageNotes(view.container);
    submit();
    await expectFailure(error, "edge unavailable");

    cmSetValue(view.container, "Before the retry.");
    submit();
    expect(await screen.findByText("the card")).toBeTruthy();
    expect(updateIssue.mock.calls).toEqual([
      [SLUG, 12, { body: "Before the retry." }],
    ]);
    expect(remove).toHaveBeenCalledExactlyOnceWith(SLUG, attachment.id);
  });

  it.each(["edited fields", "uploaded attachment"] as const)(
    "sends nothing twice after another edge failure: %s",
    async (kind) => {
      const { view, createIssue, updateIssue, addBlockedBy, error } = start();
      const upload = vi
        .spyOn(api, "uploadAttachment")
        .mockResolvedValue(attachment);
      await prepare();
      if (kind === "uploaded attachment") {
        await stageNotes(view.container);
      } else {
        submit();
        await expectFailure(error, "edge unavailable");
        await editFields(view.container);
        addBlockedBy.mockRejectedValueOnce(new Error("edge still unavailable"));
      }

      submit();
      await expectFailure(
        error,
        kind === "uploaded attachment"
          ? "edge unavailable"
          : "edge still unavailable",
      );
      if (kind === "uploaded attachment") {
        // The file went up before the card, which was created linking it.
        expect(createIssue).toHaveBeenCalledExactlyOnceWith(
          SLUG,
          expect.objectContaining({ body: marker }),
        );
        expect(updateIssue).not.toHaveBeenCalled();
      } else {
        expect(updateIssue).toHaveBeenCalledExactlyOnceWith(SLUG, 12, changes);
      }
      submit();

      expect(await screen.findByText("the card")).toBeTruthy();
      expect(updateIssue).toHaveBeenCalledTimes(
        kind === "uploaded attachment" ? 0 : 1,
      );
      expect(createIssue).toHaveBeenCalledOnce();
      expect(addBlockedBy).toHaveBeenCalledTimes(
        kind === "uploaded attachment" ? 2 : 3,
      );
      expect(upload).toHaveBeenCalledTimes(
        kind === "uploaded attachment" ? 1 : 0,
      );
    },
  );
});

describe("the new-issue page's sidebar-only navigation guard (T-478)", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  const choices = [
    {
      name: "Status",
      pick: () => pickStatus("Done"),
      undo: () => pickStatus("Todo"),
      selected: () => expect(sidebarText("Status")).toContain("Done"),
      cleared: () => expect(sidebarText("Status")).toContain("Todo"),
    },
    {
      name: "Labels",
      pick: toggleBug,
      undo: toggleBug,
      selected: () => expect(sidebarText("Labels")).toContain("bug"),
      cleared: () => expect(sidebarText("Labels")).not.toContain("bug"),
    },
    {
      name: "Assignees",
      pick: toggleUser,
      undo: toggleUser,
      selected: () => expect(sidebarText("Assignees")).toContain("User"),
      cleared: () => expect(sidebarText("Assignees")).not.toContain("User"),
    },
    {
      name: "Blocked by",
      pick: () => stageEdge("blocked by", "#404"),
      undo: () =>
        fireEvent.click(
          screen.getByRole("button", { name: "Remove this blocked by entry" }),
        ),
      selected: () => expect(sidebarText("Blocked by")).toContain("#404"),
      // The last row taken, the block goes with it (T-891).
      cleared: () =>
        expect(screen.queryByTestId("staged-blocks-blocked_by")).toBeNull(),
    },
    {
      name: "Blocks",
      pick: () => stageEdge("blocks", "#405"),
      undo: () =>
        fireEvent.click(
          screen.getByRole("button", { name: "Remove this blocks entry" }),
        ),
      selected: () => expect(sidebarText("Blocks")).toContain("#405"),
      cleared: () =>
        expect(screen.queryByTestId("staged-blocks-blocks")).toBeNull(),
    },
    {
      name: "Notifications",
      pick: () => pickNotifications(true),
      undo: () => pickNotifications(false),
      selected: () => expect(sidebarText("Notifications")).toContain("Muted"),
      cleared: () =>
        expect(sidebarText("Notifications")).toContain("Notifying"),
    },
  ];

  const expectEmptyText = (container: HTMLElement) => {
    expect((screen.getByLabelText("Title") as HTMLInputElement).value).toBe("");
    expect(cmGetValue(container)).toBe("");
  };

  const cancelAndKeepEditing = async () => {
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(
      await screen.findByRole("dialog", {
        name: "Leave with unsaved changes?",
      }),
    ).toBeTruthy();
    expect(screen.queryByText("the project")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Keep editing" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(screen.getByLabelText("Title")).toBeTruthy();
    expect(screen.queryByText("the project")).toBeNull();
  };

  const cancelCleanly = async (container: HTMLElement) => {
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(await screen.findByText("the project")).toBeTruthy();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(container.querySelector("form")).toBeNull();
  };

  it.each(choices)(
    "guards Cancel for $name alone, preserves it on Keep editing, and becomes clean after undo",
    async (choice) => {
      const view = renderAs("admin");
      await screen.findByLabelText("Title");
      await choice.pick();
      choice.selected();
      expectEmptyText(view.container);

      await cancelAndKeepEditing();
      choice.selected();
      expectEmptyText(view.container);

      await choice.undo();
      choice.cleared();
      expectEmptyText(view.container);
      await cancelCleanly(view.container);
    },
  );

  it("lets Cancel leave an empty pristine form without a dialog", async () => {
    const view = renderAs("admin");
    await screen.findByLabelText("Title");
    expectEmptyText(view.container);
    await cancelCleanly(view.container);
  });

  it("keeps an attachment-only draft on Keep editing and becomes clean after removal", async () => {
    const upload = vi.spyOn(api, "uploadAttachment");
    const view = renderAs("admin");
    await screen.findByLabelText("Title");
    await stageNotes(view.container);
    const token = /^ \[notes\.txt\]\(staged:\d+-[a-z0-9]{4}\) $/;
    expect(cmGetValue(view.container)).toMatch(token);

    await cancelAndKeepEditing();
    expect(
      screen.getByRole("button", { name: "remove notes.txt" }),
    ).toBeTruthy();
    expect(trayTitled("notes.txt")).toHaveLength(1);
    expect(cmGetValue(view.container)).toMatch(token);
    expect(upload).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "remove notes.txt" }));
    expect(trayTitled("notes.txt")).toEqual([]);
    expectEmptyText(view.container);
    await cancelCleanly(view.container);
    expect(upload).not.toHaveBeenCalled();
  });

  it("lands on the created card with all six sidebar choices without a discard dialog", async () => {
    const createIssue = vi
      .spyOn(api, "createIssue")
      .mockResolvedValue({ id: 1, number: 12, body: "" } as Issue);
    const blockedBy = vi
      .spyOn(api, "addIssueBlockedBy")
      .mockResolvedValue({ blocked_by: [] });
    const blocks = vi
      .spyOn(api, "addIssueBlocks")
      .mockResolvedValue({ blocks: [] });
    const mute = vi.spyOn(api, "muteIssue").mockResolvedValue(undefined);
    const view = renderAs("admin");
    fireEvent.change(await screen.findByLabelText("Title"), {
      target: { value: "The potatoes" },
    });
    for (const choice of choices) {
      await choice.pick();
      choice.selected();
    }
    fireEvent.click(submitButtonFor());

    expect(await screen.findByText("the card")).toBeTruthy();
    expect(createIssue).toHaveBeenCalledExactlyOnceWith(SLUG, {
      title: "The potatoes",
      body: "",
      status_id: 2,
      label_ids: [7],
      assignee_ids: [1],
    });
    expect(blockedBy).toHaveBeenCalledExactlyOnceWith(SLUG, 12, "#404");
    expect(blocks).toHaveBeenCalledExactlyOnceWith(SLUG, 12, "#405");
    expect(mute).toHaveBeenCalledExactlyOnceWith(SLUG, 12, { mode: "forever" });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(view.container.querySelector("form")).toBeNull();
  });
});

describe("the new-issue page's staged files", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  const uploaded = (filename: string): Attachment => ({
    id: filename === "shot.png" ? 30 : 31,
    filename,
    content_type: filename === "shot.png" ? "image/png" : "text/plain",
    size: 3,
    url: `/attachments/${filename}`,
    uploader: ME,
    created_at: "2026-08-01T00:00:00.000Z",
    aliases: [],
  });

  /** An image pasted between two words, and a text file picked after them. */
  async function stageTwo(container: HTMLElement) {
    fireEvent.change(await screen.findByLabelText("Title"), {
      target: { value: "Shots" },
    });
    cmSetValue(container, "before after");
    act(() => {
      cmView(container).dispatch({ selection: { anchor: 6 } });
    });
    const shot = new File(["png"], "shot.png", { type: "image/png" });
    cmPasteFiles(container, [shot]);
    const notes = await stageNotes(container);
    return { shot, notes };
  }

  const linked =
    "before ![shot.png](/attachments/shot.png) after " +
    "[notes.txt](/attachments/notes.txt)";

  it("uploads the files before the card, and creates it with them linked", async () => {
    const created = { id: 1, number: 12, body: linked } as Issue;
    const createIssue = vi.spyOn(api, "createIssue").mockResolvedValue(created);
    const updateIssue = vi.spyOn(api, "updateIssue").mockResolvedValue(created);
    const upload = vi
      .spyOn(api, "uploadAttachment")
      .mockImplementation(async (_slug, _number, file) => uploaded(file.name));
    const view = renderAs("admin");
    const { shot, notes } = await stageTwo(view.container);

    fireEvent.click(submitButtonFor());

    expect(await screen.findByText("the card")).toBeTruthy();
    expect(upload.mock.calls).toEqual([
      [SLUG, null, shot, { draft: true }],
      [SLUG, null, notes, { draft: true }],
    ]);
    expect(createIssue).toHaveBeenCalledExactlyOnceWith(
      SLUG,
      expect.objectContaining({ body: linked }),
    );
    const createdOrder = createIssue.mock.invocationCallOrder[0] as number;
    for (const order of upload.mock.invocationCallOrder) {
      expect(order).toBeLessThan(createdOrder);
    }
    expect(updateIssue).not.toHaveBeenCalled();
  });

  it("creates nothing when an upload fails, and sends only that file again", async () => {
    const createIssue = vi
      .spyOn(api, "createIssue")
      .mockResolvedValue({ id: 1, number: 12, body: linked } as Issue);
    const upload = vi
      .spyOn(api, "uploadAttachment")
      .mockImplementation(async (_slug, _number, file) => uploaded(file.name));
    upload
      .mockImplementationOnce(async (_slug, _number, file) =>
        uploaded(file.name),
      )
      .mockRejectedValueOnce(new Error("upload unavailable"));
    const error = vi.spyOn(toast, "error").mockReturnValue("upload-error");
    const view = renderAs("admin");
    const { shot, notes } = await stageTwo(view.container);

    fireEvent.click(submitButtonFor());
    await waitFor(() =>
      expect(screen.getByRole("alert").textContent).toBe(
        "Couldn't create the issue.notes.txt: upload unavailable",
      ),
    );
    expect(error).not.toHaveBeenCalled();
    await waitFor(() =>
      expect((submitButtonFor() as HTMLButtonElement).disabled).toBe(false),
    );
    expect(createIssue).not.toHaveBeenCalled();
    expect(screen.getByLabelText("Title")).toBeTruthy();

    fireEvent.click(submitButtonFor());
    expect(await screen.findByText("the card")).toBeTruthy();
    expect(upload.mock.calls.map((call) => call[2])).toEqual([
      shot,
      notes,
      notes,
    ]);
    expect(createIssue).toHaveBeenCalledExactlyOnceWith(
      SLUG,
      expect.objectContaining({ body: linked }),
    );
  });
});

describe("a new card the server refuses (T-1204)", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  /** The form filled in and sent, and what answers it. */
  const send = async (from: "button" | "editor" = "button") => {
    const toasts = vi.spyOn(toast, "error").mockReturnValue("refused");
    let refuse: (error: Error) => void = () => {};
    const create = vi.spyOn(api, "createIssue").mockImplementation(
      () =>
        new Promise((_land, reject) => {
          refuse = reject;
        }),
    );
    const view = renderAs("admin");
    const title = (await screen.findByLabelText("Title")) as HTMLInputElement;
    fireEvent.change(title, { target: { value: "Teh potatos" } });
    cmSetValue(view.container, "They have sprouted.");
    const text = view.container.querySelector(
      "[contenteditable=true]",
    ) as HTMLElement;
    const button = submitButtonFor();
    (from === "button" ? button : text).focus();
    fireEvent.click(button);
    await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
    return {
      ...view,
      title,
      text,
      toasts,
      refuse: (error: Error) => act(async () => refuse(error)),
    };
  };
  const invalid = (...fields: string[]) =>
    new TodouError(
      422,
      "validation_failed",
      "prettified",
      fields.map((path) => ({ path: [path], message: `${path} is too long` })),
    );

  it("says so under the title, with the focus back in it", async () => {
    const { container, title, toasts, refuse } = await send();
    await refuse(invalid("title"));
    expect(title.getAttribute("aria-invalid")).toBe("true");
    const said = title.getAttribute("aria-describedby") ?? "";
    expect(document.getElementById(said)?.textContent).toBe(
      "title is too long",
    );
    expect(document.activeElement).toBe(title);
    expect(title.value).toBe("Teh potatos");
    expect(cmGetValue(container)).toBe("They have sprouted.");
    expect(toasts).not.toHaveBeenCalled();
    expect(screen.queryByRole("alert")).toBeNull();

    fireEvent.change(title, { target: { value: "The potatoes" } });
    expect(title.getAttribute("aria-invalid")).not.toBe("true");
    expect(screen.queryByText("title is too long")).toBeNull();
  });

  it("says so under the description, with the focus back in it", async () => {
    const { container, title, text, toasts, refuse } = await send();
    await refuse(invalid("body"));
    expect(screen.getByRole("alert").textContent).toBe("body is too long");
    expect(document.activeElement).toBe(text);
    expect(title.getAttribute("aria-invalid")).not.toBe("true");
    expect(toasts).not.toHaveBeenCalled();
    cmSetValue(container, "Short.");
    await waitFor(() =>
      expect(screen.queryByText("body is too long")).toBeNull(),
    );
  });

  it("marks both, and goes to the first of them on the page", async () => {
    const { title, refuse } = await send("editor");
    await refuse(invalid("body", "title"));
    expect(document.activeElement).toBe(title);
    expect(screen.getByText("title is too long")).toBeTruthy();
    expect(screen.getByText("body is too long")).toBeTruthy();
  });

  it("says over the buttons what is about neither, until it is sent again", async () => {
    const { title, toasts, refuse } = await send();
    await refuse(new TypeError("Failed to fetch"));
    expect(screen.getByRole("alert").textContent).toBe(
      "Couldn't create the issue.Failed to fetch",
    );
    const create = submitButtonFor();
    expect(
      screen.getByRole("alert").compareDocumentPosition(create) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(title.getAttribute("aria-invalid")).not.toBe("true");
    expect(toasts).not.toHaveBeenCalled();
    fireEvent.click(create);
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
  });

  it("says so in a toast once the page is gone", async () => {
    const { unmount, toasts, refuse } = await send();
    unmount();
    await refuse(invalid("title"));
    expect(toasts).toHaveBeenCalledExactlyOnceWith(
      "Couldn't create the issue",
      { description: expect.any(String) },
    );
  });
});

describe("the new-issue page's order on a phone (T-800)", () => {
  it("puts the fields between the description and the buttons, once", async () => {
    const { container } = renderAs("admin");
    const status = await screen.findByRole("heading", { name: "Status" });
    const description = screen.getByLabelText("Description");
    const create = screen.getByRole("button", { name: /Create/ });
    const follows = (a: Node, b: Node) =>
      (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
    // In the DOM in reading order, which is the order below `lg`: the
    // description, the fields filled in on the way down, then the button.
    expect(follows(description, status)).toBe(true);
    expect(follows(status, create)).toBe(true);
    expect(
      container.querySelectorAll('[data-sidebar-section="status"]'),
    ).toHaveLength(1);
    // The button sits outside the form and still submits it.
    expect(create.closest("form")).toBeNull();
    expect(create.getAttribute("form")).toBe(
      container.querySelector("form")?.id,
    );
  });
});

describe("the new-issue page without a title (T-785)", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  const submit = () =>
    screen.getByRole("button", { name: /Create/ }) as HTMLButtonElement;

  it("submits a body alone and sends an empty title", async () => {
    const createIssue = vi
      .spyOn(api, "createIssue")
      .mockResolvedValue({ id: 1, number: 12, body: "" } as Issue);
    const { container } = renderAs("admin");
    const title = (await screen.findByLabelText("Title")) as HTMLInputElement;
    expect(title.getAttribute("aria-required")).toBe("false");
    cmSetValue(container, "the potatoes sprouted");
    await waitFor(() => expect(cmGetValue(container)).toContain("sprouted"));
    expect(submit().disabled).toBe(false);
    submit().click();
    await waitFor(() => expect(createIssue).toHaveBeenCalled());
    expect(createIssue.mock.calls[0]?.[1]).toMatchObject({
      title: "",
      body: "the potatoes sprouted",
    });
  });

  it("says a title is missing when there is neither, and sends nothing", async () => {
    const createIssue = vi.spyOn(api, "createIssue");
    renderAs("admin");
    const title = (await screen.findByLabelText("Title")) as HTMLInputElement;
    // Pressable, so the press can say why (T-800).
    expect(submit().disabled).toBe(false);
    submit().click();
    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toBe("Add a title.");
    expect(createIssue).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(title);
    expect(title.getAttribute("aria-invalid")).toBe("true");
    expect(title.getAttribute("aria-describedby")).toBe(alert.id);
    fireEvent.change(title, { target: { value: "Dig up the potatoes" } });
    await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
    expect(title.getAttribute("aria-invalid")).toBe("false");
  });

  it("asks for the title the project requires, body or not", async () => {
    const createIssue = vi.spyOn(api, "createIssue");
    const { container } = renderAs("admin", { require_title: true });
    const title = (await screen.findByLabelText("Title")) as HTMLInputElement;
    // No native `required`: the browser's own bubble would answer the press
    // before the form could.
    expect(title.required).toBe(false);
    expect(title.getAttribute("aria-required")).toBe("true");
    cmSetValue(container, "the potatoes sprouted");
    await waitFor(() => expect(cmGetValue(container)).toContain("sprouted"));
    submit().click();
    expect((await screen.findByRole("alert")).textContent).toBe("Add a title.");
    expect(createIssue).not.toHaveBeenCalled();
  });
});

describe("the new-issue page's report on a broken command (T-805)", () => {
  afterEach(() => vi.restoreAllMocks());

  commandVerdictCases(async () => {
    const createIssue = vi.spyOn(api, "createIssue");
    const { container } = renderAs("writer");
    fireEvent.change(await screen.findByLabelText("Title"), {
      target: { value: "Dig up the potatoes" },
    });
    await waitFor(() => expect(cmView(container)).toBeDefined());
    return {
      container,
      submit: submitButtonFor as () => HTMLButtonElement,
      sent: () => createIssue.mock.calls.length,
    };
  });
});

describe("the description's placeholder (T-805)", () => {
  afterEach(() => vi.restoreAllMocks());

  const placeholderAs = async (role: MemberRole, reference?: string | null) => {
    const { container } = renderAs(role, {}, reference);
    await screen.findByLabelText("Title");
    await waitFor(() => expect(cmView(container)).toBeDefined());
    return cmPlaceholder(container);
  };

  it.each([
    [
      "writer",
      "ALP",
      "Markdown supported. ALP-N references other issues, / runs a command.",
    ],
    [
      "writer",
      null,
      "Markdown supported. #N references other issues, / runs a command.",
    ],
    [
      "reporter",
      "ALP",
      "Markdown supported. Reference other issues with ALP-N.",
    ],
    ["reporter", null, "Markdown supported. Reference other issues with #N."],
  ] as const)(
    "reads, for a %s under prefix %s, as the project spells it",
    async (role, reference, text) => {
      expect(await placeholderAs(role, reference)).toBe(text);
    },
  );

  it("shows none until the project's spelling is read", async () => {
    vi.spyOn(api, "getReferenceConfig").mockReturnValue(new Promise(() => {}));
    expect(await placeholderAs("writer")).toBe("");
  });
});

describe("the shortcut help under the plain text box (T-805)", () => {
  afterEach(() => setPlainTextEditor(false));

  const help = () =>
    screen.queryByRole("button", { name: "Keyboard shortcuts" });

  it("is not drawn for a textarea, whose keys it would not be", async () => {
    setPlainTextEditor(true);
    const { container } = renderAs("writer");
    await screen.findByLabelText("Title");
    expect(container.querySelector("textarea")).not.toBeNull();
    expect(screen.getByRole("button", { name: "Attach files" })).toBeTruthy();
    expect(help()).toBeNull();
  });

  it("is back once the setting is off and the page mounts again", async () => {
    setPlainTextEditor(true);
    renderAs("writer").unmount();
    setPlainTextEditor(false);
    renderAs("writer");
    await screen.findByLabelText("Title");
    expect(
      await screen.findByRole("button", { name: "Keyboard shortcuts" }),
    ).toBeTruthy();
  });
});

/**
 * The description's tools stand in a toolbar, which fits them to the room
 * Cancel and Create issue leave; a plain row pushed a 320px page to 333
 * (T-882). happy-dom lays nothing out, so how they give way is measured in a
 * real browser; this holds the structure that lets them.
 */
describe("the description's tools beside the buttons (T-882)", () => {
  it("stand in a toolbar, Cancel and Create issue outside it", async () => {
    renderAs("writer");
    await screen.findByLabelText("Title");
    const toolbar = screen.getByRole("toolbar", { name: "Description tools" });
    for (const name of ["Attach files", "Keyboard shortcuts"]) {
      expect(within(toolbar).getByRole("button", { name })).toBeTruthy();
    }
    for (const name of ["Cancel", /^Create issue/]) {
      expect(toolbar.contains(screen.getByRole("button", { name }))).toBe(
        false,
      );
    }
  });
});

/**
 * The sidebar shows what Create will send, the description's commands
 * included, and a pick there takes the lines it overrides out of the
 * description (T-865).
 */
describe("the new-issue sidebar beside the description's commands (T-865)", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    setPlainTextEditor(false);
  });

  const start = async () => {
    const createIssue = vi
      .spyOn(api, "createIssue")
      .mockResolvedValue({ id: 1, number: 12, body: "" } as Issue);
    const view = renderAs("admin");
    fireEvent.change(await screen.findByLabelText("Title"), {
      target: { value: "Dig up the potatoes" },
    });
    return { view, createIssue };
  };

  const create = async (createIssue: MockInstance) => {
    fireEvent.click(screen.getByRole("button", { name: /^Create issue/ }));
    await waitFor(() => expect(createIssue).toHaveBeenCalled());
    return createIssue.mock.calls[0]?.[1] as IssueCreateInput;
  };

  it("shows a label the description adds", async () => {
    const { view } = await start();
    expectEmpty("Labels");
    cmSetValue(view.container, "the potatoes sprouted\n/label bug");
    await waitFor(() => expect(sidebarText("Labels")).toContain("bug"));
    expectHolding("Labels");
  });

  it("takes the line out when the label is unpicked, and sends none", async () => {
    const { view, createIssue } = await start();
    cmSetValue(view.container, "the potatoes sprouted\n/label bug");
    await waitFor(() => expect(sidebarText("Labels")).toContain("bug"));
    await toggleBug();
    expect(cmGetValue(view.container)).toBe("the potatoes sprouted");
    expectEmpty("Labels");
    const sent = await create(createIssue);
    expect(sent.label_ids).toEqual([]);
    expect(sent.body).toBe("the potatoes sprouted");
  });

  it("brings the line and the label back on the editor's undo", async () => {
    const { view } = await start();
    cmSetValue(view.container, "the potatoes sprouted\n/label bug");
    await waitFor(() => expect(sidebarText("Labels")).toContain("bug"));
    await toggleBug();
    expect(cmGetValue(view.container)).toBe("the potatoes sprouted");
    act(() => {
      undo(cmView(view.container));
    });
    expect(cmGetValue(view.container)).toBe(
      "the potatoes sprouted\n/label bug",
    );
    await waitFor(() => expect(sidebarText("Labels")).toContain("bug"));
  });

  it("takes every status line out when a status is picked", async () => {
    const { view, createIssue } = await start();
    cmSetValue(view.container, "/status Done\nthe potatoes sprouted\n/close");
    await waitFor(() => expect(sidebarText("Status")).toContain("Done"));
    await pickStatus("Todo");
    expect(cmGetValue(view.container)).toBe("the potatoes sprouted");
    const sent = await create(createIssue);
    expect(sent.status_id).toBe(1);
  });

  it("takes /assign me out when the reader is unpicked", async () => {
    const { view, createIssue } = await start();
    cmSetValue(view.container, "/assign me\nthe potatoes sprouted");
    await waitFor(() => expect(sidebarText("Assignees")).toContain("User"));
    await toggleUser();
    expect(cmGetValue(view.container)).toBe("the potatoes sprouted");
    expectEmpty("Assignees");
    const sent = await create(createIssue);
    expect(sent.assignee_ids).toEqual([]);
  });

  it("does the same over the plain text box", async () => {
    setPlainTextEditor(true);
    const { view, createIssue } = await start();
    const box = view.container.querySelector("textarea");
    if (box === null) throw new Error("expected the plain text box");
    fireEvent.input(box, {
      target: { value: "the potatoes sprouted\n/label bug" },
    });
    await waitFor(() => expect(sidebarText("Labels")).toContain("bug"));
    await toggleBug();
    expect(box.value).toBe("the potatoes sprouted");
    expectEmpty("Labels");
    const sent = await create(createIssue);
    expect(sent.label_ids).toEqual([]);
  });
});

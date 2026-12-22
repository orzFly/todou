import { sel } from "@orz/ui/names";
import { type QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { act, fireEvent, render, waitFor } from "@testing-library/react";
import type {
  IssueListItem,
  Me,
  Project,
  ReferenceDirectory,
} from "@todou/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import { recentOpenIssuesQuery } from "../src/api/issues.ts";
import { api, meQuery, projectsQuery } from "../src/api/queries.ts";
import { PROJECT_PEEK } from "../src/api/ref-jump.ts";
import {
  referenceConfigQuery,
  referenceDirectoryQuery,
} from "../src/api/references.ts";
import { searchIssueRefQuery as issueRefQuery } from "../src/api/search-refs.ts";
import { historyKey } from "../src/components/search-box.tsx";
import { AppShell } from "../src/components/shell.tsx";
import { testQueryClient } from "./render.tsx";

/**
 * The header's box on the pages outside every project (T-810), which only
 * jumps. `header-search.test.tsx` covers the box on project pages; its route
 * tree has nothing outside one.
 *
 * Tailwind is not loaded here, so which header is mounted is exactly what
 * `useMediaQuery` decides from the viewport happy-dom reports.
 */
const happyDom = globalThis as unknown as {
  happyDOM: { setViewport: (viewport: { width?: number }) => void };
};

const me: Me = {
  id: 1,
  login: "user",
  display_name: "User",
  kind: "human",
  avatar_url: null,
  owner: null,
  email: null,
  is_instance_admin: false,
  created_at: "2026-01-01T00:00:00Z",
};

const project = (id: number, slug: string, name: string): Project => ({
  id,
  slug,
  name,
  description: "",
  created_at: "2026-01-01T00:00:00.000Z",
});

const PROJECTS = [
  project(1, "todou", "Todou"),
  project(2, "billing", "Billing"),
];

const item = (number: number, title: string): IssueListItem => ({
  id: number,
  number,
  title,
  body_preview: null,
  status: {
    id: 1,
    name: "Next",
    category: "open",
    color: "#3b82f6",
    position: 1,
    is_default: false,
    remind_once: false,
  },
  author: {
    id: 1,
    login: "alice",
    display_name: "Alice",
    kind: "human",
    avatar_url: null,
    owner: null,
  },
  assignees: [],
  labels: [],
  created_at: "2026-08-30T08:00:00Z",
  updated_at: "2026-08-30T08:00:00Z",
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
});

const DIRECTORY: ReferenceDirectory = {
  entries: [
    { prefix: "T", slug: "todou", from: "2020-01-01T00:00:00.000Z", to: null },
    {
      prefix: "BILL",
      slug: "billing",
      from: "2020-01-01T00:00:00.000Z",
      to: null,
    },
  ],
  contested: [],
};

/** What the header reads, and the cards and projects the box can reach. */
function seeded({
  projects = PROJECTS,
  directory = true,
}: {
  projects?: Project[];
  directory?: boolean;
} = {}): QueryClient {
  const client = testQueryClient();
  client.setQueryData(["auth-mode"], { mode: "single" });
  client.setQueryData(meQuery.queryKey, me);
  client.setQueryData(projectsQuery.queryKey, projects);
  if (directory) {
    client.setQueryData(referenceDirectoryQuery.queryKey, DIRECTORY);
  }
  client.setQueryData(referenceConfigQuery("todou").queryKey, {
    format: { prefix: "T", history: [] },
    autolinks: [],
  });
  client.setQueryData(referenceConfigQuery("billing").queryKey, {
    format: { prefix: "BILL", history: [] },
    autolinks: [],
  });
  client.setQueryData(
    issueRefQuery("todou", 12).queryKey,
    item(12, "Todou's twelve"),
  );
  client.setQueryData(
    issueRefQuery("billing", 12).queryKey,
    item(12, "Billing's twelve"),
  );
  // Asked about and not there: the lookup answers, and answers no.
  client.setQueryData(issueRefQuery("billing", 99).queryKey, null);
  client.setQueryData(recentOpenIssuesQuery("billing", PROJECT_PEEK).queryKey, {
    items: [item(3, "Invoice run"), item(2, "Refunds")],
    next_cursor: null,
  });
  return client;
}

const OUTSIDE = ["/projects", "/inbox", "/settings/profile", "/users/alice"];

function renderShellAt(
  width: number,
  { at = "/inbox", client = seeded() }: { at?: string; client?: QueryClient },
) {
  happyDom.happyDOM.setViewport({ width });
  const rootRoute = createRootRoute();
  const Shell = () => (
    <QueryClientProvider client={client}>
      <AppShell me={me}>page</AppShell>
    </QueryClientProvider>
  );
  const route = (path: string) =>
    createRoute({ getParentRoute: () => rootRoute, path, component: Shell });
  // Where a jump lands, so the address it moves to is a page of its own.
  const projectRoute = route("/projects/$slug");
  const router = createRouter({
    routeTree: rootRoute.addChildren([
      ...OUTSIDE.map((path) => route(path.replace("alice", "$ref"))),
      projectRoute.addChildren([
        createRoute({
          getParentRoute: () => projectRoute,
          path: "issues/$number",
          component: Shell,
        }),
      ]),
    ]),
    history: createMemoryHistory({ initialEntries: [at] }),
  });
  return { ...render(<RouterProvider router={router} />), client, router };
}

type View = ReturnType<typeof renderShellAt>;

const boxes = (root: ParentNode) => root.querySelectorAll("input[name='q']");
const icon = (root: ParentNode) =>
  root.querySelector('button[aria-label="Jump to"]');
const listbox = (view: View) =>
  view.container.querySelector('[role="listbox"]');
const options = (view: View) => [
  ...view.container.querySelectorAll('[role="listbox"] [role="option"]'),
];
/**
 * The history's address, which a navigation moves as soon as the shell's
 * unsaved-changes guard lets it through, ahead of the router's own state.
 */
const where = (view: View) => view.router.history.location.pathname;

/**
 * Waits out the guard: it answers a task later than the Enter that asked,
 * so an address read straight after Enter says nothing about whether it is
 * about to move.
 */
async function quiet() {
  await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
}

/** The wide header's box, focused and holding `value`. */
async function typeInto(view: View, value: string): Promise<HTMLInputElement> {
  const input = (await view.findByLabelText("Jump to")) as HTMLInputElement;
  input.focus();
  fireEvent.focusIn(input);
  fireEvent.change(input, { target: { value } });
  return input;
}

/** A row for the card or the project `href` points at. */
async function rowTo(view: View, href: string): Promise<Element> {
  return await waitFor(() => {
    const row = view.container.querySelector(
      `[role="listbox"] a[href="${href}"]`,
    );
    if (row === null) throw new Error(`no row to ${href} yet`);
    return row;
  });
}

/** Lets a lookup Enter started run out before reading what it changed. */
async function settled(input: HTMLInputElement) {
  await waitFor(() => expect(input.getAttribute("aria-busy")).toBeNull());
}

afterEach(() => {
  happyDom.happyDOM.setViewport({ width: 1024 });
  localStorage.clear();
  vi.restoreAllMocks();
});

describe("the header outside every project: where the box is", () => {
  it.each(OUTSIDE)("puts the box in the wide header on %s", async (at) => {
    const view = renderShellAt(1024, { at });
    const input = await view.findByLabelText("Jump to");
    expect(input.closest('header [data-shell-row="primary"]')).not.toBeNull();
    expect(boxes(view.container)).toHaveLength(1);
    expect(icon(view.container)).toBeNull();
  });

  it.each(
    OUTSIDE.flatMap((at) => [
      [at, 700],
      [at, 390],
    ]),
  )("puts an icon in the first row on %s at %dpx", async (at, width) => {
    const view = renderShellAt(width as number, { at: at as string });
    const button = await waitFor(() => {
      const found = icon(view.container);
      if (found === null) throw new Error("no icon yet");
      return found;
    });
    expect(button.closest('header [data-shell-row="primary"]')).not.toBeNull();
    expect(
      view.container.querySelector('[data-shell-row="project"]'),
    ).toBeNull();
    expect(boxes(view.container)).toHaveLength(0);
  });

  it.each([1024, 700, 390])(
    "leaves both out at %dpx for a reader with no project",
    async (width) => {
      const view = renderShellAt(width, { client: seeded({ projects: [] }) });
      // Every query the header reads is seeded, so the render that draws
      // the logo is the one that would have drawn the box or the icon.
      await view.findByLabelText("todou");
      expect(boxes(view.container)).toHaveLength(0);
      expect(icon(view.container)).toBeNull();
    },
  );

  it("focuses the box on `/`", async () => {
    const view = renderShellAt(1024, {});
    const input = await view.findByLabelText("Jump to");
    fireEvent.keyDown(window, { key: "/" });
    await waitFor(() => expect(document.activeElement).toBe(input));
  });

  it("opens the same box from the narrow icon on `/`", async () => {
    const view = renderShellAt(390, {});
    await view.findByLabelText("Jump to");
    expect(boxes(view.container)).toHaveLength(0);
    fireEvent.keyDown(window, { key: "/" });
    const input = await view.findByLabelText("Jump to", { selector: "input" });
    await waitFor(() => expect(document.activeElement).toBe(input));
    expect(input.getAttribute("placeholder")).toBe("Jump to…");
  });
});

describe("the header outside every project: what it jumps to", () => {
  it("jumps to a card named with its project", async () => {
    const view = renderShellAt(1024, {});
    const input = await typeInto(view, "todou/12");
    const row = await rowTo(view, "/projects/todou/issues/12");
    expect(row.textContent).toContain("todou/T-12");
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => expect(where(view)).toBe("/projects/todou/issues/12"));
  });

  it("jumps to a card named by another project's prefix", async () => {
    const view = renderShellAt(1024, {});
    const input = await typeInto(view, "BILL-12");
    const row = await rowTo(view, "/projects/billing/issues/12");
    expect(row.textContent).toContain("billing/BILL-12");
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() =>
      expect(where(view)).toBe("/projects/billing/issues/12"),
    );
  });

  it("jumps to a reference entered before its row could arrive", async () => {
    // The directory still on its way: no row, so no panel either, which is
    // what Enter on a reference pasted and entered at once meets.
    let answer: (directory: ReferenceDirectory) => void = () => {};
    vi.spyOn(api, "getReferenceDirectory").mockReturnValue(
      new Promise((resolve) => {
        answer = resolve;
      }),
    );
    const view = renderShellAt(1024, { client: seeded({ directory: false }) });
    const input = await typeInto(view, "BILL-12");
    expect(listbox(view)).toBeNull();
    fireEvent.keyDown(input, { key: "Enter" });
    answer(DIRECTORY);
    await waitFor(() =>
      expect(where(view)).toBe("/projects/billing/issues/12"),
    );
  });

  it("offers a project's home and its latest cards for a prefix alone", async () => {
    const view = renderShellAt(1024, {});
    await typeInto(view, "BILL-");
    const home = await rowTo(view, "/projects/billing");
    expect(home.textContent).toContain("Billing");
    await rowTo(view, "/projects/billing/issues/3");
    await rowTo(view, "/projects/billing/issues/2");
  });

  it("finishes a project's name on Tab and keeps it in the box", async () => {
    const view = renderShellAt(1024, {});
    const input = await typeInto(view, "tod");
    await waitFor(() =>
      expect(options(view).map((o) => o.textContent)).toEqual([
        expect.stringContaining("todou/"),
      ]),
    );
    fireEvent.keyDown(input, { key: "Tab" });
    await waitFor(() => expect(input.value).toBe("todou/"));
    await quiet();
    expect(where(view)).toBe("/inbox");
  });

  it("offers nothing for #12, and Enter on it goes nowhere", async () => {
    const view = renderShellAt(1024, {});
    const input = await typeInto(view, "#12");
    fireEvent.keyDown(input, { key: "Enter" });
    await settled(input);
    expect(options(view)).toHaveLength(0);
    await quiet();
    expect(where(view)).toBe("/inbox");
    expect(input.value).toBe("#12");
  });
});

describe("the header outside every project: nothing to search", () => {
  it("opens no panel on an empty box, past searches or not", async () => {
    localStorage.setItem(
      historyKey(me.id),
      JSON.stringify({
        "": [{ q: "折行", t: Date.now() }],
        todou: [{ q: "折行", t: Date.now() }],
      }),
    );
    const view = renderShellAt(1024, {});
    const input = await typeInto(view, "");
    expect(document.activeElement).toBe(input);
    expect(listbox(view)).toBeNull();
  });

  it("opens no panel on text that names nothing, and Enter leaves it", async () => {
    const view = renderShellAt(1024, {});
    const input = await typeInto(view, "折行");
    expect(listbox(view)).toBeNull();
    fireEvent.keyDown(input, { key: "Enter" });
    await quiet();
    expect(where(view)).toBe("/inbox");
    expect(input.value).toBe("折行");
    expect(listbox(view)).toBeNull();
  });

  it("keeps a completion on show through an unaimed Enter", async () => {
    const view = renderShellAt(1024, {});
    const input = await typeInto(view, "tod");
    await waitFor(() => expect(options(view)).toHaveLength(1));
    fireEvent.keyDown(input, { key: "Enter" });
    await quiet();
    expect(where(view)).toBe("/inbox");
    expect(input.value).toBe("tod");
    expect(options(view).map((o) => o.textContent)).toEqual([
      expect.stringContaining("todou/"),
    ]);
  });

  it("stays put on a reference that turns out not to be there", async () => {
    const view = renderShellAt(1024, {});
    const input = await typeInto(view, "BILL-99");
    fireEvent.keyDown(input, { key: "Enter" });
    await settled(input);
    await quiet();
    expect(where(view)).toBe("/inbox");
    expect(input.value).toBe("BILL-99");
  });

  it("does nothing on Enter once Escape has hidden the panel", async () => {
    const view = renderShellAt(1024, {});
    const input = await typeInto(view, "todou/12");
    await rowTo(view, "/projects/todou/issues/12");
    fireEvent.keyDown(input, { key: "Escape" });
    await waitFor(() => expect(listbox(view)).toBeNull());
    fireEvent.keyDown(input, { key: "Enter" });
    await settled(input);
    await quiet();
    expect(where(view)).toBe("/inbox");
    expect(input.value).toBe("todou/12");
  });

  it("offers no key to finish", async () => {
    const view = renderShellAt(1024, {});
    await typeInto(view, "lab");
    expect(listbox(view)).toBeNull();
  });

  it("draws label:x as the plain text it is", async () => {
    const view = renderShellAt(1024, {});
    await typeInto(view, "label:x");
    // The line behind the input that colours a query: a key and its value
    // would each be a span with a class of its own.
    const line = view.container.querySelector(
      sel("orz-highlighted-input-text"),
    ) as Element;
    expect(line.textContent).toBe("label:x");
    expect(line.querySelectorAll("span[class]")).toHaveLength(0);
    expect(listbox(view)).toBeNull();
  });

  it("remembers nothing after a jump", async () => {
    const view = renderShellAt(1024, {});
    const input = await typeInto(view, "todou/12");
    await rowTo(view, "/projects/todou/issues/12");
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => expect(where(view)).toBe("/projects/todou/issues/12"));
    expect(localStorage.getItem(historyKey(me.id))).toBeNull();
  });
});

describe("the header outside every project: names", () => {
  it("names the box for jumping", async () => {
    const view = renderShellAt(1024, {});
    const input = await view.findByLabelText("Jump to");
    expect(input.getAttribute("placeholder")).toBe("Jump to…");
    expect(input.getAttribute("enterkeyhint")).toBe("go");
  });

  it("names the narrow icon, its overlay and its close button", async () => {
    const view = renderShellAt(390, {});
    const button = await waitFor(() => {
      const found = icon(view.container) as HTMLButtonElement | null;
      if (found === null) throw new Error("no icon yet");
      return found;
    });
    fireEvent.focus(button);
    await waitFor(() =>
      expect(
        view.getAllByRole("tooltip").map((tip) => tip.textContent),
      ).toEqual(["Jump to"]),
    );
    fireEvent.click(button);
    await view.findByLabelText("Jump to", { selector: "input" });
    expect(
      view.container.querySelector('fieldset[aria-label="Jump to"]'),
    ).not.toBeNull();
    const close = view.container.querySelector(
      'button[aria-label="Close"]',
    ) as HTMLButtonElement;
    expect(close).not.toBeNull();
    fireEvent.focus(close);
    await waitFor(() =>
      expect(
        view.getAllByRole("tooltip").map((tip) => tip.textContent),
      ).toContain("Close"),
    );
  });
});

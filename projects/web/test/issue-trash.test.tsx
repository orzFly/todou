import { ConfirmDialog } from "@orz/ui/components/confirm-dialog";
import { formatTimestamp } from "@orz/ui/components/timestamp";
import { type QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import {
  act,
  cleanup,
  fireEvent,
  render,
  waitFor,
} from "@testing-library/react";
import {
  type ChangeEvent,
  DEFAULT_REFERENCE_CONFIG,
  type IssueListItem,
  type MemberRole,
} from "@todou/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import { issueRefQuery } from "../src/api/issue-refs.ts";
import { api, projectsQuery } from "../src/api/queries.ts";
import {
  referenceConfigQuery,
  referenceDirectoryQuery,
} from "../src/api/references.ts";
import {
  applyInvalidation,
  invalidationsFor,
} from "../src/api/useUserEvents.ts";
import { MarkdownView } from "../src/components/shared/markdown-view.tsx";
import { ICONS, renderEvent } from "../src/components/timeline/event-row.tsx";
import { NO_ENTITIES } from "../src/components/timeline/use-event-entities.ts";
import { TrashView } from "../src/pages/issue-list.tsx";
import { happyDom, pageIssue, renderIssuePage } from "./issue-page.tsx";
import { partOf } from "./orz-part.ts";
import { renderWithProviders, testQueryClient } from "./render.tsx";
import { ONE_LINE, TWO_BANDS, todouLook } from "./todou-look.ts";

const look = await todouLook();

// The lazily-imported pierre CodeView (T-31) would make the DOM depend on
// when its chunk resolves; MarkdownView pulls it in for fences.
vi.mock("@pierre/diffs/react", () => ({
  CodeView: () => null,
  MultiFileDiff: () => null,
}));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const item = (
  number: number,
  title: string,
  overrides: Partial<IssueListItem> = {},
): IssueListItem => ({
  id: number,
  number,
  title,
  body_preview: null,
  status: {
    id: 1,
    name: "Todo",
    category: "open",
    color: "#6b7280",
    position: 1,
    is_default: false,
    remind_once: false,
  },
  author: {
    id: ITEM_AUTHOR,
    login: "user",
    display_name: "User",
    kind: "human",
    avatar_url: null,
    owner: null,
  },
  assignees: [],
  labels: [],
  created_at: "2026-08-12T00:00:00Z",
  updated_at: "2026-08-12T00:00:00Z",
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
  ...overrides,
});

const SECRET = "the artichoke plan";

/** How the resolve pass stored `#5` back when the card was still there. */
const STORED = "Blocked by [#5](/projects/1/issues/5) for now.";

/** Whose cards `item` makes. */
const ITEM_AUTHOR = 1;

/** The reader's directory, so the stored id resolves back to a slug. */
function withProjects(client: QueryClient): QueryClient {
  client.setQueryData(projectsQuery.queryKey, [
    {
      id: 1,
      slug: "todou",
      name: "todou",
      description: "",
      created_at: "2026-01-01T00:00:00.000Z",
    },
  ]);
  client.setQueryData(
    referenceConfigQuery("todou").queryKey,
    DEFAULT_REFERENCE_CONFIG,
  );
  client.setQueryData(referenceDirectoryQuery.queryKey, null);
  return client;
}

/**
 * Initial resolution of a trashed card keeps the authored text and hides its
 * title. Other cards' events leave the display alone; the card's own trash
 * or restore event re-resolves it in place (T-549).
 */
describe("references to a card in the trash", () => {
  const clients: QueryClient[] = [];
  const newClient = () => {
    const client = withProjects(testQueryClient());
    clients.push(client);
    return client;
  };

  afterEach(() => {
    cleanup();
    for (const client of clients.splice(0)) client.clear();
  });

  it("render as the text their author typed, with no title", async () => {
    const client = newClient();
    // null is what the batcher resolves to when the number matches nothing
    // the viewer may see — which a deleted card no longer is.
    client.setQueryData(issueRefQuery("todou", 5).queryKey, null);

    const view = renderWithProviders(
      <MarkdownView source={null} slug="todou">
        {STORED}
      </MarkdownView>,
      client,
    );

    await waitFor(() => {
      expect(view.container.textContent).toContain("Blocked by #5 for now.");
    });
    expect(view.container.querySelector("a[data-issue-link='5']")).toBeNull();
    expect(view.container.textContent).not.toContain(SECRET);
  });

  /** Run one change event through the same descriptors the stream uses. */
  const changeEvent = async (client: QueryClient, event: ChangeEvent) => {
    await act(async () => {
      for (const inv of invalidationsFor(event, "todou")) {
        applyInvalidation(client, inv);
      }
      await new Promise((resolve) => setTimeout(resolve, 20));
    });
  };
  const elsewhere: ChangeEvent = {
    entity: "issue",
    id: 99,
    action: "updated",
    issue_number: 99,
    list_row: { kind: "activity" },
  };

  it("resolves a restored card when its restore event arrives (T-549)", async () => {
    const listIssues = vi.spyOn(api, "listIssues").mockResolvedValue({
      items: [],
      next_cursor: null,
    });
    const getIssue = vi
      .spyOn(api, "getIssue")
      .mockRejectedValue({ status: 404 });
    const refKey = issueRefQuery("todou", 5).queryKey;
    const client = newClient();
    const view = renderWithProviders(
      <MarkdownView source={null} slug="todou">
        {STORED}
      </MarkdownView>,
      client,
    );

    // Wait for the list miss and single-issue fallback to finish: the loading
    // state also lacks a rich link, so its appearance alone proves nothing.
    const paragraph = await waitFor(() => {
      expect(client.getQueryData(refKey)).toBeNull();
      const el = view.container.querySelector("p");
      expect(el).not.toBeNull();
      expect(el?.textContent).toBe("Blocked by #5 for now.");
      expect(view.container.querySelector("a[data-issue-link='5']")).toBeNull();
      expect(view.container.textContent).not.toContain(SECRET);
      return el as HTMLParagraphElement;
    });
    const originalNodes = Array.from(paragraph.childNodes);
    expect(listIssues).toHaveBeenCalledTimes(1);
    expect(listIssues).toHaveBeenCalledWith("todou", {
      numbers: [5],
      limit: 1,
    });
    expect(getIssue).toHaveBeenCalledTimes(1);
    expect(getIssue).toHaveBeenCalledWith("todou", 5);

    listIssues.mockResolvedValue({
      items: [item(5, SECRET)],
      next_cursor: null,
    });
    // Another card's event neither repeats the lookup nor replaces the
    // paragraph, its authored reference, or the surrounding text nodes.
    await changeEvent(client, elsewhere);
    expect(listIssues).toHaveBeenCalledTimes(1);
    expect(getIssue).toHaveBeenCalledTimes(1);
    expect(client.getQueryData(refKey)).toBeNull();
    expect(view.container.querySelector("p")).toBe(paragraph);
    expect(paragraph.childNodes.length).toBe(originalNodes.length);
    originalNodes.forEach((node, index) => {
      expect(paragraph.childNodes[index]).toBe(node);
    });
    expect(view.container.textContent).not.toContain(SECRET);

    // The restore itself: an entry that resolved to nothing holds no card id,
    // so it is found by the address the event names.
    await changeEvent(client, {
      entity: "issue",
      id: 5,
      action: "updated",
      issue_number: 5,
      list_row: { kind: "fields", status_id: 1 },
    });
    const link = await waitFor(() => {
      const el = view.container.querySelector("a[data-issue-link='5']");
      expect(el).not.toBeNull();
      expect(el?.textContent).toContain(SECRET);
      return el as HTMLAnchorElement;
    });
    expect(link.getAttribute("href")).toBe("/projects/todou/issues/5");
    expect(listIssues).toHaveBeenCalledTimes(2);
    expect(listIssues).toHaveBeenNthCalledWith(2, "todou", {
      numbers: [5],
      limit: 1,
    });
    // The list resolves the restored card without another fallback.
    expect(getIssue).toHaveBeenCalledTimes(1);
  });

  it("withdraws a resolved link when its card goes to the trash (T-549)", async () => {
    const resolved = item(5, SECRET);
    const listIssues = vi.spyOn(api, "listIssues").mockResolvedValue({
      items: [resolved],
      next_cursor: null,
    });
    const getIssue = vi
      .spyOn(api, "getIssue")
      .mockRejectedValue({ status: 404 });
    const refKey = issueRefQuery("todou", 5).queryKey;
    const client = newClient();
    const view = renderWithProviders(
      <MarkdownView source={null} slug="todou">
        {STORED}
      </MarkdownView>,
      client,
    );
    const link = await waitFor(() => {
      const el = view.container.querySelector("a[data-issue-link='5']");
      expect(el).not.toBeNull();
      expect(el?.textContent).toContain(SECRET);
      return el as HTMLAnchorElement;
    });
    const originalNodes = Array.from(link.childNodes);
    expect(link.getAttribute("href")).toBe("/projects/todou/issues/5");
    expect(listIssues).toHaveBeenCalledTimes(1);
    expect(getIssue).not.toHaveBeenCalled();

    listIssues.mockResolvedValue({ items: [], next_cursor: null });
    await changeEvent(client, elsewhere);
    expect(listIssues).toHaveBeenCalledTimes(1);
    expect(getIssue).not.toHaveBeenCalled();
    expect(client.getQueryData(refKey)).toEqual(resolved);
    expect(view.container.querySelector("a[data-issue-link='5']")).toBe(link);
    expect(link.childNodes.length).toBe(originalNodes.length);
    originalNodes.forEach((node, index) => {
      expect(link.childNodes[index]).toBe(node);
    });

    // A trash move says only that the row is gone; the card id is what finds
    // every reference to it.
    await changeEvent(client, {
      entity: "issue",
      id: resolved.id,
      action: "deleted",
      issue_number: 5,
      list_row: { kind: "gone" },
    });
    await waitFor(() => {
      expect(client.getQueryData(refKey)).toBeNull();
      expect(view.container.textContent).toContain("Blocked by #5 for now.");
      expect(view.container.querySelector("a[data-issue-link='5']")).toBeNull();
      expect(view.container.textContent).not.toContain(SECRET);
    });
    expect(listIssues).toHaveBeenCalledTimes(2);
    expect(listIssues).toHaveBeenNthCalledWith(2, "todou", {
      numbers: [5],
      limit: 1,
    });
    expect(getIssue).toHaveBeenCalledExactlyOnceWith("todou", 5);
  });
});

describe("ConfirmDialog", () => {
  it("runs the action only when confirmed", async () => {
    const onConfirm = vi.fn();
    const onOpenChange = vi.fn();
    const view = renderWithProviders(
      <ConfirmDialog
        open
        onOpenChange={onOpenChange}
        title="Move this issue to the trash?"
        description="You can restore it later."
        confirmLabel="Move to trash"
        destructive
        onConfirm={onConfirm}
      />,
    );

    const cancel = await view.findByRole("button", { name: "Cancel" });
    fireEvent.click(cancel);
    expect(onConfirm).not.toHaveBeenCalled();
    expect(onOpenChange).toHaveBeenCalledWith(false);

    fireEvent.click(view.getByRole("button", { name: "Move to trash" }));
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });

  it("locks both buttons while the mutation is in flight", async () => {
    const view = renderWithProviders(
      <ConfirmDialog
        open
        onOpenChange={() => {}}
        title="Move this issue to the trash?"
        confirmLabel="Move to trash"
        pending
        onConfirm={() => {}}
      />,
    );
    const confirm = await view.findByRole("button", { name: "Move to trash" });
    expect((confirm as HTMLButtonElement).disabled).toBe(true);
    expect(
      (view.getByRole("button", { name: "Cancel" }) as HTMLButtonElement)
        .disabled,
    ).toBe(true);
  });
});

describe("the trash view", () => {
  it("lists deleted cards with a restore action", async () => {
    const restored: number[] = [];
    vi.stubGlobal("fetch", (async (input: unknown, init?: RequestInit) => {
      const url = String(input);
      if (init?.method === "POST" && url.includes("/restore")) {
        restored.push(Number(url.match(/issues\/(\d+)\/restore/)?.[1]));
        return new Response("{}", {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (url.includes("/references/config")) {
        return new Response(JSON.stringify({ error: {} }), { status: 404 });
      }
      const known = readerAnswer(url, "reporter", ITEM_AUTHOR);
      if (known !== null) return known;
      expect(url).toContain("deleted=true");
      return new Response(
        JSON.stringify({
          items: [item(5, SECRET, { deleted_at: "2026-08-13T09:00:00Z" })],
          next_cursor: null,
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }) as typeof fetch);

    const view = renderWithProviders(
      <TrashView slug="todou" search={{ deleted: true }} />,
    );

    const restore = await view.findByRole("button", { name: "Restore" });
    expect(view.container.textContent).toContain(SECRET);
    // The day alone, as the card's own banner writes it (T-756).
    expect(view.container.querySelector("time")?.textContent).toBe(
      formatTimestamp("2026-08-13T09:00:00Z", "date"),
    );
    fireEvent.click(restore);
    await waitFor(() => expect(restored).toEqual([5]));
  });
});

/** What the server says of the reader: who they are, and what in the project. */
function readerAnswer(
  url: string,
  role: MemberRole,
  id: number,
): Response | null {
  const body = url.endsWith("/api/me")
    ? { id, login: "me", display_name: "Me", kind: "human", avatar_url: null }
    : /\/api\/projects\/\w+$/.test(url)
      ? { id: 1, slug: "todou", name: "todou", viewer_role: role }
      : null;
  return body === null
    ? null
    : new Response(JSON.stringify(body), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
}

/** A trash of `items`, whose restores wait for `release`. */
function trashServer(
  items: IssueListItem[],
  status = 200,
  { role = "admin" as MemberRole, me = ITEM_AUTHOR } = {},
) {
  const held = new Map<number, () => void>();
  vi.stubGlobal("fetch", (async (input: unknown, init?: RequestInit) => {
    const url = String(input);
    const json = (body: unknown, code = 200) =>
      new Response(JSON.stringify(body), {
        status: code,
        headers: { "content-type": "application/json" },
      });
    if (init?.method === "POST" && url.includes("/restore")) {
      const number = Number(url.match(/issues\/(\d+)\/restore/)?.[1]);
      await new Promise<void>((resolve) => held.set(number, resolve));
      return json({});
    }
    if (url.includes("/references/config")) return json({ error: {} }, 404);
    const known = readerAnswer(url, role, me);
    if (known !== null) return known;
    if (status !== 200) {
      return json(
        { error: { code: "boom", message: "trash unreadable" } },
        status,
      );
    }
    return json({ items, next_cursor: null });
  }) as typeof fetch);
  return { release: (number: number) => held.get(number)?.() };
}

describe("the trash banner on a card", () => {
  afterEach(() => happyDom.happyDOM.setViewport({ width: 1024 }));

  // The same day the trash list gives it, not a time the list leaves out:
  // when a card went to the trash is one kind of time, one format (T-756).
  it("says on which day the card went to the trash", async () => {
    const view = renderIssuePage(1024, { trashed: true });
    const banner = (await view.findByText(/In the trash/)).closest(
      "span",
    ) as HTMLElement;
    const time = banner.querySelector("time");
    expect(time?.textContent).toBe(
      formatTimestamp(pageIssue({ trashed: true }).deleted_at ?? "", "date"),
    );
  });
});

describe("the trash page (T-797)", () => {
  const deleted = { deleted_at: "2026-08-13T09:00:00Z" };

  it("draws no read marker, and its way back is not the page it is on", async () => {
    trashServer([item(5, "five", deleted)]);
    // At the trash's own address, which the way back must not claim.
    const rootRoute = createRootRoute();
    const listRoute = createRoute({
      getParentRoute: () => rootRoute,
      path: "/projects/$slug",
      validateSearch: (search: Record<string, unknown>) => search,
      component: () => <TrashView slug="todou" search={{ deleted: true }} />,
    });
    const router = createRouter({
      routeTree: rootRoute.addChildren([listRoute]),
      history: createMemoryHistory({
        initialEntries: ["/projects/todou?deleted=true"],
      }),
    });
    const view = render(
      <QueryClientProvider client={withProjects(testQueryClient())}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    );
    await view.findByText("five");
    expect(view.getByRole("heading", { level: 1, name: "Trash" })).toBeTruthy();
    expect(view.queryByText(/numbers are never reused/)).toBeNull();
    expect(view.queryByRole("button", { name: /read/i })).toBeNull();
    const back = view.getByRole("link", { name: "Back to issues" });
    expect(back.getAttribute("aria-current")).toBeNull();
    expect(back.getAttribute("data-status")).toBeNull();
  });

  it("closes the byline with the date and Restore, the refs one width (T-935)", async () => {
    trashServer([item(5, "five", deleted), item(123, "many", deleted)]);
    const view = renderWithProviders(
      <TrashView slug="todou" search={{ deleted: true }} />,
      withProjects(testQueryClient()),
    );
    const row = (await view.findByText("five")).closest("li") as HTMLElement;
    const byline = row.lastElementChild as HTMLElement;
    // The ref opens it, and the far-edge group closes it, past the box the
    // block badges go up in (T-990). No status here, so no dot either: a
    // status's colour is never drawn without its name (T-952).
    for (const container of [ONE_LINE, TWO_BANDS]) {
      expect(
        look.on(byline.firstElementChild as Element, { container }),
      ).toMatchObject(look.words("font-mono"));
    }
    expect(
      [...row.querySelectorAll<HTMLElement>("[style]")].filter(
        (el) => el.style.backgroundColor !== "",
      ),
    ).toEqual([]);
    const group = byline.lastElementChild as HTMLElement;
    // At the far edge: past the room its own margin takes on a second band,
    // and past everything on one line, where the title's takes it.
    expect(look.on(group, { container: TWO_BANDS })).toMatchObject(
      look.words("ml-auto"),
    );
    expect(look.on(group, { container: ONE_LINE })).toMatchObject(
      look.words("order-6 shrink-0"),
    );
    expect(group.textContent).toMatch(/^deleted .+Restore$/);
    await waitFor(() =>
      expect(
        view.container
          .querySelector("ul")
          ?.style.getPropertyValue("--issue-ref-width"),
      ).toBe("4ch"),
    );
  });

  it.each([
    ["reporter", undefined],
    ["writer", "warning"],
  ] as const)(
    "draws a question by what a %s may do (T-1094)",
    async (role, intent) => {
      trashServer([item(5, "five", { ...deleted, open_questions: 1 })], 200, {
        role,
      });
      const view = renderWithProviders(
        <TrashView slug="todou" search={{ deleted: true }} />,
      );
      const badge = await view.findByRole("link", {
        name: "1 unanswered question(s)",
      });
      expect(partOf(badge, "badge").intent).toBe(intent);
    },
  );

  it("disables only the row being restored", async () => {
    const server = trashServer([
      item(5, "five", deleted),
      item(6, "six", deleted),
    ]);
    const view = renderWithProviders(
      <TrashView slug="todou" search={{ deleted: true }} />,
    );
    await view.findByText("six");
    const restoreOf = (title: string) =>
      view
        .getByText(title)
        .closest("li")
        ?.querySelector("button:last-of-type") as HTMLButtonElement;
    fireEvent.click(restoreOf("five"));
    await waitFor(() => expect(restoreOf("five").disabled).toBe(true));
    expect(restoreOf("six").disabled).toBe(false);
    await act(async () => server.release(5));
  });

  it.each([
    ["an admin", "admin", 99, true],
    ["the author, a writer", "writer", ITEM_AUTHOR, true],
    ["the author, a guest", "guest", ITEM_AUTHOR, true],
    ["the author, since made a reader", "reader", ITEM_AUTHOR, false],
  ] as const)(
    "offers %s Restore only where the server would do it (T-1090)",
    async (_who, role, me, offered) => {
      trashServer([item(5, "five", deleted)], 200, { role, me });
      const view = renderWithProviders(
        <TrashView slug="todou" search={{ deleted: true }} />,
      );
      await view.findByText("five");
      expect(view.queryByRole("button", { name: "Restore" }) !== null).toBe(
        offered,
      );
    },
  );

  it("says when the trash could not be read, with a Retry of its own", async () => {
    trashServer([], 500);
    const view = renderWithProviders(
      <TrashView slug="todou" search={{ deleted: true }} />,
    );
    expect(await view.findByText("Couldn't load the trash")).toBeTruthy();
    expect(view.getByRole("button", { name: "Retry" })).toBeTruthy();
  });

  it("says the trash is empty in orz's empty state", async () => {
    trashServer([]);
    const view = renderWithProviders(
      <TrashView slug="todou" search={{ deleted: true }} />,
    );
    const title = await view.findByText("The trash is empty");
    expect(title.closest("[data-slot=empty-state]")?.textContent).toContain(
      "Squeaky clean 🧺",
    );
    expect(document.querySelector(".border-dashed")).toBeNull();
  });
});

describe("timeline entries for the trash", () => {
  const sentence = (event_type: "deleted" | "restored") =>
    renderEvent(
      {
        type: "event",
        id: 1,
        event_type,
        actor: {
          id: 1,
          login: "u",
          display_name: "U",
          kind: "human",
          avatar_url: null,
          owner: null,
        },
        payload: {},
        created_at: "2026-08-11T00:00:00Z",
        agent_context: null,
      },
      {
        refConfig: { internalPrefix: null, autolinks: [] },
        slugEntries: [],
        entities: NO_ENTITIES,
      },
    ).text;

  it("says what happened without naming the card", () => {
    expect(sentence("deleted")).toBe("moved this to the trash");
    expect(sentence("restored")).toBe("restored this from the trash");
    expect(ICONS.deleted).toBeTruthy();
    expect(ICONS.restored).toBeTruthy();
  });
});

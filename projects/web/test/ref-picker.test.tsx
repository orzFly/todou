import type { QueryClient } from "@tanstack/react-query";
import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import type {
  BlockRef,
  IssueListItem,
  IssueListPage,
  Project,
  ReferenceConfig,
  ReferenceDirectory,
} from "@todou/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  issueCompletionQuery,
  issueCompletionSearchQuery,
  recentOpenIssuesQuery,
} from "../src/api/issues.ts";
import { api, projectQuery, projectsQuery } from "../src/api/queries.ts";
import {
  referenceConfigQuery,
  referenceDirectoryQuery,
} from "../src/api/references.ts";
import { searchIssueRefQuery as issueRefQuery } from "../src/api/search-refs.ts";
import { BlockSection } from "../src/components/issue/blocks-section.tsx";
import { RefPicker } from "../src/components/issue/ref-picker.tsx";
import { renderWithProviders, testQueryClient } from "./render.tsx";
import { todouLook } from "./todou-look.ts";

const look = await todouLook();

afterEach(() => vi.restoreAllMocks());

const user = {
  id: 1,
  login: "user",
  display_name: "User",
  kind: "human" as const,
  avatar_url: null,
  owner: null,
};

const item = (
  number: number,
  title: string,
  category: "open" | "closed" = "open",
): IssueListItem => ({
  id: number,
  number,
  title,
  body_preview: null,
  status: {
    id: category === "open" ? 1 : 2,
    name: category === "open" ? "Todo" : "Done",
    category,
    color: "#000000",
    position: 1,
    is_default: category === "open",
    remind_once: false,
  },
  author: user,
  assignees: [],
  labels: [],
  created_at: "2026-09-01T00:00:00.000Z",
  updated_at: `2026-09-${String(Math.min(number, 28)).padStart(2, "0")}T00:00:00.000Z`,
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

const page = (items: IssueListItem[]): IssueListPage => ({
  items,
  next_cursor: null,
});

const projects: Project[] = [
  {
    id: 7,
    slug: "p",
    name: "P",
    description: "",
    created_at: "2026-09-01T00:00:00.000Z",
    viewer_role: "writer",
  },
  {
    id: 8,
    slug: "mirror",
    name: "Mirror",
    description: "",
    created_at: "2026-09-01T00:00:00.000Z",
    viewer_role: "writer",
  },
];

const config: ReferenceConfig = {
  format: { prefix: "T", history: [] },
  autolinks: [],
};

const directory: ReferenceDirectory = {
  entries: [
    { prefix: "T", slug: "p", from: "2020-01-01T00:00:00.000Z", to: null },
    {
      prefix: "MIR",
      slug: "mirror",
      from: "2020-01-01T00:00:00.000Z",
      to: null,
    },
  ],
  contested: [],
};

function client() {
  const queryClient = testQueryClient();
  queryClient.setQueryData(projectQuery("p").queryKey, projects[0]);
  queryClient.setQueryData(projectsQuery.queryKey, projects);
  queryClient.setQueryData(referenceConfigQuery("p").queryKey, config);
  queryClient.setQueryData(referenceDirectoryQuery.queryKey, directory);
  queryClient.setQueryData(recentOpenIssuesQuery("p", 8).queryKey, page([]));
  queryClient.setQueryData(issueCompletionQuery("p").queryKey, page([]));
  return queryClient;
}

const edge = (number: number, cleared = false): BlockRef => ({
  edge_id: number,
  project_id: 7,
  project: "p",
  number,
  ref: `T-${number}`,
  hidden: false,
  cleared_at: cleared ? "2026-09-12T00:00:00.000Z" : null,
  blocker_deleted: false,
  blocked_closed: false,
});

type PickerFixture = {
  blockedBy?: BlockRef[];
  queryClient?: QueryClient;
};

function renderPicker(options?: PickerFixture) {
  const queryClient = options?.queryClient ?? client();
  const blockedBy = options?.blockedBy ?? [];
  const view = renderWithProviders(
    <BlockSection
      slug="p"
      issueNumber={1}
      direction="blocked_by"
      refs={blockedBy}
      editable={true}
      // An empty block is only drawn while the ⋯ is adding to it (T-891),
      // which opens its picker as it mounts.
      startAdding={blockedBy.length === 0}
    />,
    queryClient,
  );
  return { view, queryClient };
}

async function openPicker(options?: PickerFixture) {
  const result = renderPicker(options);
  const trigger = await result.view.findByRole("button", {
    name: "Add a blocked by entry",
  });
  if (screen.queryByPlaceholderText("#12 or other-project#12") === null) {
    fireEvent.click(trigger);
  }
  const input = (await screen.findByPlaceholderText(
    "#12 or other-project#12",
  )) as HTMLInputElement;
  return { ...result, trigger, input };
}

const placeholderBars = (list: Element) => [
  ...list.querySelectorAll(
    "[data-slot=filter-menu-loading] [data-slot=skeleton]",
  ),
];

describe("RefPicker's own open state (T-891)", () => {
  function mount(props: {
    defaultOpen?: boolean;
    onOpenChange?: (open: boolean) => void;
  }) {
    return renderWithProviders(
      <RefPicker
        slug="p"
        exclude={[]}
        pending={false}
        onPick={async () => {}}
        trigger={<button type="button">Pick</button>}
        {...props}
      />,
      client(),
    );
  }

  it("opens as it mounts with defaultOpen, the focus in its box", async () => {
    mount({ defaultOpen: true });
    const input = await screen.findByPlaceholderText("#12 or other-project#12");
    await waitFor(() => expect(document.activeElement).toBe(input));
  });

  it("stays closed without it", async () => {
    mount({});
    await screen.findByRole("button", { name: "Pick" });
    expect(screen.queryByPlaceholderText("#12 or other-project#12")).toBeNull();
  });

  it("tells onOpenChange of its opening and its closing", async () => {
    const onOpenChange = vi.fn();
    mount({ onOpenChange });
    fireEvent.click(await screen.findByRole("button", { name: "Pick" }));
    const input = await screen.findByPlaceholderText("#12 or other-project#12");
    expect(onOpenChange).toHaveBeenLastCalledWith(true);
    fireEvent.keyDown(input, { key: "Escape" });
    await waitFor(() => expect(onOpenChange).toHaveBeenLastCalledWith(false));
  });
});

describe("block reference picker", () => {
  it("defaults to recent open cards and excludes self and every existing edge", async () => {
    const queryClient = client();
    queryClient.setQueryData(
      recentOpenIssuesQuery("p", 8).queryKey,
      page([
        item(1, "This card"),
        item(2, "Existing"),
        item(4, "Newest"),
        item(3, "Older"),
      ]),
    );
    queryClient.setQueryData(
      issueRefQuery("p", 2).queryKey,
      item(2, "Existing"),
    );
    const { trigger } = await openPicker({
      queryClient,
      blockedBy: [edge(2, true)],
    });
    const options = await screen.findAllByRole("option");
    expect(options.map((option) => option.textContent)).toEqual([
      "T-4NewestTodo",
      "T-3OlderTodo",
    ]);
    expect(
      options.every(
        (option) => option.getAttribute("aria-selected") === "false",
      ),
    ).toBe(true);
    expect(trigger.closest("a")).toBeNull();
    expect(document.querySelectorAll("a a")).toHaveLength(0);
    // Each card's ref in the monospace ref face, grey beside its title (T-757).
    for (const option of options) {
      const ref = option.querySelector(".todou-issue-ref") as Element;
      expect(ref.textContent).toMatch(/^T-\d$/);
      expect(look.on(ref)).toMatchObject(
        look.words("font-mono text-ui leading-4.5 text-muted-foreground"),
      );
    }
  });

  it("groups closed word matches after all open matches", async () => {
    const queryClient = client();
    queryClient.setQueryData(
      issueCompletionQuery("p").queryKey,
      page([item(10, "Sidebar open"), item(11, "Sidebar closed", "closed")]),
    );
    queryClient.setQueryData(
      issueCompletionSearchQuery("p", "sidebar").queryKey,
      page([item(10, "Sidebar open"), item(11, "Sidebar closed", "closed")]),
    );
    const { input } = await openPicker({ queryClient });
    fireEvent.change(input, { target: { value: "sidebar" } });
    const list = await screen.findByRole("listbox", {
      name: "Issue references",
    });
    await waitFor(() =>
      expect(within(list).getAllByRole("option")).toHaveLength(2),
    );
    const options = within(list).getAllByRole("option");
    expect(options[0]?.textContent).toContain("Sidebar open");
    expect(options[1]?.textContent).toContain("Sidebar closed");
    expect(within(list).getByRole("group", { name: "Closed" })).toBeTruthy();
  });

  it("gives every card's ref the longest one's width, across both groups (T-879)", async () => {
    const queryClient = client();
    const found = page([
      item(9, "Sidebar open"),
      item(123, "Sidebar closed", "closed"),
    ]);
    queryClient.setQueryData(issueCompletionQuery("p").queryKey, found);
    queryClient.setQueryData(
      issueCompletionSearchQuery("p", "sidebar").queryKey,
      found,
    );
    const { input } = await openPicker({ queryClient });
    fireEvent.change(input, { target: { value: "sidebar" } });
    const list = await screen.findByRole("listbox", {
      name: "Issue references",
    });
    await waitFor(() =>
      expect(within(list).getAllByRole("option")).toHaveLength(2),
    );
    const refs = within(list)
      .getAllByRole("option")
      .map((option) => option.querySelector<HTMLElement>(".todou-issue-ref"));
    expect(refs.map((ref) => ref?.textContent)).toEqual(["T-9", "T-123"]);
    expect(refs.map((ref) => ref?.style.minWidth)).toEqual(["5ch", "5ch"]);
  });

  it("puts an exact numeric match before longer prefixes", async () => {
    const queryClient = client();
    queryClient.setQueryData(
      issueCompletionQuery("p").queryKey,
      page([item(370, "Longer"), item(37, "Exact")]),
    );
    queryClient.setQueryData(
      issueRefQuery("p", 37).queryKey,
      item(37, "Exact"),
    );
    const { input } = await openPicker({ queryClient });
    fireEvent.change(input, { target: { value: "37" } });
    await waitFor(() =>
      expect(
        screen.getAllByRole("option").map((option) => option.textContent),
      ).toEqual(["T-37ExactTodo", "T-370LongerTodo"]),
    );
  });

  it("fills a project spelling without submitting it", async () => {
    const add = vi
      .spyOn(api, "addIssueBlockedBy")
      .mockResolvedValue({ blocked_by: [] });
    const queryClient = client();
    queryClient.setQueryData(
      recentOpenIssuesQuery("mirror", 8).queryKey,
      page([]),
    );
    queryClient.setQueryData(issueCompletionQuery("mirror").queryKey, page([]));
    const { input } = await openPicker({ queryClient });
    fireEvent.change(input, { target: { value: "mir" } });
    await waitFor(() =>
      expect(screen.getByRole("option").textContent).toContain("Mirror"),
    );
    fireEvent.keyDown(input, { key: "Enter" });
    expect(input.value).toBe("MIR-");
    expect(add).not.toHaveBeenCalled();
    // Still open, listing that project's cards.
    expect(screen.getByRole("listbox")).toBeTruthy();
  });

  it("draws a project row as the switcher does: icon, name, REF (T-798)", async () => {
    const queryClient = client();
    queryClient.setQueryData(
      recentOpenIssuesQuery("mirror", 8).queryKey,
      page([]),
    );
    const { input } = await openPicker({ queryClient });
    fireEvent.change(input, { target: { value: "mir" } });
    const row = await screen.findByRole("option");
    expect(row.querySelector('[data-slot="avatar"]')).toBeTruthy();
    expect(within(row).getByText("Mirror")).toBeTruthy();
    expect(
      row.querySelector('[data-slot="project-spelling"]')?.textContent,
    ).toBe("MIR");
  });

  it("shows the input-dependent initial highlight", async () => {
    // The exact lookup for 998 never answers, so the typed ref stays offered.
    vi.spyOn(api, "listIssues").mockReturnValue(new Promise(() => {}));
    const queryClient = client();
    queryClient.setQueryData(
      issueCompletionQuery("p").queryKey,
      page([item(12, "Sidebar work")]),
    );
    queryClient.setQueryData(
      issueCompletionSearchQuery("p", "sidebar").queryKey,
      page([item(12, "Sidebar work")]),
    );
    const { input } = await openPicker({ queryClient });
    expect(screen.queryByRole("option", { selected: true })).toBeNull();
    fireEvent.change(input, { target: { value: "T-998" } });
    await waitFor(() =>
      expect(
        screen.getByRole("option", { selected: true }).textContent,
      ).toContain("as typed"),
    );
    // The typed ref is the row's content: monospace, in the text colour (T-757).
    const typed = screen
      .getByRole("option", { selected: true })
      .querySelector(".todou-issue-ref-face") as Element;
    expect(typed.textContent).toBe("T-998");
    expect(look.on(typed)).toMatchObject(
      look.words("font-mono text-ui leading-4.5"),
    );
    expect(look.on(typed)).not.toHaveProperty("color");
    fireEvent.change(input, { target: { value: "sidebar" } });
    await waitFor(() =>
      expect(
        screen.getByRole("option", { selected: true }).textContent,
      ).toContain("Sidebar work"),
    );
  });

  it("closes on Tab without filling or submitting", async () => {
    const add = vi
      .spyOn(api, "addIssueBlockedBy")
      .mockResolvedValue({ blocked_by: [] });
    const queryClient = client();
    queryClient.setQueryData(
      issueCompletionQuery("p").queryKey,
      page([item(12, "Sidebar work")]),
    );
    queryClient.setQueryData(
      issueCompletionSearchQuery("p", "sidebar").queryKey,
      page([item(12, "Sidebar work")]),
    );
    const { input } = await openPicker({ queryClient });
    fireEvent.change(input, { target: { value: "sidebar" } });
    await waitFor(() =>
      expect(screen.getByRole("option", { selected: true })).toBeTruthy(),
    );
    fireEvent.keyDown(input, { key: "Tab" });
    expect(input.value).toBe("sidebar");
    expect(add).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByRole("listbox")).toBeNull());
  });

  it("closes on Escape", async () => {
    const { input } = await openPicker();
    fireEvent.keyDown(input, { key: "Escape" });
    await waitFor(() =>
      expect(
        screen.queryByPlaceholderText("#12 or other-project#12"),
      ).toBeNull(),
    );
    expect(screen.queryByRole("listbox")).toBeNull();
  });

  it("keeps the original value open when submission fails", async () => {
    vi.spyOn(api, "addIssueBlockedBy").mockRejectedValue(
      new Error("not found"),
    );
    // Unanswered, so the number is not yet known to be missing.
    vi.spyOn(api, "listIssues").mockReturnValue(new Promise(() => {}));
    const queryClient = client();
    const { input } = await openPicker({ queryClient });
    fireEvent.change(input, { target: { value: "T-999" } });
    await waitFor(() =>
      expect(screen.getByRole("option", { selected: true })).toBeTruthy(),
    );
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() =>
      expect(api.addIssueBlockedBy).toHaveBeenCalledWith("p", 1, "T-999"),
    );
    expect(screen.getByPlaceholderText("#12 or other-project#12")).toBeTruthy();
    expect(screen.getByRole("listbox")).toBeTruthy();
    expect(input.value).toBe("T-999");
  });

  it("offers no as-typed row for a number the project says it lacks (T-798)", async () => {
    const queryClient = client();
    queryClient.setQueryData(issueRefQuery("p", 999).queryKey, null);
    const { input } = await openPicker({ queryClient });
    fireEvent.change(input, { target: { value: "T-999" } });
    await waitFor(() =>
      expect(screen.getByText("No matching issues")).toBeTruthy(),
    );
    expect(screen.queryByRole("option")).toBeNull();
  });

  it("draws placeholder rows while the first candidates are on their way (T-878)", async () => {
    const queryClient = client();
    queryClient.removeQueries({
      queryKey: recentOpenIssuesQuery("p", 8).queryKey,
    });
    let finish: (value: IssueListPage) => void = () => {};
    vi.spyOn(api, "listIssues").mockReturnValue(
      new Promise<IssueListPage>((resolve) => {
        finish = resolve;
      }),
    );
    await openPicker({ queryClient });
    const list = await screen.findByRole("listbox");
    await waitFor(() => expect(placeholderBars(list)).toHaveLength(3));
    expect(list.getAttribute("aria-busy")).toBe("true");
    expect(screen.queryByText("No matching issues")).toBeNull();

    finish(page([]));
    expect(await screen.findByText("No matching issues")).toBeTruthy();
    expect(placeholderBars(list)).toHaveLength(0);
    expect(list.getAttribute("aria-busy")).toBeNull();
  });

  it("keeps the last query's rows, placeholders after them, while the next is asked (T-878)", async () => {
    const queryClient = client();
    queryClient.setQueryData(
      recentOpenIssuesQuery("p", 8).queryKey,
      page([item(3, "Local third")]),
    );
    let finish: (value: IssueListPage) => void = () => {};
    vi.spyOn(api, "listIssues").mockImplementation((slug) =>
      slug === "mirror"
        ? new Promise<IssueListPage>((resolve) => {
            finish = resolve;
          })
        : Promise.resolve(page([])),
    );
    const { input } = await openPicker({ queryClient });
    const list = await screen.findByRole("listbox");
    await screen.findByRole("option", { name: /T-3.*Local third/ });
    expect(placeholderBars(list)).toHaveLength(0);

    fireEvent.change(input, { target: { value: "mirror/" } });
    await waitFor(() => expect(placeholderBars(list)).toHaveLength(3));
    const kept = screen.getByRole("option", { name: /T-3.*Local third/ });
    const loading = list.querySelector("[data-slot=filter-menu-loading]");
    expect(
      loading !== null &&
        kept.compareDocumentPosition(loading) &
          Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();

    finish(page([item(5, "Foreign fifth")]));
    await screen.findByRole("option", { name: /mirror\/5.*Foreign fifth/ });
    expect(placeholderBars(list)).toHaveLength(0);
  });

  it("keeps old project spellings while a foreign query is in flight", async () => {
    const queryClient = client();
    queryClient.setQueryData(
      recentOpenIssuesQuery("p", 8).queryKey,
      page([item(3, "Local third")]),
    );
    let resolveForeign: (value: IssueListPage) => void = () => {};
    const foreign = new Promise<IssueListPage>((resolve) => {
      resolveForeign = resolve;
    });
    vi.spyOn(api, "listIssues").mockImplementation((slug) =>
      slug === "mirror" ? foreign : Promise.resolve(page([])),
    );
    const { input } = await openPicker({ queryClient });
    await screen.findByRole("option", { name: /T-3.*Local third/ });
    fireEvent.change(input, { target: { value: "mirror/" } });
    expect(screen.getByRole("option").textContent).toContain("T-3Local third");
    expect(screen.queryByRole("option", { name: /mirror\/3/ })).toBeNull();
    resolveForeign(page([item(5, "Foreign fifth")]));
    await screen.findByRole("option", { name: /mirror\/5.*Foreign fifth/ });
  });

  it("does not rename a previous exact lookup to the newly typed number", async () => {
    const queryClient = client();
    queryClient.setQueryData(
      issueRefQuery("p", 37).queryKey,
      item(37, "Exact old"),
    );
    let resolveMissing: (value: IssueListPage) => void = () => {};
    const missing = new Promise<IssueListPage>((resolve) => {
      resolveMissing = resolve;
    });
    vi.spyOn(api, "listIssues").mockReturnValue(missing);
    const { input } = await openPicker({ queryClient });
    fireEvent.change(input, { target: { value: "37" } });
    await screen.findByRole("option", { name: /T-37.*Exact old/ });
    fireEvent.change(input, { target: { value: "999" } });
    expect(
      screen.getByRole("option", { name: /T-37.*Exact old/ }),
    ).toBeTruthy();
    expect(
      screen.queryByRole("option", { name: /T-999.*Exact old/ }),
    ).toBeNull();
    expect(
      screen.getByRole("option", { selected: true }).textContent,
    ).toContain("as typed");
    resolveMissing(page([]));
  });

  it("resets arrow selection even when the next list has the same length", async () => {
    const queryClient = client();
    queryClient.setQueryData(
      issueCompletionQuery("p").queryKey,
      page([
        item(12, "Sidebar first"),
        item(13, "Sidebar second"),
        item(14, "Layout first"),
        item(15, "Layout second"),
      ]),
    );
    queryClient.setQueryData(
      issueCompletionSearchQuery("p", "sidebar").queryKey,
      page([]),
    );
    queryClient.setQueryData(
      issueCompletionSearchQuery("p", "layout").queryKey,
      page([]),
    );
    const { input } = await openPicker({ queryClient });
    fireEvent.change(input, { target: { value: "sidebar" } });
    fireEvent.keyDown(input, { key: "ArrowDown" });
    expect(
      screen.getByRole("option", { selected: true }).textContent,
    ).toContain("Sidebar first");
    fireEvent.change(input, { target: { value: "layout" } });
    expect(
      screen.getByRole("option", { selected: true }).textContent,
    ).toContain("Layout second");
  });

  it("asks for open updated-desc defaults rather than filtering the completion window", async () => {
    const queryClient = client();
    queryClient.removeQueries({
      queryKey: recentOpenIssuesQuery("p", 8).queryKey,
    });
    const list = vi
      .spyOn(api, "listIssues")
      .mockResolvedValue(page([item(4, "Recent")]));
    await openPicker({ queryClient });
    await screen.findByRole("option", { name: /Recent/ });
    expect(list).toHaveBeenCalledWith("p", {
      category: "open",
      sort: "updated",
      order: "desc",
      limit: 8,
    });
  });

  it("sorts merged title and body hits by recency within each group", async () => {
    const queryClient = client();
    queryClient.setQueryData(
      issueCompletionQuery("p").queryKey,
      page([item(12, "Sidebar title")]),
    );
    queryClient.setQueryData(
      issueCompletionSearchQuery("p", "sidebar").queryKey,
      page([item(14, "Body hit"), item(12, "Sidebar title")]),
    );
    const { input } = await openPicker({ queryClient });
    fireEvent.change(input, { target: { value: "sidebar" } });
    expect(screen.getAllByRole("option").map((row) => row.textContent)).toEqual(
      ["T-14Body hitTodo", "T-12Sidebar titleTodo"],
    );
  });

  it("takes the exact closed ref on Enter without choosing an open prefix match", async () => {
    const add = vi
      .spyOn(api, "addIssueBlockedBy")
      .mockResolvedValue({ blocked_by: [] });
    const queryClient = client();
    queryClient.setQueryData(
      issueCompletionQuery("p").queryKey,
      page([item(370, "Open prefix"), item(37, "Closed exact", "closed")]),
    );
    queryClient.setQueryData(
      issueRefQuery("p", 37).queryKey,
      item(37, "Closed exact", "closed"),
    );
    const { input } = await openPicker({ queryClient });
    fireEvent.change(input, { target: { value: "37" } });
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => expect(add).toHaveBeenCalledWith("p", 1, "T-37"));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("walks the list by keyboard and caps it including the manual row", async () => {
    const queryClient = client();
    queryClient.setQueryData(
      issueCompletionQuery("p").queryKey,
      page(
        Array.from({ length: 25 }, (_, index) =>
          item(index + 2, "Sidebar work"),
        ),
      ),
    );
    queryClient.setQueryData(
      issueCompletionSearchQuery("p", "sidebar").queryKey,
      page([]),
    );
    const { input } = await openPicker({ queryClient });
    fireEvent.change(input, { target: { value: "sidebar" } });
    fireEvent.keyDown(input, { key: "End" });
    fireEvent.keyDown(input, { key: "ArrowDown" });
    expect(screen.getByRole("option", { selected: true })).toBe(
      screen.getAllByRole("option").at(-1),
    );
    fireEvent.keyDown(input, { key: "Home" });
    fireEvent.keyDown(input, { key: "ArrowUp" });
    expect(screen.getByRole("option", { selected: true })).toBe(
      screen.getAllByRole("option")[0],
    );
    expect(screen.getAllByRole("option").length).toBeLessThanOrEqual(20);
    expect(
      screen.getAllByRole("option").every((row) => row.tabIndex === -1),
    ).toBe(true);
  });

  it("preserves a pasted URL verbatim and disables interaction during the mutation", async () => {
    let finish: (value: { blocked_by: BlockRef[] }) => void = () => {};
    const mutation = new Promise<{ blocked_by: BlockRef[] }>((resolve) => {
      finish = resolve;
    });
    const add = vi.spyOn(api, "addIssueBlockedBy").mockReturnValue(mutation);
    const { input } = await openPicker();
    const ref = `${window.location.origin}/projects/8/issues/31`;
    fireEvent.change(input, { target: { value: ref } });
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => expect(add).toHaveBeenCalledWith("p", 1, ref));
    expect(input.value).toBe(ref);
    await waitFor(() =>
      expect(
        screen
          .getAllByRole("option")
          .every((row) => row.getAttribute("aria-disabled") === "true"),
      ).toBe(true),
    );
    // A second Enter while the first is in flight writes nothing more.
    fireEvent.keyDown(input, { key: "Enter" });
    expect(add).toHaveBeenCalledTimes(1);
    finish({ blocked_by: [] });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("keeps the as-typed row first and highlighted as candidates arrive", async () => {
    const queryClient = client();
    queryClient.removeQueries({ queryKey: issueCompletionQuery("p").queryKey });
    let finish: (value: IssueListPage) => void = () => {};
    const response = new Promise<IssueListPage>((resolve) => {
      finish = resolve;
    });
    vi.spyOn(api, "listIssues").mockReturnValue(response);
    const { input } = await openPicker({ queryClient });
    fireEvent.change(input, { target: { value: "1" } });
    await waitFor(() =>
      expect(
        screen.getByRole("option", { selected: true }).textContent,
      ).toContain("as typed"),
    );
    finish(
      page(
        Array.from({ length: 20 }, (_, index) => item(100 + index, "Prefix")),
      ),
    );
    await waitFor(() =>
      expect(screen.getAllByRole("option").length).toBeGreaterThan(10),
    );
    expect(screen.getAllByRole("option")[0]).toBe(
      screen.getByRole("option", { selected: true }),
    );
  });
});

import { readPart } from "@orz/ui/names";
import { type QueryClient, useQuery } from "@tanstack/react-query";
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
  BlockRef,
  Issue,
  IssueMetadataEntry,
  Label,
  Member,
  MemberRole,
  SpecInfo,
  SpecPushedPayload,
} from "@todou/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import { attachmentsQuery } from "../src/api/attachments.ts";
import { issueQuery } from "../src/api/issues.ts";
import { issueMetadataQuery } from "../src/api/metadata.ts";
import { mutesQuery } from "../src/api/mutes.ts";
import { api, projectQuery } from "../src/api/queries.ts";
import { latestSpecPushQuery, specQuery } from "../src/api/spec.ts";
import {
  FieldValue,
  SidebarSection,
} from "../src/components/issue/sidebar-section.tsx";
import { Sidebar } from "../src/pages/issue-detail.tsx";
import { renderWithProviders, testQueryClient } from "./render.tsx";
import { todouLook } from "./todou-look.ts";

const look = await todouLook();

/**
 * The sidebar's shape after T-891: a first group of status, labels and
 * assignees, then only the blocks with something in them, a rule between
 * each, and a ⋯ that adds the blocks a card has none of.
 */

afterEach(() => vi.restoreAllMocks());

const SLUG = "p";
const NUMBER = 7;
/** The id seeded onto the spec push, so the Latest spec link is checked
 *  against a value this file chose rather than one read back out of it. */
const PUSH_EVENT_ID = 4242;

const user = {
  id: 1,
  login: "user",
  display_name: "User",
  kind: "human" as const,
  avatar_url: null,
  owner: null,
};

const BUG: Label = { id: 10, name: "bug", color: "#ff0000" };

const CARD: Issue = {
  id: 11,
  number: NUMBER,
  title: "Fix the potato",
  body: "the first draft",
  status: {
    id: 1,
    name: "Todo",
    category: "open",
    color: "#6b7280",
    position: 0,
    is_default: true,
  },
  author: user,
  assignees: [],
  labels: [],
  created_at: "2026-09-08T09:00:00Z",
  updated_at: "2026-09-08T09:00:00Z",
  body_edited_at: null,
  open_questions: 0,
  spec_version: null,
  spec_review_status: null,
  spec_unresolved_comments: 0,
  deleted_at: null,
  blocked_by: [],
  blocks: [],
} as unknown as Issue;

const edge = (number: number): BlockRef => ({
  edge_id: number,
  project_id: 1,
  project: SLUG,
  number,
  ref: `#${number}`,
  hidden: false,
  cleared_at: null,
  blocker_deleted: false,
  blocked_closed: false,
});

const attachment = (n: number): Attachment => ({
  id: n,
  filename: `shot-${n}.png`,
  content_type: "image/png",
  size: 512,
  url: `/api/projects/${SLUG}/attachments/${n}/download/shot-${n}.png`,
  uploader: user,
  created_at: `2026-09-01T00:0${n}:00Z`,
  aliases: [],
});

const METADATA: IssueMetadataEntry = {
  namespace: "ci",
  key: "run",
  value: "green",
  updated_at: "2026-09-08T09:00:00Z",
  updated_by: user,
};

type Seed = {
  card?: Partial<Issue>;
  spec?: boolean;
  attachments?: number;
  /** `null` leaves the read unanswered; `"failed"` answers it with an error. */
  metadata?: IssueMetadataEntry[] | null | "failed";
  role?: MemberRole;
};

/**
 * Everything the sidebar's own queries would otherwise go to the network for,
 * held fresh so nothing refetches by itself: what a test sees comes from its
 * seed or from a write it made. `projectQuery` is not optional:
 * `useCanCreateLabels` suspends on it.
 */
function seed({
  card = {},
  spec = false,
  attachments = 0,
  metadata = [],
  role = "writer",
}: Seed = {}): QueryClient {
  const client = testQueryClient();
  client.setDefaultOptions({
    queries: { retry: false, staleTime: Number.POSITIVE_INFINITY },
    mutations: { retry: false },
  });
  client.setQueryData(projectQuery(SLUG).queryKey, {
    id: 1,
    slug: SLUG,
    name: SLUG,
    description: "",
    created_at: "2026-01-01T00:00:00Z",
    viewer_role: role,
  });
  client.setQueryData(mutesQuery.queryKey, { issues: [], projects: [] });
  if (metadata === "failed") {
    vi.spyOn(api, "getIssueMetadata").mockRejectedValue(new Error("down"));
  } else if (metadata === null) {
    vi.spyOn(api, "getIssueMetadata").mockReturnValue(new Promise(() => {}));
  } else {
    client.setQueryData(issueMetadataQuery(SLUG, NUMBER).queryKey, {
      entries: metadata,
    });
  }
  client.setQueryData(
    attachmentsQuery(SLUG, NUMBER).queryKey,
    Array.from({ length: attachments }, (_, i) => attachment(i + 1)),
  );
  client.setQueryData(issueQuery(SLUG, NUMBER).queryKey, {
    ...CARD,
    spec_version: spec ? 2 : null,
    ...card,
  });
  if (spec) {
    const info: SpecInfo = {
      current_version: 2,
      current_version_cursor: "1:a.1.a",
      review_status: "approved",
      unresolved_comments: 0,
      unresolved_carried_comments: 0,
      files: [{ path: "design.md", size: 10 }],
      versions: [],
    };
    const push: { eventId: number; payload: SpecPushedPayload } = {
      eventId: PUSH_EVENT_ID,
      payload: {
        version: 2,
        message: null,
        added: [],
        changed: [],
        removed: [],
      },
    };
    client.setQueryData(specQuery(SLUG, NUMBER).queryKey, info);
    client.setQueryData(latestSpecPushQuery(SLUG, NUMBER).queryKey, push);
  }
  return client;
}

const FULL: Seed = {
  card: { blocked_by: [edge(3)], blocks: [edge(5)], labels: [BUG] },
  spec: true,
  attachments: 2,
  metadata: [METADATA],
};

/** The sidebar over the card as the cache holds it, as the page draws it. */
function LiveSidebar({
  canDelete,
  trashed,
}: {
  canDelete: boolean;
  trashed: boolean;
}) {
  const issue = useQuery(issueQuery(SLUG, NUMBER)).data;
  if (issue === undefined) return null;
  return (
    <Sidebar
      slug={SLUG}
      issue={issue}
      statuses={[issue.status]}
      allLabels={[BUG]}
      members={[{ user, role: "writer" }] as unknown as Member[]}
      canDelete={canDelete}
      canMove={true}
      trashed={trashed}
    />
  );
}

async function mount(
  options: Seed = {},
  { canDelete = true, trashed = false } = {},
) {
  const client = seed(options);
  const view = renderWithProviders(
    <LiveSidebar canDelete={canDelete} trashed={trashed} />,
    client,
  );
  await view.findByTestId("issue-sidebar");
  return { view, client };
}

const sidebar = () => screen.getByTestId("issue-sidebar");

const sectionsOf = () =>
  [...sidebar().querySelectorAll("[data-sidebar-section]")].map((el) =>
    el.getAttribute("data-sidebar-section"),
  );

/**
 * The groups and blocks stand apart by room alone, one amount of it between
 * every two, and never by a line (T-1085).
 */
const expectPartedByRoom = () => {
  expect(sidebar().querySelector('[data-slot="separator"], hr')).toBeNull();
  const parts = [...sidebar().children];
  for (const [at, part] of parts.entries()) {
    const drawn = look.on(part);
    for (const side of ["top", "bottom"]) {
      expect(drawn[`border-${side}-width`] ?? "0").toBe("0");
    }
    const room = [drawn["margin-top"], drawn["margin-bottom"]].filter(
      (margin) => margin !== undefined && !/\* 0\)|^0/.test(margin),
    );
    expect(room).toHaveLength(at === parts.length - 1 ? 0 : 1);
    if (room.length > 0) expect(room[0]).toContain("* 6");
  }
};

const more = () => screen.queryByRole("button", { name: "More actions" });

async function openMore() {
  const trigger = more();
  expect(trigger).not.toBeNull();
  fireEvent.pointerDown(trigger as HTMLElement, {
    button: 0,
    pointerType: "mouse",
  });
  return screen.findByRole("menu");
}

/** The open menu top to bottom, a separator as `---`. */
const menuShape = (menu: HTMLElement) =>
  [...menu.querySelectorAll('[role="menuitem"], [role="separator"]')].map(
    (el) =>
      el.getAttribute("role") === "separator"
        ? "---"
        : (el.getAttribute("aria-label") ?? el.textContent),
  );

describe("the order of the sidebar (T-891)", () => {
  // Written out rather than imported from src: a shared constant would let
  // the source and the expectation move together and never disagree.
  it("runs the first group, then every block, room before each", async () => {
    await mount(FULL);
    await waitFor(() =>
      expect(sectionsOf()).toEqual([
        "status",
        "labels",
        "assignees",
        "blocked-by",
        "blocks",
        "spec",
        "attachments",
        "metadata",
      ]),
    );
    expectPartedByRoom();
  });

  it("is the first group alone on a card with nothing else", async () => {
    await mount();
    expect(sectionsOf()).toEqual(["status", "labels", "assignees"]);
    expect(sidebar().children).toHaveLength(1);
    expectPartedByRoom();
    expect(screen.getByRole("button", { name: "Add labels" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Add assignees" })).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Notifications: Notifying" }),
    ).toBeTruthy();

    expect(menuShape(await openMore())).toEqual([
      "Add a blocked by entry",
      "Add a blocks entry",
      "Add metadata",
      "---",
      "All references",
      "Move to another project…",
      "---",
      "Move to trash…",
    ]);
  });

  it("draws the blocks a card has, and offers the rest from ⋯", async () => {
    await mount({ card: { blocked_by: [edge(3)] }, attachments: 1 });
    expect(sectionsOf()).toEqual([
      "status",
      "labels",
      "assignees",
      "blocked-by",
      "attachments",
    ]);
    expectPartedByRoom();
    const shape = menuShape(await openMore());
    expect(shape).toContain("Add a blocks entry");
    expect(shape).toContain("Add metadata");
    expect(shape).not.toContain("Add a blocked by entry");
  });

  it("puts nothing but the blocks after the group, and no room at the end", async () => {
    await mount({ card: { blocks: [edge(5)] }, metadata: [METADATA] });
    const kinds = [...sidebar().children].map(
      (el) => el.getAttribute("data-sidebar-section") ?? "group",
    );
    expect(kinds).toEqual(["group", "blocks", "metadata"]);
    expectPartedByRoom();
  });

  it("offers no Metadata while the read is in flight", async () => {
    await mount({ metadata: null });
    expect(sectionsOf()).not.toContain("metadata");
    expect(menuShape(await openMore())).not.toContain("Add metadata");
  });

  it("draws Metadata's failure as a block, and offers no add over it", async () => {
    await mount({ metadata: "failed" });
    await waitFor(() => expect(sectionsOf()).toContain("metadata"));
    expect(screen.getByText("Couldn't load metadata.")).toBeTruthy();
    expect([...sidebar().children].at(-1)).toBe(
      sidebar().querySelector('[data-sidebar-section="metadata"]'),
    );
    expectPartedByRoom();
    expect(menuShape(await openMore())).not.toContain("Add metadata");
  });

  it("draws no ⋯ for a reader who can add nothing and delete nothing", async () => {
    await mount({ role: "reader" }, { canDelete: false });
    // Nor a field that is empty and not the reader's to fill (T-1090).
    expect(sectionsOf()).toEqual(["status"]);
    expect(more()).toBeNull();
    // The bell is everyone's.
    expect(
      screen.getByRole("button", { name: "Notifications: Notifying" }),
    ).toBeTruthy();
  });

  it("opens each section with its h2, and hides the first group's", async () => {
    await mount(FULL);
    await waitFor(() => expect(sectionsOf()).toHaveLength(8));
    for (const section of sidebar().querySelectorAll(
      "[data-sidebar-section]",
    )) {
      const first = section.firstElementChild as HTMLElement;
      const heading = first.tagName === "H2" ? first : first.firstElementChild;
      expect(heading?.tagName).toBe("H2");
      const hidden = ["status", "labels", "assignees"].includes(
        section.getAttribute("data-sidebar-section") ?? "",
      );
      expect(heading?.classList.contains("sr-only")).toBe(hidden);
    }
    expect(sidebar().querySelector("h3")).toBeNull();
  });

  it("names a value for its field and the value, its heading out of sight", async () => {
    await mount({ card: { labels: [BUG] } });
    expect(screen.getByRole("button", { name: "Status Todo" })).toBeTruthy();
    const labels = screen.getByRole("button", { name: /^Labels / });
    expect(labels.textContent).toContain("bug");
    expect(labels.getAttribute("aria-haspopup")).toBeTruthy();
  });
});

describe("adding a block from ⋯ (T-891)", () => {
  const PLACEHOLDER = "#12 or other-project#12";

  async function startAdding(name: string) {
    const menu = await openMore();
    fireEvent.click(within(menu).getByRole("menuitem", { name }));
    return screen.findByPlaceholderText(PLACEHOLDER);
  }

  it("stands the block up with its picker open, and keeps it once a card is taken", async () => {
    vi.spyOn(api, "addIssueBlockedBy").mockResolvedValue({ blocked_by: [] });
    const getIssue = vi
      .spyOn(api, "getIssue")
      .mockResolvedValue({ ...CARD, blocked_by: [edge(31)] });
    await mount();

    const input = await startAdding("Add a blocked by entry");
    expect(sectionsOf()).toContain("blocked-by");
    const block = screen.getByTestId("blocks-blocked_by");
    expect(within(block).getByRole("heading").textContent).toBe("Blocked by");
    await waitFor(() => expect(document.activeElement).toBe(input));

    fireEvent.change(input, { target: { value: "#31" } });
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => expect(getIssue).toHaveBeenCalled());
    await waitFor(() =>
      expect(screen.queryByPlaceholderText(PLACEHOLDER)).toBeNull(),
    );
    await waitFor(() =>
      expect(screen.getByTestId("blocks-blocked_by").textContent).toContain(
        "#31",
      ),
    );
    const add = screen.getByRole("button", { name: "Add a blocked by entry" });
    await waitFor(() => expect(document.activeElement).toBe(add));
    expect(sidebar().children).toHaveLength(2);
    expectPartedByRoom();
  });

  it("takes the block away again, focus on ⋯, when nothing was taken", async () => {
    await mount();
    const input = await startAdding("Add a blocks entry");
    expect(sectionsOf()).toContain("blocks");
    fireEvent.keyDown(input, { key: "Escape" });
    await waitFor(() => expect(sectionsOf()).not.toContain("blocks"));
    expect(sidebar().children).toHaveLength(1);
    await waitFor(() => expect(document.activeElement).toBe(more()));
    expect(menuShape(await openMore())).toContain("Add a blocks entry");
  });

  it("takes the block away, focus on ⋯, when its last row is removed", async () => {
    vi.spyOn(api, "removeIssueBlocks").mockResolvedValue(undefined as never);
    const getIssue = vi
      .spyOn(api, "getIssue")
      .mockResolvedValue({ ...CARD, blocks: [] });
    await mount({ card: { blocks: [edge(5)] } });
    const remove = screen.getByRole("button", {
      name: "Remove this blocks entry",
    });
    remove.focus();
    fireEvent.click(remove);
    await waitFor(() => expect(getIssue).toHaveBeenCalled());
    await waitFor(() => expect(sectionsOf()).not.toContain("blocks"));
    await waitFor(() => expect(document.activeElement).toBe(more()));
  });
});

describe("adding metadata from ⋯ (T-891)", () => {
  it("opens the dialog, and hands focus back to ⋯ once an entry is saved", async () => {
    const write = vi
      .spyOn(api, "writeIssueMetadata")
      .mockResolvedValue({ entries: [METADATA] });
    vi.spyOn(api, "getIssueMetadata").mockResolvedValue({
      entries: [METADATA],
    });
    const { client } = await mount();
    const menu = await openMore();
    fireEvent.click(
      within(menu).getByRole("menuitem", { name: "Add metadata" }),
    );
    const dialog = await screen.findByRole("dialog");

    // What a save does to the sidebar: the read comes back with the entry.
    await act(async () => {
      await api.writeIssueMetadata(SLUG, NUMBER, { entries: [] });
      await client.invalidateQueries({
        queryKey: issueMetadataQuery(SLUG, NUMBER).queryKey,
      });
    });
    expect(write).toHaveBeenCalled();
    await waitFor(() => expect(sectionsOf()).toContain("metadata"));
    // The block arriving does not close the dialog.
    expect(screen.getByRole("dialog")).toBe(dialog);

    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    // ⋯ is still there: the two Blocks adds keep it.
    await waitFor(() => expect(document.activeElement).toBe(more()));
  });
});

describe("Labels from empty (T-891)", () => {
  it("keeps the picker open over the first pick, and closes back onto the value", async () => {
    vi.spyOn(api, "updateIssue").mockResolvedValue({
      ...CARD,
      labels: [BUG],
    });
    const getIssue = vi
      .spyOn(api, "getIssue")
      .mockResolvedValue({ ...CARD, labels: [BUG] });
    await mount();
    const value = screen.getByRole("button", { name: "Add labels" });
    fireEvent.click(value);
    const list = await screen.findByRole("listbox", { name: "Labels" });
    fireEvent.click(within(list).getByRole("option", { name: /bug/ }));
    await waitFor(() => expect(getIssue).toHaveBeenCalled());
    await waitFor(() => expect(value.textContent).toContain("bug"));
    // Still open, the focus still in it.
    const input = screen.getByRole("combobox", { name: "Filter labels" });
    expect(document.activeElement).toBe(input);

    fireEvent.keyDown(input, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("listbox")).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(value));
    expect(value.getAttribute("aria-labelledby")).toBeTruthy();
    expect(screen.getByRole("button", { name: /^Labels bug/ })).toBe(value);
  });
});

describe("the Latest spec heading", () => {
  it("jumps to the newest push event in the timeline", async () => {
    await mount({ spec: true });
    const section = await screen.findByTestId("spec-sidebar");
    const heading = section.querySelector("h2") as HTMLElement;

    const link = within(heading).getByRole("link");
    expect(link.getAttribute("href")).toContain(`#event-${PUSH_EVENT_ID}`);
    // The version rides inside the link, not beside it — the whole heading is
    // the target.
    expect(link.textContent).toContain("v2");
  });

  it("is plain text while no push has been read back", async () => {
    const client = seed({ spec: true });
    client.setQueryData(latestSpecPushQuery(SLUG, NUMBER).queryKey, null);
    const view = renderWithProviders(
      <LiveSidebar canDelete={true} trashed={false} />,
      client,
    );
    const section = await view.findByTestId("spec-sidebar");
    const heading = section.querySelector("h2") as HTMLElement;
    expect(within(heading).queryByRole("link")).toBeNull();
    expect(heading.textContent).toContain("Latest spec");
  });
});

describe("the sidebar's own reads (T-891)", () => {
  it("send one request each, however many parts of the sidebar read them", async () => {
    const client = testQueryClient();
    client.setQueryData(projectQuery(SLUG).queryKey, {
      id: 1,
      slug: SLUG,
      name: SLUG,
      description: "",
      created_at: "2026-01-01T00:00:00Z",
      viewer_role: "writer",
    });
    client.setQueryData(mutesQuery.queryKey, { issues: [], projects: [] });
    client.setQueryData(issueQuery(SLUG, NUMBER).queryKey, {
      ...CARD,
      spec_version: 2,
    });
    const reads = {
      attachments: vi.spyOn(api, "listAttachments").mockResolvedValue([]),
      metadata: vi
        .spyOn(api, "getIssueMetadata")
        .mockResolvedValue({ entries: [] }),
      spec: vi.spyOn(api, "getSpec").mockReturnValue(new Promise(() => {})),
    };
    const view = renderWithProviders(
      <LiveSidebar canDelete={true} trashed={false} />,
      client,
    );
    await view.findByTestId("issue-sidebar");
    await waitFor(() => {
      for (const spy of Object.values(reads)) expect(spy).toHaveBeenCalled();
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 50));
    });
    expect({
      attachments: reads.attachments.mock.calls.length,
      metadata: reads.metadata.mock.calls.length,
      spec: reads.spec.mock.calls.length,
    }).toEqual({ attachments: 1, metadata: 1, spec: 1 });
  });
});

describe("FieldValue (T-746)", () => {
  it("is named for its field first and its value after", () => {
    render(
      <SidebarSection name="status" title="Status">
        <FieldValue>Todo</FieldValue>
      </SidebarSection>,
    );
    const value = screen.getByRole("button", { name: "Status Todo" });
    expect(readPart(value, "button")?.variant).toBe("ghost");
  });

  it("draws a plus and the field's name when the field holds nothing (T-891)", () => {
    render(
      <SidebarSection name="labels" title="Labels" titleHidden>
        <FieldValue empty="Labels">never shown</FieldValue>
      </SidebarSection>,
    );
    const value = screen.getByRole("button", { name: "Add labels" });
    expect(value.textContent).toBe("Labels");
    expect(value.querySelector("svg.lucide-plus")).not.toBeNull();
    expect(look.on(value)).toMatchObject(look.words("text-muted-foreground"));
    for (const open of [false, true]) {
      value.setAttribute("aria-expanded", String(open));
      expect(look.on(value, { state: open ? "" : ":hover" })).toMatchObject(
        look.words("text-foreground"),
      );
    }
  });

  it("keeps a hidden heading for a screen reader, still naming the value", () => {
    render(
      <SidebarSection name="status" title="Status" titleHidden>
        <FieldValue>Todo</FieldValue>
      </SidebarSection>,
    );
    const heading = screen.getByRole("heading", { level: 2, name: "Status" });
    expect(heading.className).toContain("sr-only");
    expect(screen.getByRole("button", { name: "Status Todo" })).toBeTruthy();
  });

  it("stays the same element from empty to holding a value (T-891)", () => {
    const view = render(
      <SidebarSection name="labels" title="Labels" titleHidden>
        <FieldValue empty="Labels" />
      </SidebarSection>,
    );
    const before = screen.getByRole("button");
    view.rerender(
      <SidebarSection name="labels" title="Labels" titleHidden>
        <FieldValue>bug</FieldValue>
      </SidebarSection>,
    );
    const after = screen.getByRole("button", { name: "Labels bug" });
    expect(after).toBe(before);
  });

  it("takes its own name over the field's, for a row that is no value", () => {
    render(
      <SidebarSection name="blocks" title="Blocks">
        <FieldValue aria-label="Add a blocks entry">Add</FieldValue>
      </SidebarSection>,
    );
    expect(
      screen.getByRole("button", { name: "Add a blocks entry" }),
    ).toBeTruthy();
  });

  it("draws a read-only value in the same box, as no control", async () => {
    const { rerender } = render(
      <SidebarSection name="status" title="Status">
        <FieldValue readOnly>Todo</FieldValue>
      </SidebarSection>,
    );
    expect(screen.queryByRole("button")).toBeNull();
    const value = screen.getByText("Todo");
    expect(value.hasAttribute("data-field-value")).toBe(true);
    // Weighed with orz's button, whose edge and padding the other one has: a
    // value starts at one place whether or not it can be changed.
    const withButton = await todouLook({ orz: ["button"] });
    const insetOf = (el: Element) =>
      Object.entries(withButton.on(el)).filter(([name]) =>
        /^(?:padding-|border-.*-width$)/.test(name),
      );
    const still = insetOf(value);
    expect(still).toContainEqual(["border-left-width", "0"]);
    rerender(
      <SidebarSection name="status" title="Status">
        <FieldValue>Todo</FieldValue>
      </SidebarSection>,
    );
    expect(new Map(insetOf(screen.getByRole("button")))).toEqual(
      new Map(still),
    );
  });

  it("draws the status in its own colour, whether or not it can be changed (T-1085)", async () => {
    const colourOf = (el: HTMLElement) => [
      el.style.getPropertyValue("--todou-status"),
      look.on(el)["background-color"],
      look.on(el)["box-shadow"],
    ];
    const status = () =>
      sidebar().querySelector<HTMLElement>(
        '[data-sidebar-section="status"] [data-field-value]',
      ) as HTMLElement;
    const { view } = await mount();
    const changeable = colourOf(status());
    expect(changeable[0]).toBe(CARD.status.color);
    expect(changeable[1]).toContain("var(--todou-status)");
    view.unmount();
    await mount({ role: "reader" });
    expect(status().hasAttribute("data-readonly")).toBe(true);
    expect(colourOf(status())).toEqual(changeable);
  });

  // Said by a class of ours in any layer over orz's, a border's colour would
  // stand in place of the one orz draws under the pointer.
  it("leaves the edge of the button to orz", () => {
    render(
      <SidebarSection name="labels" title="Labels" titleHidden>
        <FieldValue empty="Labels" />
      </SidebarSection>,
    );
    const value = screen.getByRole("button");
    const plain = document.createElement("button");
    value.after(plain);
    for (const state of ["", ":hover", ":active"]) {
      const edgeOf = (el: Element) =>
        Object.entries(look.on(el, { state })).filter(([name]) =>
          /^border-.*(?:color|style|width)$/.test(name),
        );
      expect(edgeOf(plain)).not.toEqual([]);
      expect(edgeOf(value)).toEqual(edgeOf(plain));
    }
  });
});

describe("the sidebar of a card in the trash", () => {
  it("shows the status as text, keeps the bell, and offers nothing else", async () => {
    await mount({}, { trashed: true });
    // Labels and Assignees are empty on this card; Metadata too. Nothing to
    // show, and nothing to add in the trash.
    expect(sectionsOf()).toEqual(["status"]);
    const status = sidebar().querySelector(
      '[data-sidebar-section="status"]',
    ) as HTMLElement;
    expect(within(status).queryByRole("button")).toBeNull();
    expect(status.textContent).toContain(CARD.status.name);
    expect(
      screen.getByRole("button", { name: "Notifications: Notifying" }),
    ).toBeTruthy();
    expect(more()).toBeNull();
  });
});

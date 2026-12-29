import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fireEvent, waitFor, within } from "@testing-library/react";
import type { BlockRef, IssueListItem, TimelineEvent } from "@todou/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import { issueRefQuery } from "../src/api/issue-refs.ts";
import { api, projectQuery, useCan } from "../src/api/queries.ts";
import { BlockSection } from "../src/components/issue/blocks-section.tsx";
import { IssueRow } from "../src/components/issue/issue-row.tsx";
import { renderEvent } from "../src/components/timeline/event-row.tsx";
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

/** The elements in `root` that are set in monospace of their own. */
const monospace = (root: Element) =>
  [...root.querySelectorAll("*")].filter(
    (el) =>
      look.on(el)["font-family"] === look.words("font-mono")["font-family"],
  );

const blockRef = (over: Partial<BlockRef> = {}): BlockRef => ({
  edge_id: 5,
  project_id: 7,
  project: "p",
  number: 372,
  ref: "#372",
  hidden: false,
  cleared_at: null,
  blocker_deleted: false,
  blocked_closed: false,
  ...over,
});

const listItem = (over: Partial<IssueListItem> = {}): IssueListItem => ({
  id: 10,
  number: 1,
  title: "issue 1",
  body_preview: null,
  status: {
    id: 1,
    name: "Todo",
    category: "open",
    color: "#000000",
    position: 1,
    is_default: false,
    remind_once: false,
  },
  author: user,
  assignees: [],
  labels: [],
  created_at: "2026-09-11T00:00:00Z",
  updated_at: "2026-09-11T00:00:00Z",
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
  ...over,
});

/** A client whose `p` project answers `useCan(slug, "issue.block")`. */
function clientAs(role: "writer" | "reader") {
  const client = testQueryClient();
  client.setQueryData(projectQuery("p").queryKey, {
    id: 7,
    slug: "p",
    name: "P",
    description: "",
    created_at: "2026-09-01T00:00:00Z",
    viewer_role: role,
  });
  return client;
}

/** Both directions, as the sidebar lays them out. */
function BlocksSection({
  slug,
  issue,
  trashed,
}: {
  slug: string;
  issue: { number: number; blocked_by: BlockRef[]; blocks: BlockRef[] };
  trashed: boolean;
}) {
  const editable = useCan(slug, "issue.block") && !trashed;
  return (
    <>
      <BlockSection
        slug={slug}
        issueNumber={issue.number}
        direction="blocked_by"
        refs={issue.blocked_by}
        editable={editable}
      />
      <BlockSection
        slug={slug}
        issueNumber={issue.number}
        direction="blocks"
        refs={issue.blocks}
        editable={editable}
      />
    </>
  );
}

describe("BlocksSection (T-377)", () => {
  const issue = (
    over: Partial<{ blocked_by: BlockRef[]; blocks: BlockRef[] }>,
  ) => ({ number: 1, blocked_by: [], blocks: [], ...over });

  it("names an edge it can read and folds a cleared one behind a count (T-701)", async () => {
    const client = clientAs("writer");
    client.setQueryData(issueRefQuery("p", 372).queryKey, null);
    const view = renderWithProviders(
      <BlocksSection
        slug="p"
        issue={issue({
          blocked_by: [
            blockRef(),
            blockRef({
              edge_id: 6,
              number: 373,
              ref: "#373",
              cleared_at: "2026-09-12T00:00:00Z",
            }),
          ],
        })}
        trashed={false}
      />,
      client,
    );
    const section = await view.findByTestId("blocks-blocked_by");
    expect(section.textContent).toContain("#372");
    // A cleared edge is not listed until asked for: one line counts them,
    // and nothing on the card is struck through any more.
    expect(section.textContent).not.toContain("#373");
    const fold = within(section).getByRole("button", {
      name: "1 no longer blocking",
    });
    expect(fold.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(fold);
    expect(fold.getAttribute("aria-expanded")).toBe("true");
    expect(section.textContent).toContain("#373");
    expect(section.querySelectorAll(".line-through")).toHaveLength(0);
    // Each row's removal is orz's icon button, named for what it removes.
    const removes = within(section).getAllByRole("button", {
      name: "Remove this blocked by entry",
    });
    expect(removes).toHaveLength(2);
    for (const remove of removes) {
      expect(remove.getAttribute("data-slot")).toBe("button");
    }
  });

  it("leaves a card past its clear line one folded line under Blocks", async () => {
    const client = clientAs("reader");
    const cleared = (edge: number, number: number) =>
      blockRef({
        edge_id: edge,
        number,
        ref: `#${number}`,
        cleared_at: "2026-09-12T00:00:00Z",
      });
    const view = renderWithProviders(
      <BlocksSection
        slug="p"
        issue={issue({ blocks: [cleared(7, 380), cleared(8, 381)] })}
        trashed={false}
      />,
      client,
    );
    const section = await view.findByTestId("blocks-blocks");
    // The heading, and the one line: no rows, and no Add for a reader.
    expect(section.textContent).toBe("Blocks2 no longer blocked by this");
    expect(within(section).getAllByRole("button")).toHaveLength(1);
  });

  it("folds an edge whose blocked card is closed, in both directions (T-886)", async () => {
    const client = clientAs("reader");
    client.setQueryData(issueRefQuery("p", 380).queryKey, null);
    const closed = (edge: number, number: number) =>
      blockRef({
        edge_id: edge,
        number,
        ref: `#${number}`,
        blocked_closed: true,
      });
    const view = renderWithProviders(
      <BlocksSection
        slug="p"
        issue={issue({
          // On this side the closed card is this one, so every edge says so.
          blocked_by: [closed(5, 372), closed(6, 373)],
          blocks: [
            closed(7, 381),
            blockRef({ edge_id: 8, number: 380, ref: "#380" }),
          ],
        })}
        trashed={false}
      />,
      client,
    );
    const blocks = await view.findByTestId("blocks-blocks");
    expect(blocks.textContent).toBe("Blocks#3801 no longer blocked by this");
    const fold = within(blocks).getByRole("button", {
      name: "1 no longer blocked by this",
    });
    fireEvent.click(fold);
    expect(blocks.textContent).toContain("#381");

    const blockedBy = await view.findByTestId("blocks-blocked_by");
    expect(blockedBy.textContent).toBe("Blocked by2 no longer blocking");
  });

  it("draws the row's status under its link, from the lookup the link made", async () => {
    const client = clientAs("writer");
    client.setQueryData(
      issueRefQuery("p", 372).queryKey,
      listItem({
        number: 372,
        title: "the blocker",
        status: {
          id: 3,
          name: "In Progress",
          category: "open",
          color: "#0000ff",
          position: 2,
          is_default: false,
          remind_once: false,
        },
      }),
    );
    const view = renderWithProviders(
      <BlocksSection
        slug="p"
        issue={issue({ blocked_by: [blockRef()] })}
        trashed={false}
      />,
      client,
    );
    const section = await view.findByTestId("blocks-blocked_by");
    await waitFor(() => expect(section.textContent).toContain("In Progress"));
    const row = section.querySelector("li") as HTMLElement;
    const link = row.querySelector("a") as HTMLElement;
    expect(link.textContent).toContain("the blocker");
    // Under the link, not inside it: the row describes the card, and the
    // link's own name stays the card's.
    expect(link.textContent).not.toContain("In Progress");
    // By its name: the glyph is before the link, once (T-1222).
    expect(row.querySelectorAll(".todou-status-glyph")).toHaveLength(1);
    expect(link.querySelector(".todou-status-glyph")).not.toBeNull();
  });

  it("keeps no strikethrough anywhere in the section's source", () => {
    // The drawing T-701 retired: a column of crossed-out cards.
    for (const file of [
      "src/components/issue/blocks-section.tsx",
      "src/css/blocks-section.css",
    ]) {
      const source = readFileSync(resolve(process.cwd(), file), "utf8");
      expect(source).not.toMatch(/line-through/);
    }
  });

  it("keeps a redacted edge on the card without naming it", async () => {
    const view = renderWithProviders(
      <BlocksSection
        slug="p"
        issue={issue({
          blocked_by: [
            blockRef({
              project_id: null,
              project: null,
              number: null,
              ref: null,
              hidden: true,
            }),
          ],
        })}
        trashed={false}
      />,
      clientAs("writer"),
    );
    const section = await view.findByTestId("blocks-blocked_by");
    expect(section.textContent).toContain("a card you cannot see");
  });

  it("names a trashed blocker by its title, as the badge preview does (T-727)", async () => {
    const client = clientAs("writer");
    // What the reference batch answers for a card in the trash.
    client.setQueryData(issueRefQuery("p", 372).queryKey, null);
    const details = vi.spyOn(api, "getIssue").mockResolvedValue({
      ...listItem({ number: 372, title: "Trashed prerequisite" }),
      body: "",
      deleted_at: "2026-09-12T00:00:00Z",
    });
    const view = renderWithProviders(
      <BlocksSection
        slug="p"
        issue={issue({
          blocked_by: [blockRef({ blocker_deleted: true, ref: "P-372" })],
        })}
        trashed={false}
      />,
      client,
    );
    const section = await view.findByTestId("blocks-blocked_by");
    await waitFor(() =>
      expect(section.textContent).toContain("P-372 Trashed prerequisite"),
    );
    expect(section.textContent).toContain("(in the trash)");
    const link = section.querySelector("a[data-issue-link='372']");
    expect(link?.getAttribute("href")).toBe("/projects/p/issues/372");
    expect(monospace(link as Element).map((el) => el.textContent)).toEqual([
      "P-372",
    ]);
    // In the title's own text box, so it follows the last word of a wrapped
    // title instead of sitting beside the box's first line.
    expect(link?.nextElementSibling?.textContent?.trim()).toBe(
      "(in the trash)",
    );
    expect(details.mock.calls).toEqual([["p", 372]]);
  });

  it("sets a trashed blocker's ref in monospace before its title arrives (T-757)", async () => {
    const client = clientAs("writer");
    client.setQueryData(issueRefQuery("p", 372).queryKey, null);
    vi.spyOn(api, "getIssue").mockReturnValue(Promise.race([]));
    const view = renderWithProviders(
      <BlocksSection
        slug="p"
        issue={issue({
          blocked_by: [blockRef({ blocker_deleted: true, ref: "P-372" })],
        })}
        trashed={false}
      />,
      client,
    );
    const section = await view.findByTestId("blocks-blocked_by");
    const ref = await waitFor(() => {
      const [el] = monospace(section);
      expect(el).toBeDefined();
      return el;
    });
    expect(ref.textContent).toBe("P-372");
    expect(section.querySelector("a[data-issue-link='372']")).toBeNull();
  });

  it("reads a blocks entry through the reference batch even when this card is trashed", async () => {
    const client = clientAs("writer");
    client.setQueryData(issueRefQuery("p", 372).queryKey, {
      ...listItem({ number: 372, title: "Downstream card" }),
    });
    const details = vi.spyOn(api, "getIssue");
    const view = renderWithProviders(
      <BlocksSection
        slug="p"
        // Every edge out of a trashed card carries `blocker_deleted`; the card
        // at the other end of a blocks entry is not the one in the trash.
        issue={issue({ blocks: [blockRef({ blocker_deleted: true })] })}
        trashed={true}
      />,
      client,
    );
    const section = await view.findByTestId("blocks-blocks");
    await waitFor(() =>
      expect(section.textContent).toContain("Downstream card"),
    );
    expect(section.textContent).not.toContain("(in the trash)");
    expect(details).not.toHaveBeenCalled();
  });

  it("offers no editing to a reader, and none on a trashed card", async () => {
    const reader = renderWithProviders(
      <BlocksSection
        slug="p"
        issue={issue({ blocked_by: [blockRef()] })}
        trashed={false}
      />,
      clientAs("reader"),
    );
    // The heading triggers, by the names they actually carry: querying the
    // old /^Add$/ would pass here for the wrong reason — nothing answers to
    // it any more — and stop testing who may edit.
    await waitFor(() =>
      expect(reader.queryByRole("button", { name: /^Add a block/ })).toBeNull(),
    );

    const trashed = renderWithProviders(
      <BlocksSection
        slug="p"
        issue={issue({ blocked_by: [blockRef()] })}
        trashed={true}
      />,
      clientAs("writer"),
    );
    await trashed.findByTestId("blocks-blocked_by");
    expect(trashed.queryByRole("button", { name: /^Add a block/ })).toBeNull();
    expect(trashed.queryByRole("button", { name: /^Remove/ })).toBeNull();
  });

  it("sends the ref as typed", async () => {
    const add = vi
      .spyOn(api, "addIssueBlockedBy")
      .mockResolvedValue({ blocked_by: [] });
    const view = renderWithProviders(
      <BlocksSection
        slug="p"
        issue={issue({ blocked_by: [blockRef()] })}
        trashed={false}
      />,
      clientAs("writer"),
    );
    const opener = await view.findByRole("button", {
      name: "Add a blocked by entry",
    });
    fireEvent.click(opener);
    const input = await view.findByPlaceholderText("#12 or other-project#12");
    fireEvent.change(input, { target: { value: "other#31" } });
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => expect(add).toHaveBeenCalledWith("p", 1, "other#31"));
  });
});

describe("a block with nothing in it (T-891)", () => {
  const PLACEHOLDER = "#12 or other-project#12";
  const issue = (
    over: Partial<{ blocked_by: BlockRef[]; blocks: BlockRef[] }>,
  ) => ({
    number: 1,
    blocked_by: [],
    blocks: [],
    ...over,
  });

  function mountAdding(onPickerClose = vi.fn(), startAdding = true) {
    const view = renderWithProviders(
      <BlockSection
        slug="p"
        issueNumber={1}
        direction="blocked_by"
        refs={[]}
        editable={true}
        startAdding={startAdding}
        onPickerClose={onPickerClose}
      />,
      clientAs("writer"),
    );
    return { view, onPickerClose };
  }

  it("is not drawn, for a writer as much as a reader", async () => {
    const writer = renderWithProviders(
      <BlocksSection
        slug="p"
        issue={issue({ blocks: [blockRef()] })}
        trashed={false}
      />,
      clientAs("writer"),
    );
    // Blocks has an edge, so the sidebar has rendered; Blocked by has none.
    await writer.findByTestId("blocks-blocks");
    expect(writer.queryByTestId("blocks-blocked_by")).toBeNull();
    expect(
      writer.queryByRole("button", { name: "Add a blocked by entry" }),
    ).toBeNull();
  });

  it("stands, heading and Add, with its picker open while being added to", async () => {
    const { view } = mountAdding();
    const section = await view.findByTestId("blocks-blocked_by");
    expect(within(section).getByRole("heading", { level: 2 }).textContent).toBe(
      "Blocked by",
    );
    const opener = within(section).getByRole("button", {
      name: "Add a blocked by entry",
    });
    expect(opener.textContent).toBe("Add");
    const input = await view.findByPlaceholderText(PLACEHOLDER);
    await waitFor(() => expect(document.activeElement).toBe(input));
  });

  it("reports a pick once the write has landed and the picker closed", async () => {
    vi.spyOn(api, "addIssueBlockedBy").mockResolvedValue({ blocked_by: [] });
    const { view, onPickerClose } = mountAdding();
    const input = await view.findByPlaceholderText(PLACEHOLDER);
    fireEvent.change(input, { target: { value: "other#31" } });
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => expect(onPickerClose).toHaveBeenCalledTimes(1));
    expect(onPickerClose).toHaveBeenCalledWith(true);
    expect(view.queryByPlaceholderText(PLACEHOLDER)).toBeNull();
  });

  it("reports no pick when closed without one", async () => {
    const add = vi.spyOn(api, "addIssueBlockedBy");
    const { view, onPickerClose } = mountAdding();
    const input = await view.findByPlaceholderText(PLACEHOLDER);
    fireEvent.keyDown(input, { key: "Escape" });
    await waitFor(() => expect(onPickerClose).toHaveBeenCalledTimes(1));
    expect(onPickerClose).toHaveBeenCalledWith(false);
    expect(add).not.toHaveBeenCalled();
  });

  it("reports no pick when the write failed before it was closed", async () => {
    const add = vi
      .spyOn(api, "addIssueBlockedBy")
      .mockRejectedValue(new Error("not found"));
    const { view, onPickerClose } = mountAdding();
    const input = await view.findByPlaceholderText(PLACEHOLDER);
    fireEvent.change(input, { target: { value: "other#31" } });
    fireEvent.keyDown(input, { key: "Enter" });
    await waitFor(() => expect(add).toHaveBeenCalledTimes(1));
    // The picker stays for another try after a failure, so nothing yet; what
    // failed is said in it (T-1195).
    expect((await view.findByRole("alert")).textContent).toBe(
      "Couldn't add the block.not found",
    );
    expect(onPickerClose).not.toHaveBeenCalled();
    fireEvent.keyDown(view.getByPlaceholderText(PLACEHOLDER), {
      key: "Escape",
    });
    await waitFor(() => expect(onPickerClose).toHaveBeenCalledTimes(1));
    expect(onPickerClose).toHaveBeenCalledWith(false);
  });
});

describe("the blocked badge", () => {
  it("counts the unresolved edges and ignores the cleared ones", async () => {
    const view = renderWithProviders(
      <IssueRow
        slug="p"
        issue={listItem({
          blocked_by: [
            blockRef(),
            blockRef({ edge_id: 6, cleared_at: "2026-09-12T00:00:00Z" }),
          ],
        })}
      />,
    );
    await view.findByText("issue 1");
    const badge = view.getByTitle("waiting for 1 other issue");
    expect(badge.textContent).toContain("1");
    // Not the amber "waiting on you" pill: this card is waiting on somebody
    // else, and nothing the reader does to it now helps.
    expect(badge.className).not.toContain("amber");
  });

  it("stays away when every edge has cleared", async () => {
    const view = renderWithProviders(
      <IssueRow
        slug="p"
        issue={listItem({
          blocked_by: [blockRef({ cleared_at: "2026-09-12T00:00:00Z" })],
        })}
      />,
    );
    await view.findByText("issue 1");
    expect(view.queryByTitle(/waiting for/)).toBeNull();
  });
});

describe("block timeline rows", () => {
  const ctx = {
    slug: "p",
    issueNumber: 1,
    refConfig: { internalPrefix: null, autolinks: [] },
    slugEntries: [],
    slugOfProject: (id: number) => (id === 7 ? "p" : undefined),
    entities: {
      statusById: new Map(),
      labelById: new Map(),
      memberById: new Map(),
    },
  } as unknown as Parameters<typeof renderEvent>[1];

  const event = (
    event_type: TimelineEvent["event_type"],
    payload: Record<string, unknown>,
  ): TimelineEvent => ({
    type: "event",
    id: 1,
    event_type,
    actor: user,
    payload,
    created_at: "2026-09-12T00:00:00Z",
    agent_context: null,
  });

  it("tells the two ends of one edge apart by role", () => {
    expect(
      renderEvent(
        event("block_added", {
          edge_id: 1,
          role: "blocked",
          other_project_id: 7,
          other_number: 372,
        }),
        ctx,
      ).text,
    ).toBe("marked this blocked by p#372");
    expect(
      renderEvent(
        event("block_added", {
          edge_id: 1,
          role: "blocker",
          other_project_id: 7,
          other_number: 372,
        }),
        ctx,
      ).text,
    ).toBe("marked this a blocker of p#372");
  });

  it("renders the clearing and the re-block", () => {
    expect(
      renderEvent(
        event("block_cleared", {
          edge_id: 1,
          blocker_project_id: 7,
          blocker_number: 372,
        }),
        ctx,
      ).text,
    ).toBe("cleared the block by p#372");
    expect(
      renderEvent(
        event("block_reblocked", {
          edge_id: 1,
          blocker_project_id: 7,
          blocker_number: 372,
        }),
        ctx,
      ).text,
    ).toBe("re-applied the block by p#372");
  });

  it("keeps a redacted row and names nobody", () => {
    expect(
      renderEvent(
        event("block_cleared", {
          edge_id: 1,
          blocker_project_id: null,
          blocker_number: null,
        }),
        ctx,
      ).text,
    ).toBe("cleared the block by a card you cannot see");
  });
});

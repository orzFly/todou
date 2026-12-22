import { act, fireEvent, waitFor, within } from "@testing-library/react";
import type { BlockRef, IssueListItem, MePrefs } from "@todou/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import { prefsQuery } from "../src/api/prefs.ts";
import { api } from "../src/api/queries.ts";
import { referenceConfigQuery } from "../src/api/references.ts";
import { BlocksBadge } from "../src/components/issue/attention-badge.tsx";
import { IssueRow } from "../src/components/issue/issue-row.tsx";
import { BoardCardContent } from "../src/pages/board.tsx";
import { renderWithProviders, testQueryClient } from "./render.tsx";

afterEach(() => vi.restoreAllMocks());

const block = (
  number: number,
  overrides: Partial<BlockRef> = {},
): BlockRef => ({
  edge_id: number,
  project_id: 1,
  project: "todou",
  number,
  ref: `T-${number}`,
  hidden: false,
  cleared_at: null,
  blocker_deleted: false,
  blocked_closed: false,
  ...overrides,
});

const hiddenBlock = (edge: number, overrides: Partial<BlockRef> = {}) =>
  block(edge, {
    hidden: true,
    project_id: null,
    project: null,
    number: null,
    ref: null,
    ...overrides,
  });

const item = (number: number, title: string): IssueListItem => ({
  id: number,
  number,
  title,
  body_preview: null,
  status: {
    id: 1,
    name: "Next",
    category: "open",
    color: "#6b7280",
    position: 0,
    is_default: true,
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
  created_at: "2026-09-18T00:00:00Z",
  updated_at: "2026-09-18T00:00:00Z",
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

// Out of server order on purpose, and one of every kind: the count and the
// list have to come from the same filter, not from the array's length.
const blocking: BlockRef[] = [
  block(33, { cleared_at: "2026-09-17T00:00:00Z" }),
  block(31),
  block(34, { blocked_closed: true }),
  block(32, { project: "other", project_id: 2, ref: "OTHER-32" }),
  hiddenBlock(35),
];
const titles = new Map([
  [31, "Downstream card"],
  [32, "Cross-project downstream"],
  [33, "Cleared downstream"],
  [34, "Closed downstream"],
]);
const expectedRows = [
  { text: "T-31 Downstream card", href: "/projects/todou/issues/31" },
  {
    text: "other/OTHER-32 Cross-project downstream",
    href: "/projects/other/issues/32",
  },
  { text: "a card you cannot see", href: null },
];

/** Holds up others and nothing else: no label, assignee or other badge. */
const blocker: IssueListItem = { ...item(1, "Blocker"), blocks: blocking };

function setup(placement: MePrefs["ref_placement_board"] = "own_line") {
  const client = testQueryClient();
  client.setQueryData(prefsQuery.queryKey, {
    show_weak_unread: true,
    ref_placement_list: "before",
    ref_placement_board: placement,
    ref_placement_detail: "before",
    ref_placement_reference: "before",
    boxed_ref_links: true,
    truncate_ref_title: true,
    show_repeated_ref_title: false,
    open_external_links_in_new_tab: false,
    project_icon_fallback: "colorful_text",
    user_avatar_fallback: "monochrome_text",
    board_column_tint: "header",
    load_external_images: false,
    html_network_access: false,
  } satisfies MePrefs);
  for (const slug of ["todou", "other"]) {
    client.setQueryData(referenceConfigQuery(slug).queryKey, {
      format: { prefix: slug === "todou" ? "T" : "OTHER", history: [] },
      autolinks: [],
    });
  }
  const reads = vi
    .spyOn(api, "listIssues")
    .mockImplementation(async (_slug, params) => ({
      items: (Array.isArray(params?.numbers) ? params.numbers.map(Number) : [])
        .sort((a, b) => a - b)
        .map((number) => item(number, titles.get(number) ?? "Unexpected card")),
      next_cursor: null,
    }));
  const details = vi.spyOn(api, "getIssue");
  return { client, reads, details };
}

const hover = (el: Element) =>
  fireEvent.pointerOver(el, { pointerType: "mouse", bubbles: true });
const pause = (ms = 600) =>
  act(() => new Promise<void>((resolve) => setTimeout(resolve, ms)));
const cards = () =>
  document.querySelectorAll("[data-slot='hover-card-content']");
const opened = () =>
  waitFor(() => {
    expect(cards()).toHaveLength(1);
    return cards()[0] as HTMLElement;
  });
const BLOCKS = "span[title^='blocking']";
const PAUSED = "span[title^='waiting for']";
const badge = (root: ParentNode) =>
  waitFor(() => {
    const el = root.querySelector(BLOCKS);
    expect(el).not.toBeNull();
    return el as HTMLElement;
  });
const heading = (card: HTMLElement) => card.querySelector("p")?.textContent;
const rows = (card: HTMLElement) =>
  within(card)
    .getAllByRole("listitem")
    .map((row) => ({
      text: row.textContent,
      href: row.querySelector("a")?.getAttribute("href") ?? null,
    }));

const surfaces = (issue: IssueListItem) => ({
  row: (
    <ul>
      <IssueRow slug="todou" issue={issue} />
    </ul>
  ),
  board: <BoardCardContent slug="todou" issue={issue} />,
});

describe("blocks badge (T-886)", () => {
  it.each(["row", "board"] as const)(
    "W1 %s counts the edges still holding and lists exactly those",
    async (surface) => {
      const { client } = setup();
      const view = renderWithProviders(surfaces(blocker)[surface], client);
      const trigger = await badge(view.container);
      expect(trigger.textContent).toBe("3");
      expect(trigger.closest("a")).toBeNull();
      hover(trigger);
      const card = await opened();
      expect(heading(card)).toBe("Blocks");
      await waitFor(() => expect(rows(card)).toEqual(expectedRows));
      expect(rows(card)).toHaveLength(Number(trigger.textContent));
      expect(trigger.contains(card)).toBe(false);
    },
  );

  it.each(["row", "board"] as const)(
    "W2 %s names both badges for a screen reader, the same as their tooltip",
    async (surface) => {
      const { client } = setup();
      const both = { ...blocker, blocked_by: [block(40)] };
      const view = renderWithProviders(surfaces(both)[surface], client);
      const blocks = await view.findByRole("img", {
        name: "blocking 3 other issue(s)",
      });
      expect(blocks.getAttribute("title")).toBe("blocking 3 other issue(s)");
      const paused = view.getByRole("img", {
        name: "waiting for 1 other issue(s)",
      });
      expect(paused.getAttribute("title")).toBe("waiting for 1 other issue(s)");
    },
  );

  it.each(["row", "board"] as const)(
    "W3 %s puts the paused badge first and the blocks badge right after it",
    async (surface) => {
      const { client } = setup();
      const both = { ...blocker, blocked_by: [block(40)] };
      const view = renderWithProviders(surfaces(both)[surface], client);
      const blocks = await badge(view.container);
      const paused = view.container.querySelector(PAUSED) as HTMLElement;
      expect(paused).not.toBeNull();
      expect(paused.nextElementSibling).toBe(blocks);
    },
  );

  it.each(["row", "board"] as const)(
    "W8 %s draws the blocks badge exactly like the paused badge, not in warning (T-905)",
    async (surface) => {
      const { client } = setup();
      const both = { ...blocker, blocked_by: [block(40)] };
      const view = renderWithProviders(surfaces(both)[surface], client);
      const blocks = await badge(view.container);
      const paused = view.container.querySelector(PAUSED) as HTMLElement;
      expect(paused).not.toBeNull();
      expect(blocks.className).toBe(paused.className);
      expect(blocks.className).not.toContain("warning");
    },
  );

  it("W4 draws nothing when no edge holds, and nothing on a row that hides block badges", async () => {
    const { client } = setup();
    const view = renderWithProviders(
      <>
        <BlocksBadge
          slug="todou"
          blocks={[
            block(33, { cleared_at: "2026-09-17T00:00:00Z" }),
            block(34, { blocked_closed: true }),
            hiddenBlock(36, { blocked_closed: true }),
          ]}
        />
        <BlocksBadge slug="todou" blocks={[]} />
        <BlocksBadge slug="todou" blocks={undefined} />
        <ul>
          <IssueRow
            slug="todou"
            issue={{ ...blocker, blocked_by: [block(40)] }}
            blocked={false}
          />
        </ul>
      </>,
      client,
    );
    await view.findByText("Blocker");
    expect(view.container.querySelectorAll(BLOCKS)).toHaveLength(0);
    expect(view.container.querySelectorAll(PAUSED)).toHaveLength(0);
  });

  it.each(["before", "own_line", "after"] as const)(
    "W5 board keeps a lone blocks badge on the meta row with %s placement",
    async (placement) => {
      const { client } = setup(placement);
      const view = renderWithProviders(
        <BoardCardContent
          slug="todou"
          issue={{ ...blocker, blocks: [block(31)] }}
        />,
        client,
      );
      await view.findByText("Blocker");
      // Back on the meta row, after the dot and the ref (T-935).
      const meta = view.container.querySelector("[data-card-meta]");
      expect(meta).not.toBeNull();
      expect(meta?.querySelector(BLOCKS)?.textContent).toBe("1");
    },
  );

  it("W6 a trashed row names the cards it blocks by title, with no trash note", async () => {
    const { client, reads, details } = setup();
    // In the trash the card wears `blocker_deleted` on every edge it blocks:
    // that flag is about this card, not about the ones listed.
    const trashed: IssueListItem = {
      ...item(1, "Trashed blocker"),
      deleted_at: "2026-09-17T00:00:00Z",
      blocks: [
        block(31, { blocker_deleted: true }),
        block(32, {
          project: "other",
          project_id: 2,
          ref: "OTHER-32",
          blocker_deleted: true,
        }),
      ],
    };
    const view = renderWithProviders(
      <ul>
        <IssueRow slug="todou" issue={trashed} />
      </ul>,
      client,
    );
    hover(await badge(view.container));
    const card = await opened();
    await waitFor(() => expect(rows(card)).toEqual(expectedRows.slice(0, 2)));
    expect(card.textContent).not.toContain("(in the trash)");
    expect(
      reads.mock.calls.map(([slug, params]) => [slug, params?.numbers]),
    ).toEqual([
      ["todou", [31]],
      ["other", [32]],
    ]);
    await pause(100);
    expect(details).not.toHaveBeenCalled();
  });

  it.each(["row", "board"] as const)(
    "W7 %s of a closed card wears no paused badge",
    async (surface) => {
      const { client } = setup();
      const closed: IssueListItem = {
        ...item(1, "Closed card"),
        blocked_by: [
          block(40, { blocked_closed: true }),
          hiddenBlock(41, { blocked_closed: true }),
        ],
      };
      const view = renderWithProviders(surfaces(closed)[surface], client);
      await view.findByText("Closed card");
      expect(view.container.querySelectorAll(PAUSED)).toHaveLength(0);
    },
  );
});

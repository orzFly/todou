import { readPart } from "@orz/ui/names";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import {
  act,
  fireEvent,
  render,
  waitFor,
  within,
} from "@testing-library/react";
import type {
  BoardRefPlacement,
  IssueListItem,
  MemberRole,
  MePrefs,
  Project,
  ReferenceConfig,
  RefPlacement,
  Status,
} from "@todou/shared";
import { Suspense } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { boardColumnQuery } from "../src/api/board.ts";
import { prefsQuery } from "../src/api/prefs.ts";
import { api, projectQuery, statusesQuery } from "../src/api/queries.ts";
import { referenceConfigQuery } from "../src/api/references.ts";
import { IssueRow } from "../src/components/issue/issue-row.tsx";
import { BoardCardContent, BoardRoute } from "../src/pages/board.tsx";
import { columnMiddle, layOutColumns } from "./board-layout.ts";
import { partOf } from "./orz-part.ts";
import { renderWithProviders, testQueryClient } from "./render.tsx";
import { todouLook } from "./todou-look.ts";

const look = await todouLook({ orz: ["load-failure", "skeleton"] });

afterEach(() => vi.restoreAllMocks());

const issue = (
  open_questions: number,
  spec?: Pick<IssueListItem, "spec_version" | "spec_review_status">,
): IssueListItem => ({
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
  author: {
    id: 1,
    login: "user",
    display_name: "User",
    kind: "human",
    avatar_url: null,
    owner: null,
  },
  assignees: [],
  labels: [],
  created_at: "2026-08-11T00:00:00Z",
  updated_at: "2026-08-11T00:00:00Z",
  body_edited_at: null,
  open_questions,
  spec_version: spec?.spec_version ?? null,
  spec_review_status: spec?.spec_review_status ?? null,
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

const BUG = { id: 3, name: "bug", color: "#ef4444" };

/** A blocker edge that still holds; `cleared_at` set releases it. */
const edge = (number: number, cleared_at: string | null = null) => ({
  edge_id: number,
  project_id: 2,
  project: "other",
  number,
  ref: `OTHER-${number}`,
  hidden: false,
  cleared_at,
  blocker_deleted: false,
  blocked_closed: false,
});

/** True when `b` comes after `a` in document order. */
const precedes = (a: Element, b: Element) =>
  (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;

/* RouterProvider mounts asynchronously — wait for the title first. */
describe("BoardCardContent question badge", () => {
  it("shows the unanswered-question count when open_questions > 0", async () => {
    const view = renderWithProviders(
      <BoardCardContent slug="p" issue={issue(2)} />,
    );
    await view.findByText("issue 1");
    const badge = view.getByTitle("2 unanswered question(s)");
    expect(badge.textContent).toContain("2");
  });

  it("renders no badge when everything is answered", async () => {
    const view = renderWithProviders(
      <BoardCardContent slug="p" issue={issue(0)} />,
    );
    await view.findByText("issue 1");
    expect(view.queryByTitle(/unanswered/)).toBeNull();
  });
});

describe("BoardCardContent's cluster and meta row (T-935)", () => {
  const renderCard = async (item: IssueListItem) => {
    const view = renderWithProviders(
      <BoardCardContent slug="p" issue={item} />,
    );
    const title = await view.findByText("issue 1");
    const link = title.closest("a") as HTMLElement;
    // The first band: the cluster, floated ahead of the title link (T-954).
    const band = link.parentElement as HTMLElement;
    return {
      view,
      link,
      band,
      cluster: band.firstElementChild as HTMLElement,
      meta: view.container.querySelector("[data-card-meta]") as HTMLElement,
    };
  };

  it("has no signals row any more", async () => {
    const { view } = await renderCard({
      ...issue(2, { spec_version: 3, spec_review_status: "unreviewed" }),
      blocked_by: [edge(7)],
      blocks: [edge(8)],
    });
    expect(view.container.querySelector("[data-card-signals]")).toBeNull();
  });

  it("puts what waits on the reader, then the unread marker, in the cluster", async () => {
    const { view, cluster, link } = await renderCard({
      ...issue(2, { spec_version: 3, spec_review_status: "unreviewed" }),
      unread: true,
      unread_comments: 4,
    });
    expect(cluster.contains(link)).toBe(false);
    const parts = [...cluster.children];
    expect(parts[0]).toBe(view.getByTitle("2 unanswered question(s)"));
    expect(parts[1]).toBe(view.getByTitle("spec v3 is awaiting review"));
    expect(
      within(parts[2] as HTMLElement).getByRole("button", {
        name: "4 new comments — mark as read",
      }),
    ).toBeTruthy();
    // No mention on the board, and no blocks: those are the meta row's.
    expect(within(cluster).queryByTitle(/mentioned/)).toBeNull();
    expect(
      within(cluster).queryByRole("img", { name: /waiting for|blocking/ }),
    ).toBeNull();
  });

  it("draws no cluster for a read card with nothing waiting", async () => {
    const { cluster } = await renderCard(issue(0));
    expect(cluster.childElementCount).toBe(0);
    expect(cluster.classList).toContain("empty:hidden");
  });

  it("floats the cluster ahead of the title link, in a band that holds it (T-954)", async () => {
    const { band, cluster, link } = await renderCard({
      ...issue(0),
      unread: true,
      unread_comments: 1,
    });
    expect(band.classList).toContain("flow-root");
    expect(band.classList).not.toContain("flex");
    expect([...band.children]).toEqual([cluster, link]);
    // Floated, one line tall: only the first line gives way to it, with the
    // 6px the band's gap used to keep.
    for (const name of ["float-right", "ms-1.5", "h-lh", "items-center"]) {
      expect(cluster.classList).toContain(name);
    }
    expect(cluster.classList).not.toContain("shrink-0");
    expect(link.classList).toContain("block");
  });

  it("opens the meta row with the ref, the blocks after it", async () => {
    const { view, meta } = await renderCard({
      ...issue(0),
      blocked_by: [edge(7)],
      blocks: [edge(8)],
      labels: [BUG],
    });
    const parts = [...meta.children];
    expect(parts[0]?.textContent).toBe("#1");
    expect(parts[1]).toBe(
      view.getByRole("img", { name: "waiting for 1 other issue(s)" }),
    );
    expect(parts[2]).toBe(
      view.getByRole("img", { name: "blocking 1 other issue(s)" }),
    );
    expect(precedes(parts[2] as Element, view.getByText("bug"))).toBe(true);
  });

  it("draws no status dot: the column names the status (T-952)", async () => {
    const { view } = await renderCard({
      ...issue(0),
      blocked_by: [edge(7)],
      blocks: [edge(8)],
    });
    // No label, avatar or unread here: nothing on the card paints a colour
    // inline but a status's dot would.
    expect(
      [...view.container.querySelectorAll<HTMLElement>("[style]")].filter(
        (el) => el.style.backgroundColor !== "",
      ),
    ).toEqual([]);
  });

  it("does not draw blockers that no longer hold", async () => {
    const { view } = await renderCard({
      ...issue(0),
      blocked_by: [edge(7, "2026-08-12T00:00:00Z")],
      blocks: [edge(8, "2026-08-12T00:00:00Z")],
    });
    expect(view.queryByRole("img", { name: /waiting for/ })).toBeNull();
    expect(view.queryByRole("img", { name: /blocking/ })).toBeNull();
  });

  it("draws the unblocked button for a card the server says is unblocked", async () => {
    const { cluster } = await renderCard({
      ...issue(0),
      unread: true,
      unblocked: true,
    });
    expect(
      within(cluster).getByRole("button", { name: "unblocked — mark as read" }),
    ).toBeTruthy();
    expect(within(cluster).queryByTitle(/new activity/)).toBeNull();
  });
});

describe("BoardCardContent unread marker (T-46, T-77)", () => {
  it("marks a card with event-only activity with the dot, in the cluster", async () => {
    const view = renderWithProviders(
      <BoardCardContent slug="p" issue={{ ...issue(0), unread: true }} />,
    );
    const title = await view.findByText("issue 1");
    const dot = view.getByTitle("new activity since you last viewed");
    expect(title.contains(dot)).toBe(false);
    // Not floated over the card's corner any more (T-935).
    expect(dot.closest(".absolute")).toBeNull();
    expect(title.className).not.toMatch(/\bpr-\d/);
  });

  it("stays quiet when the card is read", async () => {
    const view = renderWithProviders(
      <BoardCardContent slug="p" issue={issue(0)} />,
    );
    await view.findByText("issue 1");
    expect(view.queryByTitle("new activity since you last viewed")).toBeNull();
  });

  it("shows the comment-count badge, capped", async () => {
    const view = renderWithProviders(
      <BoardCardContent
        slug="p"
        issue={{ ...issue(0), unread: true, unread_comments: 127 }}
      />,
    );
    await view.findByText("issue 1");
    const badge = view.getByTitle("127 new comments since you last viewed");
    expect(badge.textContent).toBe("99+");
    expect(badge.getAttribute("data-slot")).toBe("badge");
  });

  it("clears the marker in place from the mark-read button (T-81)", async () => {
    const spy = vi.spyOn(api, "markIssueRead").mockResolvedValue(undefined);
    const view = renderWithProviders(
      <BoardCardContent
        slug="p"
        issue={{ ...issue(0), unread: true, unread_comments: 2 }}
      />,
    );
    await view.findByText("issue 1");
    fireEvent.click(view.getByRole("button", { name: /mark as read/i }));
    await waitFor(() =>
      expect(
        view.queryByTitle("2 new comments since you last viewed"),
      ).toBeNull(),
    );
    expect(spy).toHaveBeenCalledWith("p", 1, {});
  });

  it("offers no mark-read button on a read card", async () => {
    const view = renderWithProviders(
      <BoardCardContent slug="p" issue={issue(0)} />,
    );
    await view.findByText("issue 1");
    expect(view.queryByRole("button", { name: /mark as read/i })).toBeNull();
  });
});

describe("BoardCardContent ref placement (T-153, T-157)", () => {
  const client = (board: BoardRefPlacement, list: RefPlacement = "before") => {
    const c = testQueryClient();
    c.setQueryData(referenceConfigQuery("p").queryKey, {
      format: { prefix: "T", history: [] },
      autolinks: [],
    } satisfies ReferenceConfig);
    c.setQueryData(prefsQuery.queryKey, {
      show_weak_unread: true,
      ref_placement_list: list,
      ref_placement_board: board,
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
    return c;
  };

  const renderCard = async (
    board: BoardRefPlacement,
    openQuestions = 0,
    extra: Partial<IssueListItem> = {},
  ) => {
    const { container } = renderWithProviders(
      <BoardCardContent
        slug="p"
        issue={{ ...issue(openQuestions), ...extra }}
      />,
      client(board),
    );
    const view = within(container);
    const title = await view.findByText("issue 1");
    return { container, view, title, ref: view.getByText("T-1") };
  };

  /** What stands over the title where the ref has a line of its own. */
  const headOf = (title: HTMLElement) =>
    title.closest("a")?.parentElement as HTMLElement;

  it("opens the card with the ref on a line of its own when set to own_line (T-1085)", async () => {
    const { container, title, ref } = await renderCard("own_line");
    expect(title.contains(ref)).toBe(false);
    expect(precedes(ref, title)).toBe(true);
    const head = headOf(title);
    expect(head.firstElementChild).toBe(ref);
    // Two columns, the ref's and the far end's, and the title under both.
    expect(look.on(head)).toMatchObject(
      look.words("grid grid-cols-[auto_minmax(0,1fr)] items-center"),
    );
    expect(look.on(title.closest("a") as Element)).toMatchObject(
      look.words("col-span-full"),
    );
    // Its own line, so the bare card has no meta row for it to be in.
    expect(container.querySelector("[data-card-meta]")).toBeNull();
  });

  it("puts what waits and the people at the end of that line, over the title (T-1085)", async () => {
    const { container, view, title, ref } = await renderCard("own_line", 2, {
      labels: [BUG],
      unread: true,
      unread_comments: 3,
      assignees: [issue(0).author],
    });
    const cluster = headOf(title).children[1] as HTMLElement;
    expect(precedes(ref, cluster)).toBe(true);
    expect(precedes(cluster, title)).toBe(true);
    expect(look.on(cluster)).toMatchObject(look.words("justify-end"));
    // The people push nothing away here, as they do on the meta row.
    expect(
      look.on(cluster.querySelector(".todou-board-card-assignees") as Element),
    ).toMatchObject(look.words("ml-0"));
    expect(cluster.classList).not.toContain("float-right");
    const person = view.getByLabelText("User").closest("a") as Element;
    const parts = [
      view.getByTitle("2 unanswered question(s)"),
      view.getByRole("button", { name: "3 new comments — mark as read" }),
      person,
    ];
    for (const part of parts) expect(cluster.contains(part)).toBe(true);
    expect(precedes(parts[0] as Element, parts[1] as Element)).toBe(true);
    expect(precedes(parts[1] as Element, person)).toBe(true);
    // The labels are all that is left under the title.
    const meta = container.querySelector("[data-card-meta]") as Element;
    expect(precedes(title, meta)).toBe(true);
    expect(meta.textContent).toBe("bug");
    expect(meta.contains(person)).toBe(false);
  });

  it("keeps the people on the meta row in the other two places", async () => {
    for (const placement of ["after", "before"] as const) {
      const { container, view, title } = await renderCard(placement, 0, {
        assignees: [issue(0).author],
      });
      const person = view.getByLabelText("User");
      const meta = container.querySelector("[data-card-meta]") as Element;
      expect(meta.contains(person)).toBe(true);
      expect(precedes(title, person)).toBe(true);
      expect(headOf(title).classList).toContain("flow-root");
    }
  });

  it("carries the ref inside the title link when set to before", async () => {
    const { title, ref } = await renderCard("before");
    expect(ref.parentElement).toBe(title);
    // As tall as the title's line and top-aligned in it, so it is centred
    // there rather than sat on the title's baseline (T-954).
    expect(look.on(ref)["line-height"]).toBe("1lh");
    expect(ref.classList).toContain("align-top");
  });

  it("leaves the title's line height to the title in the other two places", async () => {
    for (const placement of ["own_line", "after"] as const) {
      const { ref } = await renderCard(placement);
      expect(look.on(ref)["line-height"]).not.toBe("1lh");
      expect(ref.classList).not.toContain("align-top");
    }
  });

  it("keeps the ref on the meta row when set to after", async () => {
    const { container, title, ref } = await renderCard("after");
    expect(title.contains(ref)).toBe(false);
    expect(precedes(title, ref)).toBe(true);
    expect(container.querySelector("[data-card-meta]")?.contains(ref)).toBe(
      true,
    );
  });

  it("leads the meta row with the ref, ahead of the labels (T-915)", async () => {
    const { container, view, ref } = await renderCard("after", 2, {
      labels: [BUG],
    });
    const meta = container.querySelector("[data-card-meta]") as Element;
    expect(meta.firstElementChild).toBe(ref);
    expect(precedes(ref, view.getByText("bug"))).toBe(true);
  });

  it("drops the emptied meta row rather than leaving its margin behind (T-952)", async () => {
    for (const placement of ["own_line", "before"] as const) {
      const { container } = await renderCard(placement);
      expect(container.querySelector("[data-card-meta]")).toBeNull();
    }
  });

  it("keeps the meta row for a card held up by a blocker that still holds", async () => {
    const { container } = await renderCard("own_line", 0, {
      blocked_by: [edge(7)],
    });
    expect(container.querySelector("[data-card-meta]")).not.toBeNull();
  });

  it("keeps it for a card holding another up, and drops it once every edge has cleared", async () => {
    const holding = await renderCard("own_line", 0, { blocks: [edge(8)] });
    expect(holding.container.querySelector("[data-card-meta]")).not.toBeNull();
    const cleared = await renderCard("own_line", 0, {
      blocked_by: [edge(7, "2026-08-12T00:00:00Z")],
      blocks: [edge(8, "2026-08-12T00:00:00Z")],
    });
    expect(cleared.container.querySelector("[data-card-meta]")).toBeNull();
  });

  it("reads its own surface's key, not the list's (T-157)", async () => {
    const { container } = renderWithProviders(
      <>
        <BoardCardContent slug="p" issue={issue(0)} />
        <ul>
          <IssueRow slug="p" issue={issue(0)} />
        </ul>
      </>,
      client("own_line", "before"),
    );
    const view = within(container);
    await view.findAllByText("issue 1");
    const [card, row] = view.getAllByText("T-1");
    // The board's own line: over the title, outside its link.
    expect(card?.className).toContain("todou-board-card-ref");
    expect(card?.closest("a")).toBeNull();
    // The list's before: inside its title link.
    expect(row?.closest("a")).not.toBeNull();
  });
});

/**
 * happy-dom has no layout engine and loads no Tailwind, so the rule "no text
 * draws outside its own box" can only be pinned here by the classes that carry
 * it; the widths themselves were measured in a browser (T-303).
 */
describe("board contains long tokens (T-303)", () => {
  const LONG_TITLE = "CLAUDE_CODE_DISABLE_BG_SHELL_PRESSURE_REAP=1";
  const LONG_STATUS = "AwaitingUpstreamDependencyResolutionAndSignOff123";

  it("lets a title with no break point wrap inside the card", async () => {
    const view = renderWithProviders(
      <BoardCardContent slug="p" issue={{ ...issue(0), title: LONG_TITLE }} />,
    );
    const title = await view.findByText(LONG_TITLE);
    expect(title.className).toContain("wrap-anywhere");
  });

  it("clips the meta row rather than letting a chip draw past the card", async () => {
    const view = renderWithProviders(
      <BoardCardContent slug="p" issue={{ ...issue(0), labels: [BUG] }} />,
    );
    await view.findByText("issue 1");
    const meta = view.container.querySelector("[data-card-meta]");
    expect(meta).not.toBeNull();
    expect((meta as Element).className).toContain("overflow-hidden");
  });

  it("truncates a long status name without squeezing its neighbours", async () => {
    const statuses: Status[] = [
      {
        id: 1,
        name: "Todo",
        category: "open",
        color: "#123456",
        position: 1,
        is_default: true,
        remind_once: false,
      },
      {
        id: 2,
        name: LONG_STATUS,
        category: "open",
        color: "#a855f7",
        position: 2,
        is_default: false,
        remind_once: false,
      },
    ];
    const client = testQueryClient();
    client.setQueryData(statusesQuery("p").queryKey, statuses);
    for (const status of statuses) {
      client.setQueryData(boardColumnQuery("p", status.id).queryKey, {
        items: [],
        next_cursor: null,
      });
    }
    client.setQueryData(referenceConfigQuery("p").queryKey, {
      format: { prefix: "T", history: [] },
      autolinks: [],
    } satisfies ReferenceConfig);

    // BoardRoute reads its params strictly from "/authed/projects/$slug", so
    // the shim tree needs that same pathless "authed" id.
    const rootRoute = createRootRoute();
    const authedRoute = createRoute({
      getParentRoute: () => rootRoute,
      id: "authed",
    });
    const projectRoute = createRoute({
      getParentRoute: () => authedRoute,
      path: "/projects/$slug",
    });
    const boardRoute = createRoute({
      getParentRoute: () => projectRoute,
      path: "board",
      component: () => (
        <Suspense fallback={<div>loading board</div>}>
          <BoardRoute />
        </Suspense>
      ),
    });
    const issueRoute = createRoute({
      getParentRoute: () => projectRoute,
      path: "issues/$number",
      component: () => <div>issue</div>,
    });
    const router = createRouter({
      routeTree: rootRoute.addChildren([
        authedRoute.addChildren([
          projectRoute.addChildren([boardRoute, issueRoute]),
        ]),
      ]),
      history: createMemoryHistory({ initialEntries: ["/projects/p/board"] }),
    });
    const view = render(
      <QueryClientProvider client={client}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    );

    const name = await view.findByText(LONG_STATUS);
    // The column's heading (T-797).
    expect(name.tagName).toBe("H2");
    const header = name.parentElement as HTMLElement;
    // The count arrives with the column's answer; orz's button to fold the
    // column closes the row (T-915).
    await waitFor(() => expect(header.children).toHaveLength(4));
    const [dot, , count, fold] = [...header.children] as HTMLElement[];
    expect(fold?.getAttribute("aria-label")).toBe(`Fold ${LONG_STATUS}`);
    expect(name.className).toContain("truncate");
    expect(name.className).toContain("min-w-0");
    // Truncating the name alone would hand the shortfall to its neighbours,
    // and the count is the one that visibly collapses.
    for (const sibling of [dot, count]) {
      expect(sibling?.className).toContain("shrink-0");
    }
    // The fold holds its width through Button's own look, which sets
    // flex-shrink: 0 on every button, not through a class of ours.
    expect(readPart(fold as HTMLElement, "button")).not.toBeNull();
    // The category is the column's business, not its header's (T-797).
    expect(header.textContent).not.toMatch(/open|closed/);
  });
});

/**
 * As in the block above, happy-dom can only pin the classes down: the meta row
 * clips, and the live dot with its ring reaches 4px past the avatar, above it
 * and at its right (T-540). The row has the room; the assignees keep none of
 * their own, as they did for the bot badge that an agent's hexagon took the
 * place of (T-361, T-1085). `badge-clip` in browser-layout-smoke measures it.
 */
describe("board reserves room for the live dot (T-361, T-540, T-1085)", () => {
  const agent = {
    id: 2,
    login: "claude-agent",
    display_name: "Claude Agent",
    kind: "machine" as const,
    avatar_url: null,
    owner: { id: 1, login: "user" },
  };

  it("pads the meta row around the avatars, by as much as the dot reaches out", async () => {
    const view = renderWithProviders(
      <BoardCardContent slug="p" issue={{ ...issue(0), assignees: [agent] }} />,
    );
    await view.findByText("issue 1");
    const meta = view.container.querySelector("[data-card-meta]") as Element;
    expect(look.on(meta)).toMatchObject(look.words("py-1 pr-1 -mr-1"));
    const assignees = meta.querySelector(
      ".todou-board-card-assignees",
    ) as Element;
    expect(look.on(assignees)).toMatchObject({ "padding-right": "0" });
    const face = assignees.querySelector(".todou-user-avatar") as Element;
    expect(partOf(face, "avatar").shape).toBe("hexagon");
    expect(assignees.querySelector(".lucide-bot")).toBeNull();
    expect(
      within(assignees as HTMLElement).getByLabelText("agent"),
    ).toBeTruthy();
  });

  /**
   * What clips a focus ring, measured in a browser by walking the board with
   * Tab: a ring reaches 4px out, 2px off what it is round and 2px wide, and the
   * people's 2px. A card's box hangs 4px over its corner, so the list has to
   * have 8px around a card, of which the lane's edge is 5px off.
   */
  it("leaves room for the focus ring where a lane and the meta row clip (T-1085)", async () => {
    const lane = look.of("ul.todou-board-cards");
    expect(lane).toMatchObject(look.words("-mx-0.75 -mt-0.5 px-2 pt-2"));
    const view = renderWithProviders(
      <BoardCardContent slug="p" issue={{ ...issue(0), assignees: [agent] }} />,
    );
    await view.findByText("issue 1");
    const meta = view.container.querySelector("[data-card-meta]") as Element;
    expect(look.on(meta)).toMatchObject(
      look.words("-ml-0.5 pl-0.5 -mr-1 pr-1"),
    );
  });

  it("draws a card to come as a block on the lane's floor (T-1085)", () => {
    expect(look.of(".todou-board-loading .orz-skeleton")).toMatchObject(
      look.words("rounded-control bg-card shadow-raised"),
    );
    // As far apart as orz's `BoardCards` sets the cards.
    expect(look.of(".todou-board-loading")["row-gap"]).toBe(
      look.words("gap-1.75")["row-gap"],
    );
  });

  it("writes a failure on a block, not in red on the lane's floor (T-1085)", () => {
    for (const failure of [
      ".todou-board-failure",
      ".todou-board-more .orz-load-failure",
    ]) {
      expect(look.of(failure)).toMatchObject(
        look.words("rounded-control bg-card"),
      );
    }
  });

  // A face fills its box to the edge, where the icon beside it does not.
  it("keeps the icon that assigns off the first face (T-1085)", () => {
    expect(
      look.of(".todou-board-card-assignees > .todou-meta-edit"),
    ).toMatchObject(look.words("mr-0.5"));
  });

  it("draws no assignee cell where nobody is on the card and none can be put on it", async () => {
    const view = renderWithProviders(
      <BoardCardContent slug="p" issue={issue(2)} />,
    );
    await view.findByText("issue 1");
    expect(view.container.querySelector("[data-card-meta]")).not.toBeNull();
    expect(
      view.container.querySelector(".todou-board-card-assignees"),
    ).toBeNull();
  });

  it("cuts a label's scope out of a card, for the eye alone (T-1085)", async () => {
    const view = renderWithProviders(
      <div className="orz-board-card">
        <BoardCardContent
          slug="p"
          issue={{ ...issue(0), labels: [{ ...BUG, name: "area:web" }] }}
        />
      </div>,
    );
    const scope = await view.findByText(/^area/);
    expect(look.on(scope)).toMatchObject(look.words("sr-only"));
  });
});

describe("BoardCardContent spec badge (T-53)", () => {
  it("shows the awaiting-review badge for an unreviewed spec", async () => {
    const view = renderWithProviders(
      <BoardCardContent
        slug="p"
        issue={issue(0, { spec_version: 3, spec_review_status: "unreviewed" })}
      />,
    );
    await view.findByText("issue 1");
    const badge = view.getByTitle("spec v3 is awaiting review");
    expect(badge.textContent).toContain("spec");
  });

  it("stays quiet once reviewed or without a spec", async () => {
    const reviewed = renderWithProviders(
      <BoardCardContent
        slug="p"
        issue={issue(0, { spec_version: 3, spec_review_status: "approved" })}
      />,
    );
    await reviewed.findByText("issue 1");
    expect(reviewed.queryByTitle(/awaiting review/)).toBeNull();

    const noSpec = renderWithProviders(
      <BoardCardContent slug="p" issue={issue(0)} />,
    );
    await noSpec.findByText("issue 1");
    expect(noSpec.queryByTitle(/awaiting review/)).toBeNull();
  });
});

describe("BoardCardContent in a status that reminds once (T-1001)", () => {
  const waiting = (reminded: boolean): IssueListItem => ({
    ...issue(1, { spec_version: 2, spec_review_status: "unreviewed" }),
    status: {
      id: 2,
      name: "Backlog",
      category: "open",
      color: "#9ca3af",
      position: 0,
      is_default: false,
      remind_once: true,
    },
    unread: true,
    spec_review_reminded: reminded,
    questions_reminded: reminded,
  });

  it("draws the question and the spec secondary once they have reminded", async () => {
    const view = renderWithProviders(
      <BoardCardContent slug="p" issue={waiting(true)} />,
    );
    await view.findByText("issue 1");
    for (const badge of [
      view.getByTitle("1 unanswered question(s)"),
      view.getByTitle("spec v2 is awaiting review"),
    ]) {
      expect(partOf(badge, "badge").variant).toBe("secondary");
      expect(partOf(badge, "badge").intent).toBeUndefined();
    }
  });

  it("keeps the dot with weak unread hidden only while a reminder is due", async () => {
    const client = testQueryClient();
    client.setQueryData(["me-prefs"], { show_weak_unread: false });
    const due = renderWithProviders(
      <BoardCardContent slug="p" issue={waiting(false)} />,
      client,
    );
    await due.findByText("issue 1");
    expect(
      due.getByRole("button", { name: "new activity — mark as read" }),
    ).toBeTruthy();
    expect(
      partOf(due.getByTitle("spec v2 is awaiting review"), "badge").intent,
    ).toBe("warning");
    due.unmount();

    const given = renderWithProviders(
      <BoardCardContent slug="p" issue={waiting(true)} />,
      client,
    );
    await given.findByText("issue 1");
    expect(given.queryByRole("button", { name: /mark as read/ })).toBeNull();
  });
});

describe("BoardCardContent by what the reader may do (T-1094)", () => {
  const item: IssueListItem = {
    ...issue(1, { spec_version: 2, spec_review_status: "unreviewed" }),
    status: { ...issue(0).status, remind_once: true },
    unread: true,
  };
  const cardFor = async (viewerRole?: MemberRole) => {
    const client = testQueryClient();
    client.setQueryData(["me-prefs"], { show_weak_unread: false });
    const view = renderWithProviders(
      <BoardCardContent
        slug="p"
        issue={item}
        edit={{
          slug: "p",
          allLabels: [],
          members: [],
          canTriage: false,
          viewerRole,
        }}
      />,
      client,
    );
    await view.findByText("issue 1");
    return {
      view,
      badges: [
        view.getByTitle("1 unanswered question(s)"),
        view.getByTitle("spec v2 is awaiting review"),
      ].map((badge) => partOf(badge, "badge")),
    };
  };

  it.each(["guest", "reader", "reporter"] as const)(
    "draws both secondary and no reminder for a %s",
    async (role) => {
      const { view, badges } = await cardFor(role);
      for (const badge of badges) {
        expect(badge.variant).toBe("secondary");
        expect(badge.intent).toBeUndefined();
      }
      expect(view.queryByRole("button", { name: /mark as read/ })).toBeNull();
    },
  );

  it.each(["writer", "admin", undefined] as const)(
    "keeps both warning, with the reminder, for %s",
    async (role) => {
      const { view, badges } = await cardFor(role);
      for (const badge of badges) expect(badge.intent).toBe("warning");
      expect(
        view.getByRole("button", { name: "new activity — mark as read" }),
      ).toBeTruthy();
    },
  );
});

describe.each(["board", "list"] as const)(
  "question links on %s (T-436)",
  (surface) => {
    const renderIssue = (count = 2) => {
      const item: IssueListItem = {
        ...issue(count, {
          spec_version: 3,
          spec_review_status: "unreviewed",
        }),
        blocked_by: [
          {
            edge_id: 7,
            project_id: 2,
            project: "other",
            number: 7,
            ref: "OTHER-7",
            hidden: false,
            cleared_at: null,
            blocker_deleted: false,
            blocked_closed: false,
          },
        ],
      };
      return renderWithProviders(
        surface === "board" ? (
          <BoardCardContent slug="p" issue={item} />
        ) : (
          <ul>
            <IssueRow slug="p" issue={item} from="list" />
          </ul>
        ),
      );
    };

    it("C1 C3 exposes the complete name and href with only the icon hidden", async () => {
      const view = renderIssue();
      const link = await view.findByRole("link", {
        name: "2 unanswered question(s)",
      });
      expect(link.tagName).toBe("A");
      expect(link.getAttribute("href")).toBe(
        "/projects/p/issues/1#unanswered-questions",
      );
      expect(link.closest('[aria-hidden="true"]')).toBeNull();
      // The link is the badge itself, orz's Badge drawn as an anchor (T-910).
      expect(link.getAttribute("title")).toBe("2 unanswered question(s)");
      expect(link.getAttribute("data-slot")).toBe("badge");
      expect(link.textContent).toBe("2");
      expect(link.querySelector("svg")?.getAttribute("aria-hidden")).toBe(
        "true",
      );
      expect(link.querySelectorAll('[aria-hidden="true"]')).toHaveLength(1);
      // Native Tab/Enter and the outline's geometry are checked in the browser.
      expect(link.tabIndex).toBe(0);
      link.focus();
      expect(document.activeElement).toBe(link);
    });

    it("C1 navigates a plain click to the issue's question hash", async () => {
      const view = renderIssue();
      fireEvent.click(
        await view.findByRole("link", { name: "2 unanswered question(s)" }),
      );
      await waitFor(() => {
        expect(view.router.state.location.pathname).toBe(
          "/projects/p/issues/1",
        );
        expect(view.router.state.location.hash).toBe("unanswered-questions");
      });
      // The collection rides the click, never the href (T-963).
      expect(view.router.state.location.search).toEqual({ from: surface });
    });

    it.each([
      { gesture: "meta-click", type: "click", init: { metaKey: true } },
      { gesture: "ctrl-click", type: "click", init: { ctrlKey: true } },
      { gesture: "shift-click", type: "click", init: { shiftKey: true } },
      { gesture: "alt-click", type: "click", init: { altKey: true } },
      { gesture: "middle click", type: "click", init: { button: 1 } },
      { gesture: "middle auxclick", type: "auxclick", init: { button: 1 } },
      { gesture: "context menu", type: "contextmenu", init: { button: 2 } },
    ])("C1 preserves native $gesture", async ({ type, init }) => {
      const view = renderIssue();
      const link = await view.findByRole("link", {
        name: "2 unanswered question(s)",
      });
      const href = "/projects/p/issues/1#unanswered-questions";
      expect(link.getAttribute("href")).toBe(href);
      const event = new MouseEvent(type, {
        bubbles: true,
        cancelable: true,
        ...init,
      });
      await act(async () => {
        fireEvent(link, event);
      });
      expect(event.defaultPrevented).toBe(false);
      expect(view.router.state.location.pathname).toBe("/");
      expect(view.router.state.location.hash).toBe("");
      expect(link.getAttribute("href")).toBe(href);
    });

    it("C2 keeps question, spec and blocked badges outside the real title anchor", async () => {
      const view = renderIssue();
      const question = await view.findByRole("link", {
        name: "2 unanswered question(s)",
      });
      const title = view.getByRole("link", { name: /issue 1/ });
      const spec = view.getByRole("link", { name: "spec" });
      const blocked = view.getByTitle("waiting for 1 other issue(s)");
      expect(title.getAttribute("href")).toBe("/projects/p/issues/1");
      expect(spec.getAttribute("href")).toBe("/projects/p/issues/1/spec");
      expect(view.container.querySelectorAll("a a")).toHaveLength(0);
      for (const badge of [question, spec, blocked]) {
        expect(title.contains(badge)).toBe(false);
        expect(badge.parentElement?.closest("a")).toBeNull();
      }
      expect(question.contains(spec)).toBe(false);
      expect(question.contains(blocked)).toBe(false);
      expect(blocked.closest("a")).toBeNull();
    });

    it("C4 hides zero questions while preserving spec and blocked badges", async () => {
      const view = renderIssue(0);
      await view.findByRole("link", { name: /issue 1/ });
      expect(
        view.queryByRole("link", { name: /unanswered question/ }),
      ).toBeNull();
      expect(view.queryByTitle(/unanswered question/)).toBeNull();
      expect(
        view.getByRole("link", { name: "spec" }).getAttribute("href"),
      ).toBe("/projects/p/issues/1/spec");
      expect(view.getByTitle("waiting for 1 other issue(s)")).toBeTruthy();
    });

    it("C4 does not request questions on render, hover or focus", async () => {
      const questions = vi
        .spyOn(api, "getIssueQuestions")
        .mockResolvedValue({ items: [], open: 0 });
      const view = renderIssue();
      const link = await view.findByRole("link", {
        name: "2 unanswered question(s)",
      });
      await act(async () => {
        fireEvent.mouseEnter(link);
        fireEvent.focusIn(link);
      });
      expect(questions).not.toHaveBeenCalled();
    });

    it("C14 preserves the blocked preview and its target beside the question link", async () => {
      vi.spyOn(api, "listIssues").mockResolvedValue({
        items: [{ ...issue(0), id: 70, number: 7, title: "Prerequisite" }],
        next_cursor: null,
      });
      const view = renderIssue();
      const question = await view.findByRole("link", {
        name: "2 unanswered question(s)",
      });
      const trigger = view.getByTitle("waiting for 1 other issue(s)");
      fireEvent.pointerOver(trigger, { pointerType: "mouse", bubbles: true });
      const target = await view.findByRole("link", { name: /Prerequisite/ });
      expect(target.getAttribute("href")).toBe("/projects/other/issues/7");
      const popup = target.closest("[data-slot='hover-card-content']");
      expect(popup).not.toBeNull();
      expect(question.contains(popup)).toBe(false);
      expect(popup?.closest("a")).toBeNull();
      expect(target.parentElement?.closest("a")).toBeNull();
      expect(document.querySelectorAll("a a")).toHaveLength(0);
      fireEvent.pointerOut(trigger, {
        pointerType: "mouse",
        bubbles: true,
        relatedTarget: document.body,
      });
      await waitFor(() => expect(view.queryByText("Blocked by")).toBeNull());
      expect(question.getAttribute("href")).toBe(
        "/projects/p/issues/1#unanswered-questions",
      );
    });
  },
);

describe("BoardRoute question links and a dragged card's copy (T-436)", () => {
  const todo = {
    id: 1,
    name: "Todo",
    category: "open" as const,
    color: "#000000",
    position: 1,
    is_default: true,
    remind_once: false,
  };
  const next = { ...todo, id: 2, name: "Next", position: 2, is_default: false };

  let undoColumns: () => void = () => undefined;
  beforeEach(() => {
    undoColumns = layOutColumns();
  });
  afterEach(() => undoColumns());

  function renderBoard(viewer_role: MemberRole = "writer") {
    const item = {
      ...issue(2, { spec_version: 3, spec_review_status: "unreviewed" }),
      number: 42,
      title: "Board question",
      status: todo,
    };
    const other = {
      ...issue(0),
      id: 11,
      number: 43,
      title: "Waiting next",
      status: next,
    };
    const client = testQueryClient();
    client.setDefaultOptions({
      queries: { retry: false, staleTime: Infinity },
      mutations: { retry: false },
    });
    client.setQueryData(statusesQuery("greenhouse").queryKey, [todo, next]);
    client.setQueryData(projectQuery("greenhouse").queryKey, {
      id: 1,
      slug: "greenhouse",
      name: "greenhouse",
      description: "",
      created_at: "2026-01-01T00:00:00Z",
      viewer_role,
    } satisfies Project);
    client.setQueryData(boardColumnQuery("greenhouse", todo.id).queryKey, {
      items: [item],
      next_cursor: null,
    });
    client.setQueryData(boardColumnQuery("greenhouse", next.id).queryKey, {
      items: [other],
      next_cursor: null,
    });
    client.setQueryData(referenceConfigQuery("greenhouse").queryKey, {
      format: { prefix: "GH", history: [] },
      autolinks: [],
    } satisfies ReferenceConfig);
    vi.spyOn(api, "getMutes").mockResolvedValue({ issues: [], projects: [] });
    vi.spyOn(api, "updateIssue").mockResolvedValue({
      ...item,
      status: next,
      body: "",
    } as never);
    const questions = vi
      .spyOn(api, "getIssueQuestions")
      .mockResolvedValue({ items: [], open: 0 });

    // BoardRoute's strict useParams needs the app's route ancestry.
    const rootRoute = createRootRoute();
    const authedRoute = createRoute({
      getParentRoute: () => rootRoute,
      id: "authed",
    });
    const projectRoute = createRoute({
      getParentRoute: () => authedRoute,
      path: "/projects/$slug",
    });
    const boardRoute = createRoute({
      getParentRoute: () => projectRoute,
      path: "board",
      component: () => (
        <Suspense fallback={<div>loading board</div>}>
          <BoardRoute />
        </Suspense>
      ),
    });
    const issueRoute = createRoute({
      getParentRoute: () => projectRoute,
      path: "issues/$number",
    });
    const specRoute = createRoute({
      getParentRoute: () => projectRoute,
      path: "issues/$number/spec",
    });
    const router = createRouter({
      routeTree: rootRoute.addChildren([
        authedRoute.addChildren([
          projectRoute.addChildren([boardRoute, issueRoute, specRoute]),
        ]),
      ]),
      history: createMemoryHistory({
        initialEntries: ["/projects/greenhouse/board"],
      }),
    });
    return {
      ...render(
        <QueryClientProvider client={client}>
          <RouterProvider router={router} />
        </QueryClientProvider>,
      ),
      router,
      questions,
    };
  }

  it.each([
    ["reader", "secondary"],
    ["writer", undefined],
  ] as const)(
    "hands its cards what a %s is here (T-1094)",
    async (role, variant) => {
      const view = renderBoard(role);
      for (const badge of [
        await view.findByTitle("2 unanswered question(s)"),
        view.getByTitle("spec v3 is awaiting review"),
      ]) {
        const part = partOf(badge, "badge");
        expect(part.variant === "secondary" ? "secondary" : undefined).toBe(
          variant,
        );
        expect(part.intent).toBe(variant ? undefined : "warning");
      }
    },
  );

  const mouse = {
    pointerId: 1,
    pointerType: "mouse",
    isPrimary: true,
    button: 0,
    buttons: 1,
  };
  const ghost = () =>
    document.querySelector<HTMLElement>("[data-slot=board-ghost]");

  it("C14 navigates a question click below the real drag threshold", async () => {
    const view = renderBoard();
    const link = await view.findByRole("link", {
      name: "2 unanswered question(s)",
    });
    const at = { ...mouse, ...columnMiddle(0, 40) };
    fireEvent.pointerDown(link, at);
    fireEvent.pointerMove(document, { ...at, clientX: at.clientX + 4 });
    expect(ghost()).toBeNull();
    fireEvent.pointerUp(document, {
      ...at,
      buttons: 0,
      clientX: at.clientX + 4,
    });
    fireEvent.click(link);
    await waitFor(() => {
      expect(view.router.state.location.pathname).toBe(
        "/projects/greenhouse/issues/42",
      );
      expect(view.router.state.location.hash).toBe("unanswered-questions");
    });
    expect(view.questions).not.toHaveBeenCalled();
  });

  it.each([
    ["title", /Board question/],
    ["question badge", "2 unanswered question(s)"],
  ] as const)(
    "C2 C14 gives the copy dragged from its %s the card's hrefs, and swallows the click its drop sends",
    async (_from, name) => {
      const view = renderBoard();
      const original = await view.findByRole("link", { name });
      const at = { ...mouse, ...columnMiddle(0, 40) };
      fireEvent.pointerDown(original, at);
      fireEvent.pointerMove(document, { ...at, ...columnMiddle(1, 40) });
      const copy = await waitFor(() => ghost() as HTMLElement);

      const hrefs = (root: ParentNode) =>
        [...root.querySelectorAll("a[href]")].map((a) =>
          a.getAttribute("href"),
        );
      // The cluster's badges first: it is floated ahead of the title link
      // (T-954).
      expect(hrefs(copy)).toEqual([
        "/projects/greenhouse/issues/42#unanswered-questions",
        "/projects/greenhouse/issues/42/spec",
        "/projects/greenhouse/issues/42",
      ]);
      expect(copy.querySelectorAll("a a")).toHaveLength(0);
      expect(view.questions).not.toHaveBeenCalled();

      // The release lands on Next, over its card: the click it sends goes
      // there, and opens nothing.
      fireEvent.pointerUp(document, {
        ...at,
        ...columnMiddle(1, 40),
        buttons: 0,
      });
      const under = within(view.getByTestId("column-Next")).getByRole("link", {
        name: /Waiting next/,
      });
      const click = new MouseEvent("click", {
        bubbles: true,
        cancelable: true,
      });
      fireEvent(under, click);
      expect(click.defaultPrevented).toBe(true);
      expect(view.router.state.location.pathname).toBe(
        "/projects/greenhouse/board",
      );
      expect(view.router.state.location.hash).toBe("");

      await waitFor(() => expect(ghost()).toBeNull());
      await waitFor(() =>
        expect(
          within(view.getByTestId("column-Next")).getByRole("link", {
            name: /Board question/,
          }),
        ).toBeTruthy(),
      );
      // A click after the drop is a click again.
      const later = new MouseEvent("click", {
        bubbles: true,
        cancelable: true,
      });
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
      fireEvent(under, later);
      await waitFor(() =>
        expect(view.router.state.location.pathname).toBe(
          "/projects/greenhouse/issues/43",
        ),
      );
    },
  );
});

describe.each(["board", "list"] as const)(
  "spec links on %s (T-421)",
  (surface) => {
    const renderIssue = () => {
      const item = issue(0, {
        spec_version: 3,
        spec_review_status: "unreviewed",
      });
      return renderWithProviders(
        surface === "board" ? (
          <BoardCardContent slug="p" issue={item} />
        ) : (
          <ul>
            <IssueRow slug="p" issue={item} from="list" />
          </ul>
        ),
      );
    };

    it("renders a real spec href for the card", async () => {
      const view = renderIssue();
      const link = await view.findByRole("link", { name: "spec" });
      expect(link.tagName).toBe("A");
      expect(link.getAttribute("href")).toBe("/projects/p/issues/1/spec");
    });

    it("navigates a plain click to the spec page", async () => {
      const view = renderIssue();
      fireEvent.click(await view.findByRole("link", { name: "spec" }));
      await waitFor(() =>
        expect(view.router.state.location.pathname).toBe(
          "/projects/p/issues/1/spec",
        ),
      );
      expect(view.router.state.location.search).toEqual({ from: surface });
    });

    it("leaves modified and middle clicks to the browser", async () => {
      const view = renderIssue();
      const link = await view.findByRole("link", { name: "spec" });
      for (const init of [
        { metaKey: true },
        { ctrlKey: true },
        { shiftKey: true },
        { altKey: true },
        { button: 1 },
      ]) {
        const event = new MouseEvent("click", {
          bubbles: true,
          cancelable: true,
          ...init,
        });
        fireEvent(link, event);
        expect(event.defaultPrevented).toBe(false);
        expect(view.router.state.location.pathname).toBe("/");
      }
      const middle = new MouseEvent("auxclick", {
        bubbles: true,
        cancelable: true,
        button: 1,
      });
      fireEvent(link, middle);
      expect(middle.defaultPrevented).toBe(false);
      expect(view.router.state.location.pathname).toBe("/");
    });

    it("keeps the spec link outside the issue title link", async () => {
      const view = renderIssue();
      const spec = await view.findByRole("link", { name: "spec" });
      const title = view.getByRole("link", { name: /issue 1/ });
      expect(title.getAttribute("href")).toBe("/projects/p/issues/1");
      expect(title.contains(spec)).toBe(false);
      expect(spec.parentElement?.closest("a")).toBeNull();
      expect(view.container.querySelector("a a")).toBeNull();
    });
  },
);

describe("BoardCardContent assignees reach their own pages (T-391)", () => {
  const person = (id: number, login: string, name: string) => ({
    id,
    login,
    display_name: name,
    kind: "human" as const,
    avatar_url: null,
    owner: null,
  });

  it("links each assignee's avatar and gives it a readable name", async () => {
    const view = renderWithProviders(
      <BoardCardContent
        slug="p"
        issue={{
          ...issue(0),
          assignees: [
            person(2, "alice", "Alice Liu"),
            person(3, "bob", "Bob Ray"),
          ],
        }}
      />,
    );
    await view.findByText("issue 1");

    // User addresses only — the card's other anchor is its title. Two logins,
    // so neither avatar's link can stand in for the other's.
    const links = [...view.container.querySelectorAll('a[href^="/users/"]')];
    expect(links.map((a) => a.getAttribute("href"))).toEqual([
      "/users/alice",
      "/users/bob",
    ]);
    // Nothing else on a board card says who it is assigned to: the avatar's
    // `alt` is empty and the fallback carries initials only.
    expect(links.map((a) => a.getAttribute("aria-label"))).toEqual([
      "Alice Liu",
      "Bob Ray",
    ]);
  });
});

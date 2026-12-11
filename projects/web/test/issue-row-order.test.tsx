import type { QueryClient } from "@tanstack/react-query";
import { fireEvent, within } from "@testing-library/react";
import type {
  IssueListItem,
  MePrefs,
  ReferenceConfig,
  RefPlacement,
  Status,
} from "@todou/shared";
import type { ComponentProps } from "react";
import { describe, expect, it, vi } from "vitest";
import { prefsQuery } from "../src/api/prefs.ts";
import { referenceConfigQuery } from "../src/api/references.ts";
import { IssueRow } from "../src/components/issue/issue-row.tsx";
import { ISSUE_REF_WIDTH } from "../src/components/shared/issue-ref.tsx";
import { renderWithProviders, testQueryClient } from "./render.tsx";

const SLUG = "p";
const TITLE = "issue 1";
const REF = "T-1";

const status: Status = {
  id: 1,
  name: "Todo",
  category: "open",
  color: "#000000",
  position: 1,
  is_default: false,
};

const issue: IssueListItem = {
  id: 10,
  number: 1,
  title: TITLE,
  body_preview: null,
  status,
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
  created_at: "2026-08-28T00:00:00Z",
  updated_at: "2026-08-28T00:00:00Z",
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
  muted: null,
  blocked_by: [],
  blocks: [],
  moves: [],
};

const prefixedConfig: ReferenceConfig = {
  format: { prefix: "T", history: [] },
  autolinks: [],
};

function seededClient(placement: RefPlacement): QueryClient {
  const client = testQueryClient();
  client.setQueryData(referenceConfigQuery(SLUG).queryKey, prefixedConfig);
  client.setQueryData(prefsQuery.queryKey, {
    show_weak_unread: true,
    ref_placement_list: placement,
    // Deliberately unlike the list's: a row must read its own surface's key.
    ref_placement_board: "own_line",
    ref_placement_detail: "after",
    ref_placement_reference: "after",
    boxed_ref_links: true,
    truncate_ref_title: true,
    show_repeated_ref_title: false,
    open_external_links_in_new_tab: false,
    project_icon_fallback: "colorful_text",
    user_avatar_fallback: "monochrome_text",
    board_column_tint: "header",
  } satisfies MePrefs);
  return client;
}

type RowProps = Partial<ComponentProps<typeof IssueRow>>;

/**
 * Scoped to this render's own container: the order cases mount both
 * preferences side by side, and body-wide queries would see two rows.
 */
async function renderRow(placement: RefPlacement, props: RowProps = {}) {
  const { container } = renderWithProviders(
    <ul>
      <IssueRow
        slug={SLUG}
        issue={issue}
        status={status}
        byline={<span>the byline</span>}
        {...props}
      />
    </ul>,
    seededClient(placement),
  );
  const view = within(container);
  const title = await view.findByText(TITLE);
  const row = title.closest("li") as HTMLElement;
  const [titleBand, byline] = [...row.children] as HTMLElement[];
  return {
    view,
    row,
    title,
    link: title.closest("a") as HTMLElement,
    titleBand: titleBand as HTMLElement,
    byline: byline as HTMLElement,
    ref: view.getByText(REF),
  };
}

/** The byline's own children, the dot's cell first. */
const bylineParts = (byline: HTMLElement) => [...byline.children];

describe("IssueRow's two bands (T-935)", () => {
  it("puts the title link and the cluster on the first band", async () => {
    const { titleBand, link } = await renderRow("after", {
      issue: { ...issue, open_questions: 2, unread: true, unread_comments: 3 },
    });
    expect(titleBand.children).toHaveLength(2);
    expect(titleBand.firstElementChild).toBe(link);
    const cluster = titleBand.lastElementChild as HTMLElement;
    expect(
      within(cluster).getByRole("link", { name: "2 unanswered question(s)" }),
    ).toBeTruthy();
    expect(
      within(cluster).getByRole("button", {
        name: "3 new comments — mark as read",
      }),
    ).toBeTruthy();
  });

  it("runs the byline dot, ref, blocked, blocking, then the caller's part", async () => {
    const holding = {
      edge_id: 1,
      project_id: 1,
      project: SLUG,
      number: 5,
      ref: "T-5",
      hidden: false,
      cleared_at: null,
      blocker_deleted: false,
      blocked_closed: false,
    };
    const { byline, ref, view } = await renderRow("after", {
      issue: { ...issue, blocked_by: [holding], blocks: [holding] },
    });
    const [dot, refPart, blocked, blocks, caller] = bylineParts(byline);
    expect(dot?.querySelector("span[style]")).not.toBeNull();
    expect(refPart).toBe(ref);
    expect(blocked).toBe(
      view.getByRole("img", { name: "waiting for 1 other issue(s)" }),
    );
    expect(blocks).toBe(
      view.getByRole("img", { name: "blocking 1 other issue(s)" }),
    );
    expect(caller?.textContent).toBe("the byline");
  });

  it("clamps the title to two lines instead of truncating it", async () => {
    const { link } = await renderRow("after");
    expect(link.classList).toContain("line-clamp-2");
    expect(link.classList).toContain("wrap-anywhere");
    expect(link.classList).not.toContain("truncate");
  });

  it("draws nothing in the cluster for a read row, and no cluster at all", async () => {
    const { titleBand } = await renderRow("after");
    const cluster = titleBand.lastElementChild as HTMLElement;
    expect(cluster.children).toHaveLength(0);
    expect(cluster.classList).toContain("empty:hidden");
  });

  it("opens the byline with the ref when no status is given", async () => {
    const { byline, ref } = await renderRow("after", { status: undefined });
    expect(byline.firstElementChild).toBe(ref);
  });
});

describe("IssueRow ref placement (T-153, T-157, T-935)", () => {
  it("puts the ref after the dot on the byline when the list is set to after", async () => {
    const { byline, ref, link } = await renderRow("after");
    expect(bylineParts(byline)[1]).toBe(ref);
    expect(link.contains(ref)).toBe(false);
    expect(ref.classList).toContain(ISSUE_REF_WIDTH);
  });

  it("puts the ref in the title link, before the title, when set to before", async () => {
    const { byline, ref, link } = await renderRow("before");
    expect(link.firstChild).toBe(ref);
    expect(link.textContent).toBe(`${REF} ${TITLE}`);
    expect(byline.contains(ref)).toBe(false);
    expect(ref.classList).toContain(ISSUE_REF_WIDTH);
    expect(ref.classList).toContain("inline-block");
    expect(ref.classList).toContain("font-normal");
  });

  it("sets the ref in IssueRef's monospace face in both orders (T-797)", async () => {
    for (const placement of ["before", "after"] as const) {
      const { ref } = await renderRow(placement);
      expect(ref.className).toContain("font-mono");
      expect(ref.className).toContain("text-ui-sm");
    }
  });
});

describe("IssueRow's checkbox in the dot's cell (T-732, T-935)", () => {
  const select = (over: Partial<NonNullable<RowProps["select"]>> = {}) => ({
    checked: false,
    onToggle: vi.fn(),
    selecting: false,
    ...over,
  });
  const slotOf = (row: HTMLElement) =>
    row.querySelector('[data-slot="select-slot"]') as HTMLElement | null;

  it("has no checkbox without select", async () => {
    const { row, view } = await renderRow("after");
    expect(slotOf(row)).toBeNull();
    expect(view.queryByRole("checkbox")).toBeNull();
  });

  it("reveals the box while the pointer is on the row", async () => {
    const { row } = await renderRow("after", { select: select() });
    const slot = slotOf(row) as HTMLElement;
    expect(slot.hasAttribute("data-revealed")).toBe(false);
    fireEvent.pointerEnter(row, { pointerType: "mouse" });
    expect(slot.hasAttribute("data-revealed")).toBe(true);
    fireEvent.pointerLeave(row, { pointerType: "mouse" });
    expect(slot.hasAttribute("data-revealed")).toBe(false);
  });

  it("reveals no box for a finger on the row", async () => {
    const { row } = await renderRow("after", { select: select() });
    fireEvent.pointerEnter(row, { pointerType: "touch" });
    expect(slotOf(row)?.hasAttribute("data-revealed")).toBe(false);
  });

  it("reveals every row's box while the list is selecting", async () => {
    const { row } = await renderRow("after", {
      select: select({ selecting: true }),
    });
    expect(slotOf(row)?.hasAttribute("data-revealed")).toBe(true);
  });

  it("checks the box of a selected row", async () => {
    const { view, row } = await renderRow("after", {
      select: select({ checked: true }),
    });
    expect(
      view.getByRole("checkbox", { name: `select ${REF}` }).dataset.state,
    ).toBe("checked");
    expect(row.className).toContain("bg-primary/10");
  });

  it("makes the label around the cell the sweep's start, the row its key", async () => {
    const { row, view } = await renderRow("after", { select: select() });
    const box = view.getByRole("checkbox", { name: `select ${REF}` });
    const label = box.closest("label") as HTMLLabelElement;
    expect(label.hasAttribute("data-sweep-start")).toBe(true);
    expect(label.htmlFor).toBe(box.id);
    expect(row.dataset.sweepKey).toBe(String(issue.number));
    // The dot's cell, at the head of the byline.
    expect(row.lastElementChild?.firstElementChild).toBe(label);
  });

  it("passes a shift-click on as extend", async () => {
    const onToggle = vi.fn();
    const { view } = await renderRow("after", {
      select: select({ onToggle }),
    });
    const box = view.getByRole("checkbox", { name: `select ${REF}` });
    fireEvent.click(box, { shiftKey: true });
    fireEvent.click(box);
    expect(onToggle.mock.calls).toEqual([[true], [false]]);
  });
});

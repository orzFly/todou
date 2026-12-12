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
 * preferences side by side, and body-wide queries would see two rows. The
 * bands are the row's last two children: a selectable row opens with its
 * hanging box.
 */
async function renderRow(placement: RefPlacement, props: RowProps = {}) {
  const { container } = renderWithProviders(
    <ul>
      <IssueRow
        slug={SLUG}
        issue={issue}
        byline={<span>the byline</span>}
        {...props}
      />
    </ul>,
    seededClient(placement),
  );
  const view = within(container);
  const title = await view.findByText(TITLE);
  const row = title.closest("li") as HTMLElement;
  const [titleBand, byline] = [...row.children].slice(-2) as HTMLElement[];
  return {
    view,
    row,
    title,
    link: title.closest("a") as HTMLElement,
    titleBand: titleBand as HTMLElement,
    cluster: clusterOf(titleBand as HTMLElement),
    byline: byline as HTMLElement,
    ref: view.getByText(REF),
  };
}

/**
 * The cluster: the first child of the clamp's one block, floated ahead of the
 * title link (T-954).
 */
const clusterOf = (titleBand: HTMLElement) =>
  titleBand.firstElementChild?.firstElementChild as HTMLElement;

/** The byline's own children, the ref first when it trails the title. */
const bylineParts = (byline: HTMLElement) => [...byline.children];

/** Anything in the row painted a colour inline: a status's dot. */
const painted = (root: HTMLElement) =>
  [...root.querySelectorAll<HTMLElement>("span[style]")].filter(
    (span) => span.style.backgroundColor !== "",
  );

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

describe("IssueRow's two bands (T-935)", () => {
  it("puts the title link and the cluster on the first band", async () => {
    const { titleBand, cluster, link } = await renderRow("after", {
      issue: { ...issue, open_questions: 2, unread: true, unread_comments: 3 },
    });
    expect(titleBand.children).toHaveLength(1);
    const block = titleBand.firstElementChild as HTMLElement;
    expect(block.tagName).toBe("DIV");
    expect(block.children).toHaveLength(2);
    expect(block.lastElementChild).toBe(link);
    expect(cluster.contains(link)).toBe(false);
    expect(
      within(cluster).getByRole("link", { name: "2 unanswered question(s)" }),
    ).toBeTruthy();
    expect(
      within(cluster).getByRole("button", {
        name: "3 new comments — mark as read",
      }),
    ).toBeTruthy();
  });

  it("runs the byline ref, blocked, blocking, then the caller's part", async () => {
    const { byline, ref, view } = await renderRow("after", {
      issue: { ...issue, blocked_by: [holding], blocks: [holding] },
    });
    const [refPart, blocked, blocks, caller] = bylineParts(byline);
    expect(refPart).toBe(ref);
    expect(blocked).toBe(
      view.getByRole("img", { name: "waiting for 1 other issue(s)" }),
    );
    expect(blocks).toBe(
      view.getByRole("img", { name: "blocking 1 other issue(s)" }),
    );
    expect(caller?.textContent).toBe("the byline");
  });

  it("draws no status dot of its own: a status is its caller's, whole (T-952)", async () => {
    const { row } = await renderRow("after", {
      issue: { ...issue, blocked_by: [holding], blocks: [holding] },
      select: { checked: false, onToggle: vi.fn() },
    });
    expect(painted(row)).toEqual([]);
  });

  it("floats the cluster at the end of the title's first line (T-954)", async () => {
    const { cluster } = await renderRow("after", {
      issue: { ...issue, unread: true, unread_comments: 1 },
    });
    // Floated, one line tall: only the first line gives way to it, with the
    // 8px the band's gap used to keep.
    for (const name of ["float-right", "ms-2", "h-lh", "items-center"]) {
      expect(cluster.classList).toContain(name);
    }
    expect(cluster.classList).not.toContain("shrink-0");
  });

  it("clamps the band to two lines, around a title link that is a plain block", async () => {
    const { titleBand, link } = await renderRow("after");
    expect(titleBand.classList).toContain("line-clamp-2");
    expect(titleBand.classList).toContain("wrap-anywhere");
    expect(titleBand.classList).not.toContain("flex");
    // A block that is no formatting context of its own, so the float reaches
    // into its first line and its hit area stays the band's width.
    expect(link.classList).toContain("block");
    for (const name of ["line-clamp-2", "flex-1", "truncate"]) {
      expect(link.classList).not.toContain(name);
    }
  });

  it("draws nothing in the cluster for a read row, and no cluster at all", async () => {
    const { cluster } = await renderRow("after");
    expect(cluster.children).toHaveLength(0);
    expect(cluster.classList).toContain("empty:hidden");
  });
});

describe("IssueRow ref placement (T-153, T-157, T-935)", () => {
  it("opens the byline with the ref when the list is set to after", async () => {
    const { byline, ref, link } = await renderRow("after");
    expect(byline.firstElementChild).toBe(ref);
    expect(link.contains(ref)).toBe(false);
    expect(ref.classList).toContain(ISSUE_REF_WIDTH);
    // The byline centres its items itself; the title's line is not its line.
    expect(ref.classList).not.toContain("leading-[1lh]");
    expect(ref.classList).not.toContain("align-top");
  });

  it("puts the ref in the title link, before the title, when set to before", async () => {
    const { byline, ref, link } = await renderRow("before");
    expect(link.firstChild).toBe(ref);
    expect(link.textContent).toBe(`${REF} ${TITLE}`);
    expect(byline.contains(ref)).toBe(false);
    expect(ref.classList).toContain(ISSUE_REF_WIDTH);
    expect(ref.classList).toContain("inline-block");
    expect(ref.classList).toContain("font-normal");
    // As tall as the title's line and top-aligned in it, so it is centred
    // there rather than sat on the title's baseline (T-954).
    expect(ref.classList).toContain("leading-[1lh]");
    expect(ref.classList).toContain("align-top");
  });

  it("opens the byline with the blocks, then the caller's part, when set to before", async () => {
    const blocked = await renderRow("before", {
      issue: { ...issue, blocked_by: [holding] },
    });
    expect(blocked.byline.firstElementChild).toBe(
      blocked.view.getByRole("img", { name: "waiting for 1 other issue(s)" }),
    );
    const plain = await renderRow("before");
    expect(plain.byline.firstElementChild?.textContent).toBe("the byline");
  });

  it("sets the ref in IssueRef's monospace face in both orders (T-797)", async () => {
    for (const placement of ["before", "after"] as const) {
      const { ref } = await renderRow(placement);
      expect(ref.className).toContain("font-mono");
      expect(ref.className).toContain("text-ui-sm");
    }
  });
});

describe("IssueRow's checkbox on the card's border (T-732, T-952)", () => {
  const select = (over: Partial<NonNullable<RowProps["select"]>> = {}) => ({
    checked: false,
    onToggle: vi.fn(),
    ...over,
  });

  it("has no checkbox without select", async () => {
    const { row, view } = await renderRow("after");
    expect(row.querySelector("label")).toBeNull();
    expect(view.queryByRole("checkbox")).toBeNull();
  });

  it("hangs the box from the row itself, left of both bands", async () => {
    const { row, view, titleBand, byline } = await renderRow("after", {
      select: select(),
    });
    const box = view.getByRole("checkbox", { name: `select ${REF}` });
    const label = box.closest("label") as HTMLLabelElement;
    expect(row.firstElementChild).toBe(label);
    expect(titleBand.contains(label)).toBe(false);
    expect(byline.contains(label)).toBe(false);
    expect(row.classList).toContain("relative");
    // From 12px out past the row's left edge, the card's border, to the end
    // of its 14px padding, at full height; none on touch.
    for (const name of [
      "absolute",
      "inset-y-0",
      "-left-3",
      "w-[26px]",
      "touch:hidden",
    ]) {
      expect(label.classList).toContain(name);
    }
  });

  it("shows the box only for the row's hover, the list's selecting, a check or focus", async () => {
    const { view } = await renderRow("after", { select: select() });
    const box = view.getByRole("checkbox", { name: `select ${REF}` });
    for (const name of [
      "opacity-0",
      "group-hover/row:opacity-100",
      "group-data-[selecting]/select:opacity-100",
      "data-[state=checked]:opacity-100",
      "focus-visible:opacity-100",
    ]) {
      expect(box.classList).toContain(name);
    }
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

  it("makes the label the sweep's start, the row its key", async () => {
    const { row, view } = await renderRow("after", { select: select() });
    const box = view.getByRole("checkbox", { name: `select ${REF}` });
    const label = box.closest("label") as HTMLLabelElement;
    expect(label.hasAttribute("data-sweep-start")).toBe(true);
    expect(label.htmlFor).toBe(box.id);
    expect(row.dataset.sweepKey).toBe(String(issue.number));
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

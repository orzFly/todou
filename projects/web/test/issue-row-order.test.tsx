import type { QueryClient } from "@tanstack/react-query";
import { fireEvent, render, screen, within } from "@testing-library/react";
import type {
  IssueListItem,
  MePrefs,
  ReferenceConfig,
  RefPlacement,
  Status,
} from "@todou/shared";
import type { ComponentProps } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { prefsQuery } from "../src/api/prefs.ts";
import { referenceConfigQuery } from "../src/api/references.ts";
import {
  IssueRow,
  IssueRowAssignees,
  IssueRowLabels,
  IssueRowStatus,
  IssueRows,
} from "../src/components/issue/issue-row.tsx";
import { ISSUE_REF_WIDTH } from "../src/components/shared/issue-ref.tsx";
import { FakeResizeObserver } from "./fake-resize-observer.ts";
import { renderWithProviders, testQueryClient } from "./render.tsx";
import { todouLook } from "./todou-look.ts";

const look = await todouLook({ orz: ["list"] });

const SLUG = "p";
const TITLE = "issue 1";
const REF = "T-1";
const TRAILING = "the far group";

const status: Status = {
  id: 1,
  name: "Todo",
  category: "open",
  color: "#000000",
  position: 1,
  is_default: false,
  remind_once: false,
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
  spec_review_reminded: false,
  questions_reminded: false,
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
    load_external_images: false,
    html_network_access: false,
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
async function renderRow(
  placement: RefPlacement,
  props: RowProps = {},
  group?: Pick<Status, "color">,
) {
  const { container } = renderWithProviders(
    <IssueRows status={group}>
      <ul>
        <IssueRow
          slug={SLUG}
          issue={issue}
          trailing={<span>{TRAILING}</span>}
          {...props}
        />
      </ul>
    </IssueRows>,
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

/** The box the blocks and labels go up in (T-990): the byline's one div. */
const boxOf = (byline: HTMLElement) =>
  byline.querySelector<HTMLElement>(":scope > div");

/** Not faded: what an element is that nothing says otherwise of. */
const DRAWN = [undefined, "1", "100%"];

/** Anything in the row painted a colour inline: a status's stake. */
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
    const [refPart, box, caller] = bylineParts(byline);
    expect(refPart).toBe(ref);
    expect([...(box?.children ?? [])]).toEqual([
      view.getByRole("img", { name: "waiting for 1 other issue(s)" }),
      view.getByRole("img", { name: "blocking 1 other issue(s)" }),
    ]);
    expect(caller?.textContent).toBe(TRAILING);
  });

  it("puts the status right behind the ref, ahead of the blocks (T-981)", async () => {
    const { byline, ref, view } = await renderRow("after", {
      issue: { ...issue, blocked_by: [holding], blocks: [holding] },
      status: <IssueRowStatus status={status} />,
    });
    const [refPart, statusPart, box, caller] = bylineParts(byline);
    expect(refPart).toBe(ref);
    expect(statusPart?.textContent).toBe(status.name);
    expect(painted(statusPart as HTMLElement)).toHaveLength(1);
    expect([...(box?.children ?? [])]).toEqual([
      view.getByRole("img", { name: "waiting for 1 other issue(s)" }),
      view.getByRole("img", { name: "blocking 1 other issue(s)" }),
    ]);
    expect(caller?.textContent).toBe(TRAILING);
    expect(bylineParts(byline)).toHaveLength(4);
  });

  it("opens the byline with the status where the ref leads the title (T-981)", async () => {
    const { byline, view } = await renderRow("before", {
      issue: { ...issue, blocked_by: [holding] },
      status: <IssueRowStatus status={status} />,
    });
    const [statusPart, box, caller] = bylineParts(byline);
    expect(statusPart?.textContent).toBe(status.name);
    expect(box?.firstElementChild).toBe(
      view.getByRole("img", { name: "waiting for 1 other issue(s)" }),
    );
    expect(caller?.textContent).toBe(TRAILING);
    expect(bylineParts(byline)).toHaveLength(3);
  });

  it("draws the one status in the row, in the byline (T-981)", async () => {
    const { row, byline } = await renderRow("after", {
      status: <IssueRowStatus status={status} />,
      select: { checked: false, onToggle: vi.fn() },
    });
    const dots = painted(row);
    expect(dots).toHaveLength(1);
    expect(byline.contains(dots[0] as HTMLElement)).toBe(true);
    expect(dots[0]?.nextElementSibling?.textContent).toBe(status.name);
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
    expect(look.on(cluster)).toMatchObject(
      look.words("float-right ms-2 flex h-lh items-center"),
    );
    expect(look.on(cluster)).not.toHaveProperty("flex-shrink");
  });

  it("clamps the band to two lines, around a title link that is a plain block", async () => {
    const { row, titleBand, link } = await renderRow("after");
    expect(look.on(row)).not.toHaveProperty("display");
    expect(look.on(titleBand)).toMatchObject({
      ...look.words("line-clamp-2 wrap-anywhere"),
      ...look.words("overflow-visible"),
    });
    // A block that is no formatting context of its own, so the float reaches
    // into its first line and its hit area stays the band's width.
    expect(look.on(link)).toMatchObject(look.words("block"));
    for (const property of ["-webkit-line-clamp", "flex", "overflow-x"]) {
      expect(look.on(link)).not.toHaveProperty(property);
    }
  });

  it("hides the third line in the title, so the band cuts no focus ring (T-1085)", async () => {
    const { titleBand, link } = await renderRow("after");
    expect(look.on(titleBand)).toMatchObject(look.words("overflow-visible"));
    // `clip` and not `hidden`, which would make the title a formatting context
    // and keep the float out of it.
    expect(look.on(link)).toMatchObject(
      look.words("max-h-[2lh] overflow-y-clip"),
    );
  });

  it("writes the title 15px and medium under a mouse and a finger alike (T-1114)", async () => {
    const { link, titleBand } = await renderRow("after");
    const title = look.words("text-title font-medium");
    for (const media of [{}, { touch: true }]) {
      expect(look.on(link, media)).toMatchObject(title);
    }
    // The marks at the line's end are as tall as the line, to centre on it.
    const line = titleBand.firstElementChild as Element;
    expect(look.on(line)).toMatchObject(look.words("text-title"));
  });

  it("is as high with nobody on the card as with somebody (T-1085)", async () => {
    const heights = [];
    for (const assignees of [[], [issue.author]]) {
      const { byline } = await renderRow("after", {
        trailing: <IssueRowAssignees issue={{ assignees }} />,
      });
      heights.push(look.on(byline)["min-height"]);
      const avatar = byline.querySelector(".todou-user-avatar");
      expect(avatar !== null).toBe(assignees.length > 0);
      if (avatar) heights.push(look.on(avatar).height);
    }
    // The avatar is the highest thing a mouse finds on that line.
    const { height } = look.words("h-6");
    expect(heights).toEqual([height, height, height]);
    // The lists that only report have no room for one, and stay lower.
    const { byline } = await renderRow("after");
    expect(look.on(byline)).not.toHaveProperty("min-height");
  });

  it("draws nothing in the cluster for a read row, and no cluster at all", async () => {
    const { cluster } = await renderRow("after");
    expect(cluster.children).toHaveLength(0);
    expect(cluster.classList).toContain("empty:hidden");
  });
});

describe("IssueRow in a list of any width (T-1118)", () => {
  const everything: RowProps = {
    issue: {
      ...issue,
      open_questions: 1,
      blocked_by: [holding],
    },
    status: (
      <IssueRowStatus status={status} statuses={[status]} onStatus={() => {}} />
    ),
    labels: (
      <IssueRowLabels issue={issue} allLabels={[]} onToggleLabel={() => {}} />
    ),
    trailing: (
      <IssueRowAssignees
        issue={{ assignees: [issue.author] }}
        onToggleAssignee={() => {}}
      />
    ),
    select: { checked: false, onToggle: () => {} },
  };

  it("is the same two bands in a wide one as beside a card", async () => {
    const { row } = await renderRow("after", everything, status);
    const parts = [row, ...row.querySelectorAll("*")];
    const at = (container: number) =>
      parts.map((part) => look.on(part, { container }));
    const beside = at(374);
    for (const width of [700, 896, 1110, 2400]) {
      expect(at(width)).toEqual(beside);
    }
  });

  it("shows what changes the row and the status's name without the pointer", async () => {
    const { byline, view } = await renderRow("after", everything, status);
    for (const name of ["Edit labels", "Edit assignees"]) {
      const icon = view.getByRole("button", { name });
      expect(look.on(icon).opacity, name).toBeOneOf(DRAWN);
    }
    // Also under a head that has said it already.
    const said = byline.children[1] as Element;
    expect(look.on(said).opacity).toBeOneOf(DRAWN);
    const name = within(byline).getByText(status.name);
    expect(look.on(name)).not.toHaveProperty("position");
  });
});

describe("IssueRows (T-1085)", () => {
  it("has the point of the open row on: its card is always beside it", async () => {
    const { row } = await renderRow("after", { current: true });
    const list = row.closest(".todou-issue-rows") as Element;
    expect(row.hasAttribute("data-current")).toBe(true);
    expect(look.on(list)).toMatchObject({ "--orz-list-beside": "1" });
    // A shape the list cuts into the row's end, and no shade into the row:
    // the open row never sinks.
    expect(look.on(row, {}, "::before")["clip-path"]).toContain("polygon(");
    expect(look.on(row)["box-shadow"] ?? "").not.toContain("inset ");
  });

  it("mixes what the group holds into its floor", async () => {
    const colored = await renderRow("after", {}, { color: "#8844cc" });
    const list = colored.row.closest(".todou-issue-rows") as HTMLElement;
    expect(list.style.getPropertyValue("--todou-status")).toBe("#8844cc");
    const drawn = look.on(list);
    expect(drawn["--orz-color-floor"]).toBe("var(--todou-group-floor)");
    expect(drawn["--todou-group-floor"]).toContain("var(--todou-status) 12%");
    expect(
      look.of(".dark .todou-issue-rows[data-colored]")["--todou-group-floor"],
    ).toMatch(/calc\(l \* 0\.41\) c h\) 15%/);
    const plain = await renderRow("after");
    expect(
      look.on(plain.row.closest(".todou-issue-rows") as Element),
    ).not.toHaveProperty("--todou-group-floor");
  });
});

/**
 * Whether the box goes up is measured in a real browser on T-990; this pins
 * what the measure is handed and what the box does once it is told.
 */
describe("IssueRow's box of blocks and labels (T-990)", () => {
  afterEach(() => vi.unstubAllGlobals());

  const blocked = { ...issue, blocked_by: [holding], blocks: [holding] };
  const labels = <span>the labels</span>;

  it("follows the ref and status, ahead of the far group, holding blocked, blocking, labels", async () => {
    const { byline, ref, view } = await renderRow("after", {
      issue: blocked,
      status: <IssueRowStatus status={status} />,
      labels,
    });
    const [refPart, statusPart, box, caller] = bylineParts(byline);
    expect(refPart).toBe(ref);
    expect(statusPart?.textContent).toBe(status.name);
    expect(box).toBe(boxOf(byline));
    expect(box?.tagName).toBe("DIV");
    expect(look.on(box as Element)).toMatchObject(look.words("contents"));
    expect([...(box?.children ?? [])]).toEqual([
      view.getByRole("img", { name: "waiting for 1 other issue(s)" }),
      view.getByRole("img", { name: "blocking 1 other issue(s)" }),
      view.getByText("the labels"),
    ]);
    expect(caller?.textContent).toBe(TRAILING);
    expect(bylineParts(byline)).toHaveLength(4);
  });

  it("keeps the status the byline's first child where the ref leads the title", async () => {
    const { byline } = await renderRow("before", {
      issue: blocked,
      status: (
        <IssueRowStatus
          status={status}
          statuses={[status]}
          onStatus={() => {}}
        />
      ),
      labels,
    });
    const [statusPart, box, caller] = bylineParts(byline);
    expect(statusPart?.textContent).toBe(status.name);
    expect(statusPart?.className).toContain("first:");
    expect(box).toBe(boxOf(byline));
    expect(caller?.textContent).toBe(TRAILING);
  });

  it("holds the block badges alone where the list has no labels", async () => {
    const { byline, view } = await renderRow("after", {
      issue: { ...issue, blocked_by: [holding] },
      status: <IssueRowStatus status={status} />,
    });
    expect([...(boxOf(byline)?.children ?? [])]).toEqual([
      view.getByRole("img", { name: "waiting for 1 other issue(s)" }),
    ]);
  });

  it("is not drawn where the row has neither blocks nor labels", async () => {
    const { byline, ref } = await renderRow("after", {
      issue: blocked,
      blocked: false,
      status: <IssueRowStatus status={status} />,
    });
    expect(boxOf(byline)).toBeNull();
    const [refPart, statusPart, caller] = bylineParts(byline);
    expect(refPart).toBe(ref);
    expect(statusPart?.textContent).toBe(status.name);
    expect(caller?.textContent).toBe(TRAILING);
    expect(bylineParts(byline)).toHaveLength(3);
  });

  it("goes first, takes the whole line and wraps inside it once it is up", async () => {
    // `min-w-0`: a label wider than the line is cut short inside the box
    // rather than widening the box past the row's edge.
    const { byline } = await renderRow("after", { issue: blocked, labels });
    const box = boxOf(byline) as HTMLElement;
    for (const property of ["order", "flex-basis", "column-gap", "row-gap"]) {
      expect(look.on(box)).not.toHaveProperty(property);
    }
    box.setAttribute("data-above", "");
    expect(look.on(box)).toMatchObject(
      look.words(
        "order-first flex min-w-0 basis-full flex-wrap items-center gap-x-2 gap-y-1",
      ),
    );
  });

  it("marks the label editor's icon, which never goes up alone", async () => {
    const { byline, view } = await renderRow("after", {
      labels: (
        <IssueRowLabels issue={issue} allLabels={[]} onToggleLabel={() => {}} />
      ),
    });
    const icon = view.getByRole("button", { name: "Edit labels" });
    expect(icon.hasAttribute("data-label-picker")).toBe(true);
    expect(icon.parentElement).toBe(boxOf(byline));
  });

  it("hands a row with a box to the measure, and a row without none", async () => {
    FakeResizeObserver.instances = [];
    vi.stubGlobal("ResizeObserver", FakeResizeObserver);
    const observed = () =>
      FakeResizeObserver.instances.flatMap((each) => each.observed);
    const plain = await renderRow("after", { blocked: false });
    expect(observed()).toEqual([]);
    const boxed = await renderRow("after", { issue: blocked, labels });
    expect(observed()).toContain(boxed.byline);
    expect(observed()).not.toContain(plain.byline);
  });
});

describe("IssueRow ref placement (T-153, T-157, T-935)", () => {
  it("opens the byline with the ref when the list is set to after", async () => {
    const { byline, ref, link } = await renderRow("after");
    expect(byline.firstElementChild).toBe(ref);
    expect(link.contains(ref)).toBe(false);
    expect(ref.classList).toContain(ISSUE_REF_WIDTH);
    // The byline centres its items itself; the title's line is not its line.
    expect(look.on(ref)["line-height"]).not.toBe("1lh");
    expect(ref.classList).not.toContain("align-top");
  });

  it("puts the ref in the title link, before the title, when set to before", async () => {
    const { byline, ref, link } = await renderRow("before");
    expect(link.firstChild).toBe(ref);
    expect(link.textContent).toBe(`${REF} ${TITLE}`);
    expect(byline.contains(ref)).toBe(false);
    expect(ref.classList).toContain(ISSUE_REF_WIDTH);
    expect(ref.classList).toContain("inline-block");
    expect(look.on(ref)).toMatchObject(look.words("font-normal"));
    // As tall as the title's line and top-aligned in it, so it is centred
    // there rather than sat on the title's baseline (T-954).
    expect(look.on(ref)["line-height"]).toBe("1lh");
    expect(ref.classList).toContain("align-top");
  });

  it("opens the byline with the blocks, then the caller's part, when set to before", async () => {
    const blocked = await renderRow("before", {
      issue: { ...issue, blocked_by: [holding] },
    });
    expect(blocked.byline.firstElementChild).toBe(boxOf(blocked.byline));
    expect(boxOf(blocked.byline)?.firstElementChild).toBe(
      blocked.view.getByRole("img", { name: "waiting for 1 other issue(s)" }),
    );
    const plain = await renderRow("before");
    expect(plain.byline.textContent).toBe(TRAILING);
    expect(plain.byline.lastElementChild?.textContent).toBe(TRAILING);
  });

  it("sets the ref in IssueRef's monospace face in both orders (T-797)", async () => {
    for (const placement of ["before", "after"] as const) {
      const { ref } = await renderRow(placement);
      expect(look.on(ref)).toMatchObject({
        ...look.words("font-mono text-ui-sm"),
        // In the title it takes the title's line.
        ...(placement === "before" && { "line-height": "1lh" }),
      });
    }
  });
});

describe("IssueRow's checkbox (T-732, T-952, T-1085)", () => {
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

  it("keeps the box a place at the start of the row, before both bands", async () => {
    const { row, view, titleBand, byline } = await renderRow("after", {
      select: select(),
    });
    const box = view.getByRole("checkbox", { name: `select ${REF}` });
    const label = box.closest("label") as HTMLLabelElement;
    expect(row.firstElementChild).toBe(label);
    expect(titleBand.contains(label)).toBe(false);
    expect(byline.contains(label)).toBe(false);
    expect(row.classList).toContain("relative");
    // The words start 39px in, and a status menu that opens the byline reaches
    // 8px back from there (T-981): the box's hit ends where that begins. On
    // touch there is neither.
    expect(look.on(label)).toMatchObject(
      look.words("absolute inset-y-0 start-0 z-1 w-7.75"),
    );
    expect(look.on(row)).toMatchObject(look.words("ps-9.75"));
    expect(look.on(label, { touch: true })).toMatchObject(look.words("hidden"));
    expect(look.on(row, { touch: true })).toMatchObject(look.words("px-3"));
  });

  it("has the box quiet but for the row's hover, the list's selecting, a check, focus or the open card (T-1156)", async () => {
    const { view, row } = await renderRow("after", { select: select() });
    const box = view.getByRole("checkbox", { name: `select ${REF}` });
    const list = row.parentElement as HTMLElement;
    const shown = (how = {}) => look.on(box, how).opacity;
    expect(shown()).toBe("90%");
    expect(shown({ state: ":hover", at: row })).toBe("100%");
    expect(shown({ state: ":focus:focus-visible" })).toBe("100%");
    list.setAttribute("data-selecting", "");
    expect(shown()).toBe("100%");
    list.removeAttribute("data-selecting");
    row.setAttribute("data-current", "");
    expect(shown()).toBe("100%");
    row.removeAttribute("data-current");
    box.setAttribute("data-state", "checked");
    expect(shown()).toBe("100%");
  });

  it("checks the box of a selected row", async () => {
    const { view, row } = await renderRow("after", {
      select: select({ checked: true }),
    });
    expect(
      view.getByRole("checkbox", { name: `select ${REF}` }).dataset.state,
    ).toBe("checked");
    expect(row.hasAttribute("data-selected")).toBe(true);
    expect(look.on(row)["background-color"]).toBe("var(--orz-list-row-picked)");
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

/**
 * The pull-back is measured in a real browser on T-981: the dot of a status
 * menu opening the byline lands on the title's left edge. This pins what
 * decides it: only the menu reaches back, and only when it leads.
 */
describe("IssueRowStatus (T-981)", () => {
  const MENU_LEADS = "first:-ml-2";
  const statuses = [status, { ...status, id: 2, name: "Done" }];

  // No router: a status links nowhere.
  const renderStatus = (props: ComponentProps<typeof IssueRowStatus>) => {
    const { container } = render(<IssueRowStatus {...props} />);
    return {
      view: within(container),
      outer: container.firstElementChild as HTMLElement,
    };
  };

  it("is the status menu where the card can be moved, pulled back when it leads", async () => {
    const onStatus = vi.fn();
    const { view, outer } = renderStatus({ status, statuses, onStatus });
    const button = view.getByRole("button", { name: status.name });
    expect(outer.contains(button)).toBe(true);
    expect(outer.classList).toContain(MENU_LEADS);
    fireEvent.pointerDown(button, { button: 0, pointerType: "mouse" });
    // The menu is portalled out of the render's container.
    fireEvent.click(await screen.findByRole("menuitemradio", { name: /Done/ }));
    expect(onStatus).toHaveBeenCalledWith(statuses[1]);
  });

  it("is the bare status otherwise, which has nothing to pull back", () => {
    for (const props of [
      { status },
      { status, statuses },
    ] satisfies ComponentProps<typeof IssueRowStatus>[]) {
      const { view, outer } = renderStatus(props);
      expect(view.queryByRole("button")).toBeNull();
      expect(outer.textContent).toBe(status.name);
      expect(outer.className).not.toContain("first:");
    }
  });

  it("never shrinks, and keeps its stake right ahead of its name (T-952)", () => {
    for (const props of [
      { status },
      { status, statuses, onStatus: vi.fn() },
    ] satisfies ComponentProps<typeof IssueRowStatus>[]) {
      const { outer } = renderStatus(props);
      expect(look.on(outer)).toMatchObject(look.words("flex shrink-0"));
      const dots = painted(outer);
      expect(dots).toHaveLength(1);
      expect(look.on(dots[0] as Element)).toMatchObject(
        look.words("h-3.5 w-1 rounded-full"),
      );
      expect(dots[0]?.nextElementSibling?.textContent).toBe(status.name);
    }
  });

  it("takes the caller's class on the outer span", () => {
    const { outer } = renderStatus({
      status,
      className: "text-muted-foreground",
    });
    expect(outer.classList).toContain("text-muted-foreground");
  });
});

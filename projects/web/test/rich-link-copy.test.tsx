import type { QueryClient } from "@tanstack/react-query";
import { waitFor } from "@testing-library/react";
import type {
  IssueListItem,
  Member,
  MePrefs,
  Project,
  ReferenceConfig,
  TimelineEvent,
} from "@todou/shared";
import { describe, expect, it } from "vitest";
import { issueRefQuery } from "../src/api/issue-refs.ts";
import { prefsQuery } from "../src/api/prefs.ts";
import { membersQuery, projectsQuery } from "../src/api/queries.ts";
import { referenceConfigQuery } from "../src/api/references.ts";
import { IssueLink } from "../src/components/shared/issue-link.tsx";
import { MarkdownView } from "../src/components/shared/markdown-view.tsx";
import { RICH_CHIP_SKIN } from "../src/components/shared/rich-chip.ts";
import { EventRow } from "../src/components/timeline/event-row.tsx";
import { partOf } from "./orz-part.ts";
import { expectPlainRef } from "./plain-ref.ts";
import { renderWithProviders, testQueryClient } from "./render.tsx";
import { todouLook } from "./todou-look.ts";

const look = await todouLook();

/**
 * What a reader's own selection copies out of a rich reference (T-427).
 *
 * Two layers, and they prove different things. Everything above
 * "the sheet says so" is DOM: which characters sit in the one selectable
 * slot, and which of them are decoration sitting outside it. happy-dom lays
 * nothing out and applies no stylesheet, so it cannot see `user-select` or a
 * line fragment — that the browser honours these slots, and that an inline
 * chip does not push newlines into `text/plain`, is graded by
 * `scripts/rich-link-copy-smoke.mjs` against a real drag and a real Ctrl+C.
 */
const TITLE = "A parent card with a title nobody would want in a paste";

const author = {
  id: 1,
  login: "alice",
  display_name: "Alice",
  kind: "human" as const,
  avatar_url: null,
  owner: null,
};

const refItem = (number: number): IssueListItem => ({
  id: number,
  number,
  title: TITLE,
  body_preview: null,
  status: {
    id: 1,
    name: "Todo",
    category: "open",
    color: "#6b7280",
    position: 0,
    is_default: true,
    remind_once: false,
  },
  author,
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
});

const members: Member[] = [
  {
    user: {
      id: 7,
      login: "alicia",
      display_name: "Alicia Recent",
      kind: "human",
      avatar_url: null,
      owner: null,
    },
    role: "writer",
    created_at: "2026-01-01T00:00:00Z",
    owner_role: null,
  },
  {
    user: {
      id: 8,
      login: "bot-one",
      display_name: "Bot One",
      kind: "machine",
      avatar_url: null,
      owner: null,
    },
    role: "writer",
    created_at: "2026-01-01T00:00:00Z",
    owner_role: null,
  },
];

const PREFS: MePrefs = {
  show_weak_unread: true,
  ref_placement_list: "before",
  ref_placement_board: "own_line",
  ref_placement_detail: "before",
  ref_placement_reference: "before",
  truncate_ref_title: true,
  show_repeated_ref_title: false,
  open_external_links_in_new_tab: false,
  project_icon_fallback: "colorful_text",
  user_avatar_fallback: "monochrome_text",
  load_external_images: false,
  html_network_access: false,
};

function seeded(overrides: Partial<MePrefs> = {}): QueryClient {
  const client = testQueryClient();
  client.setQueryData(prefsQuery.queryKey, { ...PREFS, ...overrides });
  client.setQueryData(membersQuery("todou").queryKey, members);
  client.setQueryData<Project[]>(
    projectsQuery.queryKey,
    ["todou", "mirror"].map((slug, index) => ({
      id: index + 1,
      slug,
      name: slug,
      description: "",
      created_at: "2026-08-12T00:00:00Z",
    })),
  );
  for (const [slug, prefix] of [
    ["todou", "T"],
    ["mirror", "M"],
  ] as const) {
    client.setQueryData<ReferenceConfig>(referenceConfigQuery(slug).queryKey, {
      format: { prefix, history: [] },
      autolinks: [],
    });
    client.setQueryData(issueRefQuery(slug, 7).queryKey, refItem(7));
  }
  return client;
}

const linkTo = (root: ParentNode, selector = "a[data-issue-link='7']") =>
  waitFor(() => {
    const el = root.querySelector<HTMLAnchorElement>(selector);
    expect(el).not.toBeNull();
    return el as HTMLAnchorElement;
  });

/**
 * The characters a natural selection over this chip has to produce: the text
 * of the selectable slots in DOM order, with every decoration excluded by
 * sitting outside them rather than by being filtered here.
 */
function copyable(link: Element, attribute: string): string {
  const slots = [...link.querySelectorAll(`[${attribute}]`)];
  for (const slot of slots) {
    expect(slot.querySelector(`[${attribute}]`)).toBeNull();
    for (const inside of [slot, ...slot.querySelectorAll("*")]) {
      expect(
        inside.matches(
          "[data-ref-decoration], [data-ref-note], [data-mention-decoration], [data-ref-title]",
        ),
      ).toBe(false);
    }
  }
  return slots.map((slot) => slot.textContent).join("");
}

describe("an ordinary reference copies its canonical ref (T-427)", () => {
  it.each([
    { placement: "before", shown: `T-7 ${TITLE}` },
    { placement: "after", shown: `${TITLE} T-7` },
  ] as const)(
    "puts the ref in one slot and the title outside it, $placement",
    async ({ placement, shown }) => {
      const view = renderWithProviders(
        <MarkdownView source={null} slug="todou">
          {"see [T-7](/projects/todou/issues/7)"}
        </MarkdownView>,
        seeded({ ref_placement_reference: placement }),
      );
      const link = await linkTo(view.container);
      expect(link.textContent).toBe(shown);
      expect(copyable(link, "data-ref-token")).toBe("T-7");
      // The separator is a real character, so a long title has somewhere to
      // wrap — and it is a decoration, so it is not part of the identity.
      expect(
        [...link.querySelectorAll("[data-ref-decoration]")].map(
          (node) => node.textContent,
        ),
      ).toEqual([" "]);
    },
  );

  it("qualifies a foreign card without letting a space into the slot", async () => {
    const view = renderWithProviders(
      <MarkdownView source={null} slug="todou">
        {"see [M-7](/projects/mirror/issues/7)"}
      </MarkdownView>,
      seeded(),
    );
    const link = await linkTo(view.container);
    expect(copyable(link, "data-ref-token")).toBe("mirror/M-7");
    expect(copyable(link, "data-ref-token")).not.toMatch(/\s/);
  });

  it.each([false, true])(
    "keeps the note for the current card out of the slot, truncate=%s",
    async (truncate_ref_title) => {
      const view = renderWithProviders(
        <MarkdownView source={null} slug="todou" issueNumber={7}>
          {
            "see [T-7](/projects/todou/issues/7) and [T-7](/projects/todou/issues/7)"
          }
        </MarkdownView>,
        seeded({ truncate_ref_title }),
      );
      await waitFor(() => {
        expect(
          view.container.querySelectorAll("a[data-issue-link='7']"),
        ).toHaveLength(2);
      });
      const links = [
        ...view.container.querySelectorAll<HTMLAnchorElement>(
          "a[data-issue-link='7']",
        ),
      ];
      expect(links.map((link) => link.textContent)).toEqual([
        "T-7 (current)",
        "T-7",
      ]);
      for (const link of links) {
        expect(copyable(link, "data-ref-token")).toBe("T-7");
      }
      expect(links[0]?.querySelector("[data-ref-note]")?.textContent).toBe(
        "(current)",
      );
      expect(links[1]?.querySelector("[data-ref-note]")).toBeNull();
    },
  );

  it("leaves the status glyph and the chip's own box out of the slot", async () => {
    const view = renderWithProviders(
      <MarkdownView source={null} slug="todou">
        {"see [T-7](/projects/todou/issues/7)"}
      </MarkdownView>,
      seeded(),
    );
    const link = await linkTo(view.container);
    expect(link.querySelector("[data-ref-token] svg")).toBeNull();
    // orz's wrapping chip (T-800) draws the glyph as the link's own first
    // child, outside the label that holds the slot.
    expect(link.hasAttribute("data-ref-chip")).toBe(true);
    partOf(link, "link-chip");
    expect(link.hasAttribute("data-wrap")).toBe(true);
    expect(link.firstElementChild?.tagName.toLowerCase()).toBe("svg");
    // A flex box lays each child on its own line fragment, and the clipboard
    // serialises those fragments as newlines even where the DOM spells none.
    for (const element of [link, ...link.querySelectorAll("*")]) {
      const classes = (element.getAttribute("class") ?? "").split(" ");
      for (const banned of ["flex", "inline-flex", "grid", "inline-grid"]) {
        expect(classes).not.toContain(banned);
      }
    }
  });
});

describe("a mention copies its current login (T-427)", () => {
  it("holds @login in the slot and the avatar outside it", async () => {
    const view = renderWithProviders(
      <MarkdownView source={null} slug="todou">
        {"see [@alice](/users/7)"}
      </MarkdownView>,
      seeded(),
    );
    const link = await linkTo(view.container, "a[data-mention-link='7']");
    expect(copyable(link, "data-mention-token")).toBe("@alicia");
    expect(link.classList.contains("todou-mention-link")).toBe(true);
    const decoration = link.querySelector("[data-mention-decoration]");
    expect(decoration?.querySelector("[data-mention-token]")).toBeNull();
    // The avatar's fallback is the reader's initials as real text; it has to
    // be inside the part the sheet makes unselectable.
    expect(decoration?.textContent).toBe("AR");
    expect(link.textContent).toBe("AR@alicia");
  });
});

describe("the slots stop at the markdown body (T-427)", () => {
  const event: TimelineEvent = {
    type: "event",
    id: 1,
    event_type: "referenced",
    actor: author,
    agent_context: null,
    payload: { by_issue: 7 },
    created_at: "2026-08-12T00:00:00Z",
  };

  it("leaves a timeline event row an ordinary anchor", async () => {
    const view = renderWithProviders(
      <EventRow event={event} slug="todou" />,
      seeded(),
    );
    const link = await linkTo(view.container);
    expectPlainRef(link, look);
    expect(
      link.querySelector(
        "[data-ref-token], [data-ref-decoration], [data-ref-note]",
      ),
    ).toBeNull();
    expect(link.textContent).toBe(`T-7 ${TITLE}`);
  });
});

/**
 * The sheet is what actually hands the browser these slots, and happy-dom
 * cannot be watched doing so. Its compiled rules still answer the question.
 */
describe("a mention says which parts are selectable (T-427)", () => {
  const mention = async () => {
    const view = renderWithProviders(
      <MarkdownView source={null} slug="todou">
        {"see [@alice](/users/7) and [@bot-one](/users/8)"}
      </MarkdownView>,
      seeded(),
    );
    return [
      await linkTo(view.container, "a[data-mention-link='7']"),
      await linkTo(view.container, "a[data-mention-link='8']"),
    ] as const;
  };

  it("makes the login an atom the browser selects whole", async () => {
    for (const link of await mention()) {
      const token = link.querySelector("[data-mention-token]") as Element;
      expect(look.on(token)).toMatchObject(look.words("select-all"));
    }
  });

  it("keeps the avatar out of a selection on its own terms", async () => {
    // Written on the node, not inherited from a root `none`: engines differ
    // on whether `user-select` reaches a child of an `all` ancestor.
    for (const link of await mention()) {
      const avatar = link.querySelector("[data-mention-decoration]") as Element;
      for (const el of [link, avatar]) {
        expect(look.on(el)).toMatchObject(look.words("select-none"));
      }
    }
  });

  it("draws no flex box, whatever the avatar asks for elsewhere", async () => {
    for (const link of await mention()) {
      const avatar = link.querySelector("[data-mention-decoration]") as Element;
      for (const el of [avatar, ...avatar.querySelectorAll("span, img")]) {
        expect(look.on(el).display).toBe("inline-block");
      }
    }
  });
});

/**
 * An issue reference's copy rules ride on its own nodes since T-800, as
 * Tailwind classes on the parts of orz's wrapping LinkChip. The same rules,
 * read off the DOM.
 */
describe("an issue chip says which parts are selectable (T-800)", () => {
  async function chip(placement: "before" | "after") {
    const view = renderWithProviders(
      <MarkdownView source={null} slug="todou">
        {"see [T-7](/projects/todou/issues/7) here"}
      </MarkdownView>,
      seeded({ ref_placement_reference: placement }),
    );
    return linkTo(view.container);
  }
  const classes = (el: Element | null) =>
    (el?.getAttribute("class") ?? "").split(/\s+/);

  it("makes the ref an atom the browser selects whole", async () => {
    const link = await chip("before");
    const token = link.querySelector("[data-ref-token]");
    expect(classes(token)).toContain("select-all");
  });

  it("keeps this project's number on one line, and lets another's break", async () => {
    const view = renderWithProviders(
      <>
        <IssueLink slug="todou" number={7} pageSlug="todou" inBody />
        <IssueLink slug="todou" number={7} pageSlug="elsewhere" inBody />
      </>,
      seeded(),
    );
    const tokens = await waitFor(() => {
      const found = view.container.querySelectorAll("[data-ref-token]");
      expect(found).toHaveLength(2);
      return [...found];
    });
    // With its slug it can be wider than a phone's column, and
    // rich-link-copy-smoke drags across it there.
    expect(
      tokens.map((token) => classes(token).includes("whitespace-nowrap")),
    ).toEqual([true, false]);
  });

  it("keeps the decorations and the title out of a selection on their own", async () => {
    const link = await chip("before");
    // Written on each node, not inherited from a root `none`: engines differ
    // on whether `user-select` reaches a child of an `all` ancestor.
    const parts = [
      ...link.querySelectorAll("[data-ref-decoration], [data-ref-title]"),
    ];
    expect(parts.length).toBeGreaterThanOrEqual(2);
    for (const part of parts) expect(classes(part)).toContain("select-none");
  });

  it("lays the chip out inline, its title text that breaks with the prose", async () => {
    const link = await chip("after");
    partOf(link, "link-chip");
    expect(link.hasAttribute("data-wrap")).toBe(true);
    // A box cannot break, and a title that could not break moved whole onto
    // the next line and was cut there (T-541).
    const title = link.querySelector("[data-ref-title]");
    expect(classes(title).join(" ")).not.toMatch(
      /\b(block|inline-block|flex|inline-flex|truncate|overflow-|max-w-|text-ellipsis)\b/,
    );
  });

  // A leading of the chip's own drops the title below the prose, because
  // `overflow: hidden` makes its bottom edge the baseline and
  // `vertical-align: bottom` only lands that edge on the line's baseline
  // when the box is as tall as the line box (T-460 measured 2.59px at 320,
  // 390 and 1280px). A sheet that quietly gets its own leading back is the
  // shape the browser smoke grades.
  it("gives a comment's link the body's own leading", () => {
    const link = "a.todou-issue-link.todou-comment-reference-link";
    for (const worn of [link, `${link}.${RICH_CHIP_SKIN}`]) {
      expect(look.of(worn)["line-height"]).toBe("inherit");
    }
  });

  // A CJK name otherwise breaks between any two of its characters, and the
  // chip's end split one across two lines (T-720).
  it("keeps a comment author's name whole unless it cannot fit a line", () => {
    expect(
      look.of(
        ".todou-comment-reference--place-body .todou-comment-reference-author",
      ),
    ).toMatchObject({ "word-break": "keep-all", "overflow-wrap": "anywhere" });
  });
});

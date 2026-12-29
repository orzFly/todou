import type { QueryClient } from "@tanstack/react-query";
import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type {
  Issue,
  Project,
  ReferenceDirectory,
  TimelineComment,
} from "@todou/shared";
import { useRef } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { projectQuery } from "../src/api/queries.ts";
import { referenceDirectoryQuery } from "../src/api/references.ts";
import {
  CommentItem,
  type Viewer,
} from "../src/components/timeline/comment-item.tsx";
import {
  QuoteReplyProvider,
  useQuoteSink,
} from "../src/components/timeline/quote-reply.tsx";
import { RunPlaceContext } from "../src/components/timeline/timeline-run.tsx";
import { BodyBlock } from "../src/pages/issue-detail.tsx";
import { stubPointer } from "./pointer.ts";
import { renderWithProviders, testQueryClient, windowAt } from "./render.tsx";

vi.mock("sonner", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  toast: { success: vi.fn(), error: vi.fn() },
}));
const { toast } = await import("sonner");

const author = {
  id: 2,
  login: "alice",
  display_name: "Alice",
  kind: "human" as const,
  avatar_url: null,
  owner: null,
};

const BODY = "First paragraph.\n\nSecond **paragraph**.";

function comment(overrides: Partial<TimelineComment> = {}): TimelineComment {
  return {
    type: "comment",
    id: 1234,
    author,
    body: BODY,
    component: null,
    created_at: "2026-08-11T00:00:00Z",
    edited_at: null,
    resolved_at: null,
    hidden_at: null,
    agent_context: null,
    ...overrides,
  };
}

/** Stands in for the page's comment box, so quotes have somewhere to land. */
function Sink({ onQuote }: { onQuote: (markdown: string) => void }) {
  const box = useRef<HTMLTextAreaElement>(null);
  useQuoteSink((markdown) => {
    onQuote(markdown);
    box.current?.focus();
  });
  return <textarea ref={box} aria-label="Write a comment" />;
}

function project(slug: string, overrides: Partial<Project> = {}): Project {
  return {
    id: slug.length,
    slug,
    name: slug,
    description: "",
    created_at: "2026-01-01T00:00:00Z",
    // The picker keeps only the projects the reader may file a card in, so a
    // fixture with no role at all would empty every list here.
    viewer_role: "writer",
    ...overrides,
  };
}

/**
 * Seeded so the submenu has somewhere to file the new card. The single-project
 * query as well as the list: the pinned current row reads that one, and on a
 * real page `project-layout` has already fetched it.
 */
function clientWith(
  projects: Project[],
  current: Project = project("p"),
  directory?: ReferenceDirectory,
): QueryClient {
  const client = testQueryClient();
  client.setQueryData(["projects"], projects);
  client.setQueryData(projectQuery(current.slug).queryKey, current);
  if (directory)
    client.setQueryData(referenceDirectoryQuery.queryKey, directory);
  return client;
}

function renderComment(
  options: {
    viewer?: Viewer;
    onQuote?: (markdown: string) => void;
    comment?: TimelineComment;
    projects?: Project[];
    /** The project the comment lives in, as its own query answers for it. */
    current?: Project;
    directory?: ReferenceDirectory;
  } = {},
) {
  const client = clientWith(
    options.projects ?? [project("p"), project("other")],
    options.current,
    options.directory,
  );
  const view = renderWithProviders(
    <QuoteReplyProvider>
      {options.onQuote && <Sink onQuote={options.onQuote} />}
      <CommentItem
        slug="p"
        issueNumber={7}
        comment={options.comment ?? comment()}
        viewer={options.viewer ?? null}
      />
    </QuoteReplyProvider>,
    client,
  );
  return { ...view, client };
}

type View = ReturnType<typeof renderWithProviders>;

/** A whole one: a menu closed by a press waits for its end to take the next. */
function press(element: Element) {
  const mouse = { button: 0, pointerType: "mouse" };
  fireEvent.pointerDown(element, mouse);
  fireEvent.pointerUp(element, mouse);
}

/**
 * Radix opens on pointerdown, which is also when the selection is read.
 *
 * `collapseSelection` supplies what a real browser does on that press and
 * happy-dom does not: the default action drops the selection. Without it the
 * menu's fallback read finds the selection still standing, and the capture on
 * pointerdown goes untested.
 */
async function openMenu(
  view: View,
  {
    collapseSelection = false,
    name = "Comment actions",
  }: { collapseSelection?: boolean; name?: string | RegExp } = {},
) {
  const trigger = await waitFor(() =>
    within(view.container).getByRole("button", { name }),
  );
  press(trigger);
  if (collapseSelection) window.getSelection()?.removeAllRanges();
  await waitFor(() => expect(screen.getByRole("menu")).toBeTruthy());
  return trigger;
}

/** With what it does as it goes, which is to give the focus back. */
async function menuGone() {
  await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
  await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
}

function itemNames(): string[] {
  return within(screen.getByRole("menu"))
    .getAllByRole("menuitem")
    .map((el) => el.textContent ?? "");
}

function menuItem(name: string): HTMLElement {
  return within(screen.getByRole("menu")).getByRole("menuitem", { name });
}

/** Where "paragraph" is in the body's second one, and the marks around it. */
const PARAGRAPH = { from: 27, to: 36 };

/** Select a word of the rendered body's second block. */
async function selectWord(view: View) {
  const bold = await waitFor(() => {
    const strong = view.container.querySelector("p[data-loc] strong");
    if (!strong?.firstChild) throw new Error("body not drawn yet");
    return strong.firstChild;
  });
  window.getSelection()?.setBaseAndExtent(bold, 0, bold, 9);
}

/** Select the rendered body's second block, source lines 3-3. */
async function selectSecondParagraph(view: View) {
  const second = await waitFor(() => {
    const blocks = view.container.querySelectorAll("p[data-loc]");
    if (blocks.length < 2) throw new Error("body not stamped yet");
    return blocks[1] as HTMLElement;
  });
  const range = document.createRange();
  range.selectNodeContents(second);
  const selection = window.getSelection();
  selection?.removeAllRanges();
  selection?.addRange(range);
}

let writeText: ReturnType<typeof vi.fn>;

beforeEach(() => {
  writeText = vi.fn().mockResolvedValue(undefined);
  Object.defineProperty(navigator, "clipboard", {
    value: { writeText },
    configurable: true,
  });
});

afterEach(() => {
  window.getSelection()?.removeAllRanges();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

describe("EntryActionsMenu on a comment", () => {
  it("offers the four actions to a reader holding nothing", async () => {
    const view = renderComment({ onQuote: () => {} });
    await openMenu(view);
    expect(itemNames()).toEqual([
      "Copy link",
      "Copy reference",
      "Copy Markdown",
      "Quote reply",
      "Reference in a new issue",
    ]);
    expect(
      document.querySelectorAll('[data-slot="dropdown-menu-separator"]'),
    ).toHaveLength(0);
  });

  it("puts Hide and Delete under a rule for a reader who holds them", async () => {
    const view = renderComment({
      viewer: { id: 2, role: "admin" },
      onQuote: () => {},
    });
    await openMenu(view);
    expect(itemNames()).toEqual([
      "Edit",
      "Copy link",
      "Copy reference",
      "Copy Markdown",
      "Quote reply",
      "Reference in a new issue",
      "Hide comment",
      "Delete comment…",
    ]);
    expect(
      document.querySelectorAll('[data-slot="dropdown-menu-separator"]'),
    ).toHaveLength(1);
  });

  it("copies an absolute permalink pointing at this comment", async () => {
    const view = renderComment();
    await openMenu(view);
    fireEvent.click(menuItem("Copy link"));
    await waitFor(() =>
      expect(writeText).toHaveBeenCalledExactlyOnceWith(
        `${window.location.origin}/projects/p/issues/7#comment-1234`,
      ),
    );
    await waitFor(() => expect(toast.success).toHaveBeenCalledOnce());
  });

  it("copies the comment's reference, spelled as a body writes it (T-696)", async () => {
    const view = renderComment();
    await openMenu(view);
    fireEvent.click(menuItem("Copy reference"));
    // Never `#1234`: in a body that names issue 1234.
    await waitFor(() =>
      expect(writeText).toHaveBeenCalledExactlyOnceWith("#comment-1234"),
    );
  });

  it("carries the header's pencil for narrow screens only (T-696)", async () => {
    const wide = renderComment({ viewer: { id: 2, role: "admin" } });
    // The two halves of one swap: either missing leaves a width with no way
    // to edit, or with two.
    await within(wide.container).findByRole("button", { name: "edit comment" });
    await openMenu(wide);
    expect(menuItem("Edit").classList).toContain("sm:hidden");
    wide.unmount();

    windowAt(390);
    const view = renderComment({ viewer: { id: 2, role: "admin" } });
    await openMenu(view, { name: /^Comment actions / });
    expect(
      within(view.container).queryByRole("button", { name: "edit comment" }),
    ).toBeNull();
    fireEvent.click(menuItem("Edit"));
    // At once: an iPhone's keyboard comes for no focus given later (T-1286).
    const editor = screen.getByRole("textbox", { name: "Edit comment" });
    expect(document.activeElement).toBe(editor);
    // Not the trigger, which the menu would hand it back to.
    await menuGone();
    expect(document.activeElement).toBe(editor);
  });

  it("copies the stored markdown, not the rendered text", async () => {
    const view = renderComment();
    await openMenu(view);
    fireEvent.click(menuItem("Copy Markdown"));
    await waitFor(() =>
      expect(writeText).toHaveBeenCalledExactlyOnceWith(BODY),
    );
  });

  it("says so when the browser has no clipboard", async () => {
    writeText.mockRejectedValue(new Error("denied"));
    const view = renderComment();
    await openMenu(view);
    fireEvent.click(menuItem("Copy link"));
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith(
        "Clipboard is unavailable in this browser",
      ),
    );
    expect(toast.success).not.toHaveBeenCalled();
  });

  it("quotes the whole body when nothing is selected", async () => {
    const onQuote = vi.fn();
    const view = renderComment({ onQuote });
    await openMenu(view);
    fireEvent.click(menuItem("Quote reply"));
    await waitFor(() => expect(onQuote).toHaveBeenCalledExactlyOnceWith(BODY));
  });

  it("gives the comment box the focus in the tap itself, and leaves it there (T-1286)", async () => {
    const view = renderComment({ onQuote: () => {} });
    await openMenu(view);
    fireEvent.click(menuItem("Quote reply"));
    const box = screen.getByRole("textbox", { name: "Write a comment" });
    expect(document.activeElement).toBe(box);
    await menuGone();
    expect(document.activeElement).toBe(box);
  });

  it("quotes only the selected words, with the marks around them (T-1299)", async () => {
    const onQuote = vi.fn();
    const view = renderComment({ onQuote });
    await selectWord(view);

    await openMenu(view, { collapseSelection: true });
    fireEvent.click(menuItem("Quote reply"));
    expect(onQuote).toHaveBeenCalledExactlyOnceWith("**paragraph**");
  });

  it("forgets what was selected the last time it was open", async () => {
    const onQuote = vi.fn();
    const view = renderComment({ onQuote });
    await selectWord(view);
    await openMenu(view, { collapseSelection: true });
    fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
    await menuGone();

    await openMenu(view);
    fireEvent.click(menuItem("Quote reply"));
    expect(onQuote).toHaveBeenCalledExactlyOnceWith(BODY);
  });

  it("quotes a selected block in its source form", async () => {
    const onQuote = vi.fn();
    const view = renderComment({ onQuote });
    await selectSecondParagraph(view);

    await openMenu(view);
    fireEvent.click(menuItem("Quote reply"));
    await waitFor(() =>
      expect(onQuote).toHaveBeenCalledExactlyOnceWith("Second **paragraph**."),
    );
  });

  it("keeps the selection the press underneath it drops", async () => {
    const onQuote = vi.fn();
    const view = renderComment({ onQuote });
    await selectSecondParagraph(view);

    await openMenu(view, { collapseSelection: true });
    fireEvent.click(menuItem("Quote reply"));
    await waitFor(() =>
      expect(onQuote).toHaveBeenCalledExactlyOnceWith("Second **paragraph**."),
    );
  });

  it("drops Quote reply when the card has no comment box", async () => {
    const view = renderComment();
    await openMenu(view);
    expect(itemNames()).not.toContain("Quote reply");
  });

  it("drops both body actions when there is no body", async () => {
    const view = renderComment({
      comment: comment({ body: "   \n  " }),
      onQuote: () => {},
    });
    await openMenu(view);
    expect(itemNames()).toEqual([
      "Copy link",
      "Copy reference",
      "Reference in a new issue",
    ]);
  });

  it("keeps them for a body that renders as nothing but an HTML comment", async () => {
    // MarkdownView has no rehype-raw, so this is escaped and shown as text:
    // the reader can see it, and it is what Copy Markdown would hand over.
    const view = renderComment({
      comment: comment({ body: "<!-- a note to nobody -->" }),
      onQuote: () => {},
    });
    await openMenu(view);
    expect(itemNames()).toEqual([
      "Copy link",
      "Copy reference",
      "Copy Markdown",
      "Quote reply",
      "Reference in a new issue",
    ]);
  });
});

/**
 * Not scoped to the menu: an open submenu is a second `role="menu"`, and
 * scoping would throw there rather than find the row it holds open.
 */
function referenceRow(): HTMLElement {
  return screen.getByRole("menuitem", { name: "Reference in a new issue" });
}

/**
 * The submenu, a search box over a list. It carries the name for both: a
 * screen reader said it twice where its list had it as well (UI-688).
 */
const SUBMENU = { name: "Reference in a new issue" } as const;
const projectList = () =>
  within(screen.getByRole("dialog", SUBMENU)).getByRole("listbox");
const queryProjectList = () => screen.queryByRole("dialog", SUBMENU);

/**
 * Open the `…`, then the Reference submenu, and return its listbox.
 *
 * With `→`, not a click: a click on that row now files the card in this
 * project, which would send every caller of this helper somewhere else.
 */
async function openQuoteTargets(view: View) {
  await openMenu(view);
  fireEvent.keyDown(referenceRow(), { key: "ArrowRight" });
  return waitFor(() => projectList());
}

function quoteParams(option: HTMLElement): URLSearchParams {
  const href = option.getAttribute("href") ?? "";
  return new URLSearchParams(href.slice(href.indexOf("?")));
}

/** Which project a row files the new card in, read off its own href. */
function targetSlug(option: HTMLElement): string {
  return (option.getAttribute("href") ?? "").split("/")[2] ?? "";
}

describe("Reference in a new issue", () => {
  it("offers every project as a real link carrying the quote source", async () => {
    const view = renderComment();
    const listbox = await openQuoteTargets(view);
    const options = within(listbox).getAllByRole("option");
    expect(options.map((el) => el.tagName)).toEqual(["A", "A"]);

    const other = options.find((el) => el.textContent?.includes("other"));
    if (other === undefined) throw new Error("no option for other");
    expect((other.getAttribute("href") ?? "").split("?")[0]).toBe(
      "/projects/other/issues/new",
    );
    const params = quoteParams(other);
    expect(params.get("quote_project")).toBe("p");
    expect(params.get("quote_issue")).toBe("7");
    expect(params.get("quote_comment")).toBe("1234");
    expect(params.has("quote_part")).toBe(false);
  });

  it("takes along which part of the text is selected (T-1299)", async () => {
    const view = renderComment();
    await selectWord(view);
    await openMenu(view, { collapseSelection: true });
    const part = `${PARAGRAPH.from}-${PARAGRAPH.to}`;
    expect(BODY.slice(PARAGRAPH.from, PARAGRAPH.to)).toBe("paragraph");
    expect(quoteParams(referenceRow()).get("quote_part")).toBe(part);

    fireEvent.keyDown(referenceRow(), { key: "ArrowRight" });
    const listbox = await waitFor(() => projectList());
    for (const option of within(listbox).getAllByRole("option")) {
      expect(quoteParams(option).get("quote_part")).toBe(part);
    }
  });

  it("puts focus in the search box the submenu opens with", async () => {
    const view = renderComment({
      projects: Array.from({ length: 9 }, (_, i) => project(`p${i}`)),
    });
    await openQuoteTargets(view);
    const input = screen.getByRole("combobox");
    await waitFor(() => expect(document.activeElement).toBe(input));
  });

  it("leaves ArrowLeft in the search box to the search box", async () => {
    const view = renderComment({
      projects: Array.from({ length: 9 }, (_, i) => project(`p${i}`)),
    });
    const listbox = await openQuoteTargets(view);
    const input = screen.getByRole("combobox") as HTMLInputElement;
    fireEvent.change(input, { target: { value: "p" } });
    input.setSelectionRange(1, 1);
    fireEvent.keyDown(input, { key: "ArrowLeft" });
    // Radix closes a submenu on ArrowLeft; inside a text box past its start
    // that key moves the caret, so the menu has to stay standing.
    expect(listbox.isConnected).toBe(true);
    expect(queryProjectList()).toBeTruthy();
  });

  it("filters the destinations by name", async () => {
    const view = renderComment({
      projects: Array.from({ length: 9 }, (_, i) => project(`p${i}`)),
    });
    const listbox = await openQuoteTargets(view);
    fireEvent.change(screen.getByRole("combobox"), {
      target: { value: "p7" },
    });
    await waitFor(() =>
      expect(within(listbox).getAllByRole("option")).toHaveLength(1),
    );
  });

  it("finds a project by its REF prefix (T-798)", async () => {
    const view = renderComment({
      projects: [project("p"), project("other"), project("third")],
      directory: {
        entries: [
          {
            prefix: "OTH",
            slug: "other",
            from: "2020-01-01T00:00:00Z",
            to: null,
          },
        ],
        contested: [],
      },
    });
    const listbox = await openQuoteTargets(view);
    fireEvent.change(screen.getByRole("combobox"), {
      target: { value: "OTH" },
    });
    await waitFor(() =>
      expect(within(listbox).getAllByRole("option").map(targetSlug)).toEqual([
        "other",
      ]),
    );
  });

  it("says so when nothing matches (T-798)", async () => {
    const view = renderComment();
    await openQuoteTargets(view);
    fireEvent.change(screen.getByRole("combobox"), {
      target: { value: "zzz" },
    });
    expect(await screen.findByText("No matching projects")).toBeTruthy();
  });

  it("goes to the project on a plain click and closes the whole menu (T-798)", async () => {
    const view = renderComment();
    const listbox = await openQuoteTargets(view);
    const other = within(listbox)
      .getAllByRole("option")
      .find((el) => targetSlug(el) === "other");
    if (other === undefined) throw new Error("no option for other");
    fireEvent.click(other);
    await waitFor(() =>
      expect(view.router.state.location.pathname).toBe(
        "/projects/other/issues/new",
      ),
    );
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("raises the keyboard under a finger, for the title of the page to come (T-1286)", async () => {
    stubPointer("coarse");
    const view = renderComment();
    const listbox = await openQuoteTargets(view);
    fireEvent.click(within(listbox).getAllByRole("option")[0] as HTMLElement);
    const field = document.activeElement as HTMLElement;
    expect(field.tagName).toBe("INPUT");
    expect(field.getAttribute("aria-label")).toBe("Title");
    await waitFor(() =>
      expect(view.router.state.location.pathname).toBe(
        "/projects/p/issues/new",
      ),
    );
    await menuGone();
    expect(document.activeElement).toBe(field);
    field.blur();
    await waitFor(() => expect(field.isConnected).toBe(false));
  });

  it.each([
    ["in the menu's own sheet on a phone", "coarse", 700, true],
    ["out of the menu under a mouse", "fine", 700, false],
    ["out of the menu on a tablet", "coarse", 1024, false],
  ] as const)(
    "has the projects %s (T-1289)",
    async (_, pointer, width, isInside) => {
      stubPointer(pointer);
      windowAt(width);
      for (const viewer_role of ["admin", "reader"] as const) {
        const here = project("p", { viewer_role });
        const view = renderComment({
          projects: [here, project("other")],
          current: here,
        });
        const list = await openQuoteTargets(view);
        const menu = document.querySelector(".orz-dropdown-menu-content");
        expect(menu?.getAttribute("data-form") === "sheet").toBe(isInside);
        expect(menu?.contains(list)).toBe(isInside);
        view.unmount();
      }
    },
  );

  it("leaves the menu standing after a Ctrl-click on a project (T-798)", async () => {
    const view = renderComment();
    const listbox = await openQuoteTargets(view);
    const other = within(listbox)
      .getAllByRole("option")
      .find((el) => targetSlug(el) === "other");
    if (other === undefined) throw new Error("no option for other");
    fireEvent.click(other, { ctrlKey: true });
    expect(view.router.state.location.pathname).toBe("/");
    expect(screen.getByRole("menu")).toBeTruthy();
    expect(projectList()).toBeTruthy();
  });

  it("puts this project first, marked (current), and only once", async () => {
    const view = renderComment();
    const listbox = await openQuoteTargets(view);
    const options = within(listbox).getAllByRole("option");

    expect(targetSlug(options[0])).toBe("p");
    expect(options[0].textContent).toContain("(current)");
    // Pinned means moved, not copied: the list it came in with holds it too.
    expect(options.map(targetSlug)).toEqual(["p", "other"]);
    for (const other of options.slice(1)) {
      expect(other.textContent).not.toContain("(current)");
    }
  });

  it("marks it beside the name, leaving the spelling column alone", async () => {
    const view = renderComment();
    const listbox = await openQuoteTargets(view);
    const row = within(listbox).getAllByRole("option")[0];
    const spelling = row.querySelector('[data-slot="project-spelling"]');
    const note = [...row.querySelectorAll("span")].find(
      (el) => el.textContent === "(current)",
    );
    if (spelling === null || note === undefined) {
      throw new Error("the pinned row lost its note or its spelling token");
    }

    // The token is `ml-auto` and every other row's sits flush right; a note
    // hung past it would push that one row's token out of the column.
    expect(note.compareDocumentPosition(spelling)).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    );
  });

  it("orders the rest the way the navbar switcher does", async () => {
    const view = renderComment({
      // Handed over oldest-first, so passing the list through unsorted cannot
      // produce the expected order. With no visit recorded, the frecency
      // comparator degrades to newest first.
      projects: [
        project("p"),
        project("older", { created_at: "2026-01-02T00:00:00Z" }),
        project("newest", { created_at: "2026-03-01T00:00:00Z" }),
        project("middle", { created_at: "2026-02-01T00:00:00Z" }),
      ],
      // Older than all of them, so a pinned row that got sorted along with
      // the rest would fall to the bottom instead of holding the top.
      current: project("p", { created_at: "2026-01-01T00:00:00Z" }),
    });
    const listbox = await openQuoteTargets(view);
    expect(within(listbox).getAllByRole("option").map(targetSlug)).toEqual([
      "p",
      "newest",
      "middle",
      "older",
    ]);
  });

  it("offers only the projects the reader may file a card in", async () => {
    const view = renderComment({
      projects: [
        project("readable", { viewer_role: "reader" }),
        project("reportable", { viewer_role: "reporter" }),
        // A server predating the field sends no role at all.
        project("roleless", { viewer_role: undefined }),
      ],
    });
    const listbox = await openQuoteTargets(view);
    expect(within(listbox).getAllByRole("option").map(targetSlug)).toEqual([
      "p",
      "reportable",
    ]);
  });
});

/** The card's own project takes no card from this reader (T-1092). */
describe("Reference in a new issue, from a project the reader only reads", () => {
  const reads = project("p", { viewer_role: "reader" });
  const names = ["Copy link", "Copy reference", "Copy Markdown", "Quote reply"];

  it("lists the others alone, under a row that goes nowhere itself", async () => {
    const view = renderComment({
      onQuote: () => {},
      projects: [reads, project("other"), project("third")],
      current: reads,
    });
    await openMenu(view);
    expect(itemNames()).toEqual([...names, "Reference in a new issue"]);
    const row = referenceRow();
    expect(row.tagName).not.toBe("A");
    expect(row.hasAttribute("href")).toBe(false);

    // Every way in opens the list, the mouse's click with it.
    fireEvent.click(row);
    const listbox = await waitFor(() => projectList());
    expect(view.router.state.location.pathname).toBe("/");
    const options = within(listbox).getAllByRole("option");
    expect(options.map(targetSlug).sort()).toEqual(["other", "third"]);
    expect(listbox.textContent).not.toContain("(current)");
    expect(quoteParams(options[0] as HTMLElement).get("quote_comment")).toBe(
      "1234",
    );
  });

  it("opens the list on Enter too", async () => {
    const view = renderComment({
      projects: [reads, project("other")],
      current: reads,
    });
    await openMenu(view);
    fireEvent.keyDown(referenceRow(), { key: "Enter" });
    await waitFor(() => projectList());
    expect(view.router.state.location.pathname).toBe("/");
  });

  it("is gone where no project takes one", async () => {
    const view = renderComment({
      onQuote: () => {},
      projects: [reads, project("readable", { viewer_role: "reader" })],
      current: reads,
    });
    await openMenu(view);
    expect(itemNames()).toEqual(names);
  });

  it("comes last, once the list of projects has been read", async () => {
    const view = renderComment({ onQuote: () => {}, current: reads });
    view.client.removeQueries({ queryKey: ["projects"] });
    await openMenu(view);
    expect(itemNames()).toEqual(names);
    act(() => {
      view.client.setQueryData(["projects"], [reads, project("other")]);
    });
    await waitFor(() =>
      expect(itemNames()).toEqual([...names, "Reference in a new issue"]),
    );
  });
});

/**
 * The row itself, whose gestures divide: what a mouse and a keyboard do with
 * it, and what still belongs to the submenu.
 *
 * Every one of these asserts the memory router's real location rather than an
 * href — an href that is right while the click does nothing is the shape this
 * goes wrong in, and only the location can tell the two apart.
 */
describe("the Reference row itself", () => {
  it("is a link to this project's new-issue page, carrying the quote", async () => {
    const view = renderComment();
    await openMenu(view);
    const row = referenceRow();

    expect(row.tagName).toBe("A");
    expect((row.getAttribute("href") ?? "").split("?")[0]).toBe(
      "/projects/p/issues/new",
    );
    const params = quoteParams(row);
    expect(params.get("quote_project")).toBe("p");
    expect(params.get("quote_issue")).toBe("7");
    expect(params.get("quote_comment")).toBe("1234");
  });

  it("files the card in this project when a mouse clicks it", async () => {
    const view = renderComment();
    await openMenu(view);
    fireEvent.click(referenceRow());

    // Read before awaiting the navigation: opening the submenu is synchronous,
    // while afterwards the whole tree is gone and nothing could be found.
    expect(queryProjectList()).toBeNull();
    await waitFor(() =>
      expect(view.router.state.location.pathname).toBe(
        "/projects/p/issues/new",
      ),
    );
    expect(view.router.state.location.searchStr).toContain("quote_issue=7");
  });

  it("files the card in this project on Enter", async () => {
    const view = renderComment();
    await openMenu(view);
    const row = referenceRow();
    row.focus();
    fireEvent.keyDown(row, { key: "Enter" });

    expect(queryProjectList()).toBeNull();
    await waitFor(() =>
      expect(view.router.state.location.pathname).toBe(
        "/projects/p/issues/new",
      ),
    );
  });

  it("opens the project list on ArrowRight, and goes nowhere", async () => {
    const view = renderComment();
    await openQuoteTargets(view);
    expect(view.router.state.location.pathname).toBe("/");
  });

  it("opens the project list on a tap, and goes nowhere", async () => {
    const view = renderComment();
    await openMenu(view);
    const row = referenceRow();
    // Touch never hovers, so this tap is the only way to the other projects.
    fireEvent.pointerDown(row, { pointerType: "touch" });
    fireEvent.click(row);

    await waitFor(() => expect(projectList()).toBeTruthy());
    expect(view.router.state.location.pathname).toBe("/");
  });

  it("hands a ⌘-click to the browser, leaving the menu as it was", async () => {
    const view = renderComment();
    await openMenu(view);
    fireEvent.click(referenceRow(), { metaKey: true });

    expect(view.router.state.location.pathname).toBe("/");
    expect(screen.getByRole("menu")).toBeTruthy();
    // Radix would open the submenu on this click, and the list pulls focus
    // into its search box — out of the tab the reader is still standing in.
    expect(queryProjectList()).toBeNull();
  });

  // Nothing here resets the submenu when the menu closes, and nothing needs
  // to: Radix's own `Sub` pushes `onOpenChange(false)` at a controlled submenu
  // whenever its parent closes. This is the guard on that contract, not on our
  // code — what makes it red is `onOpenChange` refusing that `false`. Going
  // uncontrolled does not: Radix then resets its own state through the same
  // effect, and the cases that fail instead are the tap and the ⌘-click.
  it("still opens the list after a ⌘-click that opened nothing", async () => {
    const view = renderComment();
    const trigger = await openMenu(view);
    // The mouse path: hovering opened the list before the click landed, so
    // Radix — which only opens what is closed — takes nothing from the flag
    // that ⌘-click sets. Left standing, it eats a later honest open.
    fireEvent.keyDown(referenceRow(), { key: "ArrowRight" });
    await waitFor(() => projectList());
    fireEvent.click(referenceRow(), { metaKey: true });

    press(trigger);
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    press(trigger);
    await waitFor(() => expect(screen.getByRole("menu")).toBeTruthy());
    fireEvent.keyDown(referenceRow(), { key: "ArrowRight" });

    await waitFor(() => expect(projectList()).toBeTruthy());
  });

  it("comes back with the project list closed", async () => {
    const view = renderComment();
    const trigger = await openMenu(view);
    fireEvent.keyDown(referenceRow(), { key: "ArrowRight" });
    await waitFor(() => projectList());

    press(trigger);
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    press(trigger);
    await waitFor(() => expect(screen.getByRole("menu")).toBeTruthy());

    expect(queryProjectList()).toBeNull();
  });
});

const ISSUE: Issue = {
  id: 11,
  number: 7,
  title: "Fix the potato",
  body_preview: null,
  body: BODY,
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
  created_at: "2026-09-08T09:00:00Z",
  updated_at: "2026-09-08T09:00:00Z",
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

function renderBody(
  options: { readOnly?: boolean; withBox?: boolean; body?: string } = {},
) {
  return renderWithProviders(
    <QuoteReplyProvider>
      {options.withBox && <Sink onQuote={() => {}} />}
      <BodyBlock
        slug="p"
        issue={
          options.body === undefined ? ISSUE : { ...ISSUE, body: options.body }
        }
        readOnly={options.readOnly}
      />
    </QuoteReplyProvider>,
    clientWith([project("p"), project("other")]),
  );
}

async function openBodyMenu(view: View) {
  const trigger = await waitFor(() =>
    within(view.container).getByRole("button", { name: "Description actions" }),
  );
  fireEvent.pointerDown(trigger, { button: 0, pointerType: "mouse" });
  await waitFor(() => expect(screen.getByRole("menu")).toBeTruthy());
}

describe("EntryActionsMenu on the issue body", () => {
  it("carries the same four actions", async () => {
    const view = renderBody({ withBox: true });
    await openBodyMenu(view);
    expect(itemNames()).toEqual([
      "Edit",
      "Copy link",
      "Copy Markdown",
      "Quote reply",
      "Reference in a new issue",
    ]);
  });

  it("copies the card's own address, with no comment anchor", async () => {
    const view = renderBody();
    await openBodyMenu(view);
    fireEvent.click(menuItem("Copy link"));
    await waitFor(() =>
      expect(writeText).toHaveBeenCalledExactlyOnceWith(
        `${window.location.origin}/projects/p/issues/7`,
      ),
    );
  });

  it("references the body rather than a comment", async () => {
    const view = renderBody();
    await openBodyMenu(view);
    const row = quoteParams(referenceRow());
    expect(row.get("quote_issue")).toBe("7");
    expect(row.has("quote_comment")).toBe(false);

    fireEvent.keyDown(referenceRow(), { key: "ArrowRight" });
    const listbox = await waitFor(() => projectList());
    const option = quoteParams(within(listbox).getAllByRole("option")[0]);
    expect(option.get("quote_issue")).toBe("7");
    expect(option.has("quote_comment")).toBe(false);
  });

  it("offers nothing to copy or quote on a card with no description", async () => {
    const view = renderBody({ withBox: true, body: "" });
    // The reported case: the body block says `No description.` and the two
    // body actions would produce an empty clipboard and a lone `>`.
    await within(view.container).findByText("No description.");
    await openBodyMenu(view);
    expect(itemNames()).toEqual([
      "Edit",
      "Copy link",
      "Reference in a new issue",
    ]);
  });

  it("keeps the menu on a trashed card, minus Quote reply", async () => {
    const view = renderBody({ readOnly: true });
    await openBodyMenu(view);
    expect(
      within(view.container).queryByRole("button", { name: "edit body" }),
    ).toBeNull();
    // Nor in the menu, where narrow screens look for it (T-696).
    expect(itemNames()).toEqual([
      "Copy link",
      "Copy Markdown",
      "Reference in a new issue",
    ]);
  });
});

describe("the time that opens the menu on a narrow screen (T-1275)", () => {
  /** The time drawn once, in a button that says it and what it does. */
  const theTime = (view: View, label: string) => {
    const times = view.container.querySelectorAll("time");
    expect(times).toHaveLength(1);
    const button = times[0]?.closest("button");
    expect(button).toBe(
      within(view.container).getByRole("button", {
        // Before AM is a space of another kind, which a name has none of.
        name: `${label} ${times[0]?.textContent?.replace(/\s/g, " ")}`,
      }),
    );
    expect(times[0]?.closest("a")).toBeNull();
    return button as HTMLElement;
  };

  it("opens a comment's, where the link it was is still to be had", async () => {
    windowAt(390);
    const view = renderComment();
    press(await waitFor(() => theTime(view, "Comment actions")));
    await waitFor(() => expect(itemNames()).toContain("Copy link"));
  });

  it("opens a comment's in a run, and an action's", async () => {
    windowAt(390);
    for (const kind of [undefined, "action"]) {
      const view = renderWithProviders(
        <QuoteReplyProvider>
          <RunPlaceContext.Provider value="time">
            <CommentItem
              slug="p"
              issueNumber={7}
              comment={{ ...comment(), kind }}
            />
          </RunPlaceContext.Provider>
        </QuoteReplyProvider>,
      );
      press(await waitFor(() => theTime(view, "Comment actions")));
      await waitFor(() => expect(itemNames()).toContain("Copy link"));
      view.unmount();
    }
  });

  it("opens the description's", async () => {
    windowAt(390);
    const view = renderBody();
    const time = await waitFor(() => theTime(view, "Description actions"));
    press(time);
    await waitFor(() => expect(screen.getByRole("menu")).toBeTruthy());
    expect(itemNames()).toEqual([
      "Edit",
      "Copy link",
      "Copy Markdown",
      "Reference in a new issue",
    ]);
  });

  it("is a link beside the … from sm up", async () => {
    windowAt(640);
    const view = renderComment();
    await openMenu(view);
    const time = view.container.querySelector("time");
    expect(time?.closest("button")).toBeNull();
    expect(time?.closest("a")?.getAttribute("href")).toBe(
      "/projects/p/issues/7#comment-1234",
    );
  });

  it("is a time and nothing else while the comment is being sent", async () => {
    windowAt(390);
    const view = renderWithProviders(
      <QuoteReplyProvider>
        <CommentItem slug="p" issueNumber={7} comment={comment()} pending />
      </QuoteReplyProvider>,
    );
    await within(view.container).findByText("sending…");
    expect(view.container.querySelectorAll("time")).toHaveLength(1);
    expect(view.container.querySelector("button")).toBeNull();
  });
});

describe("who gets the menu", () => {
  it("renders it for a reader with no hide or edit rights", async () => {
    const view = renderComment();
    expect(
      await within(view.container).findByRole("button", {
        name: "Comment actions",
      }),
    ).toBeTruthy();
  });

  it("leaves a comment still being sent without one", async () => {
    const view = renderWithProviders(
      <QuoteReplyProvider>
        <CommentItem slug="p" issueNumber={7} comment={comment()} pending />
      </QuoteReplyProvider>,
    );
    await within(view.container).findByText("sending…");
    expect(
      within(view.container).queryByRole("button", { name: "Comment actions" }),
    ).toBeNull();
  });
});

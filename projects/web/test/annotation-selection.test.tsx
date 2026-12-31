import { POINTER_FINE } from "@orz/ui/hooks/use-media-query";
import { readPart } from "@orz/ui/names";
import { type QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  act,
  cleanup,
  fireEvent,
  render,
  waitFor,
} from "@testing-library/react";
import { formatAnchorRange, type IssueListItem } from "@todou/shared";
import { afterEach, describe, expect, it, vi } from "vitest";
import { issueRefQuery } from "../src/api/issue-refs.ts";
import { projectsQuery } from "../src/api/queries.ts";
import { MarkdownView } from "../src/components/shared/markdown-view.tsx";
import {
  type AnchorRange,
  AnnotatedMarkdown,
  anchorForSelection,
  anchorRangeForNode,
} from "../src/components/spec/annotated-markdown.tsx";
import { buildSegmentIndex } from "../src/lib/spec-source-index.ts";
import { partOf } from "./orz-part.ts";
import { renderWithProviders, testQueryClient } from "./render.tsx";

/** Render, select `pick`'s range, and return the floating comment button. */
async function stageSelection(
  body: string,
  pick: (container: HTMLElement) => {
    node: Node;
    from: number;
    to: number;
    /** Defaults to `node`; give one to select across two blocks. */
    endNode?: Node;
  },
  options: { client?: QueryClient; ready?: string } = {},
) {
  const onStage = vi.fn();
  const view = renderWithProviders(
    <AnnotatedMarkdown
      source={null}
      slug="p"
      issueNumber={1}
      body={body}
      annotations={[]}
      onStage={onStage}
      onEditDraft={() => {}}
      onRemoveDraft={() => {}}
      onResolve={() => {}}
    />,
    options.client,
  );
  const container = await waitFor(() => {
    const el = view.getByTestId("annotated-markdown");
    if (!el.querySelector(options.ready ?? "[data-loc]")) {
      throw new Error("not rendered");
    }
    return el;
  });
  const { node, from, to, endNode } = pick(container);
  const range = document.createRange();
  range.setStart(node, from);
  range.setEnd(endNode ?? node, to);
  const selection = window.getSelection();
  if (!selection) throw new Error("no selection support");
  selection.removeAllRanges();
  // Applying the range is the whole trigger: `selectionchange` is what the
  // component listens to, and no mouse event is involved (T-384).
  selection.addRange(range);
  const button = await view.findByText(/Comment L/);
  return { view, container, onStage, button };
}

/**
 * Let the rAF-batched recompute run and React commit it. Assertions that
 * something is *still* on screen are worthless without it: they would pass
 * in the frame before the component has looked at the selection at all.
 */
async function settle(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => requestAnimationFrame(() => resolve(null)));
  });
}

// T-60: the spec annotation flow died in two places — the comment button's
// appearance re-rendered the markdown with a fresh component-override map
// (React remounts overridden elements, killing the text selection anchored
// in them), and the button's own mouseup bubbled into the container handler,
// unmounting it before click could fire.

describe("MarkdownView DOM stability (T-60 root cause A)", () => {
  it("keeps overridden elements' DOM nodes across re-renders", async () => {
    const md = "First paragraph.\n\nSecond paragraph.";
    // MarkdownView reads the reference config through react-query now, so
    // a provider is part of its contract (the app root always has one).
    const client = testQueryClient();
    const view = render(
      <QueryClientProvider client={client}>
        <MarkdownView source={null} slug="p" issueNumber={1}>
          {md}
        </MarkdownView>
      </QueryClientProvider>,
    );
    const before = view.container.querySelector("p");
    expect(before).not.toBeNull();
    // Same props, new parent render — overridden <p> must not remount.
    view.rerender(
      <QueryClientProvider client={client}>
        <MarkdownView source={null} slug="p" issueNumber={1}>
          {md}
        </MarkdownView>
      </QueryClientProvider>,
    );
    const after = view.container.querySelector("p");
    expect(after).toBe(before);
  });
});

describe("AnnotatedMarkdown floating button (T-60 root cause B)", () => {
  function selectParagraph(container: HTMLElement): void {
    const p = container.querySelector("p[data-loc]");
    if (!p?.firstChild) throw new Error("no stamped paragraph to select");
    const range = document.createRange();
    range.selectNodeContents(p);
    const selection = window.getSelection();
    if (!selection) throw new Error("jsdom selection unavailable");
    selection.removeAllRanges();
    selection.addRange(range);
  }

  it("survives its own press and stages even after the selection collapses", async () => {
    const onStage = vi.fn();
    const view = renderWithProviders(
      <AnnotatedMarkdown
        source={null}
        slug="p"
        issueNumber={1}
        body={"Alpha beta gamma.\n\nDelta epsilon."}
        annotations={[]}
        onStage={onStage}
        onEditDraft={() => {}}
        onRemoveDraft={() => {}}
        onResolve={() => {}}
      />,
    );
    const container = await waitFor(() => {
      const el = view.getByTestId("annotated-markdown");
      if (!el.querySelector("p[data-loc]")) throw new Error("not rendered");
      return el;
    });

    selectParagraph(container);
    const button = await view.findByText(/Comment L1/);

    // The real browser clears the selection on the button's press
    // (prevented in production by preventDefault, but happy-dom runs no
    // such default anyway); what must hold is that the button's own press
    // never feeds the trigger and unmounts it.
    fireEvent.pointerDown(button);
    window.getSelection()?.removeAllRanges();
    fireEvent.pointerUp(button);
    await settle();
    expect(view.queryByText(/Comment L1/)).not.toBeNull();

    fireEvent.click(button);
    expect(onStage).toHaveBeenCalledWith({
      lineStart: 1,
      lineEnd: 1,
      colStart: null,
      colEnd: null,
    });
  });

  it("still clears the button once the selection genuinely goes", async () => {
    const view = renderWithProviders(
      <AnnotatedMarkdown
        source={null}
        slug="p"
        issueNumber={1}
        body={"Alpha beta gamma."}
        annotations={[]}
        onStage={() => {}}
        onEditDraft={() => {}}
        onRemoveDraft={() => {}}
        onResolve={() => {}}
      />,
    );
    const container = await waitFor(() => {
      const el = view.getByTestId("annotated-markdown");
      if (!el.querySelector("p[data-loc]")) throw new Error("not rendered");
      return el;
    });

    selectParagraph(container);
    await view.findByText(/Comment L1/);

    // A click elsewhere in the document collapses the selection, and
    // nothing at all is dispatched inside the container.
    window.getSelection()?.removeAllRanges();
    await waitFor(() => {
      expect(view.queryByText(/Comment L1/)).toBeNull();
    });
  });
});

describe("the button beside a selection (T-1277)", () => {
  it("has no ground of its own in the box that floats", async () => {
    const { button } = await stageSelection("Alpha beta.\n", (container) => {
      const node = container.querySelector("p[data-loc]")?.firstChild;
      if (!node) throw new Error("no paragraph");
      return { node, from: 0, to: 5 };
    });
    expect(partOf(button, "button").variant).toBe("ghost");
  });
});

// T-142: a selection that stops inside a line anchors to the columns it
// actually covers, instead of claiming the whole block.
describe("AnnotatedMarkdown column anchors (T-142)", () => {
  it("anchors to the selected columns inside a paragraph", async () => {
    const { onStage, button } = await stageSelection(
      "The quick brown fox jumps.\n",
      (container) => {
        const node = container.querySelector("p[data-loc]")?.firstChild;
        if (!node) throw new Error("no paragraph");
        return { node, from: 4, to: 9 };
      },
    );
    expect(button.textContent).toContain("L1:5–9");
    fireEvent.click(button);
    expect(onStage).toHaveBeenCalledWith({
      lineStart: 1,
      lineEnd: 1,
      colStart: 5,
      colEnd: 9,
    });
  });

  it("anchors inside one table cell, on that row's source line", async () => {
    const { onStage, button } = await stageSelection(
      "| a | b |\n| --- | --- |\n| one | two |\n",
      (container) => {
        const cells = container.querySelectorAll("tbody td");
        const node = cells[1]?.firstChild;
        if (!node) throw new Error("no second cell");
        return { node, from: 0, to: 3 };
      },
    );
    fireEvent.click(button);
    // "| one | two |" — the word "two" occupies columns 9 through 11.
    expect(onStage).toHaveBeenCalledWith({
      lineStart: 3,
      lineEnd: 3,
      colStart: 9,
      colEnd: 11,
    });
  });

  it("spans the whole line when the selection does", async () => {
    const { onStage, button } = await stageSelection(
      "intro\n\nsecond paragraph here\n",
      (container) => {
        const node =
          container.querySelectorAll("p[data-loc]")[1]?.firstChild ?? null;
        if (!node) throw new Error("no second paragraph");
        return { node, from: 0, to: "second paragraph here".length };
      },
    );
    fireEvent.click(button);
    expect(onStage).toHaveBeenCalledWith({
      lineStart: 3,
      lineEnd: 3,
      colStart: 1,
      colEnd: 21,
    });
  });

  it("falls back to lines for a selection anchored on an element", async () => {
    const onStage = vi.fn();
    const view = renderWithProviders(
      <AnnotatedMarkdown
        source={null}
        slug="p"
        issueNumber={1}
        body={"Alpha beta gamma.\n"}
        annotations={[]}
        onStage={onStage}
        onEditDraft={() => {}}
        onRemoveDraft={() => {}}
        onResolve={() => {}}
      />,
    );
    const container = await waitFor(() => {
      const el = view.getByTestId("annotated-markdown");
      if (!el.querySelector("p[data-loc]")) throw new Error("not rendered");
      return el;
    });
    const p = container.querySelector("p[data-loc]");
    if (!p) throw new Error("no paragraph");
    const range = document.createRange();
    range.selectNodeContents(p);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
    fireEvent.click(await view.findByText(/Comment L1/));
    expect(onStage).toHaveBeenCalledWith({
      lineStart: 1,
      lineEnd: 1,
      colStart: null,
      colEnd: null,
    });
  });
});

// T-169: an endpoint left sitting on a line's newline used to anchor at
// column len+1, which the server rejects — the inclusive contract has no
// way to say "one past the end".
describe("AnnotatedMarkdown line-end columns (T-169)", () => {
  // A soft break keeps both lines in one paragraph, so a single text node
  // holds the newline an endpoint can land on. Line 1 is 4 characters.
  const SOFT_WRAP = "甲乙丙,\n丁戊己。\n";

  function paragraphText(container: HTMLElement): Node {
    const node = container.querySelector("p[data-loc]")?.firstChild;
    if (!node) throw new Error("no paragraph");
    return node;
  }

  const inParagraph = (from: number, to: number) => (c: HTMLElement) => ({
    node: paragraphText(c),
    from,
    to,
  });

  it("moves a start at the end of a line to column 1 of the next", async () => {
    const { onStage, button } = await stageSelection(
      SOFT_WRAP,
      inParagraph(4, 7),
    );
    expect(button.textContent).toContain("L2:1–2");
    fireEvent.click(button);
    expect(onStage).toHaveBeenCalledWith({
      lineStart: 2,
      lineEnd: 2,
      colStart: 1,
      colEnd: 2,
    });
  });

  it("moves an end past the line's newline back onto its last character", async () => {
    const { onStage, button } = await stageSelection(
      SOFT_WRAP,
      inParagraph(0, 5),
    );
    fireEvent.click(button);
    expect(onStage).toHaveBeenCalledWith({
      lineStart: 1,
      lineEnd: 1,
      colStart: 1,
      colEnd: 4,
    });
  });

  it("falls back to whole lines when the selection is only a newline", async () => {
    const { onStage, button } = await stageSelection(
      SOFT_WRAP,
      inParagraph(4, 5),
    );
    fireEvent.click(button);
    expect(onStage).toHaveBeenCalledWith({
      lineStart: 1,
      lineEnd: 2,
      colStart: null,
      colEnd: null,
    });
  });

  it("anchors one character to one column at both ends", async () => {
    const { onStage, button } = await stageSelection(
      SOFT_WRAP,
      inParagraph(0, 1),
    );
    fireEvent.click(button);
    expect(onStage).toHaveBeenCalledWith({
      lineStart: 1,
      lineEnd: 1,
      colStart: 1,
      colEnd: 1,
    });
  });

  it("never puts a column on a blank line the selection spans", async () => {
    const { onStage, button } = await stageSelection(
      "one\n\nthree\n",
      (container) => {
        const paragraphs = container.querySelectorAll("p[data-loc]");
        const start = paragraphs[0]?.firstChild;
        const end = paragraphs[1]?.firstChild;
        if (!start || !end) throw new Error("no paragraphs");
        return { node: start, from: 0, to: 5, endNode: end };
      },
    );
    fireEvent.click(button);
    expect(onStage).toHaveBeenCalledWith({
      lineStart: 1,
      lineEnd: 3,
      colStart: 1,
      colEnd: 5,
    });
  });

  it("offers no anchor at all for a collapsed selection", async () => {
    const view = renderWithProviders(
      <AnnotatedMarkdown
        source={null}
        slug="p"
        issueNumber={1}
        body={SOFT_WRAP}
        annotations={[]}
        onStage={() => {}}
        onEditDraft={() => {}}
        onRemoveDraft={() => {}}
        onResolve={() => {}}
      />,
    );
    const container = await waitFor(() => {
      const el = view.getByTestId("annotated-markdown");
      if (!el.querySelector("p[data-loc]")) throw new Error("not rendered");
      return el;
    });
    const node = container.querySelector("p[data-loc]")?.firstChild;
    if (!node) throw new Error("no paragraph");
    const range = document.createRange();
    range.setStart(node, 3);
    range.setEnd(node, 3);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
    await settle();
    expect(view.queryByText(/Comment L/)).toBeNull();
  });
});

const refItem = (number: number, title: string): IssueListItem => ({
  id: number,
  number,
  title,
  body_preview: null,
  status: {
    id: 1,
    name: "In Progress",
    category: "open",
    color: "#bf8700",
    position: 2,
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

// Reverse mapping (selection → source line and column) block kind by block
// kind. What matters per kind is whether it may carry columns at all: the
// ones that can must be exact, and the ones that cannot must widen to the
// whole line rather than name a column they cannot prove.
describe("AnnotatedMarkdown reverse mapping by block kind", () => {
  it("anchors inside one list item, on that item's source line", async () => {
    const { onStage, button } = await stageSelection(
      "- alpha one\n- beta two\n",
      (container) => {
        const node = container.querySelectorAll("li[data-loc]")[1]?.firstChild;
        if (!node) throw new Error("no second item");
        return { node, from: 0, to: 4 };
      },
    );
    fireEvent.click(button);
    // "- beta two" — the word "beta" occupies columns 3 through 6.
    expect(onStage).toHaveBeenCalledWith({
      lineStart: 2,
      lineEnd: 2,
      colStart: 3,
      colEnd: 6,
    });
  });

  // What opens a line in the source, a list item's indent or a quotation's
  // `>`, is left out of what is drawn: each line is found on its own (T-1171).
  it.each([
    {
      name: "a wrapped list item",
      body: "- alpha one\n  beta two\n",
      pick: "li[data-loc]",
      col: 3,
    },
    {
      name: "a wrapped quotation",
      body: "> alpha one\n> beta two\n",
      pick: "blockquote p",
      col: 3,
    },
    {
      name: "a quotation in a list item, wrapped",
      body: "- > alpha one\n  > beta two\n",
      pick: "blockquote p",
      col: 5,
    },
    {
      name: "a wrapped paragraph",
      body: "alpha one\nbeta two\n",
      pick: "p[data-loc]",
      col: 1,
    },
    {
      name: "a wrapped paragraph whose lines are indented",
      body: "alpha one\n   beta two\n",
      pick: "p[data-loc]",
      col: 4,
    },
  ])("anchors one word on the second line of $name", async (at) => {
    const { onStage, button } = await stageSelection(at.body, (container) => {
      const node = container.querySelector(at.pick)?.firstChild;
      if (!node) throw new Error("no such text");
      const from = node.nodeValue?.indexOf("beta") ?? -1;
      return { node, from, to: from + 4 };
    });
    fireEvent.click(button);
    expect(onStage).toHaveBeenCalledWith({
      lineStart: 2,
      lineEnd: 2,
      colStart: at.col,
      colEnd: at.col + 3,
    });
  });

  it("anchors from one line of a list item to the next", async () => {
    const { onStage, button } = await stageSelection(
      "- alpha one\n  beta two\n",
      (container) => {
        const node = container.querySelector("li[data-loc]")?.firstChild;
        if (!node) throw new Error("no item");
        return { node, from: 6, to: 14 };
      },
    );
    fireEvent.click(button);
    expect(onStage).toHaveBeenCalledWith({
      lineStart: 1,
      lineEnd: 2,
      colStart: 9,
      colEnd: 6,
    });
  });

  it("widens to the one line an escape is on, and no further", async () => {
    const { onStage, button } = await stageSelection(
      "- alpha one\n  beta \\*two\\*\n  gamma\n",
      (container) => {
        const node = container.querySelector("li[data-loc]")?.firstChild;
        if (!node) throw new Error("no item");
        return { node, from: 10, to: 14 };
      },
    );
    fireEvent.click(button);
    expect(onStage).toHaveBeenCalledWith({
      lineStart: 2,
      lineEnd: 2,
      colStart: 3,
      colEnd: 14,
    });
  });

  it("gives up columns on a line holding a ref chip", async () => {
    const client = testQueryClient();
    client.setQueryData(
      issueRefQuery("p", 12).queryKey,
      refItem(12, "A referenced issue"),
    );
    client.setQueryData(projectsQuery.queryKey, [
      {
        id: 1,
        slug: "p",
        name: "p",
        description: "",
        created_at: "2026-01-01T00:00:00.000Z",
      },
    ]);
    const { container, onStage, button } = await stageSelection(
      "see [#12](/projects/1/issues/12) here\n",
      (c) => {
        const node = c.querySelector("p[data-loc]")?.firstChild;
        if (!node) throw new Error("no paragraph");
        return { node, from: 0, to: 3 };
      },
      { client, ready: "a[data-issue-link]" },
    );
    // The chip renders the issue's title where the source says "#12", so
    // rendered offsets no longer line up with source ones at all.
    expect(container.textContent).toContain("A referenced issue");
    fireEvent.click(button);
    expect(onStage).toHaveBeenCalledWith({
      lineStart: 1,
      lineEnd: 1,
      colStart: null,
      colEnd: null,
    });
  });
});

// T-384: the entry hung off one `mouseup` on the container, so it appeared
// only for a mouse drag that both began and ended inside the prose. Every
// case here is a path that event never saw — and the touchscreen half is
// the reason the button did not exist there at all: a long press is a
// selection gesture, for which no compatibility mouse event is synthesised.
/** The bar an action stands in, beside a selection or at the window's foot. */
const selectionAction = (inside: Element) =>
  inside.closest("[data-slot=selection-action]") as Element;

describe("AnnotatedMarkdown selection triggers (T-384)", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  // Three paragraphs, on source lines 1, 3 and 5.
  const BODY = "alpha one\n\nbeta two\n\ngamma three\n";

  async function mount(body = BODY) {
    const onStage = vi.fn();
    const view = renderWithProviders(
      <AnnotatedMarkdown
        source={null}
        slug="p"
        issueNumber={1}
        body={body}
        annotations={[]}
        onStage={onStage}
        onEditDraft={() => {}}
        onRemoveDraft={() => {}}
        onResolve={() => {}}
      />,
    );
    const container = await waitFor(() => {
      const el = view.getByTestId("annotated-markdown");
      if (!el.querySelector("p[data-loc]")) throw new Error("not rendered");
      return el;
    });
    return { view, container, onStage };
  }

  /** Put a range on the document — all a keyboard selection ever does. */
  function select(start: Node, from: number, end: Node, to: number): void {
    const range = document.createRange();
    range.setStart(start, from);
    range.setEnd(end, to);
    const selection = window.getSelection();
    if (!selection) throw new Error("no selection support");
    selection.removeAllRanges();
    selection.addRange(range);
  }

  function textOf(container: HTMLElement, nth: number): Node {
    const node = container.querySelectorAll("p[data-loc]")[nth]?.firstChild;
    if (!node) throw new Error(`no paragraph ${nth}`);
    return node;
  }

  /** A device whose primary pointer is a finger. */
  function stubCoarsePointer(): void {
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: query !== POINTER_FINE,
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
    }));
  }

  it("offers the entry for a keyboard selection, with no pointer event at all", async () => {
    const { view, container } = await mount();
    select(textOf(container, 0), 0, textOf(container, 0), 5);
    expect(await view.findByText(/Comment L1:1–5/)).not.toBeNull();
  });

  it("offers the entry for a drag released outside the container", async () => {
    const { view, container } = await mount();
    const prose = textOf(container, 0);
    fireEvent.pointerDown(prose.parentElement as Element);
    select(prose, 0, textOf(container, 2), 5);
    await settle();
    // Mid-drag the entry would sit under the words still being selected.
    expect(view.queryByText(/Comment L/)).toBeNull();
    fireEvent.pointerUp(document.body);
    expect(await view.findByText(/Comment L1:1–L5:5/)).not.toBeNull();
  });

  it("clears the entry when the selection is emptied anywhere on the page", async () => {
    const { view, container } = await mount();
    select(textOf(container, 0), 0, textOf(container, 0), 5);
    await view.findByText(/Comment L/);
    window.getSelection()?.removeAllRanges();
    await settle();
    expect(view.queryByText(/Comment L/)).toBeNull();
  });

  it("keeps its anchor while the entry itself is pressed (T-60)", async () => {
    const { view, container, onStage } = await mount();
    select(textOf(container, 1), 0, textOf(container, 1), 4);
    const button = await view.findByText(/Comment L3:1–4/);
    // The press is what clears the selection on a touchscreen, and the
    // click that stages has not happened yet.
    fireEvent.pointerDown(button);
    window.getSelection()?.removeAllRanges();
    await settle();
    expect(view.queryByText(/Comment L3:1–4/)).not.toBeNull();
    fireEvent.click(button);
    expect(onStage).toHaveBeenCalledWith({
      lineStart: 3,
      lineEnd: 3,
      colStart: 1,
      colEnd: 4,
    });
  });

  it("drops the anchor when a press on the entry is followed by no click", async () => {
    const { view, container } = await mount();
    select(textOf(container, 1), 0, textOf(container, 1), 4);
    const button = await view.findByText(/Comment L3/);
    // Installed before the press, which is what arms the fallback timer.
    vi.useFakeTimers();
    fireEvent.pointerDown(button);
    window.getSelection()?.removeAllRanges();
    act(() => {
      vi.advanceTimersByTime(100);
    });
    expect(view.queryByText(/Comment L3/)).not.toBeNull();
    act(() => {
      vi.advanceTimersByTime(400);
    });
    expect(view.queryByText(/Comment L3/)).toBeNull();
  });

  it("clamps an endpoint past the end of the file to the last block", async () => {
    const { view, container } = await mount();
    // What a drag off the end of the prose lands in: the next section of
    // the page, which carries no source lines of its own.
    const below = document.createElement("p");
    below.textContent = "Comments without a place in v3";
    document.body.append(below);
    try {
      select(textOf(container, 0), 0, below.firstChild as Node, 8);
      expect(await view.findByText(/Comment L1–5/)).not.toBeNull();
    } finally {
      below.remove();
    }
  });

  it("clamps an endpoint above the file to the first block", async () => {
    const above = document.createElement("p");
    above.textContent = "page header";
    document.body.prepend(above);
    try {
      const { view, container } = await mount();
      select(above.firstChild as Node, 0, textOf(container, 1), 4);
      expect(await view.findByText(/Comment L1–3/)).not.toBeNull();
    } finally {
      above.remove();
    }
  });

  it("stages the same anchor from the touch action bar as from the rail button", async () => {
    const desktop = await mount();
    select(textOf(desktop.container, 1), 0, textOf(desktop.container, 1), 4);
    const rail = await desktop.view.findByText(/Comment L3:1–4/);
    expect(selectionAction(rail)?.hasAttribute("data-form")).toBe(false);
    fireEvent.click(rail);
    cleanup();

    stubCoarsePointer();
    const touch = await mount();
    select(textOf(touch.container, 1), 0, textOf(touch.container, 1), 4);
    const bar = await touch.view.findByText(/Comment L3:1–4/);
    expect(selectionAction(bar)?.getAttribute("data-form")).toBe("foot");
    fireEvent.click(bar);

    expect(touch.onStage.mock.calls).toEqual(desktop.onStage.mock.calls);
    expect(touch.onStage).toHaveBeenCalledWith({
      lineStart: 3,
      lineEnd: 3,
      colStart: 1,
      colEnd: 4,
    });
  });

  it("offers the touch action bar with no pointer event at all", async () => {
    // Dragging the platform's own selection handles: the page is told the
    // selection moved and nothing else.
    stubCoarsePointer();
    const { view, container } = await mount();
    select(textOf(container, 0), 0, textOf(container, 0), 5);
    const bar = await view.findByText(/Comment L1:1–5/);
    expect(selectionAction(bar)?.getAttribute("data-form")).toBe("foot");
  });
});

// One of the two edges T-384's review found: the anchor of a selection that
// crosses into pierre's shadow root has to widen to whole lines rather than
// vanish.
describe("AnnotatedMarkdown shadow fallback (T-384)", () => {
  it("widens to whole lines when an endpoint sits in a shadow root", () => {
    const container = document.createElement("div");
    const prose = document.createElement("p");
    prose.setAttribute("data-loc", "1-1");
    prose.textContent = "alpha beta";
    const block = document.createElement("div");
    block.setAttribute("data-loc", "2-2");
    const host = document.createElement("div");
    const shadow = host.attachShadow({ mode: "open" });
    const row = document.createElement("span");
    row.textContent = "x = 1";
    shadow.append(row);
    block.append(host);
    container.append(prose, block);
    document.body.append(container);
    try {
      const index = buildSegmentIndex("alpha beta\nx = 1\n");
      const anchor = anchorForSelection(container, index, {
        start: { node: prose.firstChild as Node, offset: 2 },
        // pierre renders code into an open shadow root, so this endpoint
        // lives in a different tree: no range spans the two, and the
        // columns that would need one are not provable.
        end: { node: row.firstChild as Node, offset: 3 },
      });
      expect(anchor).toEqual({
        lineStart: 1,
        lineEnd: 2,
        colStart: null,
        colEnd: null,
      });
    } finally {
      container.remove();
    }
  });
});

// Chromium and WebKit end three clicks at the start of whatever is next, and a
// drag that comes to it does the same: with no letter of it picked, it is not
// what the comment is on. Firefox ends them in the paragraph's own element.
describe("a selection is where its words are (T-1315)", () => {
  const BODY = `Plain **one** end.

## Headed end

- Itema end
- Itemb end
  - Itemc end
- Itemd end

Coded end.

\`\`\`ts
const a = 1;
\`\`\`

| Cella | Cellb |
|---|---|
| Cellc | Celld |

Ruled end.

---

Last end.
`;

  async function draw(body = BODY) {
    const view = renderWithProviders(
      <AnnotatedMarkdown
        source={null}
        slug="p"
        issueNumber={1}
        body={body}
        annotations={[]}
        onEditDraft={() => {}}
        onRemoveDraft={() => {}}
      />,
    );
    const container = await waitFor(() => {
      const el = view.getByTestId("annotated-markdown");
      if (!el.querySelector("[data-loc]")) throw new Error("not rendered");
      return el;
    });
    const text = (words: string, isAfter = false) => {
      const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node; node = walker.nextNode()) {
        const at = (node as Text).data.indexOf(words);
        if (at !== -1)
          return { node, offset: at + (isAfter ? words.length : 0) };
      }
      throw new Error(`nothing says "${words}"`);
    };
    /** The block, or the cell, that has `words`. */
    const block = (words: string) => {
      const el = text(words).node.parentElement?.closest("[data-loc], td, th");
      if (!el) throw new Error(`"${words}" is in no block`);
      return el;
    };
    const anchor = (start: Point, end: Point) => {
      const got = anchorForSelection(container, buildSegmentIndex(body), {
        start,
        end,
      });
      return got && formatAnchorRange(toStored(got));
    };
    return { container, text, block, anchor };
  }
  type Point = { node: Node; offset: number };
  const toStored = (range: AnchorRange) => ({
    line_start: range.lineStart,
    line_end: range.lineEnd,
    col_start: range.colStart,
    col_end: range.colEnd,
  });

  it.each([
    ["a paragraph", "Plain", "Headed", "L1"],
    ["a heading", "Headed", "Itema", "L3"],
    ["an item", "Itema", "Itemb", "L5"],
    // The mark on the block would take in the items under it.
    ["an item with others under it", "Itemb", "Itemc", "L6:3–11"],
    ["an item under another", "Itemc", "Itemd", "L7"],
    ["the last item", "Itemd", "Coded", "L8"],
    ["a cell", "Cellc", "Celld", "L18:3–7"],
    ["the last cell of a row", "Cellb", "Cellc", "L16:11–15"],
    ["the last cell", "Celld", "Ruled", "L18:11–15"],
  ])("ended at the start of the next, of %s", async (_, own, next, wanted) => {
    const { text, block, anchor } = await draw();
    const end = { node: block(next), offset: 0 };
    expect(anchor(text(own), end)).toBe(wanted);
  });

  it.each([
    ["a paragraph", "Coded", "L10"],
    ["an item with others under it", "Itemb", "L6:3–11"],
    ["a cell", "Celld", "L18:11–15"],
  ])("ended in its own element, of %s", async (_, own, wanted) => {
    const { text, block, anchor } = await draw();
    const node = block(own);
    const last = own === "Itemb" ? 1 : node.childNodes.length;
    expect(text(own).node.parentElement).toBe(node);
    expect(anchor({ node, offset: 0 }, { node, offset: last })).toBe(wanted);
  });

  it("of a code span that is all there is", async () => {
    const { text, block, anchor } = await draw("`code`\n\nNext.\n");
    const end = { node: block("Next"), offset: 0 };
    expect(anchor(text("code"), end)).toBe("L1");
  });

  it("ended before a rule, which has no words and no line of them", async () => {
    const { container, text, anchor } = await draw();
    const node = container.querySelector("hr")?.parentNode as Node;
    const offset = [...node.childNodes].findIndex(
      (kid) => kid.nodeName === "HR",
    );
    expect(anchor(text("Ruled"), { node, offset })).toBe("L20");
  });

  it("of several, with the first of the next or not", async () => {
    const { text, block, anchor } = await draw();
    const from = text("one");
    expect(anchor(from, text("Headed", true))).toBe("L1:9–L3:9");
    expect(anchor(from, text("Headed"))).toBe("L1:9–18");
    expect(anchor(from, { node: block("Headed"), offset: 0 })).toBe("L1:9–18");
    expect(anchor(text("Plain"), { node: block("Itemb"), offset: 0 })).toBe(
      "L1–5",
    );
    // From the end of one, nothing of which is picked, on.
    expect(anchor(text("Itema end", true), text("Itemb", true))).toBe("L6:3–7");
  });

  it("before one that is gone since, or that is folded away", async () => {
    const { container, text, block, anchor } = await draw();
    const gone = document.createElement("p");
    gone.className = "spec-del-structure";
    gone.textContent = "It is gone.";
    block("Headed").before(gone);
    expect(anchor(text("Plain"), { node: gone, offset: 0 })).toBe("L1");
    expect(
      anchor(text("Plain"), { node: gone.firstChild as Node, offset: 5 }),
    ).toBeNull();
    const folded = container.querySelectorAll<HTMLElement>("ul, h2");
    for (const el of folded) el.style.display = "none";
    gone.remove();
    expect(anchor(text("Plain"), { node: block("Coded"), offset: 0 })).toBe(
      "L1",
    );
  });

  it("with nothing picked stays where its ends are", async () => {
    const { container, anchor } = await draw();
    const rule = container.querySelector("hr") as Element;
    const at = { node: rule, offset: 0 };
    expect(anchor(at, at)).toBe("L22");
  });
});

describe("selection around restored old structure", () => {
  it("rejects both pure-old and mixed selections instead of falling back to a current line", () => {
    const container = document.createElement("div");
    const current = document.createElement("p");
    current.setAttribute("data-loc", "1-1");
    current.textContent = "Current text";
    const old = document.createElement("p");
    old.className = "spec-del-structure";
    // An old node may still carry a stamp from its original source tree.
    old.setAttribute("data-loc", "1-1");
    old.textContent = "Removed text";
    container.append(current, old);
    document.body.append(container);
    try {
      const index = buildSegmentIndex("Current text\n");
      const currentText = current.firstChild as Node;
      const oldText = old.firstChild as Node;
      const ends = (start: Node, end: Node) => ({
        start: { node: start, offset: 0 },
        end: { node: end, offset: 4 },
      });
      expect(
        anchorForSelection(container, index, ends(oldText, oldText)),
      ).toBeNull();
      expect(
        anchorForSelection(container, index, ends(oldText, currentText)),
      ).toBeNull();
      expect(
        anchorForSelection(container, index, ends(currentText, oldText)),
      ).toBeNull();
    } finally {
      container.remove();
    }
  });

  it("rejects explicit list numbers without rejecting prose beside them", () => {
    const container = document.createElement("div");
    const item = document.createElement("li");
    item.setAttribute("data-loc", "1-1");
    const number = document.createElement("span");
    number.className = "spec-list-number";
    number.textContent = "1. ";
    const prose = document.createTextNode("fresh prose");
    item.append(number, prose);
    container.append(item);
    document.body.append(container);
    try {
      const index = buildSegmentIndex("1. fresh prose\n");
      expect(
        anchorForSelection(container, index, {
          start: { node: number.firstChild as Node, offset: 0 },
          end: { node: prose, offset: 5 },
        }),
      ).toBeNull();
      // The explicit number does not shift offsets for live text in the item.
      expect(
        anchorForSelection(container, index, {
          start: { node: prose, offset: 0 },
          end: { node: prose, offset: 5 },
        }),
      ).toEqual({
        lineStart: 1,
        lineEnd: 1,
        colStart: 4,
        colEnd: 8,
      });
    } finally {
      container.remove();
    }
  });

  it("rejects an endpoint inside old code through its shadow host", () => {
    const container = document.createElement("div");
    const current = document.createElement("p");
    current.setAttribute("data-loc", "1-1");
    current.textContent = "Current";
    const oldCode = document.createElement("pre");
    oldCode.className = "spec-del-structure";
    const host = document.createElement("div");
    const shadow = host.attachShadow({ mode: "open" });
    const row = document.createElement("span");
    row.textContent = "removed()";
    shadow.append(row);
    oldCode.append(host);
    container.append(current, oldCode);
    document.body.append(container);
    try {
      expect(
        anchorForSelection(container, buildSegmentIndex("Current\n"), {
          start: { node: current.firstChild as Node, offset: 0 },
          end: { node: row.firstChild as Node, offset: 4 },
        }),
      ).toBeNull();
    } finally {
      container.remove();
    }
  });

  it("keeps current line and columns after an old subtree inside a stamped block", () => {
    const container = document.createElement("div");
    const paragraph = document.createElement("p");
    paragraph.setAttribute("data-loc", "3-3");
    const before = document.createTextNode("Fresh ");
    const old = document.createElement("span");
    old.className = "spec-del-structure";
    old.textContent = "obsolete words ";
    const number = document.createElement("span");
    number.className = "spec-list-number";
    number.textContent = "9. ";
    const after = document.createTextNode("prose");
    paragraph.append(before, old, number, after);
    container.append(paragraph);
    document.body.append(container);
    try {
      expect(
        anchorForSelection(
          container,
          buildSegmentIndex("First\n\nFresh prose\n"),
          {
            start: { node: after, offset: 0 },
            end: { node: after, offset: 5 },
          },
        ),
      ).toEqual({
        lineStart: 3,
        lineEnd: 3,
        colStart: 7,
        colEnd: 11,
      });
    } finally {
      container.remove();
    }
  });
});

describe("existing deletion selection behavior", () => {
  it("keeps the whole-line fallback for an old inline deletion", () => {
    const container = document.createElement("div");
    const paragraph = document.createElement("p");
    paragraph.setAttribute("data-loc", "1-1");
    const removed = document.createElement("del");
    removed.className = "spec-del";
    removed.textContent = "former";
    paragraph.append(removed, document.createTextNode("present"));
    container.append(paragraph);
    document.body.append(container);
    try {
      const oldText = removed.firstChild as Node;
      expect(
        anchorForSelection(container, buildSegmentIndex("present\n"), {
          start: { node: oldText, offset: 0 },
          end: { node: oldText, offset: 6 },
        }),
      ).toEqual({
        lineStart: 1,
        lineEnd: 1,
        colStart: null,
        colEnd: null,
      });
    } finally {
      container.remove();
    }
  });

  it("keeps a paired code diff's old row on the whole current fence", () => {
    const code = document.createElement("div");
    code.setAttribute("data-loc", "2-4");
    code.setAttribute("data-loc-content-start", "3");
    const host = document.createElement("div");
    const shadow = host.attachShadow({ mode: "open" });
    const row = document.createElement("span");
    row.setAttribute("data-line", "1");
    row.setAttribute("data-line-type", "change-deletion");
    row.textContent = "old code";
    shadow.append(row);
    code.append(host);
    expect(anchorRangeForNode(row.firstChild as Node)).toEqual({
      start: 2,
      end: 4,
    });
  });
});

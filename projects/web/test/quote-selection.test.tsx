import { QueryClientProvider } from "@tanstack/react-query";
import { render, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { QUOTE_HOST } from "../src/components/issue/entry-actions-menu.tsx";
import { MarkdownView } from "../src/components/shared/markdown-view.tsx";
import { quotedMarkdown } from "../src/lib/quote-cut.ts";
import {
  keepToParagraph,
  type SelectionEnds,
  selectedSpan,
  spanBetween,
} from "../src/lib/quote-selection.ts";
import { testQueryClient } from "./render.tsx";

/** Where `words` starts in what is drawn, and where it ends. */
function find(container: Element, words: string) {
  const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const at = (node as Text).data.indexOf(words);
    if (at === -1) continue;
    return {
      start: { node, offset: at },
      end: { node, offset: at + words.length },
    };
  }
  throw new Error(`"${words}" is not in one text`);
}

/** From the start of `first` to the end of `last`. */
const between = (
  container: Element,
  first: string,
  last = first,
): SelectionEnds => ({
  start: find(container, first).start,
  end: find(container, last).end,
});

function select({ start, end }: SelectionEnds, { backwards = false } = {}) {
  const [from, to] = backwards ? [end, start] : [start, end];
  getSelection()?.setBaseAndExtent(from.node, from.offset, to.node, to.offset);
}

async function draw(body: string) {
  const view = render(
    <QueryClientProvider client={testQueryClient()}>
      <p>Before it</p>
      <div data-testid="body">
        <MarkdownView source={null} slug="p" issueNumber={1} host={QUOTE_HOST}>
          {body}
        </MarkdownView>
      </div>
      <p>After it</p>
    </QueryClientProvider>,
  );
  const container = view.getByTestId("body");
  await waitFor(() =>
    expect(container.querySelector("[data-source-span]")).not.toBeNull(),
  );
  const quote = (first: string, last?: string) => {
    const ends = between(container, first, last);
    return quotedMarkdown(body, spanBetween(container, body, ends));
  };
  return { view, container, quote };
}

afterEach(() => {
  getSelection()?.removeAllRanges();
  document.body.innerHTML = "";
});

describe("the part of a body that is selected", () => {
  it("is the words themselves, in a mark or out of one", async () => {
    const { quote } = await draw("One **bold *and* more** `code it` then two.");
    expect(quote("ne ")).toBe("ne");
    expect(quote("old")).toBe("**old**");
    expect(quote("nd", "mor")).toBe("***nd* mor**");
    expect(quote("ode", "the")).toBe("`ode it` the");
  });

  it("is told apart from the same words before it", async () => {
    const { container, quote } = await draw("so so **so** so\nso so");
    expect(quote("so")).toBe("so");
    const texts = [...(container.querySelector("p")?.childNodes ?? [])];
    const last = texts.at(-1) as Text;
    const body = "so so **so** so\nso so";
    const span = (offset: number) =>
      spanBetween(container, body, {
        start: { node: last, offset },
        end: { node: last, offset: offset + 2 },
      });
    const at = last.data.lastIndexOf("so");
    expect(span(at)).toEqual({ from: body.length - 2, to: body.length });
  });

  it("goes on over a line break, an escape and an entity", async () => {
    const { quote } = await draw("> a \\*b\\* c\n> d &amp; e_f_g h");
    expect(quote("b*", "d")).toBe("> b\\* c\n> d");
    expect(quote("& e", "f_g")).toBe("> &amp; e_f_g");
  });

  it("is an item of a tight list, a loose one and a task", async () => {
    const { quote } = await draw(
      "4. one two\n5. three\n\n- [x] a **b** cc\n\n---\n\n- ee\n\n- ff",
    );
    expect(quote("two", "thr")).toBe("4. two\n5. thr");
    expect(quote("b", " c")).toBe("- [x] **b** c");
    expect(quote("e", "ff")).toContain("ff");
    expect(quote("ff")).toBe("- ff");
  });

  it("is of a table, a heading and a tag drawn as it is written", async () => {
    const { quote } = await draw(
      "## Some head\n\n| a | bb |\n|---|---|\n| cc | dd |\n\nx <i>y</i> z\n\n<div>words</div>",
    );
    expect(quote("head")).toBe("## head");
    expect(quote("dd")).toBe("dd");
    expect(quote("cc", "dd")).toBe("| a | bb |\n|---|---|\n| cc | dd |");
    expect(quote("y")).toBe("y");
    expect(quote("words")).toBe("words");
  });

  it("is the whole paragraph where the parser does not say what is where", async () => {
    const { quote } = await draw(
      "看，www.example.com 这里 and **so on**\n\n再看",
    );
    expect(quote("这")).toBe("看，www.example.com 这里 and **so on**");
    expect(quote("再")).toBe("再");
  });

  it("is the same picked from its end to its start", async () => {
    const { container } = await draw("One two.\n\nThree four.");
    const body = "One two.\n\nThree four.";
    for (const backwards of [false, true]) {
      select(between(container, "two", "Three"), { backwards });
      expect(quotedMarkdown(body, selectedSpan(container, body))).toBe(
        "two.\n\nThree",
      );
    }
  });

  it("ends where the words do, though the selection is at the next block", async () => {
    const { container } = await draw("One two.\n\nThree four.");
    const [first, second] = container.querySelectorAll("p");
    const ends: SelectionEnds = {
      start: { node: first?.firstChild as Node, offset: 0 },
      end: { node: second as Node, offset: 0 },
    };
    const body = "One two.\n\nThree four.";
    expect(quotedMarkdown(body, spanBetween(container, body, ends))).toBe(
      "One two.",
    );
  });

  it("is taken as far as it is in the body", async () => {
    const { view, container } = await draw("One two.\n\nThree four.");
    const body = "One two.\n\nThree four.";
    const quote = (ends: SelectionEnds) =>
      quotedMarkdown(body, spanBetween(container, body, ends));
    const all = view.container;
    expect(quote(between(all, "Three", "After"))).toBe("Three four.");
    expect(quote(between(all, "Before", "two"))).toBe("One two");
    expect(quote(between(all, "Before", "After"))).toBe(body);
    expect(
      spanBetween(container, body, between(all, "After", "it")),
    ).toBeNull();
  });

  it("is nothing for a caret, or spaces alone", async () => {
    const { container } = await draw("One two.");
    expect(selectedSpan(container, "One two.")).toBeNull();
    const { start } = find(container, "two");
    select({ start, end: start });
    expect(selectedSpan(container, "One two.")).toBeNull();
    select({
      start: { node: start.node, offset: 3 },
      end: { node: start.node, offset: 4 },
    });
    expect(selectedSpan(container, "One two.")).toBeNull();
  });
});

/** What is drawn by hand, as the app would: `html` says where it is from. */
function drawn(html: string): HTMLElement {
  document.body.innerHTML = `<div id="body"><div class="orz-markdown">${html}</div></div>`;
  return document.querySelector("#body") as HTMLElement;
}

describe("a thing drawn as what it names", () => {
  const body =
    "see [T-12](/projects/2/issues/12) [T-9](/projects/2/issues/9) and [a.png](/api/projects/2/attachments/1/download/a.png) now";
  const container = () =>
    drawn(
      `<p data-source-span="0-${body.length}">see <a><span>T-12</span><span> The title</span></a> <a>T-9 now and see</a> and <span><a>a.png</a></span> now</p>`,
    );
  const quote = (first: string, last?: string) => {
    const at = container();
    return quotedMarkdown(
      body,
      spanBetween(at, body, between(at, first, last)),
    );
  };

  it("is quoted whole, by the place it has among the words", () => {
    expect(quote("The ti")).toBe("[T-12](/projects/2/issues/12)");
    expect(quote("T-9")).toBe("[T-9](/projects/2/issues/9)");
    expect(quote("png")).toBe(
      "[a.png](/api/projects/2/attachments/1/download/a.png)",
    );
    expect(quote("title", "T-9")).toBe(
      "[T-12](/projects/2/issues/12) [T-9](/projects/2/issues/9)",
    );
  });

  it("does not take the words after it for its own", () => {
    expect(quote(" now")).not.toBe(body);
    const at = container();
    const last = at.querySelector("p")?.lastChild as Text;
    expect(
      spanBetween(at, body, {
        start: { node: last, offset: 1 },
        end: { node: last, offset: 4 },
      }),
    ).toEqual({ from: body.length - 3, to: body.length });
  });
});

describe("a picture", () => {
  const body = "Before.\n\n![a](/p.png)\n\n```mermaid\nX-->Y\n```\n\nAfter.";
  const at = () =>
    drawn(
      `<p data-source-span="0-7">Before.</p><p data-source-span="9-21"><img></p><div data-loc="5-7" data-loc-content-start="6"><button><svg></svg></button><svg><text>X</text><text>Y</text></svg></div><p data-source-span="45-51">After.</p>`,
    );
  const quote = (ends: (container: Element) => SelectionEnds) => {
    const container = at();
    return quotedMarkdown(body, spanBetween(container, body, ends(container)));
  };

  it("is quoted with the words before it", () => {
    expect(
      quote((all) => ({
        start: find(all, "ore.").start,
        end: { node: all.querySelectorAll("p")[1] as Node, offset: 1 },
      })),
    ).toBe("ore.\n\n![a](/p.png)");
  });

  it("is a diagram whole, once a word of it is picked", () => {
    expect(quote((all) => between(all, "Y", "Af"))).toBe(
      "```mermaid\nX-->Y\n```\n\nAf",
    );
  });

  it("is not picked by an end that stands before its first word", () => {
    expect(
      quote((all) => ({
        start: { node: all.querySelectorAll("p")[1] as Node, offset: 0 },
        end: find(all, "X").start,
      })),
    ).toBe("![a](/p.png)");
  });
});

describe("lines of a code block, which are in a shadow root", () => {
  const body = "Before.\n\n> ```ts\n> const a = 1;\n>   b();\n> ```";
  const container = (rows: string) => {
    const at = drawn(
      `<p data-source-span="0-7">Before.</p><blockquote data-source-span="9-${body.length}"><div data-loc="3-6" data-loc-content-start="4"><span style="user-select: none">a title</span><diffs-container></diffs-container></div></blockquote>`,
    );
    const host = at.querySelector("diffs-container") as HTMLElement;
    host.attachShadow({ mode: "open" }).innerHTML = rows;
    return { at, root: host.shadowRoot as ShadowRoot };
  };
  const ROWS =
    '<pre><code><div data-gutter><i>1</i><i>2</i></div><div data-line="1"><span>const</span><span> a = 1;</span></div><div data-line="2">  b();</div></code></pre>';
  const textIn = (root: ShadowRoot, selector: string) =>
    root.querySelector(selector)?.firstChild as Text;

  it("are told by the row and the place in it", () => {
    const { root, at } = container(ROWS);
    const span = spanBetween(at, body, {
      start: { node: textIn(root, "[data-line] span + span"), offset: 1 },
      end: { node: textIn(root, '[data-line="2"]'), offset: 3 },
    });
    expect(quotedMarkdown(body, span)).toBe("> ```ts\n> a = 1;\n>   b\n> ```");
  });

  it("go on from words before the block, past the numbers beside them", () => {
    const { root, at } = container(ROWS);
    const span = spanBetween(at, body, {
      start: { node: at.querySelector("p")?.firstChild as Text, offset: 3 },
      end: { node: textIn(root, "[data-line] span"), offset: 5 },
    });
    expect(quotedMarkdown(body, span)).toBe("ore.\n\n> ```ts\n> const\n> ```");
  });

  it("are not the numbers beside them, nor the title over them", () => {
    const { root, at } = container(ROWS);
    const title = at.querySelector("[data-loc] span")?.firstChild as Text;
    const span = spanBetween(at, body, {
      start: { node: title, offset: 0 },
      end: { node: textIn(root, "[data-gutter] i + i"), offset: 1 },
    });
    expect(span).toBeNull();
  });

  it("are told in a block that has no rows yet", () => {
    const { root, at } = container(
      "<pre><code><span>const a = 1;\n</span><span>  b();</span></code></pre>",
    );
    const span = spanBetween(at, body, {
      start: { node: textIn(root, "span"), offset: 6 },
      end: { node: textIn(root, "span + span"), offset: 3 },
    });
    expect(quotedMarkdown(body, span)).toBe("> ```ts\n> a = 1;\n>   b\n> ```");
  });

  describe("after three clicks on the paragraph before them", () => {
    /** The paragraph, the block and one more, and WebKit's selection of it. */
    const clicked = (to: { block: string; offset: number }) => {
      const { root, at } = container(ROWS);
      at.firstElementChild?.insertAdjacentHTML(
        "beforeend",
        "<p id=next>After it.</p>",
      );
      const first = at.querySelector("p")?.firstChild as Text;
      const end = at.querySelector(to.block) as Element;
      getSelection()?.setBaseAndExtent(first, 0, end, to.offset);
      return { root, at, first };
    };

    it("are left out of the selection", () => {
      const { at, first } = clicked({ block: "#next", offset: 0 });
      expect(selectedSpan(at, body)).not.toEqual({ from: 0, to: 7 });
      keepToParagraph(at);
      const range = getSelection()?.getRangeAt(0);
      expect(range?.endContainer).toBe(first);
      expect(range?.endOffset).toBe("Before.".length);
      expect(selectedSpan(at, body)).toEqual({ from: 0, to: 7 });
    });

    it("stay in one that goes on after them", () => {
      const { at } = clicked({ block: "#next", offset: 1 });
      const before = getSelection()?.getRangeAt(0).cloneRange();
      keepToParagraph(at);
      const range = getSelection()?.getRangeAt(0);
      expect(range?.endContainer).toBe(before?.endContainer);
      expect(range?.endOffset).toBe(1);
    });

    it("leave a selection with none of them alone", () => {
      const { at, first } = clicked({ block: "p", offset: 1 });
      keepToParagraph(at);
      const range = getSelection()?.getRangeAt(0);
      expect(range?.startContainer).toBe(first);
      expect(range?.endContainer).toBe(at.querySelector("p"));
    });
  });

  it("say nothing in a patch, whose rows are numbered by its files", () => {
    const { root, at } = container(
      '<pre data-diff><code><div data-line="41">b();</div></code></pre>',
    );
    const line = textIn(root, "[data-line]");
    const span = spanBetween(at, body, {
      start: { node: line, offset: 0 },
      end: { node: line, offset: 2 },
    });
    expect(quotedMarkdown(body, span)).toBe(
      "> ```ts\n> const a = 1;\n>   b();\n> ```",
    );
  });
});

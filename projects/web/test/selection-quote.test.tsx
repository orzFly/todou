import { POINTER_FINE } from "@orz/ui/hooks/use-media-query";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, waitFor } from "@testing-library/react";
import { useRef } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { QUOTE_HOST } from "../src/components/issue/entry-actions-menu.tsx";
import { MarkdownView } from "../src/components/shared/markdown-view.tsx";
import {
  QuoteReplyProvider,
  useQuoteRow,
  useQuoteSink,
  useQuoteTarget,
} from "../src/components/timeline/quote-reply.tsx";
import { SelectionQuote } from "../src/components/timeline/selection-quote.tsx";
import { partOf } from "./orz-part.ts";
import { testQueryClient } from "./render.tsx";

/** One timeline entry: a header outside the body, and the rendered body. */
function Entry({ id, body }: { id: string; body: string }) {
  const bodyRef = useRef<HTMLDivElement>(null);
  const quoteRef = useQuoteTarget(body, bodyRef);
  return (
    <div data-testid={id}>
      <header>{id} wrote</header>
      <div ref={quoteRef}>
        <MarkdownView source={null} slug="p" issueNumber={1} host={QUOTE_HOST}>
          {body}
        </MarkdownView>
      </div>
    </div>
  );
}

/** An action's row: the author's name, the sentence inline after it, its time. */
function ActionRow({ id, body }: { id: string; body: string }) {
  const bodyRef = useRef<HTMLDivElement>(null);
  const quoteRow = useQuoteRow(body, bodyRef);
  return (
    <div data-testid={id} ref={quoteRow}>
      <span>alice</span>{" "}
      <div ref={bodyRef} className="inline">
        <MarkdownView source={null} slug="p" issueNumber={1} host={QUOTE_HOST}>
          {body}
        </MarkdownView>
      </div>{" "}
      <button type="button">(edited)</button>
      <a href="#1">12:00</a>
    </div>
  );
}

/** Stands in for the comment box. */
function Sink({ onQuote }: { onQuote: (markdown: string) => void }) {
  useQuoteSink(onQuote);
  return null;
}

function mount({ withBox = true } = {}) {
  const onQuote = vi.fn();
  const view = render(
    <QueryClientProvider client={testQueryClient()}>
      <QuoteReplyProvider>
        <Entry id="first" body={"Alpha *beta* gamma.\n\nDelta epsilon."} />
        <Entry id="second" body="Zeta eta." />
        <ActionRow id="action" body="thinks it ends mid-row" />
        {withBox && <Sink onQuote={onQuote} />}
        <SelectionQuote />
      </QuoteReplyProvider>
    </QueryClientProvider>,
  );
  return { view, onQuote };
}

async function rendered(view: ReturnType<typeof render>, id: string) {
  return waitFor(() => {
    const p = view.getByTestId(id).querySelector("p[data-loc]");
    if (!p) throw new Error("not rendered");
    return view.getByTestId(id);
  });
}

function select(start: Node, from: number, end: Node, to: number): void {
  const range = document.createRange();
  range.setStart(start, from);
  range.setEnd(end, to);
  const selection = window.getSelection();
  if (!selection) throw new Error("no selection support");
  selection.removeAllRanges();
  selection.addRange(range);
}

/** Let the rAF-batched read run, so "still absent" means something. */
async function settle(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 50));
    await new Promise((resolve) => requestAnimationFrame(() => resolve(null)));
  });
}

function textOf(el: Element, selector: string): Node {
  const node = el.querySelector(selector)?.firstChild;
  if (!node) throw new Error(`no text under ${selector}`);
  return node;
}

afterEach(() => {
  window.getSelection()?.removeAllRanges();
  vi.unstubAllGlobals();
});

describe("floating Quote reply (T-723)", () => {
  it("quotes the selected words from inside one body", async () => {
    const { view, onQuote } = mount();
    const first = await rendered(view, "first");
    const alpha = textOf(first, "p[data-loc]");
    select(alpha, 0, alpha, 5);

    const button = await view.findByRole("button", { name: "Quote reply" });
    fireEvent.click(button);
    expect(onQuote).toHaveBeenCalledWith("Alpha");
    await waitFor(() =>
      expect(view.queryByRole("button", { name: "Quote reply" })).toBeNull(),
    );
  });

  it("keeps the marks around what it quotes (T-1299)", async () => {
    const { view, onQuote } = mount();
    const first = await rendered(view, "first");
    const [alpha] = [...(first.querySelector("p[data-loc]")?.childNodes ?? [])];
    select(alpha as Node, 2, textOf(first, "em"), 2);
    fireEvent.click(await view.findByRole("button", { name: "Quote reply" }));
    expect(onQuote).toHaveBeenCalledWith("pha *be*");
  });

  it("quotes what was selected once its text is drawn anew", async () => {
    const { view, onQuote } = mount();
    const first = await rendered(view, "first");
    const host = document.createElement("span");
    first.querySelector("p[data-loc]")?.append(host);
    host.attachShadow({ mode: "open" }).innerHTML = "<i>x</i>";
    const inside = host.shadowRoot?.querySelector("i")?.firstChild as Text;
    const alpha = textOf(first, "p[data-loc]");
    select(alpha, 0, alpha, 5);
    // As a browser tells of an end in there, which happy-dom has no word for.
    const selections = Object.getPrototypeOf(window.getSelection());
    selections.getComposedRanges = () => [
      {
        startContainer: alpha,
        startOffset: 0,
        endContainer: inside,
        endOffset: 0,
        collapsed: false,
      },
    ];
    const button = await view.findByRole("button", { name: "Quote reply" });

    // As a code block is, in a shadow root that nobody hears a change of.
    (host.shadowRoot as ShadowRoot).innerHTML = "<b>x</b>";
    fireEvent.click(button);
    Reflect.deleteProperty(selections, "getComposedRanges");
    expect(onQuote).toHaveBeenCalledWith("Alpha *beta* gamma.");
  });

  it("has let go of the selection before the box has its caret (T-1286)", async () => {
    const { view, onQuote } = mount();
    const alpha = textOf(await rendered(view, "first"), "p[data-loc]");
    select(alpha, 0, alpha, 5);
    let ranges: number | undefined;
    onQuote.mockImplementation(() => {
      ranges = window.getSelection()?.rangeCount;
    });
    fireEvent.click(await view.findByRole("button", { name: "Quote reply" }));
    expect(ranges).toBe(0);
  });

  it("has no ground of its own in the box that floats (T-1277)", async () => {
    const { view } = mount();
    const alpha = textOf(await rendered(view, "first"), "p[data-loc]");
    select(alpha, 0, alpha, 5);

    const button = await view.findByRole("button", { name: "Quote reply" });
    expect(partOf(button, "button").variant).toBe("ghost");
  });

  it("stays away when the selection runs into the next entry", async () => {
    const { view } = mount();
    const first = await rendered(view, "first");
    const second = await rendered(view, "second");
    select(textOf(first, "p[data-loc]"), 0, textOf(second, "p[data-loc]"), 4);
    await settle();
    expect(view.queryByRole("button", { name: "Quote reply" })).toBeNull();
  });

  it("stays away when the selection reaches the entry's own header", async () => {
    const { view } = mount();
    const first = await rendered(view, "first");
    select(textOf(first, "header"), 0, textOf(first, "p[data-loc]"), 4);
    await settle();
    expect(view.queryByRole("button", { name: "Quote reply" })).toBeNull();
  });

  it("quotes an action's sentence, registered by its whole row", async () => {
    const { view, onQuote } = mount();
    const row = await rendered(view, "action");
    const sentence = textOf(row, "p[data-loc]");
    select(sentence, 0, sentence, 6);
    fireEvent.click(await view.findByRole("button", { name: "Quote reply" }));
    expect(onQuote).toHaveBeenCalledWith("thinks");
  });

  it("quotes an action that three clicks took, which end at its time (T-1314)", async () => {
    const { view, onQuote } = mount();
    const row = await rendered(view, "action");
    select(textOf(row, "p[data-loc]"), 0, textOf(row, "a"), 0);
    fireEvent.click(await view.findByRole("button", { name: "Quote reply" }));
    expect(onQuote).toHaveBeenCalledWith("thinks it ends mid-row");
  });

  it("stays away when the selection reaches an action's time", async () => {
    const { view } = mount();
    const row = await rendered(view, "action");
    select(textOf(row, "p[data-loc]"), 0, textOf(row, "a"), 2);
    await settle();
    expect(view.queryByRole("button", { name: "Quote reply" })).toBeNull();
  });

  it("stays away when the selection reaches an action's author", async () => {
    const { view } = mount();
    const row = await rendered(view, "action");
    select(textOf(row, "span"), 0, textOf(row, "p[data-loc]"), 6);
    await settle();
    expect(view.queryByRole("button", { name: "Quote reply" })).toBeNull();
  });

  it("brings up no touch bar for a selection it has nothing to quote", async () => {
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: query !== POINTER_FINE,
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
    }));
    const { view } = mount();
    const row = await rendered(view, "action");
    select(textOf(row, "span"), 0, textOf(row, "p[data-loc]"), 6);
    await settle();
    expect(document.querySelector("[data-slot=selection-action]")).toBeNull();
  });

  it("offers nothing on a card with no comment box", async () => {
    const { view } = mount({ withBox: false });
    const first = await rendered(view, "first");
    const alpha = textOf(first, "p[data-loc]");
    select(alpha, 0, alpha, 5);
    await settle();
    expect(view.queryByRole("button", { name: "Quote reply" })).toBeNull();
  });

  it("survives its own press collapsing the selection", async () => {
    const { view, onQuote } = mount();
    const first = await rendered(view, "first");
    const delta = first.querySelectorAll("p[data-loc]")[1]?.firstChild;
    if (!delta) throw new Error("no second paragraph");
    select(delta, 0, delta, 5);
    const button = await view.findByRole("button", { name: "Quote reply" });

    fireEvent.pointerDown(button);
    window.getSelection()?.removeAllRanges();
    fireEvent.pointerUp(button);
    await settle();
    fireEvent.click(button);
    expect(onQuote).toHaveBeenCalledWith("Delta");
  });

  it("goes once the selection does", async () => {
    const { view } = mount();
    const first = await rendered(view, "first");
    const alpha = textOf(first, "p[data-loc]");
    select(alpha, 0, alpha, 5);
    await view.findByRole("button", { name: "Quote reply" });
    window.getSelection()?.removeAllRanges();
    await waitFor(() =>
      expect(view.queryByRole("button", { name: "Quote reply" })).toBeNull(),
    );
  });

  it("stands at the window's foot for touch", async () => {
    vi.stubGlobal("matchMedia", (query: string) => ({
      matches: query !== POINTER_FINE,
      media: query,
      addEventListener: () => {},
      removeEventListener: () => {},
    }));
    const { view } = mount();
    const first = await rendered(view, "first");
    const alpha = textOf(first, "p[data-loc]");
    select(alpha, 0, alpha, 5);
    const button = await view.findByRole("button", { name: "Quote reply" });
    // At the window's foot, clear of the platform's own menu at the words.
    const bar = button.closest("[data-slot=selection-action]");
    expect(bar?.getAttribute("data-form")).toBe("foot");
  });
});

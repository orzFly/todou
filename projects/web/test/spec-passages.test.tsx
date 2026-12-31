import { fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AnnotatedMarkdown } from "../src/components/spec/annotated-markdown.tsx";
import {
  PassageFinder,
  PassageStatus,
  PassagesContext,
} from "../src/components/spec/passages.tsx";
import {
  type PierreLines,
  sourcePassages,
} from "../src/lib/source-passages.ts";
import {
  createPassages,
  type Passages,
  passageQuery,
} from "../src/lib/spec-passages.ts";
import { renderWithProviders } from "./render.tsx";

/**
 * Commenting by the keys alone (T-1164). What is drawn, what is in view and
 * what the focus ring looks like is for `scripts/spec-keyboard-smoke.mjs`:
 * nothing is laid out here, so every block is given a place of its own.
 */

const BODY = [
  "# Heading", // 1
  "",
  "First words of it.", // 3
  "",
  "- one", // 5
  "  - inside", // 6
  "- two", // 7
  "",
  "| a | b |", // 9
  "| - | - |",
  "| c | d |", // 11
  "",
  "- loose one", // 13
  "",
  "  and more of it", // 15
  "",
  "```ts", // 17
  "const inFence = 1;",
  "```",
  "",
  "这一段是中文的句子。", // 21
  "",
].join("\n");

let passages: Passages;
let stop = () => {};

beforeEach(() => {
  passages = createPassages();
  stop = passages.connect();
  vi.stubGlobal("scrollBy", vi.fn());
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(
    function (this: Element) {
      const line = Number((this.getAttribute("data-loc") ?? "0").split("-")[0]);
      return new DOMRect(0, 20 + line * 20, 400, 18);
    },
  );
});
afterEach(() => {
  stop();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function open(body = BODY) {
  const onStage = vi.fn();
  const view = renderWithProviders(
    <PassagesContext.Provider value={passages}>
      <AnnotatedMarkdown
        source={null}
        slug="p"
        issueNumber={1}
        body={body}
        annotations={[]}
        onStage={onStage}
        onEditDraft={() => {}}
        onRemoveDraft={() => {}}
      />
      <PassageStatus passages={passages} />
    </PassagesContext.Provider>,
  );
  await waitFor(() => {
    if (view.container.querySelector("[data-loc]") === null) {
      throw new Error("not rendered");
    }
  });
  const press = (key: string, shiftKey = false) => {
    fireEvent.keyDown(document.activeElement ?? document.body, {
      key,
      shiftKey,
    });
  };
  /** What a screen reader is told, which is what the place is on. */
  const said = () => passages.getSnapshot().said;
  return { ...view, onStage, press, said };
}

const lines = (start: number, end: number) => ({
  lineStart: start,
  lineEnd: end,
  colStart: null,
  colEnd: null,
});

describe("where the lines of a comment are", () => {
  // Line n stands at 20 + 20n, 18 high; see `beforeEach`.
  const on = { path: "design.md", old: false };

  it("is from the first of them to the last, and nowhere for none", async () => {
    const { container } = await open();
    const seen = passages.whereabouts({ ...on, start: 3, end: 6 });
    expect(seen()).toEqual({ top: 80, bottom: 158 });
    // A line within a block is that block.
    expect(passages.whereabouts({ ...on, start: 18, end: 18 })()).toEqual({
      top: 360,
      bottom: 378,
    });
    expect(passages.whereabouts({ ...on, start: 2, end: 2 })()).toBeNull();
    // The document as it is has no line of the version before.
    expect(
      passages.whereabouts({ ...on, start: 3, end: 3, old: true })(),
    ).toBeNull();
    expect(
      passages.whereabouts({ ...on, start: null, end: null })(),
    ).toBeNull();
    container.querySelector("[data-loc]")?.closest("div")?.remove();
    expect(seen()).toBeNull();
  });

  it("is where the words are, as long as those are told of within the lines", async () => {
    await open();
    const words = document.createRange();
    const box = vi.fn();
    words.getBoundingClientRect = box;
    const seen = passages.whereabouts({ ...on, start: 3, end: 3 }, words);
    box.mockReturnValue(new DOMRect(0, 84, 40, 6));
    expect(seen()).toEqual({ top: 84, bottom: 90 });
    // In a shadow root, all that hosts them; and once they are gone, nothing.
    box.mockReturnValue(new DOMRect(0, 0, 400, 900));
    expect(seen()).toEqual({ top: 80, bottom: 98 });
    box.mockReturnValue(new DOMRect());
    expect(seen()).toEqual({ top: 80, bottom: 98 });
  });
});

describe("the place in a rendered document", () => {
  it("goes over the innermost blocks, one at a time", async () => {
    const { press, said } = await open();
    passages.enter();
    const seen = [said()];
    // Each press is one stop on: nothing is passed over and nothing twice.
    for (let i = 0; i < 10; i++) {
      press("ArrowDown");
      seen.push(said());
    }
    expect(seen).toEqual([
      "Comment L1",
      "Comment L3",
      // An item that holds another is its own line, and that one follows.
      "Comment L5",
      "Comment L6",
      "Comment L7",
      // A table is its rows.
      "Comment L9",
      "Comment L11",
      // A loose item has no words of its own beside its paragraphs.
      "Comment L13",
      "Comment L15",
      "Comment L17–19",
      "Comment L21",
    ]);
  });

  it("puts the focus on the block, as the one stop of Tab", async () => {
    const { container, press } = await open();
    passages.enter();
    press("ArrowDown");
    expect(document.activeElement).toBe(container.querySelector("p[data-loc]"));
    expect(container.querySelectorAll("[data-loc][tabindex='0']")).toHaveLength(
      1,
    );
  });

  it("is met by Tab from ahead of the document and not on the way back", async () => {
    const { container, said } = await open();
    const gate = container.querySelector<HTMLElement>("[data-passage-gate]");
    if (!gate) throw new Error("no gate");
    const ahead = document.createElement("button");
    container.prepend(ahead);
    ahead.focus();
    fireEvent.keyDown(ahead, { key: "Tab", shiftKey: true });
    expect(gate.tabIndex).toBe(-1);
    fireEvent.keyDown(ahead, { key: "Tab" });
    expect(gate.tabIndex).toBe(0);
    gate.focus();
    expect(said()).toBe("Comment L1");
    expect(document.activeElement).toBe(container.querySelector("h1"));
    // Out again: neither way does it stand open.
    expect(gate.tabIndex).toBe(-1);
    for (const shiftKey of [true, false]) {
      fireEvent.keyDown(document.activeElement ?? document.body, {
        key: "Tab",
        shiftKey,
      });
      expect(gate.tabIndex).toBe(-1);
    }
  });

  it("comments on the block with Enter, and on several with Shift", async () => {
    const { press, onStage } = await open();
    passages.enter();
    press("ArrowDown");
    press("Enter");
    expect(onStage).toHaveBeenLastCalledWith(lines(3, 3));
    passages.enter();
    press("ArrowDown", true);
    press("ArrowDown", true);
    press("Enter");
    expect(onStage).toHaveBeenLastCalledWith(lines(3, 6));
  });

  it("shrinks a run from the end that moves, and turns it over", async () => {
    const { press, said } = await open();
    passages.enter();
    press("ArrowDown");
    press("ArrowDown", true);
    press("ArrowUp", true);
    expect(said()).toBe("Comment L3");
    press("ArrowUp", true);
    expect(said()).toBe("Comment L1–3");
  });

  it("goes to words with → and back to the block with Escape", async () => {
    const { press, said, onStage } = await open();
    passages.enter();
    press("ArrowDown");
    press("ArrowRight");
    expect(said()).toBe("Comment L3:1–5, First");
    press("ArrowRight");
    press("ArrowRight", true);
    expect(said()).toBe("Comment L3:7–14, words of");
    press("End", true);
    expect(said()).toBe("Comment L3:7–17, words of it");
    press("Enter");
    expect(onStage).toHaveBeenLastCalledWith({
      lineStart: 3,
      lineEnd: 3,
      colStart: 7,
      colEnd: 17,
    });
    passages.enter();
    press("ArrowLeft");
    expect(said()).toBe("Comment L3:16–17, it");
    press("Escape");
    expect(said()).toBe("Comment L3");
  });

  it("finds the words of a language that does not space them", async () => {
    const { press, said } = await open();
    passages.enter();
    press("End");
    expect(said()).toBe("Comment L21");
    press("ArrowRight");
    press("ArrowRight");
    const first = said();
    expect(first).toMatch(/^Comment L21:\d+–\d+, \S{1,4}$/);
    press("ArrowRight");
    expect(said()).not.toBe(first);
  });

  it("has no words to go to in a fence", async () => {
    const { press, said } = await open();
    passages.enter();
    press("End");
    press("ArrowUp");
    press("ArrowRight");
    expect(said()).toBe("Comment L17–19");
  });

  it("lets go with Escape, and at a press", async () => {
    const { container, press, said } = await open();
    passages.enter();
    press("Escape");
    expect(said()).toBe("");
    expect(document.activeElement).toBe(document.body);
    passages.enter();
    fireEvent.pointerDown(container.querySelector("h1") ?? container);
    expect(said()).toBe("");
    press("ArrowDown");
    expect(said()).toBe("");
  });

  it("leaves a modifier and a link in the text alone", async () => {
    const { container, press, said } = await open(
      "One [link](https://example.com) here.\n\nTwo.\n",
    );
    passages.enter();
    fireEvent.keyDown(document.activeElement ?? document.body, {
      key: "ArrowDown",
      ctrlKey: true,
    });
    expect(said()).toBe("Comment L1");
    container.querySelector("a")?.focus();
    press("ArrowDown");
    await waitFor(() => expect(said()).toBe(""));
  });

  it("comes back where it was once the comment is done", async () => {
    const { container, press, said } = await open();
    passages.enter();
    press("ArrowDown");
    press("Enter");
    expect(said()).toBe("");
    (document.activeElement as HTMLElement).blur();
    passages.resume();
    expect(document.activeElement).toBe(container.querySelector("p[data-loc]"));
    expect(said()).toBe("Comment L3");
    // Nothing is owed to a comment that was not opened from here.
    press("Escape");
    passages.resume();
    expect(document.activeElement).toBe(document.body);
  });

  it("does not come back after a comment that ended with a press", async () => {
    const { container, press } = await open();
    passages.enter();
    press("Enter");
    (document.activeElement as HTMLElement).blur();
    fireEvent.pointerDown(container);
    passages.resume();
    expect(document.activeElement).toBe(document.body);
  });

  it("follows a jump, with the focus only if that is here", async () => {
    const { container, said } = await open();
    const target = container.querySelectorAll("li[data-loc]")[2];
    if (!target) throw new Error("no item");
    passages.landOn(target);
    expect(document.activeElement).toBe(document.body);
    passages.enter();
    expect(said()).toBe("Comment L7");
    const heading = container.querySelector("h1");
    if (!heading) throw new Error("no heading");
    passages.landOn(heading);
    expect(document.activeElement).toBe(heading);
    expect(said()).toBe("Comment L1");
  });

  it("has nothing to enter for a reader who may not review", async () => {
    const view = renderWithProviders(
      <PassagesContext.Provider value={null}>
        <AnnotatedMarkdown
          source={null}
          slug="p"
          issueNumber={1}
          body={BODY}
          annotations={[]}
          onEditDraft={() => {}}
          onRemoveDraft={() => {}}
        />
      </PassagesContext.Provider>,
    );
    await waitFor(() =>
      expect(view.container.querySelector("[data-loc]")).not.toBeNull(),
    );
    expect(passages.enter()).toBe(false);
  });
});

describe("what was typed to say where", () => {
  it.each([
    ["120", { kind: "lines", start: 120, end: 120 }],
    ["120-128", { kind: "lines", start: 120, end: 128 }],
    ["L120–L128", { kind: "lines", start: 120, end: 128 }],
    ["120-", { kind: "lines", start: 120, end: 120 }],
    // On the way to 120-128.
    ["120-1", { kind: "lines", start: 120, end: 120 }],
    [" some words ", { kind: "words", text: "some words" }],
    ["12 monkeys", { kind: "words", text: "12 monkeys" }],
    ["  ", null],
  ])("reads %j", (typed, query) => {
    expect(passageQuery(typed)).toEqual(query);
  });

  const labels = (typed: string) => {
    const query = passageQuery(typed);
    return query === null ? [] : passages.find(query).map((one) => one.label);
  };

  it("finds lines, words, and words of code", async () => {
    await open();
    expect(labels("3-7")).toEqual(["L3–7"]);
    expect(labels("9999")).toEqual([]);
    expect(labels("20-9999")).toEqual(["L20–21"]);
    expect(labels("WORDS of")).toEqual(["L3:7–14"]);
    expect(labels("one")).toEqual(["L5:3–5", "L13:9–11"]);
    // A fence is commented on by the line, as a selection in it is.
    expect(labels("inFence")).toEqual(["L18"]);
    expect(labels("no such words")).toEqual([]);
  });

  it("finds words over a line break in a wrapped item (T-1171)", async () => {
    await open("- the first\n  second of it\n");
    expect(labels("first second")).toEqual(["L1:7–L2:8"]);
  });

  it("walks the places with the arrows and comments with Enter", async () => {
    const { onStage } = await open();
    const onOpenChange = vi.fn();
    const view = render(
      <PassageFinder
        passages={passages}
        open
        onOpenChange={onOpenChange}
        anchor={{ current: document.body }}
      />,
    );
    const field = view.getByRole("textbox", { name: "Lines or words" });
    expect(view.getByRole("button", { name: "Comment" })).toHaveProperty(
      "disabled",
      true,
    );
    fireEvent.change(field, { target: { value: "one" } });
    const found = () =>
      field.closest("form")?.querySelector("[role=status]")?.textContent;
    expect(found()).toContain("1/2");
    fireEvent.keyDown(field, { key: "ArrowDown" });
    fireEvent.click(view.getByRole("button", { name: "Comment L13:9–11" }));
    expect(onStage).toHaveBeenLastCalledWith({
      lineStart: 13,
      lineEnd: 13,
      colStart: 9,
      colEnd: 11,
    });
    expect(onOpenChange).toHaveBeenCalledWith(false);
    fireEvent.change(field, { target: { value: "nowhere" } });
    expect(found()).toBe("No match");
  });
});

describe("the place in the source", () => {
  /** The rows pierre draws for a diff: a fold, one line gone, one come. */
  function diff(stage = vi.fn()) {
    const root = document.createElement("div");
    const host = document.createElement("diffs-container");
    const shadow = host.shadowRoot ?? host.attachShadow({ mode: "open" });
    shadow.innerHTML = `
      <div data-gutter><div data-separator data-expand-index="0"><div data-separator-wrapper><div data-expand-button data-expand-down></div></div></div></div>
      <div data-content>
        <div data-separator data-expand-index="0"></div>
        <div data-line="5" data-line-type="context">five</div>
        <div data-line="6" data-line-type="change-deletion">six</div>
        <div data-line="6" data-line-type="change-addition">sixth</div>
        <div data-line="7" data-line-type="context">seven</div>
        <div data-line="8" data-line-type="context">\n</div>
      </div>`;
    root.append(host);
    document.body.append(root);
    const drawn = {
      setSelectedLines: vi.fn<PierreLines["setSelectedLines"]>(),
      revealLine: vi.fn(() => true),
      expandHunk: vi.fn(),
    };
    const surface = sourcePassages({
      root,
      path: "design.md",
      body: "one\ntwo\nthree\nfour\nfive\nsixth\nseven\n\n",
      drawn: () => drawn,
      stage,
    });
    return { surface, drawn, stage, root };
  }

  it("puts a run with a line of the new side in it on that side", () => {
    const { surface, stage, root } = diff();
    const [, five, gone, come] = surface.stops();
    if (!five || !gone || !come) throw new Error("no rows");
    surface.target([gone], null)?.stage();
    expect(stage).toHaveBeenLastCalledWith({ start: 6, end: 6, old: true });
    surface.target([five, gone, come], null)?.stage();
    expect(stage).toHaveBeenLastCalledWith({ start: 5, end: 6, old: false });
    root.remove();
  });

  it("paints as a drag does, and tells no one it was one", () => {
    const { surface, drawn, root } = diff();
    const [, , gone, come] = surface.stops();
    if (!gone || !come) throw new Error("no rows");
    surface.paint?.([gone, come]);
    expect(drawn.setSelectedLines).toHaveBeenLastCalledWith(
      { start: 6, side: "deletions", end: 6, endSide: "additions" },
      { notify: false },
    );
    surface.paint?.([]);
    expect(drawn.setSelectedLines).toHaveBeenLastCalledWith(null, {
      notify: false,
    });
    root.remove();
  });

  it("selects the break before a line with nothing in it", () => {
    const { surface, root } = diff();
    const stops = surface.stops();
    const seven = stops.at(-2);
    const blank = stops.at(-1);
    if (!seven || !blank) throw new Error("no rows");
    // The line alone selects no text, and no button comes up over none.
    expect(surface.range([blank], null)?.start).toEqual([seven.el, 1]);
    expect(surface.range([blank], null)?.end[0]).toBe(blank.el);
    expect(surface.range([seven, blank], null)?.start).toEqual([seven.el, 0]);
    root.remove();
  });

  // Three clicks on a line end at the start of the next, a drag may, and after
  // the last before a fold that is on no line at all (T-1315).
  it("takes the lines something of is selected", () => {
    const { surface, root } = diff();
    const label = (from: string, to: string | Text, letters = 0) => {
      const row = (words: string) =>
        surface.stops().find(({ el }) => el.textContent === words)?.el;
      const end = to instanceof Text ? to : row(to)?.firstChild;
      const over = {
        startContainer: row(from)?.firstChild,
        startOffset: 0,
        endContainer: end,
        endOffset: letters,
        collapsed: false,
      };
      vi.spyOn(window, "getSelection").mockReturnValue({
        getComposedRanges: () => [over],
      } as unknown as Selection);
      return surface.selected?.()?.target.label;
    };
    const after = document.createTextNode("After it");
    root.after(after);
    expect(label("five", "six")).toBe("L5");
    expect(label("sixth", "seven")).toBe("L6");
    expect(label("sixth", "seven", 1)).toBe("L6–7");
    expect(label("five", "seven")).toBe("L5–6");
    expect(label("seven", "\n", 1)).toBe("L7");
    expect(label("seven", after)).toBe("L7");
    // WebKit goes on over a comment under the line, which is in no row.
    const note = document.createElement("div");
    note.slot = "note";
    note.textContent = "A comment.";
    const under = document.createElement("div");
    under.innerHTML = '<slot name="note"></slot>';
    surface.stops()[1]?.el.after(under);
    root.querySelector("diffs-container")?.append(note);
    expect(label("five", "six")).toBe("L5");
    // On past the file, it is on no one.
    expect(label("seven", after, 5)).toBeUndefined();
    vi.restoreAllMocks();
    after.remove();
    root.remove();
  });

  // The rows are in the shadow root, and so ahead of every comment between
  // them in the order a browser tells the ends of a selection in (T-1316).
  it("takes the lines between two ends, either of them in a comment", () => {
    const { surface, root } = diff();
    const rows = surface
      .stops()
      .flatMap(({ el, lines }) => (lines ? [el] : []));
    const host = root.querySelector("diffs-container");
    // Not in the order they are drawn in: they are as they were written.
    const [low, high] = [2, 0].map((row) => {
      const note = document.createElement("div");
      note.setAttribute("slot", `after-${row}`);
      note.textContent = "A comment.";
      host?.append(note);
      const under = document.createElement("div");
      under.innerHTML = `<slot name="after-${row}"></slot>`;
      // happy-dom draws a slot's own and has no way back from them to it.
      Object.defineProperty(note, "assignedSlot", { value: under.firstChild });
      rows[row]?.after(under);
      return note.firstChild as Text;
    });
    const label = (
      from: Node | null | undefined,
      to: Node | null | undefined,
    ) => {
      vi.spyOn(window, "getSelection").mockReturnValue({
        getComposedRanges: () => [
          {
            startContainer: from,
            startOffset: 2,
            endContainer: to,
            endOffset: 4,
            collapsed: false,
          },
        ],
      } as unknown as Selection);
      return surface.selected?.()?.target.label;
    };
    const [five, , sixth, seven] = rows.map((el) => el.firstChild);
    expect(label(five, high)).toBe("L5");
    // From the comment under 5 down, and from the one under 6.
    expect(label(sixth, high)).toBe("L6");
    expect(label(seven, high)).toBe("L6–7");
    expect(label(seven, low)).toBe("L7");
    expect(label(five, low)).toBe("L5–6");
    // From the one to the other, whichever was written first.
    expect(label(low, high)).toBe("L6");
    expect(label(high, low)).toBe("L6");
    // In a comment alone there is no line.
    expect(label(high, high)).toBeUndefined();
    vi.restoreAllMocks();
    root.remove();
  });

  it("opens folded lines on the bar that is seen", () => {
    const { surface, drawn, root } = diff();
    const [fold] = surface.stops();
    expect(fold?.lines).toBeNull();
    expect(fold?.el.hasAttribute("data-separator-wrapper")).toBe(true);
    fold?.open?.();
    expect(drawn.expandHunk).toHaveBeenCalledWith(0, "down");
    root.remove();
  });

  it("finds lines a diff keeps folded, and asks for them to be shown", () => {
    const { surface, drawn, root } = diff();
    const labels = (typed: string) => {
      const query = passageQuery(typed);
      return query === null ? [] : surface.find(query);
    };
    expect(labels("2-3").map((one) => one.label)).toEqual(["L2–3"]);
    expect(labels("9").map((one) => one.label)).toEqual([]);
    expect(labels("SIX").map((one) => one.label)).toEqual(["L6"]);
    labels("2")[0]?.show()();
    expect(drawn.revealLine).toHaveBeenCalledWith(2);
    root.remove();
  });
});

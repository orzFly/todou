import { act, render } from "@testing-library/react";
import { useCallback, useRef } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useKeepReading } from "../src/components/timeline/use-keep-reading.ts";
import { IN_HAND } from "../src/lib/in-hand.ts";

/**
 * happy-dom lays nothing out, so a page stands in for it here: a description
 * and entries of paragraphs, every one as high as the others, on a window that
 * scrolls. `scripts/quote-selection-smoke.mjs` changes a real one.
 */
const LINE = 40;
const WINDOW = 600;

const words = (name: string, count: number) =>
  Array.from({ length: count }, (_, i) => `${name}${i + 1}`);

let about: string[];
let entries: Record<string, string[]>;
/** Entries that are written in, and those that have a field to write in. */
let edited: string[];
let asked: string[];
let width: number;
let scrolled: number;
let atEnd: boolean;
/** Whether the browser anchors the page, by the first line in sight. */
let isAnchored: boolean;
let onResize: (() => void) | null;
let keeper: ReturnType<typeof useKeepReading>;
let seam: { current: Element | null };

const heightOf = (el: Element): number => {
  if (/^(p|input)$/.test(el.localName)) return LINE;
  if (el.localName === "textarea") return 5 * LINE;
  return [...el.children].reduce((sum, child) => sum + heightOf(child), 0);
};
const topOf = (el: Element): number => {
  if (el.matches("[style*=sticky]")) return 0;
  let top = -scrolled;
  for (let at: Element | null = el; at?.parentElement; at = at.parentElement) {
    if (at.matches("main")) break;
    for (let e = at.previousElementSibling; e; e = e.previousElementSibling) {
      top += heightOf(e);
    }
  }
  return top;
};
const bottomOf = (page: Element) => heightOf(page) - WINDOW;

function Card() {
  const page = useRef<HTMLElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const fold = useRef<HTMLButtonElement>(null);
  seam = useRef<Element | null>(null);
  keeper = useKeepReading(
    useCallback(() => page.current, []),
    list,
    true,
    useCallback(() => atEnd, []),
    seam,
  );
  return (
    <main ref={page}>
      <p style={{ position: "sticky" }}>The title of it</p>
      <section className="todou-issue-description">
        {about.map((text, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: as markdown is drawn
          <p key={i}>{text}</p>
        ))}
      </section>
      <div ref={list}>
        {Object.entries(entries).map(([name, body]) =>
          name === "fold" ? (
            <button key={name} ref={fold} type="button">
              Load more
            </button>
          ) : (
            <article key={name} data-unit={name}>
              {asked.includes(name) && <input />}
              {edited.includes(name) ? (
                <textarea {...IN_HAND} />
              ) : (
                body.map((text, i) => (
                  // biome-ignore lint/suspicious/noArrayIndexKey: as markdown is drawn
                  <p key={i}>{text}</p>
                ))
              )}
            </article>
          ),
        )}
      </div>
    </main>
  );
}

let view: ReturnType<typeof render>;
const main = () => view.container.querySelector("main") as HTMLElement;
const find = (text: string) =>
  [...view.container.querySelectorAll("p")].find(
    (p) => p.textContent === text,
  ) as Element;
const at = (text: string) => find(text).getBoundingClientRect().top;
const tick = (ms: number) => act(async () => vi.advanceTimersByTime(ms));

/** The page as it was, changed, and the observer told of it. */
async function change(to: Partial<Record<string, string[]>>) {
  const first = isAnchored ? [...main().querySelectorAll("p + p")] : [];
  const held = first.find((p) => p.getBoundingClientRect().top >= 0);
  const was = held?.getBoundingClientRect().top ?? 0;
  const { about: body, ...rest } = to;
  if (body) about = body;
  entries = { ...entries, ...(rest as Record<string, string[]>) };
  for (const [name, text] of Object.entries(entries)) {
    if (text.length === 0) delete entries[name];
  }
  view.rerender(<Card />);
  if (held?.isConnected) {
    const by = held.getBoundingClientRect().top - was;
    if (by !== 0) {
      scrolled += by;
      window.dispatchEvent(new Event("scroll"));
    }
  }
  scrolled = Math.max(0, Math.min(scrolled, bottomOf(main())));
  onResize?.();
  await tick(1000);
}
/** Drawn anew before the reader has come. */
const draw = () => {
  view.rerender(<Card />);
  onResize?.();
};
const scrollTo = async (y: number) => {
  expect(y).toBeLessThanOrEqual(bottomOf(main()));
  window.dispatchEvent(new Event("wheel"));
  scrolled = y;
  window.dispatchEvent(new Event("scroll"));
  await tick(1000);
};
const click = (el: Element) =>
  el.dispatchEvent(new MouseEvent("click", { bubbles: true }));
/** The page such that `text` is `top` from the window's. */
const bring = (text: string, top: number) =>
  scrollTo(scrolled + at(text) - top);
const goToEnd = async () => {
  await scrollTo(bottomOf(main()));
  atEnd = true;
  await scrollTo(bottomOf(main()) - 1);
  await scrollTo(bottomOf(main()));
};

beforeEach(() => {
  vi.useFakeTimers();
  about = words("About", 10);
  entries = {
    A: words("A", 14),
    B: words("B", 14),
    C: words("C", 3),
    D: words("D", 20),
    E: words("E", 4),
    F: words("F", 12),
  };
  edited = [];
  asked = [];
  width = 800;
  scrolled = 0;
  atEnd = false;
  isAnchored = false;
  onResize = null;
  vi.stubGlobal("CSS", { ...CSS, supports: () => isAnchored });
  vi.spyOn(window, "innerHeight", "get").mockReturnValue(WINDOW);
  vi.spyOn(document.documentElement, "clientHeight", "get").mockReturnValue(
    WINDOW,
  );
  vi.spyOn(document.documentElement, "scrollHeight", "get").mockImplementation(
    () => heightOf(main()),
  );
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(
    function (this: Element) {
      return new DOMRect(0, topOf(this), width, heightOf(this));
    },
  );
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(heard: () => void) {
        onResize = heard;
      }
      observe() {}
      disconnect() {
        onResize = null;
      }
    },
  );
  vi.spyOn(window, "scrollY", "get").mockImplementation(() => scrolled);
  vi.spyOn(window, "scrollTo").mockImplementation(((_: number, to: number) => {
    scrolled = Math.max(0, Math.min(to, bottomOf(main())));
    window.dispatchEvent(new Event("scroll"));
  }) as typeof window.scrollTo);
  view = render(<Card />);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("where the reader is, as the card changes above them (T-1312)", () => {
  it("stays as a comment further up gets longer, shorter, or is gone", async () => {
    await bring("D5", 40);
    await change({ A: words("A", 40) });
    expect(at("D5")).toBe(40);
    await change({ A: ["A1"] });
    expect(at("D5")).toBe(40);
    await change({ A: [] });
    expect(at("D5")).toBe(40);
  });

  it("stays as the description gets longer", async () => {
    await bring("D5", 40);
    await change({ about: words("About", 40) });
    expect(at("D5")).toBe(40);
  });

  it("stays through several changes with no rest between them", async () => {
    await bring("D5", 40);
    for (const count of [20, 30, 25]) {
      entries = { ...entries, A: words("A", count) };
      draw();
    }
    expect(at("D5")).toBe(40);
  });

  it("is not looked for anew between a change and the news of it", async () => {
    await bring("D5", 40);
    entries = { ...entries, A: words("A", 40) };
    view.rerender(<Card />);
    document.dispatchEvent(new Event("focusin"));
    await tick(200);
    onResize?.();
    expect(at("D5")).toBe(40);
  });

  it("is the one they scrolled to since", async () => {
    await bring("D5", 40);
    await bring("B3", 80);
    await change({ A: words("A", 40) });
    expect(at("B3")).toBe(80);
  });

  it("is not the one they are just leaving", async () => {
    await bring("D5", 40);
    const to = scrolled - 400;
    window.dispatchEvent(new Event("wheel"));
    scrolled = to;
    window.dispatchEvent(new Event("scroll"));
    await change({ A: words("A", 20) });
    expect(scrolled).toBe(to);
  });

  it("does not move for what changes below", async () => {
    await bring("B3", 80);
    const was = scrolled;
    await change({ D: words("D", 40) });
    expect(scrolled).toBe(was);
  });

  it("is left to whoever holds the page until the reader touches it", async () => {
    scrolled = 1000;
    await change({ A: words("A", 40) });
    expect(scrolled).toBe(1000);
    await bring("D5", 40);
    act(() => keeper.leave());
    await change({ A: words("A", 44) });
    expect(at("D5")).toBe(40 + 4 * LINE);
    act(() => keeper.take());
    const was = at("D9");
    await change({ A: words("A", 20) });
    expect(at("D9")).toBe(was);
  });

  it("is for another as the page gets another width", async () => {
    await bring("D5", 40);
    const was = scrolled;
    width = 400;
    await change({ A: words("A", 40) });
    expect(scrolled).toBe(was);
  });

  it("is nowhere under a page that lies over the card", async () => {
    await bring("D5", 40);
    const was = scrolled;
    view.container.toggleAttribute("inert", true);
    await change({ A: words("A", 40) });
    expect(scrolled).toBe(was);
  });
});

describe("the comment they are reading is edited", () => {
  it("stays on its paragraph, whichever element that is in now", async () => {
    await bring("D9", 40);
    await change({ D: [...words("New", 8), ...words("D", 20)] });
    expect(at("D9")).toBe(40);
    await change({ D: words("D", 20).slice(4) });
    expect(at("D9")).toBe(40);
  });

  it("goes by the next paragraph where that one was changed", async () => {
    await bring("D9", 0);
    const rest = words("D", 20);
    rest[8] = "D9, and put another way";
    await change({ D: [...words("New", 8), ...rest] });
    expect(at("D10")).toBe(LINE);
  });

  it("goes by where that is since the last change", async () => {
    await bring("D9", 0);
    const [first, second] = [
      words("D", 20).slice(0, 9),
      words("D", 20).slice(9),
    ];
    await change({ D: [...first, ...words("New", 3), ...second] });
    expect(at("New1")).toBe(LINE);
    const was = at("D10");
    first[8] = "D9, and put another way";
    await change({ D: ["One more.", ...first, "New.", ...second] });
    expect(at("D10")).toBe(was);
  });

  it("goes by the next comment where nothing of it is left", async () => {
    await bring("D9", 40);
    const was = at("E1");
    expect(was).toBeLessThan(WINDOW);
    await change({ D: words("Z", 50) });
    expect(at("E1")).toBe(was);
  });

  it("does not take one paragraph for another that says the same", async () => {
    entries = { ...entries, D: Array(20).fill("The same.") };
    draw();
    await bring("E1", 200);
    const same = Array(5).fill("The same.");
    await change({ D: [...same, ...words("New", 20), ...same] });
    expect(at("E1")).toBe(200);
  });
});

describe("what comes before the top of the window", () => {
  it("is what they write in, with a comment in between getting longer", async () => {
    edited = ["E"];
    draw();
    await bring("D12", 0);
    const editor = view.container.querySelector("textarea") as Element;
    const was = editor.getBoundingClientRect().top;
    expect(was).toBeLessThan(WINDOW);
    await change({ D: words("D", 26) });
    expect(editor.getBoundingClientRect().top).toBe(was);
    expect(at("D12")).toBe(-6 * LINE);
  });

  // What they write in stands still in the card, and something else of it got
  // another height in the same frame.
  it("is left where the window was scrolled to for it", async () => {
    edited = ["E"];
    draw();
    await bring("D12", 0);
    entries = { ...entries, F: words("F", 20) };
    view.rerender(<Card />);
    scrolled += 150;
    const to = scrolled;
    onResize?.();
    expect(scrolled).toBe(to);
    await tick(1000);
    const editor = view.container.querySelector("textarea") as Element;
    const was = editor.getBoundingClientRect().top;
    await change({ D: words("D", 26) });
    expect(editor.getBoundingClientRect().top).toBe(was);
  });

  it("is the field they went to", async () => {
    asked = ["E"];
    draw();
    await bring("D16", 0);
    const field = view.container.querySelector("input") as HTMLElement;
    const was = field.getBoundingClientRect().top;
    field.focus();
    await tick(200);
    await change({ D: words("D", 26) });
    expect(field.getBoundingClientRect().top).toBe(was);
  });

  it("is the words they have selected", async () => {
    await bring("D16", 0);
    const was = at("E2");
    window.getSelection()?.selectAllChildren(find("E2"));
    document.dispatchEvent(new Event("selectionchange"));
    await tick(200);
    await change({ D: words("D", 26) });
    expect(at("E2")).toBe(was);
    window.getSelection()?.removeAllRanges();
  });

  it("is the last entry, for who is at the end", async () => {
    await goToEnd();
    const was = at("F1");
    await change({ E: words("E", 30) });
    expect(at("F1")).toBe(was);
    // Its own first line, with itself getting longer.
    await change({ F: words("F", 30) });
    expect(at("F1")).toBe(was);
  });

  it("is the line of it that they read, where it begins further up", async () => {
    entries = { ...entries, F: words("F", 30) };
    draw();
    await goToEnd();
    const was = at("F25");
    await change({ F: [...words("New", 3), ...words("F", 30)] });
    expect(at("F25")).toBe(was);
  });

  it("is what is below the fold, where a chunk comes in over that", async () => {
    entries = { A: words("A", 14), fold: ["more"], D: words("D", 20) };
    draw();
    await bring("A12", 0);
    const was = at("D2");
    seam.current = view.container.querySelector("button");
    act(() => keeper.take());
    entries = {
      A: words("A", 14),
      B: words("B", 14),
      fold: ["more"],
      D: words("D", 20),
    };
    draw();
    expect(at("D2")).toBe(was);
  });
});

describe("the page got shorter than where the window was", () => {
  // The browser has it at the end by then, and has told of that scroll.
  it("goes on up to where they were reading", async () => {
    await bring("E1", 200);
    entries = { ...entries, D: ["D is short."] };
    view.rerender(<Card />);
    expect(bottomOf(main())).toBeLessThan(scrolled);
    scrolled = bottomOf(main());
    window.dispatchEvent(new Event("scroll"));
    onResize?.();
    expect(at("E1")).toBe(200);
  });
});

describe("the browser anchors the page itself", () => {
  beforeEach(() => {
    isAnchored = true;
  });

  it("is left to do it", async () => {
    await bring("D5", 40);
    vi.mocked(window.scrollTo).mockClear();
    await change({ A: words("A", 40) });
    expect(at("D5")).toBe(40);
    expect(window.scrollTo).not.toHaveBeenCalled();
  });

  // Its scroll is heard before the observer is told that the page has grown.
  it("is not taken for the reader's scroll, where more is to be done", async () => {
    await goToEnd();
    const was = at("F1");
    await change({ A: words("A", 20), E: words("E", 30) });
    expect(at("F1")).toBe(was);
  });
});

describe("what the reader does themselves", () => {
  const open = async (scrolls: number) => {
    const button = document.createElement("button");
    document.body.append(button);
    click(button);
    button.remove();
    entries = { ...entries, E: words("E", 30) };
    view.rerender(<Card />);
    scrolled += scrolls;
    onResize?.();
    await tick(1000);
  };

  it("leaves the page as it is, and does not go by its end", async () => {
    await goToEnd();
    const was = scrolled;
    await open(0);
    expect(scrolled).toBe(was);
  });

  it("is not undone where it came with a scroll", async () => {
    await goToEnd();
    const was = scrolled;
    await open(120);
    expect(scrolled).toBe(was + 120);
    isAnchored = true;
    await goToEnd();
    const then = scrolled;
    await open(-120);
    expect(scrolled).toBe(then - 120);
  });

  it("shows what they pressed for, though that was the first line", async () => {
    entries = { ...entries, C: ["3 hidden comments"] };
    draw();
    await bring("3 hidden comments", 0);
    const button = document.createElement("button");
    document.body.append(button);
    click(button);
    button.remove();
    entries = { ...entries, C: words("Hidden", 9) };
    draw();
    expect(at("Hidden1")).toBe(0);
  });

  it("is over soon", async () => {
    await goToEnd();
    click(find("F1"));
    const button = document.createElement("button");
    document.body.append(button);
    click(button);
    button.remove();
    await tick(1000);
    const was = at("F1");
    await change({ E: words("E", 30) });
    expect(at("F1")).toBe(was);
  });
});

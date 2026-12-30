import { afterEach, describe, expect, it } from "vitest";
import { takeWholeParagraph } from "../src/lib/whole-paragraph.ts";

const NONE = "-webkit-user-select: none; user-select: none";
/** A file's link, a person and a card, by what of them ends three clicks. */
const FILE = `<span><a style="display: inline-block">notes.txt</a><span><a style="position: absolute; display: block; ${NONE}"></a></span></span>`;
const PERSON = `<a style="${NONE}"><span style="display: inline-block"><span style="position: absolute; display: block">BO</span></span><span style="user-select: all">@bot-one</span></a>`;
const CARD = `<a><span>T-1</span><span style="${NONE}"> its title</span></a>`;

/** happy-dom has no `display` for what is inline, which a browser always has. */
const INLINE =
  "<style>:is(a, b, br, em, img, span) { display: inline }</style>";

function drawn(html: string): HTMLElement {
  document.body.innerHTML = `${INLINE}<div id="body">${html}</div><p>After it.</p>`;
  return document.querySelector("#body") as HTMLElement;
}

/** The text that says `words`, and where in it they are. */
function find(words: string, root: Node = document.body) {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const at = (node as Text).data.indexOf(words);
    if (at !== -1) return { node, from: at, to: at + words.length };
  }
  throw new Error(`"${words}" is not in one text`);
}

/** What the browser selected by itself, from `first` to the end of `last`. */
function select(first: string, last = first) {
  const [from, to] = [find(first), find(last)];
  getSelection()?.setBaseAndExtent(from.node, from.from, to.node, to.to);
}

/** The words a reader has, without those that cannot be selected. */
function selected(): string {
  const range = getSelection()?.getRangeAt(0).cloneContents();
  for (const el of range?.querySelectorAll<HTMLElement>("[style]") ?? []) {
    if (/user-select: none/.test(el.getAttribute("style") ?? "")) {
      for (const own of [...el.childNodes]) {
        if (!(own instanceof HTMLElement && /all/.test(own.style.cssText))) {
          own.remove();
        }
      }
    }
  }
  return (range?.textContent ?? "").replace(/\s+/g, " ").trim();
}

afterEach(() => {
  getSelection()?.removeAllRanges();
  document.body.innerHTML = "";
});

describe("three clicks on a paragraph", () => {
  it.each([
    ["a file", FILE, "See notes.txt then more."],
    ["a person", PERSON, "See @bot-one then more."],
    ["a card", CARD, "See T-1 then more."],
  ])("go on past %s, to both ends", (_, inline, words) => {
    const root = drawn(`<p>Before.</p><p>See ${inline} then more.</p><p>Next.`);
    for (const part of ["See ", " then more."]) {
      select(part);
      takeWholeParagraph(root);
      expect(selected()).toBe(words);
    }
  });

  it("take in what the paragraph starts and ends with", () => {
    const root = drawn(`<p>${FILE} between ${PERSON}</p>`);
    select(" between ");
    takeWholeParagraph(root);
    expect(selected()).toBe("notes.txt between @bot-one");
  });

  it("stop at a line break, a list in the item and the cell's edge", () => {
    const root = drawn(
      `<p><em>One ${FILE} a.<br>Two ${FILE} b.</em><br>Three.</p>` +
        `<ul><li>Item ${FILE} c.<ul><li>Under ${FILE} d.</li></ul></li></ul>` +
        `<table><tr><td>Cell ${FILE} e.</td><td>Other.</td></tr></table>`,
    );
    for (const [part, words] of [
      ["One ", "One notes.txt a."],
      [" b.", "Two notes.txt b."],
      [" c.", "Item notes.txt c."],
      ["Under ", "Under notes.txt d."],
      [" d.", "Under notes.txt d."],
      ["Cell ", "Cell notes.txt e."],
    ] as const) {
      select(part);
      takeWholeParagraph(root);
      expect(selected()).toBe(words);
    }
  });

  it("stop at a picture on a line of its own", () => {
    const root = drawn(
      `<p>Over ${FILE} it.<a style="display: block"><img alt=""></a>Under.</p>`,
    );
    select("Over ");
    takeWholeParagraph(root);
    expect(selected()).toBe("Over notes.txt it.");
  });

  it("leave a line of a text that keeps its newlines", () => {
    const root = drawn(
      `<div style="white-space: pre-wrap"><span>One line</span>\n<span>Another</span></div>`,
    );
    select("One line");
    takeWholeParagraph(root);
    expect(selected()).toBe("One line");
  });

  it("leave a whole paragraph as the browser made it", () => {
    const root = drawn("<p>All <b>of</b> it.</p><p id=next>Next.</p>");
    const next = root.querySelector("#next") as Element;
    const { node } = find("All ");
    getSelection()?.setBaseAndExtent(node, 0, next, 0);
    takeWholeParagraph(root);
    const range = getSelection()?.getRangeAt(0);
    expect([range?.startContainer, range?.endContainer]).toEqual([node, next]);
  });

  it("leave one that was dragged on into the next", () => {
    const root = drawn(`<p>One ${FILE} a.</p><p>Two ${FILE} b.</p>`);
    select(" a.", "Two ");
    takeWholeParagraph(root);
    expect(selected()).toBe("a.Two");
  });

  it("do not count the code that WebKit takes with it", () => {
    const root = drawn(
      `<p>See ${FILE} then.</p><diffs-container></diffs-container><p>Next.</p>`,
    );
    const host = root.querySelector("diffs-container") as HTMLElement;
    host.attachShadow({ mode: "open" }).innerHTML =
      "<pre><code>let a;</code></pre>";
    const { node } = find(" then.");
    const next = root.lastElementChild as Element;
    getSelection()?.setBaseAndExtent(node, 0, next, 0);
    takeWholeParagraph(root);
    expect(selected()).toBe("See notes.txt then.");
  });

  it("keep the name an action's sentence goes on from", () => {
    document.body.innerHTML = `${INLINE}<div>Bot One <div id="body" style="display: inline"><p style="display: inline">is at ${FILE} now.</p></div></div>`;
    select("Bot One ", "is at ");
    takeWholeParagraph(document.querySelector("#body") as Element);
    expect(selected()).toBe("Bot One is at notes.txt now.");
  });

  it("select nothing where nothing is selected", () => {
    const root = drawn(`<p>See ${FILE} then.</p>`);
    takeWholeParagraph(root);
    expect(getSelection()?.toString() ?? "").toBe("");
  });
});

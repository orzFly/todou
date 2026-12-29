import { cls } from "@orz/ui/names";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { keepFocus } from "../src/lib/focus-keeper.ts";

let root: HTMLElement;
let stop: () => void;

beforeEach(() => {
  root = document.createElement("div");
  document.body.append(root);
  stop = keepFocus(root);
});
afterEach(() => {
  stop();
  document.body.replaceChildren();
  history.replaceState(null, "", "/");
});

const draw = (html: string) => {
  root.innerHTML = html;
};
const by = (id: string) => document.getElementById(id) as HTMLElement;
/** Two frames, in which an overlay that closes would hand the focus back. */
const settled = async () => {
  for (let i = 0; i < 4; i++)
    await new Promise((done) => requestAnimationFrame(done));
};
const focused = () => document.activeElement?.id || "nobody";
const row = (n: number) =>
  `<li id="row${n}"><a id="link${n}" href="/${n}">${n}</a><button id="act${n}">Restore</button></li>`;

describe("the control that had the focus is gone (T-1163)", () => {
  it("goes to the row now in its place, else to the one before it", async () => {
    draw(`<ul>${row(1)}${row(2)}${row(3)}</ul>`);
    by("act2").focus();
    by("row2").remove();
    await settled();
    expect(focused()).toBe("link3");
    by("row3").remove();
    await settled();
    expect(focused()).toBe("link1");
  });

  it("goes to the empty state that stands in for the last row's list", async () => {
    draw(`<button id="bar">Filter</button><ul id="list">${row(1)}</ul>`);
    by("act1").focus();
    const empty = document.createElement("div");
    empty.id = "empty";
    empty.className = cls("orz-empty-state");
    empty.textContent = "Nothing here";
    by("list").replaceWith(empty);
    await settled();
    expect(focused()).toBe("empty");
    expect(empty.tabIndex).toBe(-1);
  });

  it("goes to what is left of its own row", async () => {
    draw(
      `<ul><li><a id="title" href="/1">One</a><button id="read">3 new</button></li>${row(2)}</ul>`,
    );
    by("read").focus();
    by("read").remove();
    await settled();
    expect(focused()).toBe("title");
  });

  it("goes back to what opened an editor, whose <div> React keeps", async () => {
    draw(
      `<button id="pencil" data-focus-home="body">Edit</button><div id="box" data-focus-back="body"><button id="cancel">Cancel</button></div>`,
    );
    by("cancel").focus();
    // As React does it: the same element, without the attribute.
    by("box").removeAttribute("data-focus-back");
    by("box").innerHTML = '<a id="inText" href="/x">a link in the text</a>';
    await settled();
    expect(focused()).toBe("pencil");
  });

  it("passes by an opener that is not drawn", async () => {
    draw(
      `<button id="pencil" data-focus-home="body" disabled>Edit</button><button id="menu" data-focus-home="body">…</button><div id="box" data-focus-back="body"><button id="cancel">Cancel</button></div>`,
    );
    by("cancel").focus();
    by("box").remove();
    await settled();
    expect(focused()).toBe("menu");
  });

  it("goes to the ⋯ that what opened it is in (T-1297)", async () => {
    draw(
      `<div class="${cls("orz-toolbar")}"><button id="first">Files</button><button id="command" data-focus-home="body" inert>Comment file</button><button id="more" class="${cls("orz-toolbar-overflow-trigger")}">⋯</button></div><div id="box" data-focus-back="body"><button id="cancel">Cancel</button></div>`,
    );
    by("cancel").focus();
    by("box").remove();
    await settled();
    expect(focused()).toBe("more");
  });

  it("goes to the title of the card now in its place, though one more is ticked first", async () => {
    draw(
      `<ul><li id="gone"><button id="status">Next</button></li><li><button id="tick">select</button><a id="name" href="/8" data-focus-first="">Eight</a></li></ul>`,
    );
    by("status").focus();
    by("gone").remove();
    await settled();
    expect(focused()).toBe("name");
  });

  it("does not land on what moves a row", async () => {
    draw(
      `<ul>${row(1)}<li><span class="${cls("orz-reorder-buttons")}"><button id="down">Move down</button></span><button id="edit">Edit</button></li></ul>`,
    );
    by("act1").focus();
    by("row1").remove();
    await settled();
    expect(focused()).toBe("edit");
  });

  it("knows what was pressed where a press gives no focus", async () => {
    draw(`<ul>${row(1)}${row(2)}</ul>`);
    by("act1").dispatchEvent(new Event("pointerdown", { bubbles: true }));
    by("row1").remove();
    await settled();
    expect(focused()).toBe("link2");
  });

  it("goes back to the page's own control as what is over the page closes", async () => {
    draw('<button id="edited">(edited)</button><a id="other" href="/o">o</a>');
    by("edited").focus();
    const dialog = document.createElement("div");
    dialog.innerHTML = '<button id="close">Close</button>';
    document.body.append(dialog);
    by("close").focus();
    dialog.remove();
    await settled();
    expect(focused()).toBe("edited");
  });
});

describe("what is not its business", () => {
  it("leaves the focus where the closing overlay put it", async () => {
    draw(`<button id="trigger">…</button><ul>${row(1)}${row(2)}</ul>`);
    by("act1").focus();
    by("row1").remove();
    requestAnimationFrame(() => by("trigger").focus());
    await settled();
    expect(focused()).toBe("trigger");
  });

  it("gives a control back what its write took, and only that", async () => {
    draw('<button id="save">Save</button><button id="next">Next</button>');
    const save = by("save") as HTMLButtonElement;
    save.focus();
    // Chromium takes the focus off a button as it is disabled.
    save.blur();
    save.disabled = true;
    await settled();
    expect(focused()).toBe("nobody");
    save.disabled = false;
    await settled();
    expect(focused()).toBe("save");
    // A script that lets go of it means to.
    save.blur();
    root.append("anything");
    await settled();
    expect(focused()).toBe("nobody");
  });

  it("lets a reader who pressed on nothing let go", async () => {
    draw(`<p id="text">words</p><ul>${row(1)}${row(2)}</ul>`);
    by("act1").focus();
    by("text").dispatchEvent(new Event("pointerdown", { bubbles: true }));
    by("act1").blur();
    by("row1").remove();
    await settled();
    expect(focused()).toBe("nobody");
  });

  it("starts another page from its head", async () => {
    draw(`<ul>${row(1)}${row(2)}</ul>`);
    by("link1").focus();
    history.pushState(null, "", "/elsewhere");
    by("row1").remove();
    await settled();
    expect(focused()).toBe("nobody");
  });
});

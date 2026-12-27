import { describe, expect, it } from "vitest";
import { type Look, todouLook } from "./todou-look.ts";

const look = await todouLook();

/**
 * Rules of `src/css/spec-document.css` that no page of `scripts/look-compare`
 * shows: the comparison writes a removed field's row out of `<td>`s, orz's
 * renderer puts every fence in a frame, and a swapped file does not land in a
 * paragraph that is new as a whole.
 */
describe("what marks a spec's document where no page shows it", () => {
  /** The values of `names`, on one line each as the sheet's are not. */
  const said = (of: Look, ...names: string[]) =>
    Object.fromEntries(
      names.map((name) => [
        name,
        of[name]?.replace(/\s+/g, " ").replace(/\( | (?=\))/g, (s) => s.trim()),
      ]),
    );

  it("washes and strikes a removed field's row, whatever its cells are", () => {
    const row = ".orz-markdown table.orz-markdown-frontmatter tr.spec-del-row";
    const cell = look.of(`${row} th`);
    expect(
      said(cell, "background-color", "color", "text-decoration-thickness"),
    ).toEqual({
      "background-color":
        "color-mix(in oklab, var(--orz-diff-deletion) 10%, transparent)",
      color:
        "color-mix(in oklab, var(--orz-foreground) 55%, var(--orz-diff-deletion))",
      "text-decoration-thickness": "1px",
    });
    expect(cell).toEqual(look.of(`${row} td`));
  });

  it("puts a removed listing without a frame on a ground of its own", () => {
    const ground = (tag: string) => {
      const host = document.createElement("div");
      host.className = "orz-markdown";
      host.innerHTML = `<${tag} class="spec-del-structure">words</${tag}>`;
      return said(
        look.on(host.firstElementChild as Element),
        "background-color",
      );
    };
    expect(ground("pre")).toEqual({
      "background-color":
        "color-mix(in oklab, var(--orz-diff-deletion) 12%, var(--orz-muted))",
    });
    expect(ground("p")).toEqual({
      "background-color":
        "color-mix(in oklab, var(--orz-diff-deletion) 10%, transparent)",
    });
  });

  it("leaves a new paragraph around two compared files to the comparison", () => {
    const around = (classes: string) => {
      const host = document.createElement("div");
      host.className = "orz-markdown";
      host.innerHTML = `<div class="${classes}"><div class="spec-ins-block spec-img-compare"></div></div>`;
      return said(
        look.on(host.firstElementChild as Element),
        "background-color",
        "border-left-width",
        "border-left-color",
        "padding-left",
      );
    };
    // With no bar and no inset it starts where its neighbours do (T-1104).
    const none = {
      "background-color": "transparent",
      "border-left-width": "0",
      "padding-left": "0",
    };
    expect(around("spec-ins-block")).toMatchObject(none);
    expect(around("spec-changed")).toMatchObject(none);
    // A task's box hangs in the item's own inset, and has to keep it.
    expect(around("task-list-item spec-changed")).toMatchObject({
      ...none,
      "padding-left": "1.7em",
    });
    expect(around("spec-ins-block spec-annotated")).toEqual({
      "background-color":
        "color-mix(in oklab, var(--orz-diff-addition) 12%, transparent)",
      "border-left-width": "3px",
      "border-left-color":
        "color-mix(in oklab, var(--color-amber-500) 60%, var(--orz-diff-addition))",
      "padding-left": "0.5rem",
    });
  });

  it("starts what was removed where what is new does (T-1104)", () => {
    const inset = (tag: string, classes: string) => {
      const host = document.createElement("div");
      host.className = "orz-markdown";
      host.append(document.createElement(tag));
      const block = host.firstElementChild as Element;
      block.className = classes;
      return look.on(block)["padding-left"];
    };
    for (const [tag, gone] of [
      ["p", "spec-del-structure"],
      ["div", "spec-del-structure"],
      ["li", "spec-del-structure"],
      ["h2", "spec-del-structure"],
      ["span", "spec-del-img"],
    ] as const) {
      expect(inset(tag, gone), tag).toBe("0.5rem");
      expect(inset(tag, gone), tag).toBe(inset(tag, "spec-ins-block"));
    }
    // These have an inset of their own.
    for (const tag of ["pre", "blockquote", "ul", "ol", "table"]) {
      expect(inset(tag, "spec-del-structure"), tag).not.toBe("0.5rem");
    }
  });

  it("marks a frame that came or went with the bar alone, outside it (T-1085)", () => {
    const FRAMED = '<div class="orz-markdown-embed"><div></div></div>';
    const LINK = "<a>two.pdf</a>";
    const box = (open: string, holds: string) => {
      const host = document.createElement("div");
      host.className = "orz-markdown";
      host.innerHTML = `<${open}>${holds}</${open.split(" ")[0]}>`;
      return said(
        look.on(host.firstElementChild as Element),
        "border-left-width",
        "border-left-color",
        "padding-left",
        "background-color",
      );
    };
    for (const [open, colour] of [
      ['div class="spec-ins-block"', "addition"],
      ['span class="spec-ins-block"', "addition"],
      ['div class="spec-del-structure"', "deletion"],
      ['span class="spec-del-img"', "deletion"],
    ]) {
      expect(box(open, FRAMED), open).toEqual({
        "border-left-width": "3px",
        "border-left-color": `color-mix(in oklab, var(--orz-diff-${colour}) 60%, transparent)`,
        "padding-left": "0.5rem",
        "background-color": "transparent",
      });
      // A link has no frame: its line is washed as words are.
      expect(box(open, LINK)["background-color"], open).toContain(
        `var(--orz-diff-${colour})`,
      );
    }
  });

  // orz draws the cells as blocks over the row, and leaves the row no border to
  // draw: a mark on the `<tr>` alone is seen by nobody.
  it("marks a row that changed, is new or is noted on its cells (T-1085)", () => {
    const table = (classes: string, inside = "") => {
      const host = document.createElement("div");
      host.className = "orz-markdown";
      host.innerHTML = `<table class="${inside}"><thead><tr class="${classes}"><th>a</th><th>b</th></tr></thead><tbody><tr class="${classes}"><td>1</td><td>2</td><td class="spec-del-cell">3</td></tr></tbody></table>`;
      return (selector: string) =>
        look.on(host.querySelector(selector) as Element);
    };
    const WASH = "var(--todou-row-wash)";
    const BAR = "linear-gradient(var(--todou-row-bar) 0 0)";
    for (const [classes, bar, wash] of [
      ["spec-annotated", ["amber-500) 60%", "transparent"], "amber-500) 6%"],
      ["spec-changed", ["addition) 60%", "transparent"], "addition) 6%"],
      ["spec-ins-block", ["addition) 60%", "transparent"], "addition) 12%"],
      [
        "spec-annotated spec-changed",
        ["amber-500) 60%", "diff-addition"],
        "addition) 6%",
      ],
      [
        "spec-annotated spec-ins-block",
        ["amber-500) 60%", "diff-addition"],
        "addition) 12%",
      ],
    ] as const) {
      const at = table(classes);
      const row = at("tbody tr");
      expect(row["background-color"], classes).toBe("transparent");
      for (const part of bar)
        expect(row["--todou-row-bar"], classes).toContain(part);
      expect(row["--todou-row-wash"], classes).toContain(wash);
      expect(row["--todou-row-wash"], classes).toContain(
        "var(--todou-row-ground, var(--orz-card))",
      );
      expect(at("td")["background-color"], classes).toBe(WASH);
      expect(at("td")["background-image"], classes).toBe(BAR);
      expect(at("td")["background-size"], classes).toBe("3px 100%");
      expect(at("td + td")["background-color"], classes).toBe(WASH);
      expect(at("td + td")["background-image"], classes).toBeUndefined();
      // The head's cells are the groove itself.
      expect(at("thead")["--todou-row-ground"], classes).toBe("transparent");
      expect(at("th")["background-color"], classes).toBe(WASH);
      // A cell of a column that went keeps the colour that says so.
      expect(at(".spec-del-cell")["background-color"], classes).toContain(
        "var(--orz-diff-deletion)",
      );
      // A field of the front matter is a grid, with borders of its own.
      expect(
        table(classes, "orz-markdown-frontmatter")("td")["background-image"],
        classes,
      ).toBeUndefined();
    }
    expect(table("")("td")["background-image"]).toBeUndefined();
    // High contrast paints no gradient, and the bar is a border there.
    const edge = (inside: string, forcedColors: boolean) => {
      const host = document.createElement("div");
      host.className = "orz-markdown";
      host.innerHTML = `<table><tbody><tr class="${inside}"><td>1</td></tr></tbody></table>`;
      const cell = host.querySelector("td") as Element;
      return look.on(cell, { forcedColors })["border-left-width"];
    };
    expect(edge("spec-changed", true)).toBe("3px");
    expect(edge("spec-changed", false)).not.toBe("3px");
    expect(edge("", true)).not.toBe("3px");
  });

  it("keeps the corners of a table that came or went whole (T-1085)", () => {
    const corners = (classes: string) => {
      const host = document.createElement("div");
      host.className = "orz-markdown";
      host.innerHTML = `<table class="${classes}"><tbody><tr><td>1</td></tr></tbody></table>`;
      const of = look.on(host.firstElementChild as Element);
      return [
        "border-top-left-radius",
        "border-top-right-radius",
        "border-bottom-right-radius",
        "border-bottom-left-radius",
      ].map((name) => of[name]?.replace(/\s+/g, " "));
    };
    for (const classes of ["spec-ins-block", "spec-del-structure"])
      for (const corner of corners(classes))
        expect(corner, classes).toContain("var(--orz-radius-surface)");
  });

  it("leaves the ink of what has a dark ground of its own in a removed file (T-1085)", () => {
    const host = document.createElement("div");
    host.className = "orz-markdown";
    host.innerHTML =
      '<div class="spec-del-structure"><div class="orz-markdown-embed"><p>words</p><span class="orz-avatar"><span class="orz-avatar-fallback"><span id="initials">A</span></span></span><button class="orz-button orz-button--variant-default"><svg id="play"></svg></button><button class="orz-button orz-button--variant-ghost"><svg id="save"></svg></button></div></div>';
    const ink = (selector: string) =>
      look.on(host.querySelector(selector) as Element).color;
    expect(ink("p")).toContain("var(--orz-diff-deletion)");
    expect(ink("#save")).toContain("var(--orz-diff-deletion)");
    expect(ink("#initials")).toBe("inherit");
    expect(ink("#play")).toBe("inherit");
  });

  // orz hangs a task's box in the item's padding, so the 0.5rem another marked
  // block has would put the box on the bar, or left of it.
  it("keeps the bar clear of a task's box (T-1085)", () => {
    const pad = (classes: string) => {
      const host = document.createElement("div");
      host.className = "orz-markdown";
      host.innerHTML = `<ul class="contains-task-list"><li class="task-list-item ${classes}"><input type="checkbox">a task</li></ul>`;
      return look.on(host.querySelector("li") as Element)["padding-left"];
    };
    for (const classes of [
      "spec-changed",
      "spec-annotated",
      "spec-ins-block",
      "spec-del-structure",
    ])
      expect(pad(classes), classes).toBe("calc(1.7em + 0.5rem)");
    expect(pad("")).not.toContain("0.5rem");
  });
});

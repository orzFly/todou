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
        "border-left-color",
        "padding-left",
      );
    };
    expect(around("spec-ins-block")).toEqual({
      "background-color": "transparent",
      "border-left-color": "transparent",
      "padding-left": "0",
    });
    expect(around("spec-ins-block spec-annotated")).toEqual({
      "background-color":
        "color-mix(in oklab, var(--orz-diff-addition) 12%, transparent)",
      "border-left-color":
        "color-mix(in oklab, var(--color-amber-500) 60%, var(--orz-diff-addition))",
      "padding-left": "0.5rem",
    });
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
});

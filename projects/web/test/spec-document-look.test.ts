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
    const ground = (tag: string) =>
      said(
        look.of(`.orz-markdown ${tag}.spec-del-structure`),
        "background-color",
      );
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
});

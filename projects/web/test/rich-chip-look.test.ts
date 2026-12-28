import { describe, expect, it } from "vitest";
import { RICH_CHIP_SKIN } from "../src/components/shared/rich-chip.ts";
import { todouLook } from "./todou-look.ts";

const look = await todouLook();
const inLuna = await todouLook({
  extra: '@import "./skins/luna-desk/skin.css";',
});
const chip = (state = "") => look.of(`.${RICH_CHIP_SKIN}${state}`);

// What a page draws of it is a browser's to say: `rich-link-copy-smoke` holds
// its letters inside the paragraph and its ground off the next line.
describe("a reference in a text (T-1207)", () => {
  it("is words alone until it is pointed at", () => {
    expect(chip()).toMatchObject(look.words("bg-transparent no-underline"));
    expect(chip()["box-shadow"]).toBeUndefined();
  });

  it("then has a ground come up under it, a quarter of a second long", () => {
    const ground = chip(":hover")["background-color"];
    expect(ground).toBe("var(--rich-chip-ground)");
    expect(chip(":active")["background-color"]).toBe("var(--rich-chip-held)");
    expect(chip().transition).toBe(
      "background-color 0.25s ease, box-shadow 0.25s ease",
    );
  });

  it("gives back at its sides what the ground takes, so no word moves", () => {
    expect(chip()).toMatchObject(look.words("mx-[-0.3em] px-[0.3em]"));
  });
});

// Only a text needs a colour to tell a link from the words around it.
describe("the ink of a reference (T-1223)", () => {
  const INKS = ["--rich-chip-ref", "--rich-chip-words"];
  const link = (attributes: string, root = "") => {
    const page = document.createElement("div");
    page.innerHTML = `<div class="${root}"><div><a class="todou-issue-link ${RICH_CHIP_SKIN} ${attributes}</a></div></div>`;
    return page.querySelector("a") as Element;
  };
  const ROW = '">';
  const TEXT = {
    "a card": '" data-ref-chip="">',
    "a comment": 'todou-comment-reference-link">',
  };
  const PAGES = { "by day": "", "in the dark": "dark" };

  for (const [skin, on] of [
    ["orz's own look", look],
    ["Luna Desk", inLuna],
  ] as const)
    for (const [page, root] of Object.entries(PAGES)) {
      it(`is the page's in a row, in ${skin} ${page}`, () => {
        for (const ink of INKS)
          expect(on.on(link(ROW, root))[ink]).toBe("var(--orz-foreground)");
      });

      it.each(Object.entries(TEXT))(
        `is a blue in a text, of %s, in ${skin} ${page}`,
        (_, attributes) => {
          const drawn = on.on(link(attributes, root));
          expect(drawn["--rich-chip-words"]).toMatch(
            /--rich-chip-blue|--b-deep/,
          );
          for (const ink of INKS)
            expect(drawn[ink]).not.toBe("var(--orz-foreground)");
        },
      );
    }

  it("is one for the number and the words while it is held down", () => {
    const chip = link(`${TEXT["a card"]}<i class="todou-issue-link-ref"></i>`);
    const number = chip.querySelector("i") as Element;
    expect(look.on(number).color).toBe("var(--rich-chip-ref)");
    expect(look.on(number, { state: ":active" }).color).toBe(
      "var(--rich-chip-words)",
    );
  });
});

// `hidden` cuts all round, and the box is as high as its letters are large:
// the tails of g, j and p went with it, and its foot took the baseline's place,
// so that in a line that wrapped the name hung under the rest of itself. The
// same smoke measures both.
describe("a name cut short in a reference to a comment (T-1218)", () => {
  const head = look.of(
    ".todou-comment-reference--place-body [data-comment-clipped] .todou-comment-reference-head",
  );

  it("is cut along its line alone, and stays on it", () => {
    expect(head).toMatchObject({
      "overflow-x": "clip",
      "text-overflow": "ellipsis",
      "vertical-align": "baseline",
    });
    expect(head["overflow-y"] ?? "visible").toBe("visible");
  });
});

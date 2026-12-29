import { describe, expect, it } from "vitest";
import { RICH_CHIP_SKIN } from "../src/components/shared/rich-chip.ts";
import { todouLook } from "./todou-look.ts";

const look = await todouLook();
const inLuna = await todouLook({
  extra: '@import "./skins/luna-desk/skin.css";',
});

// What it comes to on the screen, and what a press on either half does, is
// `attachment-link-smoke`'s to say.
describe("a file named in a text beside a card named there (T-1214)", () => {
  const INKS = [
    "--rich-chip-words",
    "--rich-chip-ground",
    "--rich-chip-held",
  ] as const;
  const drawn = (root: string) => {
    const page = document.createElement("div");
    page.innerHTML = `<div class="${root}"><div class="orz-markdown"><p>
      <a class="${RICH_CHIP_SKIN}" data-ref-chip=""></a>
      <span class="orz-link-chip-group"><a class="orz-link-chip orz-attachment-link"></a></span>
      <a class="orz-link-chip orz-attachment-link" data-alone=""></a>
    </p></div></div>`;
    const of = (selector: string) =>
      page.querySelector(selector) as HTMLElement;
    return {
      card: of(`.${RICH_CHIP_SKIN}`),
      group: of(".orz-link-chip-group"),
      file: of(".orz-attachment-link"),
      alone: of("[data-alone]"),
    };
  };
  const ROOTS = {
    "by day": "",
    "in the dark": "dark",
    "in a preview in the dark": "dark orz-hover-card-content",
  };

  for (const [skin, on] of [
    ["orz's own look", look],
    ["Luna Desk", inLuna],
  ] as const)
    it.each(Object.entries(ROOTS))(
      `has its inks and its grounds, in ${skin} %s`,
      (_, root) => {
        const { card, group, file, alone } = drawn(root);
        for (const ink of INKS) {
          const wanted = on.on(card)[ink];
          expect(wanted).toBeTruthy();
          expect(on.on(group)[ink]).toBe(wanted);
          expect(on.on(file)[ink]).toBe(wanted);
          expect(on.on(alone)[ink]).toBe(wanted);
        }
      },
    );

  it("is in them, and as heavy as the words around it", () => {
    const { group, file, alone } = drawn("");
    for (const link of [file, alone])
      expect(look.on(link)).toMatchObject({
        color: "var(--rich-chip-words)",
        "font-weight": "inherit",
      });
    // What grounds it: the group round a name and its download, or the name
    // itself where it has none.
    for (const part of [group, alone])
      expect(look.on(part)).toMatchObject({
        "--orz-color-tone-2": "var(--rich-chip-ground)",
        "--orz-color-tone-3": "var(--rich-chip-held)",
      });
    expect(look.on(group)["--orz-link-chip-ink"]).toBe(
      "var(--rich-chip-words)",
    );
  });
});

describe("a file named in a row of the timeline (T-1214)", () => {
  it("is drawn as a card named there, and struck out once deleted", () => {
    const page = document.createElement("div");
    page.innerHTML = `<a class="todou-attachment-link ${RICH_CHIP_SKIN}"></a><span class="todou-attachment-link" data-deleted=""></span>`;
    const [link, gone] = [...page.children];
    expect(look.on(link)["--rich-chip-words"]).toBe("var(--orz-foreground)");
    expect(look.on(link).color).toBe("var(--rich-chip-words)");
    expect(look.on(gone)["text-decoration-line"]).toBe("line-through");
  });
});

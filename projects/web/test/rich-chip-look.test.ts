import { describe, expect, it } from "vitest";
import { RICH_CHIP_SKIN } from "../src/components/shared/rich-chip.ts";
import { todouLook } from "./todou-look.ts";

const look = await todouLook();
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

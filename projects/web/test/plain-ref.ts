import { sel } from "@orz/ui/names";
import { expect } from "vitest";
import { RICH_CHIP_SKIN } from "../src/components/shared/rich-chip.ts";
import type { TodouLook } from "./todou-look.ts";

/**
 * A reference in a line of todou's own, an event row or a hover card's list:
 * drawn as one in a text is (T-1217), but in the page's own ink (T-1223), a
 * bare link and nothing of orz's chip, with a glyph as large as those of the
 * rows around it.
 */
export function expectPlainRef(link: Element, look: TodouLook): void {
  expect(link.className).toBe(`todou-issue-link ${RICH_CHIP_SKIN}`);
  expect(look.on(link)).toEqual({
    ...look.of("a"),
    ...look.of(`.${RICH_CHIP_SKIN}`),
  });
  for (const words of ["--rich-chip-words", "--rich-chip-ref"])
    expect(look.on(link)[words]).toBe("var(--orz-foreground)");
  expect(link.querySelector(sel("orz-link-chip"))).toBeNull();
  expect(link.querySelector(".inline-flex, .truncate, .flex-none")).toBeNull();
  expect(link.querySelector(".todou-comment-reference--place-body")).toBeNull();
  expect(look.on(link.querySelector("svg") as Element)).toMatchObject(
    look.words("mr-0.5 inline size-3.5 align-[-0.185em]"),
  );
}

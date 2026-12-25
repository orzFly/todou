import { sel } from "@orz/ui/names";
import { expect } from "vitest";
import type { TodouLook } from "./todou-look.ts";

/**
 * A reference in a line of todou's own, an event row or a hover card's list:
 * a link that is underlined when pointed at and nothing of a chip, with the
 * glyph T-359 measured the row against.
 */
export function expectPlainRef(link: Element, look: TodouLook): void {
  expect(link.className).toBe("todou-issue-link");
  const plain = { ...look.of("a"), ...look.words("font-medium") };
  expect(look.on(link)).toEqual(plain);
  expect(look.on(link, { state: ":hover" })).toEqual({
    ...plain,
    ...look.words("hover:underline", {}, ":hover"),
  });
  expect(link.querySelector(sel("orz-link-chip"))).toBeNull();
  expect(
    link.querySelector(".inline-flex, .todou-rich-chip, .truncate, .flex-none"),
  ).toBeNull();
  expect(link.querySelector(".todou-comment-reference--place-body")).toBeNull();
  expect(look.on(link.querySelector("svg") as Element)).toMatchObject(
    look.words("mr-0.5 inline size-3.5 align-middle"),
  );
}

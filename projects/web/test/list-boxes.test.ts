import { expect, it } from "vitest";
import { todouLook } from "./todou-look.ts";

const look = await todouLook({ orz: ["checkbox", "list"] });

// The head's padding is 12px, its box 16px wide, and 8px and 3px follow: the
// 39px that a row's words are moved in by.
it("stands a list's boxes in one column, and what follows them in the next (T-1156)", () => {
  const head = ".todou-status-heading .todou-status-heading-box";
  expect(look.of(".todou-group-header")).toMatchObject(
    look.words("px-3 gap-2"),
  );
  expect(look.of(head)).toMatchObject(look.words("mr-0.75"));
  expect(look.of(`${head}[data-state=unchecked]`)).toMatchObject(
    look.words("opacity-90"),
  );
  expect(
    look.of(".todou-issue-row .todou-issue-row-select-area"),
  ).toMatchObject(look.words("start-0 ps-3"));
  expect(look.of(".todou-issue-row .todou-issue-row-select")).toMatchObject(
    look.words("opacity-90"),
  );
});

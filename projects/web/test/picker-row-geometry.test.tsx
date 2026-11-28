import { screen } from "@testing-library/react";
import type { Member } from "@todou/shared";
import { describe, expect, it } from "vitest";
import { AssigneePicker } from "../src/components/issue/assignee-picker.tsx";
import { renderWithClient as render } from "./render.tsx";

/**
 * The Labels and Assignees pickers have to draw rows of the same height
 * (T-458). Since T-798 the row is FilterMenu's, and its height is the
 * library's: a chip, an avatar and a status all fit inside its minimum. What
 * would break that is a picker sizing its own content, so this reads every
 * element `renderRow` drew — the library's checkbox mark excepted — for a
 * vertical padding, a height or a minimum height. A pixel reading cannot say
 * this here: happy-dom loads no stylesheet.
 */

const MEMBERS: Member[] = [
  {
    user: {
      id: 1,
      login: "alice",
      display_name: "Alice Kim",
      kind: "human",
      avatar_url: null,
      owner: null,
    },
    role: "writer",
    created_at: "2026-01-01T00:00:00Z",
  },
];

const SIZING = /(^|:)(py|pt|pb|h|min-h)-/;

/** The classes of everything a picker drew inside one of FilterMenu's rows. */
function drawnClasses(row: Element): string[] {
  return [...row.querySelectorAll("*")]
    .filter((el) => el.closest('[data-slot="checkbox-mark"]') === null)
    .flatMap((el) => (el.getAttribute("class") ?? "").split(/\s+/))
    .filter((c) => c !== "");
}

describe("the Labels and Assignees rows (T-458, T-798)", () => {
  it("catches a row that sizes itself", () => {
    const row = document.createElement("div");
    row.innerHTML = '<span class="min-h-7.5 gap-2">x</span>';
    expect(drawnClasses(row).filter((c) => SIZING.test(c))).toEqual([
      "min-h-7.5",
    ]);
  });

  it("leaves an Assignees row's height to FilterMenu", () => {
    render(
      <AssigneePicker
        members={MEMBERS}
        selectedIds={[]}
        onToggle={() => {}}
        trigger={<button type="button">Edit assignees</button>}
        defaultOpen
      />,
    );
    const row = screen.getByRole("option", { name: /Alice Kim/ });
    const classes = drawnClasses(row);
    // An empty read agrees with the assertion below.
    expect(classes.length).toBeGreaterThan(0);
    expect(classes.filter((c) => SIZING.test(c))).toEqual([]);
  });
});

import { render, within } from "@testing-library/react";
import { CANONICAL_STATUSES } from "@todou/shared";
import { describe, expect, it } from "vitest";
import { StatusHeading } from "../src/components/issue/status-pill.tsx";
import {
  contrast,
  evaluateColor,
  GAMUT_MAPS,
  PALETTES,
} from "./palette-colors.ts";
import { todouLook } from "./todou-look.ts";

const look = await todouLook({ orz: ["checkbox", "board"] });

/** The box a status heads a list's group with, or a board column's. */
function boxOf(apart: boolean): Element {
  const { container } = render(
    <div className="todou-status-heading">
      <StatusHeading
        status={{ name: "Todo", color: "#6b7280" }}
        apart={apart}
        select={{
          checked: false,
          indeterminate: false,
          disabled: false,
          onChange: () => {},
          label: "all of Todo",
        }}
      />
    </div>,
  );
  return within(container).getByRole("checkbox");
}

/** What the sheet mixes a status's colour into, for the light side. */
const FLOORS: Record<string, string> = {
  list: look.of(".todou-issue-rows[data-colored]")[
    "--todou-group-floor"
  ] as string,
  board: (
    look.of(".orz-board--tint-column .orz-board-column[data-color]")[
      "--orz-groove-tint"
    ] as string
  )
    .replace("var(--orz-intent)", "var(--todou-status)")
    .replace("var(--orz-groove-share, 12%)", "12%"),
};

const EDGE = look.of(".todou-status-heading")[
  "--todou-status-heading-box-edge"
] as string;

// The built-in ones, and the corners of what a person may pick: with black
// the floor is as dark as it gets.
const COLORS = [
  ...CANONICAL_STATUSES.map((status) => status.color),
  "#000000",
  "#ffffff",
  "#ff0000",
  "#00ff00",
  "#0000ff",
  "#ffff00",
  "#00ffff",
  "#ff00ff",
];

const LIGHT = PALETTES.filter((palette) => palette.scheme === "light");

function under3(edge: string): string[] {
  const out: string[] = [];
  for (const { label, tokens } of LIGHT) {
    const line = evaluateColor(edge, tokens);
    for (const color of COLORS) {
      for (const [where, floor] of Object.entries(FLOORS)) {
        const ground = evaluateColor(floor, {
          ...tokens,
          "todou-status": color,
        });
        for (const [map, gamut] of Object.entries(GAMUT_MAPS)) {
          const ratio = contrast(gamut(line), gamut(ground));
          if (ratio < 3)
            out.push(
              `${label} ${color} on a ${where} (${map}) ${ratio.toFixed(2)}:1`,
            );
        }
      }
    }
  }
  return out;
}

describe("the box a status heads its cards with (T-1115)", () => {
  it("has the edge of its own that the heading hands it", () => {
    for (const apart of [true, false]) {
      const drawn = look.on(boxOf(apart));
      expect(drawn["box-shadow"]).toContain("var(--orz-control-edge)");
      expect(drawn["--orz-control-edge"]).toBe(
        "var(--todou-status-heading-box-edge)",
      );
    }
  });

  it("keeps orz's edge in the dark", () => {
    expect(
      look.of(".dark .todou-status-heading")["--todou-status-heading-box-edge"],
    ).toBe("var(--orz-control-edge)");
  });

  it("keeps the edge at 3:1 or more on the floor, in every light palette and any status's colour", () => {
    expect(LIGHT.length).toBeGreaterThan(20);
    expect(under3(EDGE)).toEqual([]);
  });

  it("fails on orz's own edge, as T-1115 reported, so it can fail at all", () => {
    const plain = under3("var(--orz-control-edge)");
    expect(plain).toContain("default/light #6b7280 on a list (clip) 2.89:1");
    expect(plain).toContain("default/light #6b7280 on a board (clip) 2.89:1");
  });
});

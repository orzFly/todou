import { describe, expect, it } from "vitest";
import { CANONICAL_STATUSES, withProgress } from "../src/index.ts";

const status = (
  id: number,
  category: "open" | "closed",
  position: number = id,
) => ({ id, category, position });

const progress = (statuses: ReturnType<typeof status>[]) =>
  withProgress(statuses).map((s) => s.progress);

describe("withProgress (T-1222)", () => {
  it("fills in the order the project gives its open statuses", () => {
    expect(
      progress([
        status(1, "open", 2),
        status(2, "open", 0),
        status(3, "closed", 3),
        status(4, "open", 1),
      ]),
    ).toEqual([0.667, 0, null, 0.333]);
  });

  it("takes no closed status for a step, wherever it stands", () => {
    expect(
      progress([status(1, "closed"), status(2, "open"), status(3, "open")]),
    ).toEqual([null, 0, 0.5]);
  });

  it("tells two on one position apart as the list does, by their ids", () => {
    expect(progress([status(9, "open", 1), status(4, "open", 1)])).toEqual([
      0.5, 0,
    ]);
  });

  it("never fills an open one, however many there are", () => {
    const many = progress(
      Array.from({ length: 900 }, (_, i) => status(i + 1, "open")),
    );
    expect(Math.max(...many.map(Number))).toBeLessThan(1);
  });

  it("has the statuses of a new project start empty and go up in even steps", () => {
    const steps = progress(
      CANONICAL_STATUSES.map((s, i) => status(i + 1, s.category)),
    );
    expect(steps).toEqual([0, 0.167, 0.333, 0.5, 0.667, 0.833, null, null]);
  });
});

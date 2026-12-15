import { afterEach, describe, expect, it } from "vitest";
import { type Pinned, pinTarget } from "../src/components/layout/app-pane.tsx";

describe("pinTarget (T-994)", () => {
  /** A collection of the rows `ids`, in that order. */
  function collection(ids: string[]): HTMLElement {
    const root = document.createElement("div");
    for (const id of ids) {
      const row = document.createElement("li");
      row.dataset.returnId = id;
      root.append(row);
    }
    document.body.append(root);
    return root;
  }

  afterEach(() => {
    document.body.replaceChildren();
  });

  const pinned: Pinned = {
    id: "b",
    top: 100,
    after: "c",
    before: { id: "a", top: 40 },
  };

  const picked = (root: HTMLElement, at: Pinned | null) => {
    const target = pinTarget(root, at);
    return target === null
      ? null
      : { id: target.row.dataset.returnId, top: target.top };
  };

  it("keeps the row itself where it is still there", () => {
    expect(picked(collection(["a", "b", "c", "d"]), pinned)).toEqual({
      id: "b",
      top: 100,
    });
  });

  it("puts the row after it at its height once it is gone", () => {
    expect(picked(collection(["a", "c", "d"]), pinned)).toEqual({
      id: "c",
      top: 100,
    });
  });

  it("keeps the row before it at its own height once the row after it is gone too", () => {
    expect(picked(collection(["a", "d"]), pinned)).toEqual({
      id: "a",
      top: 40,
    });
  });

  it("keeps nothing when none of the three is left", () => {
    expect(picked(collection(["d"]), pinned)).toBeNull();
  });

  it("keeps nothing when nothing was pinned", () => {
    expect(picked(collection(["a", "b", "c", "d"]), null)).toBeNull();
  });
});

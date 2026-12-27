import { render } from "@testing-library/react";
import { useRef } from "react";
import { describe, expect, it } from "vitest";
import { resortedRows, useResortedRows } from "../src/lib/use-resorted-rows.ts";

const of = (...ids: number[]) => ids.map((id) => ({ id }));

describe("resortedRows", () => {
  it("names the card a change sorted to the top, and none it went past", () => {
    expect(resortedRows(of(1, 2, 3, 4), of(3, 1, 2, 4))).toEqual([3]);
  });

  it("names none where a card came, went or stayed", () => {
    expect(resortedRows(of(1, 2, 3), of(9, 1, 2, 3))).toEqual([]);
    expect(resortedRows(of(1, 2, 3), of(1, 3))).toEqual([]);
    expect(resortedRows(of(1, 2, 3), of(1, 2, 3))).toEqual([]);
  });

  it("names every card of a selection changed at once", () => {
    expect(resortedRows(of(1, 2, 3, 4, 5), of(5, 3, 1, 2, 4)).sort()).toEqual([
      3, 5,
    ]);
  });
});

describe("useResortedRows", () => {
  function List({ items }: { items: { id: number }[] }) {
    const list = useRef<HTMLUListElement>(null);
    useResortedRows(list, items);
    return (
      <ul ref={list}>
        {items.map(({ id }) => (
          <li key={id} data-return-id={id} />
        ))}
      </ul>
    );
  }

  it("keeps the browser from holding on to the row that moved, until the next move", () => {
    const view = render(<List items={of(1, 2, 3)} />);
    const out = () =>
      [...view.container.querySelectorAll<HTMLElement>("li")]
        .filter((li) => li.style.getPropertyValue("overflow-anchor") === "none")
        .map((li) => li.dataset.returnId);
    expect(out()).toEqual([]);
    view.rerender(<List items={of(3, 1, 2)} />);
    expect(out()).toEqual(["3"]);
    // A redraw that changes no order leaves it: the browser may not have laid
    // the last one out yet.
    view.rerender(<List items={of(3, 1, 2)} />);
    expect(out()).toEqual(["3"]);
    view.rerender(<List items={of(2, 3, 1)} />);
    expect(out()).toEqual(["2"]);
  });
});

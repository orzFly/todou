import { within } from "@testing-library/react";

/**
 * A chart readout's rows in order, each written `name: value` and joined the
 * way the chart's screen-reader line joins them, so one expectation states
 * the order, the names and the values at once. The swatch is skipped.
 */
export function readoutRows(readout: HTMLElement): string {
  return within(readout)
    .getAllByRole("listitem")
    .map((row) =>
      [...row.children]
        .filter((cell) => !cell.hasAttribute("aria-hidden"))
        .map((cell) => cell.textContent)
        .join(": "),
    )
    .join(" · ");
}

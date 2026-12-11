import { fireEvent, render } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { StatusDot, StatusPill } from "../src/components/issue/status-pill.tsx";

const status = { name: "In Progress", color: "#3b82f6" };

/** The dot's own element: the one span painted in the status's colour. */
const dotsIn = (root: HTMLElement) =>
  [...root.querySelectorAll<HTMLElement>("span")].filter(
    (span) => span.style.backgroundColor !== "",
  );

describe("the status split into dot and name (T-935)", () => {
  it("draws the name without its dot when the pill is told dot={false}", () => {
    const { container } = render(<StatusPill status={status} dot={false} />);
    const pill = container.firstElementChild as HTMLElement;
    expect(pill.textContent).toBe("In Progress");
    expect(dotsIn(pill)).toHaveLength(0);
  });

  it("keeps the dot by default", () => {
    const { container } = render(<StatusPill status={status} />);
    expect(dotsIn(container.firstElementChild as HTMLElement)).toHaveLength(1);
  });

  it("draws a bare dot in a 16px cell without select", () => {
    const { container } = render(<StatusDot status={status} />);
    const cell = container.firstElementChild as HTMLElement;
    expect(cell.classList).toContain("size-4");
    expect(container.querySelector('[data-slot="select-slot"]')).toBeNull();
    expect(container.querySelector('[role="checkbox"]')).toBeNull();
    expect(dotsIn(cell)).toHaveLength(1);
  });

  it("puts the dot in a SelectSlot whose box is the row's checkbox", () => {
    const onClick = vi.fn();
    const { container, getByRole, rerender } = render(
      <StatusDot
        status={status}
        select={{
          id: "pick-7",
          checked: false,
          revealed: false,
          label: "select T-7",
          onClick,
        }}
      />,
    );
    const slot = container.querySelector<HTMLElement>(
      '[data-slot="select-slot"]',
    );
    expect(slot).not.toBeNull();
    expect(slot?.hasAttribute("data-revealed")).toBe(false);
    const icon = slot?.querySelector('[data-slot="select-slot-icon"]');
    expect(dotsIn(icon as HTMLElement)).toHaveLength(1);

    const box = getByRole("checkbox", { name: "select T-7" });
    expect(box.id).toBe("pick-7");
    expect(box.getAttribute("aria-checked")).toBe("false");
    fireEvent.click(box, { shiftKey: true });
    expect(onClick).toHaveBeenCalledTimes(1);
    expect(onClick.mock.calls[0]?.[0].shiftKey).toBe(true);

    rerender(
      <StatusDot
        status={status}
        select={{
          id: "pick-7",
          checked: true,
          revealed: true,
          label: "select T-7",
          onClick,
        }}
      />,
    );
    expect(slot?.hasAttribute("data-revealed")).toBe(true);
    expect(box.getAttribute("aria-checked")).toBe("true");
  });
});

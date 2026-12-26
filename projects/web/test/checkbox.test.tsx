import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { StatusHeading } from "../src/components/issue/status-pill.tsx";
import { todouLook } from "./todou-look.ts";

const look = await todouLook();

describe("StatusHeading", () => {
  const status = { name: "Todo", color: "#123456" };
  const select = {
    checked: false,
    indeterminate: true,
    disabled: false,
    onChange: () => {},
    label: "select every issue in Todo",
  };

  it("draws a stake in the status's colour and its name, when nothing is selectable", () => {
    const { container } = render(<StatusHeading status={status} />);
    expect(container.innerHTML).toBe(
      '<span class="todou-status-heading-dot shrink-0" style="background-color: #123456;" aria-hidden="true"></span><span class="todou-status-heading-name min-w-0 truncate">Todo</span>',
    );
    const [dot, name] = container.children;
    expect(look.on(dot)).toMatchObject(look.words("h-3.5 w-1 rounded-full"));
    expect(look.on(name)).toMatchObject(look.words("font-semibold"));
  });

  it("puts the column's select-all box in the dot's cell", () => {
    const { getByRole } = render(
      <StatusHeading status={status} select={select} />,
    );
    const box = getByRole("checkbox", { name: "select every issue in Todo" });
    expect(box.getAttribute("aria-checked")).toBe("mixed");
    const dot = box
      .closest('[data-slot="select-slot"]')
      ?.querySelector('[style*="background-color"]');
    expect(dot?.closest("[aria-hidden]")).not.toBeNull();
  });

  it("keeps the box ahead of the stake, both drawn, where a list has a column of boxes (T-1085)", () => {
    const { container, getByRole } = render(
      <StatusHeading status={status} select={select} apart />,
    );
    const box = getByRole("checkbox", { name: "select every issue in Todo" });
    const stake = container.querySelector('[style*="background-color"]');
    expect([...container.children].slice(0, 2)).toEqual([box, stake]);
    expect(box.closest('[data-slot="select-slot"]')).toBeNull();
  });

  it("shows the box while the caller says the pointer is on the row", () => {
    const slot = (props: Partial<typeof select> & { revealed?: boolean }) =>
      render(
        <StatusHeading status={status} select={{ ...select, ...props }} />,
      ).container.querySelector('[data-slot="select-slot"]');
    expect(slot({ revealed: true })?.hasAttribute("data-revealed")).toBe(true);
    expect(slot({ revealed: false })?.hasAttribute("data-revealed")).toBe(
      false,
    );
    // A disabled slot never trades its icon away.
    expect(
      slot({ revealed: true, disabled: true })?.hasAttribute("data-revealed"),
    ).toBe(false);
  });
});

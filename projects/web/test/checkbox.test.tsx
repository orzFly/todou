import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { StatusHeading } from "../src/components/issue/status-pill.tsx";
import { glyphOf } from "./status-glyph.ts";
import { todouLook } from "./todou-look.ts";

const look = await todouLook();

describe("StatusHeading", () => {
  const status = {
    name: "Todo",
    color: "#123456",
    category: "open",
    progress: 0.5,
  } as const;
  const select = {
    checked: false,
    indeterminate: true,
    disabled: false,
    onChange: () => {},
    label: "select every issue in Todo",
  };

  it("draws the status's glyph and its name, when nothing is selectable", () => {
    const { container } = render(<StatusHeading status={status} />);
    const [glyph, name] = container.children;
    expect(container.children).toHaveLength(2);
    expect(glyphOf(glyph)).toEqual({ colour: "#123456", says: 0.5 });
    expect(glyph?.getAttribute("aria-hidden")).toBe("true");
    expect(look.on(glyph)).toMatchObject(look.words("h-3.5 w-3"));
    expect(name?.outerHTML).toBe(
      '<span class="todou-status-heading-name min-w-0 truncate">Todo</span>',
    );
    expect(look.on(name)).toMatchObject(look.words("font-semibold"));
  });

  it("puts the column's select-all box in the glyph's cell", () => {
    const { getByRole } = render(
      <StatusHeading status={status} select={select} />,
    );
    const box = getByRole("checkbox", { name: "select every issue in Todo" });
    expect(box.getAttribute("aria-checked")).toBe("mixed");
    const slot = box.closest('[data-slot="select-slot"]');
    expect(glyphOf(slot)).toEqual({ colour: "#123456", says: 0.5 });
  });

  it("keeps the box ahead of the glyph, both drawn, where a list has a column of boxes (T-1085)", () => {
    const { container, getByRole } = render(
      <StatusHeading status={status} select={select} apart />,
    );
    const box = getByRole("checkbox", { name: "select every issue in Todo" });
    const glyph = container.querySelector(".todou-status-glyph");
    expect([...container.children].slice(0, 2)).toEqual([box, glyph]);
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

import { fireEvent, render, screen } from "@testing-library/react";
import { MEMBER_ROLES, type MemberRole } from "@todou/shared";
import { describe, expect, it, vi } from "vitest";
import { RolePicker } from "../src/components/settings/role-picker.tsx";

function open(name: string) {
  const trigger = screen.getByRole("combobox", { name });
  fireEvent.keyDown(trigger, { key: "ArrowDown" });
  return trigger;
}

const option = (name: string | RegExp) =>
  screen.getByRole("option", { name }) as HTMLElement;

describe("RolePicker", () => {
  it("is named by its caller and carries no title", () => {
    render(
      <RolePicker
        value="writer"
        onValueChange={() => {}}
        ceiling="writer"
        ceilingSuffix="— above the owner"
        aria-label="Role of Bot"
      />,
    );
    const trigger = screen.getByRole("combobox", { name: "Role of Bot" });
    expect(trigger.getAttribute("title")).toBeNull();
    expect(trigger.textContent).toBe("writer");
  });

  it("greys every role above the ceiling and says why after its name", async () => {
    render(
      <RolePicker
        value="reporter"
        onValueChange={() => {}}
        ceiling="writer"
        ceilingSuffix="— above your role"
        aria-label="Role in Alpha"
      />,
    );
    open("Role in Alpha");
    await screen.findByRole("listbox");
    expect(option("reporter").getAttribute("data-disabled")).toBeNull();
    expect(option("writer").getAttribute("data-disabled")).toBeNull();
    expect(
      option("admin — above your role").hasAttribute("data-disabled"),
    ).toBe(true);
    expect(option("writer").textContent).toBe("writer");
  });

  it.each([
    { ceiling: "reader", guestRefused: true },
    { ceiling: "reporter", guestRefused: false },
    { ceiling: "guest", guestRefused: false },
  ] as const)(
    "greys guest under a $ceiling: $guestRefused",
    async ({ ceiling, guestRefused }) => {
      const pick = vi.fn<(role: MemberRole) => void>();
      render(
        <RolePicker
          value={ceiling}
          onValueChange={pick}
          ceiling={ceiling}
          ceilingSuffix="— above the owner"
          aria-label="Role of Bot"
        />,
      );
      open("Role of Bot");
      await screen.findByRole("listbox");
      // Guest ranks below reader, so it is not "above" anything; where it is
      // refused it says what a reader cannot do.
      expect(
        option(guestRefused ? "guest — can open issues" : "guest").hasAttribute(
          "data-disabled",
        ),
      ).toBe(guestRefused);
      expect(option(ceiling).hasAttribute("data-disabled")).toBe(false);
    },
  );

  it("keeps a stored role over the ceiling selectable, its trigger free of the suffix", async () => {
    render(
      <RolePicker
        value="admin"
        onValueChange={() => {}}
        ceiling="reporter"
        ceilingSuffix="— above the owner"
        aria-label="Role of Bot"
      />,
    );
    const trigger = open("Role of Bot");
    expect(trigger.textContent).toBe("admin");
    await screen.findByRole("listbox");
    expect(
      option("admin — above the owner").hasAttribute("data-disabled"),
    ).toBe(false);
    expect(
      option("writer — above the owner").hasAttribute("data-disabled"),
    ).toBe(true);
  });

  it("offers every role when there is no ceiling, and hands back the pick", async () => {
    const pick = vi.fn<(role: MemberRole) => void>();
    render(
      <RolePicker value="reporter" onValueChange={pick} aria-label="Role" />,
    );
    open("Role");
    await screen.findByRole("listbox");
    for (const role of MEMBER_ROLES) {
      expect(option(role).hasAttribute("data-disabled")).toBe(false);
    }
    fireEvent.click(option("admin"));
    expect(pick).toHaveBeenCalledWith("admin");
  });
});

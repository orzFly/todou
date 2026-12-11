import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { Status } from "@todou/shared";
import { describe, expect, it, vi } from "vitest";
import { StatusMenu } from "../src/components/issue/status-menu.tsx";

const status = (id: number, name: string): Status =>
  ({
    id,
    name,
    color: "#3b82f6",
    category: "open",
    position: id,
  }) as Status;

const statuses = [status(1, "Todo"), status(2, "In Progress")];

describe("StatusMenu's trigger (T-798)", () => {
  it("wraps the status in a ghost button when it can change", async () => {
    const onStatus = vi.fn();
    render(
      <StatusMenu
        status={statuses[1] as Status}
        statuses={statuses}
        onStatus={onStatus}
      />,
    );
    const trigger = screen.getByRole("button");
    expect(trigger.tagName).toBe("BUTTON");
    expect(trigger.dataset.variant).toBe("ghost");
    expect(trigger.textContent).toBe("In Progress");

    fireEvent.pointerDown(trigger, { button: 0, pointerType: "mouse" });
    await waitFor(() => expect(screen.getByRole("menu")).toBeTruthy());
    // One radio group (T-800): the current status is the radio's own check,
    // where a hand-drawn tick used to sit in a row of its own sizing.
    const items = screen.getAllByRole("menuitemradio");
    expect(items.map((item) => item.textContent)).toEqual([
      "Todo",
      "In Progress",
    ]);
    expect(items.map((item) => item.getAttribute("aria-checked"))).toEqual([
      "false",
      "true",
    ]);
    fireEvent.click(items[0] as HTMLElement);
    expect(onStatus).toHaveBeenCalledWith(statuses[0]);
  });

  it("opens from the trigger it is given instead of its own", async () => {
    render(
      <StatusMenu
        status={statuses[1] as Status}
        statuses={statuses}
        onStatus={vi.fn()}
        trigger={<button type="button">the field</button>}
      />,
    );
    const trigger = screen.getByRole("button");
    expect(trigger.textContent).toBe("the field");
    fireEvent.pointerDown(trigger, { button: 0, pointerType: "mouse" });
    await waitFor(() =>
      expect(screen.getAllByRole("menuitemradio")).toHaveLength(2),
    );
  });

  it("stays the bare status when it cannot", () => {
    const { container } = render(
      <StatusMenu status={statuses[0] as Status} statuses={statuses} />,
    );
    expect(screen.queryByRole("button")).toBeNull();
    expect(container.textContent).toBe("Todo");
  });

  it("drops the dot from the trigger alone with dot={false} (T-935)", async () => {
    const painted = (root: ParentNode) =>
      [...root.querySelectorAll<HTMLElement>("span")].filter(
        (span) => span.style.backgroundColor !== "",
      ).length;
    render(
      <StatusMenu
        status={statuses[1] as Status}
        statuses={statuses}
        onStatus={vi.fn()}
        dot={false}
      />,
    );
    const trigger = screen.getByRole("button");
    expect(trigger.textContent).toBe("In Progress");
    expect(painted(trigger)).toBe(0);

    fireEvent.pointerDown(trigger, { button: 0, pointerType: "mouse" });
    await waitFor(() =>
      expect(screen.getAllByRole("menuitemradio")).toHaveLength(2),
    );
    for (const item of screen.getAllByRole("menuitemradio")) {
      expect(painted(item)).toBe(1);
    }
  });

  it("drops the dot from the bare status too", () => {
    const { container } = render(
      <StatusMenu
        status={statuses[0] as Status}
        statuses={statuses}
        dot={false}
      />,
    );
    expect(container.textContent).toBe("Todo");
    expect(
      [...container.querySelectorAll<HTMLElement>("span")].filter(
        (span) => span.style.backgroundColor !== "",
      ),
    ).toHaveLength(0);
  });
});

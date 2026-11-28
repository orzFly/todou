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
    const items = screen.getAllByRole("menuitem");
    expect(items.map((item) => item.textContent)).toEqual([
      "Todo",
      "In Progress",
    ]);
    fireEvent.click(items[0] as HTMLElement);
    expect(onStatus).toHaveBeenCalledWith(statuses[0]);
  });

  it("stays the bare status when it cannot", () => {
    const { container } = render(
      <StatusMenu status={statuses[0] as Status} statuses={statuses} />,
    );
    expect(screen.queryByRole("button")).toBeNull();
    expect(container.textContent).toBe("Todo");
  });
});

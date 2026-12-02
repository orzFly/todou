import { fireEvent, screen, waitFor } from "@testing-library/react";
import type { IssueCounts, Label, Status } from "@todou/shared";
import { describe, expect, it, vi } from "vitest";
import { mutesQuery } from "../src/api/mutes.ts";
import { BulkStatusMenu } from "../src/components/issue/bulk-status-menu.tsx";
import { FilterBar } from "../src/components/issue/filter-bar.tsx";
import { LabelPicker } from "../src/components/issue/label-picker.tsx";
import { MuteMenu } from "../src/components/issue/mute-menu.tsx";
import { PICKER_MENU_WIDTH } from "../src/components/issue/picker-row.ts";
import { StatusMenu } from "../src/components/issue/status-menu.tsx";
import {
  renderWithClient,
  renderWithProviders,
  testQueryClient,
} from "./render.tsx";

/**
 * A picker drawn as a `DropdownMenu` opens as wide as one drawn as a
 * `FilterMenu` beside it (T-750). happy-dom lays nothing out, so this reads
 * the width classes a menu ends up with once orz has merged its own.
 */

const status = (id: number, name: string): Status => ({
  id,
  name,
  category: "open",
  color: "#123456",
  position: id,
  is_default: id === 1,
});
const STATUSES = [status(1, "Todo"), status(2, "Next")];
const LABELS: Label[] = [{ id: 7, name: "kind:bug", color: "#ef4444" }];
const counts: IssueCounts = { open: 2, closed: 0, by_status: {} };

const widthClasses = (el: Element) =>
  (el.getAttribute("class") ?? "")
    .split(/\s+/)
    .filter((c) => /^(min-|max-)?w-/.test(c));

async function openMenu(name: string): Promise<HTMLElement> {
  fireEvent.pointerDown(screen.getByRole("button", { name }), {
    button: 0,
    pointerType: "mouse",
  });
  return screen.findByRole("menu");
}

const expectPickerWidth = (menu: HTMLElement) =>
  expect(widthClasses(menu).filter((c) => !c.startsWith("max-w-"))).toEqual(
    PICKER_MENU_WIDTH.split(" "),
  );

describe("a picker menu's width (T-750)", () => {
  it("is FilterMenu's", async () => {
    renderWithClient(
      <LabelPicker
        allLabels={LABELS}
        selected={[]}
        onToggle={() => {}}
        trigger={<button type="button">Edit labels</button>}
        defaultOpen
      />,
    );
    const content = await waitFor(() => {
      const el = document.querySelector('[data-slot="popover-content"]');
      expect(el).not.toBeNull();
      return el as Element;
    });
    // orz opens FilterMenu at its trigger's width when that is wider than
    // the floor (UI-350); the floor is the part a picker copies.
    const own = widthClasses(content).filter((c) => c.startsWith("w-"));
    expect(own).toHaveLength(1);
    const steps = /--spacing\((\d+)\)/.exec(own[0] as string)?.[1];
    expect(steps).toBeDefined();
    expect(PICKER_MENU_WIDTH).toContain(`min-w-[min(--spacing(${steps}),`);
  });

  it("catches a menu that keeps orz's trigger width", () => {
    const menu = document.createElement("div");
    menu.setAttribute(
      "class",
      "w-(--radix-dropdown-menu-trigger-width) min-w-32 max-w-full",
    );
    expect(() => expectPickerWidth(menu)).toThrow();
  });

  it("is the Status menu's", async () => {
    renderWithClient(
      <StatusMenu
        status={STATUSES[0] as Status}
        statuses={STATUSES}
        onStatus={vi.fn()}
      />,
    );
    expectPickerWidth(await openMenu("Todo"));
  });

  it("is the Notifications menu's", async () => {
    const client = testQueryClient();
    client.setQueryData(mutesQuery.queryKey, { issues: [], projects: [] });
    renderWithProviders(<MuteMenu slug="p" issueNumber={7} />, client);
    await screen.findByRole("button");
    expectPickerWidth(await openMenu("Notifications: Notifying"));
  });

  it("is the list bar's Status, Labels and Sort menus'", async () => {
    renderWithClient(
      <FilterBar
        slug="alpha"
        isAdmin={false}
        search={{}}
        counts={counts}
        statuses={STATUSES}
        labels={LABELS}
        members={[]}
        typed=""
        onTyped={vi.fn()}
        onChange={vi.fn()}
      />,
    );
    for (const name of ["Status", "Labels", "Sort Recently updated"]) {
      const menu = await openMenu(name);
      expectPickerWidth(menu);
      fireEvent.keyDown(menu, { key: "Escape" });
      await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    }
  });

  it("is Set status's", async () => {
    renderWithClient(
      <BulkStatusMenu slug="alpha" statuses={STATUSES} issueNumbers={[1]} />,
    );
    expectPickerWidth(await openMenu("Set status"));
  });
});

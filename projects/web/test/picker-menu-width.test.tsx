import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@orz/ui/components/dropdown-menu";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { IssueCounts, Label, Status } from "@todou/shared";
import { describe, expect, it, vi } from "vitest";
import { mutesQuery } from "../src/api/mutes.ts";
import { BulkStatusMenu } from "../src/components/issue/bulk-status-menu.tsx";
import { FilterBar } from "../src/components/issue/filter-bar.tsx";
import { LabelPicker } from "../src/components/issue/label-picker.tsx";
import { MuteMenu } from "../src/components/issue/mute-menu.tsx";
import { StatusMenu } from "../src/components/issue/status-menu.tsx";
import {
  renderWithClient,
  renderWithProviders,
  testQueryClient,
} from "./render.tsx";

/**
 * A picker drawn as a `DropdownMenu` opens as wide as one drawn as a
 * `FilterMenu` beside it (T-750). orz sizes a menu of radio or check items
 * that way by itself (UI-350), so each picker has to be such a menu and lay
 * no width of its own over orz's. happy-dom lays nothing out, so this reads
 * the menu's items and width classes, not its width.
 */

const status = (id: number, name: string): Status => ({
  id,
  name,
  category: "open",
  color: "#123456",
  position: id,
  is_default: id === 1,
  remind_once: false,
});
const STATUSES = [status(1, "Todo"), status(2, "Next")];
const LABELS: Label[] = [{ id: 7, name: "kind:bug", color: "#ef4444" }];
const counts: IssueCounts = { open: 2, closed: 0, by_status: {} };

const PICKS = "[role=menuitemradio],[role=menuitemcheckbox]";

// orz's own width variables count: a class of the app's replaces them.
const widthClasses = (el: Element) =>
  (el.getAttribute("class") ?? "")
    .split(/\s+/)
    .filter((c) => /^(min-|max-)?w-/.test(c) || c.includes("--dropdown-menu-"));

/** The width classes orz gives a menu of radio items with no class of ours. */
function orzPicker(className?: string, item = "radio"): string[] {
  const { unmount } = render(
    <DropdownMenu defaultOpen>
      <DropdownMenuTrigger>Pick</DropdownMenuTrigger>
      <DropdownMenuContent className={className}>
        {item === "radio" ? (
          <DropdownMenuRadioGroup value="a">
            <DropdownMenuRadioItem value="a">A</DropdownMenuRadioItem>
          </DropdownMenuRadioGroup>
        ) : (
          <DropdownMenuItem>A</DropdownMenuItem>
        )}
      </DropdownMenuContent>
    </DropdownMenu>,
  );
  const menu = screen.getByRole("menu");
  const found = menu.matches(`:has(${PICKS})`) ? widthClasses(menu) : [];
  unmount();
  return found;
}

async function openMenu(name: string): Promise<HTMLElement> {
  fireEvent.pointerDown(screen.getByRole("button", { name }), {
    button: 0,
    pointerType: "mouse",
  });
  return screen.findByRole("menu");
}

function expectPicker(menu: HTMLElement, orz: readonly string[]) {
  expect(menu.matches(`:has(${PICKS})`)).toBe(true);
  expect(widthClasses(menu)).toEqual(orz);
}

describe("a picker menu's width (T-750)", () => {
  it("is FilterMenu's floor in orz", async () => {
    const floor = (classes: readonly string[], pattern: RegExp) => {
      const found = classes.flatMap((c) => pattern.exec(c)?.[1] ?? []);
      expect(found, classes.join(" ")).toHaveLength(1);
      return found[0];
    };
    const dropdown = floor(
      orzPicker(),
      /--dropdown-menu-min-width:max\(.*--spacing\((\d+)\)\)\]$/,
    );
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
    expect(floor(widthClasses(content), /^w-.*--spacing\((\d+)\)/)).toBe(
      dropdown,
    );
  });

  it("is told apart from an action menu and from a width of ours", () => {
    const orz = orzPicker();
    expect(orz.length).toBeGreaterThan(0);
    expect(orzPicker(undefined, "action")).toEqual([]);
    expect(orzPicker("w-auto min-w-64")).not.toEqual(orz);
  });

  it("is the Status menu's", async () => {
    const orz = orzPicker();
    renderWithClient(
      <StatusMenu
        status={STATUSES[0] as Status}
        statuses={STATUSES}
        onStatus={vi.fn()}
      />,
    );
    expectPicker(await openMenu("Todo"), orz);
  });

  it("is the Notifications menu's", async () => {
    const orz = orzPicker();
    const client = testQueryClient();
    client.setQueryData(mutesQuery.queryKey, { issues: [], projects: [] });
    renderWithProviders(<MuteMenu slug="p" issueNumber={7} />, client);
    await screen.findByRole("button");
    expectPicker(await openMenu("Notifications: Notifying"), orz);
  });

  // Labels is a FilterMenu there (T-744), so it needs no check here.
  it("is the list bar's Status and Sort menus'", async () => {
    const orz = orzPicker();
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
    for (const name of ["Status", "Sort Recently updated"]) {
      const menu = await openMenu(name);
      expectPicker(menu, orz);
      fireEvent.keyDown(menu, { key: "Escape" });
      await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    }
  });

  it("is Set status's, with no status marked", async () => {
    const orz = orzPicker();
    renderWithClient(
      <BulkStatusMenu slug="alpha" statuses={STATUSES} issueNumbers={[1]} />,
    );
    const menu = await openMenu("Set status");
    expectPicker(menu, orz);
    const marked = screen
      .getAllByRole("menuitemradio")
      .filter((item) => item.getAttribute("aria-checked") === "true");
    expect(marked).toEqual([]);
  });
});

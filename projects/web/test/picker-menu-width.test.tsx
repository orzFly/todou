import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@orz/ui/components/dropdown-menu";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import type { IssueCounts, Label, Status } from "@todou/shared";
import { describe, expect, it, vi } from "vitest";
import { mutesQuery } from "../src/api/mutes.ts";
import { BulkStatusMenu } from "../src/components/issue/bulk-status-menu.tsx";
import { FilterBar } from "../src/components/issue/filter-bar.tsx";
import { LabelPicker } from "../src/components/issue/label-picker.tsx";
import { MuteMenu } from "../src/components/issue/mute-menu.tsx";
import { StatusMenu } from "../src/components/issue/status-menu.tsx";
import { partOf } from "./orz-part.ts";
import {
  renderWithClient,
  renderWithProviders,
  testQueryClient,
} from "./render.tsx";

// Resolved, not transcribed: these are orz's to change.
const installed = createRequire(import.meta.url);
const orzCss = (name: string) =>
  readFileSync(installed.resolve(`@orz/ui/css/${name}.css`), "utf8");

/**
 * A picker drawn as a `DropdownMenu` opens as wide as one drawn as a
 * `FilterMenu` beside it (T-750). orz sizes a menu of radio or check items
 * that way by itself (UI-350), so each picker has to be such a menu and lay
 * no width of its own over orz's. happy-dom lays nothing out, so this reads
 * the menu's items and the width classes laid on it, not its width.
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

/** The width classes laid on orz's menu, whose own width is in its stylesheet. */
const widthClasses = (el: Element) =>
  (el.getAttribute("class") ?? "")
    .split(/\s+/)
    .filter((c) => /(^|:)(min-|max-)?w-/.test(c) || c.includes("--dropdown-"));

function orzMenu(className: string | undefined, item: "radio" | "action") {
  render(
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
  return screen.getByRole("menu");
}

async function openMenu(name: string): Promise<HTMLElement> {
  fireEvent.pointerDown(screen.getByRole("button", { name }), {
    button: 0,
    pointerType: "mouse",
  });
  return screen.findByRole("menu");
}

function expectPicker(menu: HTMLElement) {
  partOf(menu, "dropdown-menu-content");
  expect(menu.matches(`:has(${PICKS})`)).toBe(true);
  expect(widthClasses(menu)).toEqual([]);
}

describe("a picker menu's width (T-750)", () => {
  it("is FilterMenu's floor in orz", async () => {
    const floor = (css: string, pattern: RegExp) => {
      const found = [...css.matchAll(pattern)].map((m) => m[1]);
      expect(found, String(pattern)).toHaveLength(1);
      return found[0];
    };
    const dropdown = floor(
      orzCss("dropdown-menu.base"),
      /--orz-dropdown-menu-min-width:\s*max\(var\(--radix-dropdown-menu-trigger-width, 0px\),\s*([\d.]+rem)\)/g,
    );
    expect(
      floor(
        orzCss("filter-menu"),
        /\.orz-filter-menu-content\)\s*\{\s*width:\s*max\(var\(--radix-popover-trigger-width, 0px\),\s*([\d.]+rem)\)/g,
      ),
    ).toBe(dropdown);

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
    partOf(content, "filter-menu-content");
    expect(widthClasses(content)).toEqual([]);
  });

  it("is told apart from an action menu", () => {
    expectPicker(orzMenu(undefined, "radio"));
    cleanup();
    expect(() => expectPicker(orzMenu(undefined, "action"))).toThrow();
  });

  it("is told apart from a width of ours", () => {
    expect(() => expectPicker(orzMenu("w-auto min-w-64", "radio"))).toThrow();
  });

  it("is the Status menu's", async () => {
    renderWithClient(
      <StatusMenu
        status={STATUSES[0] as Status}
        statuses={STATUSES}
        onStatus={vi.fn()}
      />,
    );
    expectPicker(await openMenu("Todo"));
  });

  it("is the Notifications menu's", async () => {
    const client = testQueryClient();
    client.setQueryData(mutesQuery.queryKey, { issues: [], projects: [] });
    renderWithProviders(<MuteMenu slug="p" issueNumber={7} />, client);
    await screen.findByRole("button");
    expectPicker(await openMenu("Notifications: Notifying"));
  });

  // Labels is a FilterMenu there (T-744), so it needs no check here.
  it("is the list bar's Status and Sort menus'", async () => {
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
      expectPicker(menu);
      fireEvent.keyDown(menu, { key: "Escape" });
      await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    }
  });

  it("is Set status's, with no status marked", async () => {
    renderWithClient(
      <BulkStatusMenu slug="alpha" statuses={STATUSES} issueNumbers={[1]} />,
    );
    const menu = await openMenu("Set status");
    expectPicker(menu);
    const marked = screen
      .getAllByRole("menuitemradio")
      .filter((item) => item.getAttribute("aria-checked") === "true");
    expect(marked).toEqual([]);
  });
});

import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type { IssueCounts, Label, Status } from "@todou/shared";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import type { IssueSearch } from "../src/api/issues.ts";
import { FilterBar } from "../src/components/issue/filter-bar.tsx";
import { renderWithClient, renderWithProviders } from "./render.tsx";

const counts: IssueCounts = { open: 5, closed: 3, by_status: {} };

const status = (
  id: number,
  name: string,
  category: "open" | "closed",
): Status => ({
  id,
  name,
  category,
  color: "#123456",
  position: id,
  is_default: id === 1,
});
const todo = status(1, "Todo", "open");
const next = status(2, "Next", "open");
const done = status(3, "Done", "closed");
const STATUSES = [todo, next, done];
const bug: Label = { id: 7, name: "kind:bug", color: "#ef4444" };

function renderBar(
  search: IssueSearch,
  { typed = search.q ?? "", onTyped = vi.fn() } = {},
) {
  const onChange = vi.fn();
  const utils = renderWithClient(
    <FilterBar
      slug="alpha"
      isAdmin={false}
      search={search}
      counts={counts}
      statuses={STATUSES}
      labels={[bug]}
      members={[]}
      typed={typed}
      onTyped={onTyped}
      onChange={onChange}
    />,
  );
  return { onChange, onTyped, ...utils };
}

const pressed = (name: RegExp | string) =>
  screen.getByRole("button", { name }).getAttribute("aria-pressed");

async function openMenu(name: string) {
  fireEvent.pointerDown(screen.getByRole("button", { name }), {
    button: 0,
    pointerType: "mouse",
  });
  return screen.findByRole("menu");
}

describe("the category control (T-88, T-754)", () => {
  it("marks the current category, and writes the others, keeping Open out of the URL", () => {
    const { onChange } = renderBar({ category: "closed" });
    expect(pressed(/^Closed/)).toBe("true");
    expect(pressed(/^Open/)).toBe("false");
    fireEvent.click(screen.getByRole("button", { name: /^Open/ }));
    expect(onChange).toHaveBeenCalledWith({
      category: undefined,
      status: undefined,
    });
    fireEvent.click(screen.getByRole("button", { name: "All" }));
    expect(onChange).toHaveBeenCalledWith({
      category: "all",
      status: undefined,
    });
  });

  it("shows both counts", () => {
    renderBar({});
    expect(screen.getByRole("button", { name: "Open 5" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Closed 3" })).toBeTruthy();
  });

  it("drops the statuses the new category does not hold (T-797)", () => {
    const { onChange } = renderBar({ status: "1,3" });
    fireEvent.click(screen.getByRole("button", { name: /^Closed/ }));
    expect(onChange).toHaveBeenLastCalledWith({
      category: "closed",
      status: "3",
    });
    fireEvent.click(screen.getByRole("button", { name: "All" }));
    expect(onChange).toHaveBeenLastCalledWith({
      category: "all",
      status: "1,3",
    });
  });

  it("drops the parameter once no status is left", () => {
    const { onChange } = renderBar({ status: "1,2" });
    fireEvent.click(screen.getByRole("button", { name: /^Closed/ }));
    expect(onChange).toHaveBeenLastCalledWith({
      category: "closed",
      status: undefined,
    });
  });
});

describe("the Status and Labels filters (T-797)", () => {
  it("lists only the current category's statuses", async () => {
    renderBar({});
    const menu = await openMenu("Status");
    expect(
      within(menu)
        .getAllByRole("menuitemcheckbox")
        .map((row) => row.textContent),
    ).toEqual(["Todo", "Next"]);
    fireEvent.keyDown(menu, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
  });

  it("lists every status under All", async () => {
    renderBar({ category: "all" });
    const menu = await openMenu("Status");
    expect(
      within(menu)
        .getAllByRole("menuitemcheckbox")
        .map((row) => row.textContent),
    ).toEqual(["Todo", "Next", "Done"]);
  });

  it("keeps the menu open across picks", async () => {
    const { onChange } = renderBar({});
    const menu = await openMenu("Status");
    fireEvent.click(
      within(menu).getByRole("menuitemcheckbox", { name: "Next" }),
    );
    expect(onChange).toHaveBeenCalledWith({ status: "2" });
    expect(screen.getByRole("menu")).toBeTruthy();
  });

  it("shows the one status picked, or how many", () => {
    const one = renderBar({ status: "2" });
    expect(screen.getByRole("button", { name: "Status Next" })).toBeTruthy();
    one.unmount();
    renderBar({ category: "all", status: "1,3" });
    expect(screen.getByRole("button", { name: "Status 2" })).toBeTruthy();
  });

  it("filters by label", async () => {
    const { onChange } = renderBar({});
    const menu = await openMenu("Labels");
    fireEvent.click(
      within(menu).getByRole("menuitemcheckbox", { name: "kind: bug" }),
    );
    expect(onChange).toHaveBeenCalledWith({ label: "7" });
  });
});

describe("the sort menu (T-740)", () => {
  it("picks one order, the current one checked", async () => {
    const { onChange } = renderBar({});
    expect(
      screen.getByRole("button", { name: "Sort Recently updated" }),
    ).toBeTruthy();
    const menu = await openMenu("Sort Recently updated");
    const rows = within(menu).getAllByRole("menuitemradio");
    expect(rows.map((row) => row.textContent)).toEqual([
      "Newest",
      "Oldest",
      "Recently updated",
      "Number ↑",
      "Number ↓",
    ]);
    expect(
      rows.find((row) => row.getAttribute("aria-checked") === "true")
        ?.textContent,
    ).toBe("Recently updated");
    fireEvent.click(
      within(menu).getByRole("menuitemradio", { name: "Oldest" }),
    );
    expect(onChange).toHaveBeenCalledWith({ sort: "created", order: "asc" });
  });
});

describe("grouped toggle (T-88)", () => {
  it("defaults to pressed and writes the opt-out", () => {
    const { onChange } = renderBar({});
    expect(pressed("Grouped")).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "Grouped" }));
    expect(onChange).toHaveBeenCalledWith({ group: "none" });
  });

  it("clears the param when re-enabled", () => {
    const { onChange } = renderBar({ group: "none" });
    expect(pressed("Grouped")).toBe("false");
    fireEvent.click(screen.getByRole("button", { name: "Grouped" }));
    expect(onChange).toHaveBeenCalledWith({ group: undefined });
  });

  it("only exists in the open view", () => {
    renderBar({ category: "closed" }).unmount();
    expect(screen.queryByRole("button", { name: "Grouped" })).toBeNull();
    renderBar({ category: "all" });
    expect(screen.queryByRole("button", { name: "Grouped" })).toBeNull();
  });
});

/** The list page's text-filter state, as `ProjectIssueListPage` holds it. */
function TypedBar({ initial = "" }: { initial?: string }) {
  const [typed, setTyped] = useState(initial);
  return (
    <FilterBar
      slug="alpha"
      isAdmin={false}
      search={{}}
      counts={counts}
      statuses={STATUSES}
      labels={[]}
      members={[]}
      typed={typed}
      onTyped={setTyped}
      onChange={() => {}}
    />
  );
}

describe("the text filter (T-797)", () => {
  it("is a button, not a box, until it is opened", () => {
    renderWithClient(<TypedBar />);
    expect(screen.queryByRole("searchbox")).toBeNull();
    expect(screen.getByRole("button", { name: "Filter" })).toBeTruthy();
  });

  it("opens a box with the focus in it, and keeps what was typed on Enter", async () => {
    renderWithClient(<TypedBar />);
    const button = screen.getByRole("button", { name: "Filter" });
    fireEvent.click(button);
    const box = await screen.findByRole("searchbox", { name: "Filter issues" });
    await waitFor(() => expect(document.activeElement).toBe(box));
    expect(box.getAttribute("placeholder")).toBe("Filter issues…");
    fireEvent.change(box, { target: { value: "bug" } });
    fireEvent.keyDown(box, { key: "Enter" });
    await waitFor(() => expect(screen.queryByRole("searchbox")).toBeNull());
    const named = screen.getByRole("button", { name: "Filter “bug”" });
    await waitFor(() => expect(document.activeElement).toBe(named));
  });

  it("stays open while the ⋯ menu it was chosen from takes the focus on its way out", async () => {
    renderWithClient(<TypedBar />);
    fireEvent.click(screen.getByRole("button", { name: "Filter" }));
    const box = await screen.findByRole("searchbox", { name: "Filter issues" });
    await waitFor(() => expect(document.activeElement).toBe(box));
    // What Radix does as the pointer leaves the chosen row of a closing menu.
    const closing = document.createElement("div");
    closing.setAttribute("role", "menu");
    closing.setAttribute("data-state", "closed");
    closing.tabIndex = -1;
    document.body.append(closing);
    act(() => closing.focus());
    await waitFor(() => expect(document.activeElement).toBe(box));
    expect(screen.getByRole("searchbox", { name: "Filter issues" })).toBe(box);
    closing.remove();

    // Anywhere else is the reader leaving.
    const elsewhere = document.createElement("button");
    document.body.append(elsewhere);
    act(() => elsewhere.focus());
    await waitFor(() => expect(screen.queryByRole("searchbox")).toBeNull());
    elsewhere.remove();
  });

  it("keeps what was typed on Escape", async () => {
    renderWithClient(<TypedBar />);
    fireEvent.click(screen.getByRole("button", { name: "Filter" }));
    const box = await screen.findByRole("searchbox", { name: "Filter issues" });
    fireEvent.change(box, { target: { value: "dirt" } });
    fireEvent.keyDown(box, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("searchbox")).toBeNull());
    expect(screen.getByRole("button", { name: "Filter “dirt”" })).toBeTruthy();
  });

  it("clears from its Clear button, which only a value shows", async () => {
    renderWithClient(<TypedBar />);
    fireEvent.click(screen.getByRole("button", { name: "Filter" }));
    const box = await screen.findByRole("searchbox", { name: "Filter issues" });
    expect(screen.queryByRole("button", { name: "Clear" })).toBeNull();
    fireEvent.change(box, { target: { value: "dirt" } });
    fireEvent.click(screen.getByRole("button", { name: "Clear" }));
    expect((box as HTMLInputElement).value).toBe("");
    expect(document.activeElement).toBe(box);
  });

  it("holds its button still while the box is open, so the bar does not re-lay out under it", async () => {
    renderWithClient(<TypedBar initial="ab" />);
    fireEvent.click(screen.getByRole("button", { name: "Filter “ab”" }));
    const box = await screen.findByRole("searchbox", { name: "Filter issues" });
    fireEvent.change(box, { target: { value: "abcdef" } });
    expect(screen.getByRole("button", { name: "Filter “ab”" })).toBeTruthy();
    fireEvent.keyDown(box, { key: "Enter" });
    await screen.findByRole("button", { name: "Filter “abcdef”" });
  });

  it("shows a value it arrives with, cut short past 16 characters", () => {
    renderWithClient(<TypedBar initial="a very long filter word" />);
    expect(
      screen.getByRole("button", { name: "Filter “a very long filt…”" }),
    ).toBeTruthy();
  });
});

describe("the project's own commands (T-100, T-797)", () => {
  it("ends the bar with the project's actions, and the trash in the ⋯ for an admin", async () => {
    const { router } = renderWithProviders(
      <FilterBar
        slug="alpha"
        isAdmin
        search={{}}
        counts={counts}
        statuses={STATUSES}
        labels={[]}
        members={[]}
        typed=""
        onTyped={() => {}}
        onChange={() => {}}
      />,
    );
    expect(
      await screen.findByRole("button", { name: "Mark this project as read" }),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Mute alpha" })).toBeTruthy();
    // Always in the ⋯, so the ⋯ is there from the start.
    const more = screen.getByRole("button", { name: "More actions" });
    fireEvent.pointerDown(more, { button: 0, pointerType: "mouse" });
    const trash = await screen.findByRole("menuitem", { name: "Trash" });
    expect(trash.tagName).toBe("A");
    expect(trash.getAttribute("href")).toBe("/projects/alpha?deleted=true");
    await act(async () => {});
    expect(router.state.location.pathname).toBe("/");
  });

  it("has no ⋯ of its own for anyone else", async () => {
    renderWithProviders(
      <FilterBar
        slug="alpha"
        isAdmin={false}
        search={{}}
        counts={counts}
        statuses={STATUSES}
        labels={[]}
        members={[]}
        typed=""
        onTyped={() => {}}
        onChange={() => {}}
      />,
    );
    await screen.findByRole("button", { name: "Mute alpha" });
    expect(screen.queryByRole("button", { name: "More actions" })).toBeNull();
  });
});

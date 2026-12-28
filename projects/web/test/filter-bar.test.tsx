import { readPart } from "@orz/ui/names";
import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type { IssueCounts, Label, Member, Status } from "@todou/shared";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import type { IssueSearch } from "../src/api/issues.ts";
import { mutesQuery } from "../src/api/mutes.ts";
import { api } from "../src/api/queries.ts";
import { FilterBar } from "../src/components/issue/filter-bar.tsx";
import {
  renderWithClient,
  renderWithProviders,
  testQueryClient,
} from "./render.tsx";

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
  remind_once: false,
});
const todo = status(1, "Todo", "open");
const next = status(2, "Next", "open");
const done = status(3, "Done", "closed");
const STATUSES = [todo, next, done];
const bug: Label = { id: 7, name: "kind:bug", color: "#ef4444" };
const alice: Member = {
  user: {
    id: 1,
    login: "alice",
    display_name: "Alice",
    kind: "human",
    avatar_url: null,
    owner: null,
  },
  role: "writer",
  created_at: "2026-01-01T00:00:00Z",
};

function renderBar(
  search: IssueSearch,
  { typed = search.q ?? "", onTyped = vi.fn(), members = [] as Member[] } = {},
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
      members={members}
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
    // orz's count part, which greys the number on the segment not pressed
    // and carries it into the collapsed dropdown and the ⋯ (T-755).
    const count = (name: string) =>
      screen
        .getByRole("button", { name })
        .querySelector("[data-slot=segmented-control-count]")
        ?.textContent?.trim();
    expect(count("Open 5")).toBe("5");
    expect(count("Closed 3")).toBe("3");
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

  it("filters by label from the picker Edit labels opens (T-744)", () => {
    const { onChange } = renderBar({});
    fireEvent.click(screen.getByRole("button", { name: "Labels" }));
    // orz hands a project's labels to a multiple FilterMenu, with a box to
    // filter them, not to a DropdownMenu of check items.
    expect(
      screen.getByRole("combobox", { name: "Filter labels" }),
    ).toBeTruthy();
    fireEvent.click(screen.getByRole("option", { name: "kind: bug" }));
    expect(onChange).toHaveBeenCalledWith({ label: "7" });
    // Several are picked in a row, so a pick leaves it open.
    expect(screen.getByRole("listbox")).toBeTruthy();
  });

  it("ticks the labels already filtered by", () => {
    renderBar({ label: "7" });
    fireEvent.click(screen.getByRole("button", { name: "Labels kind:bug" }));
    expect(
      screen
        .getByRole("option", { name: "kind: bug" })
        .getAttribute("aria-checked"),
    ).toBe("true");
  });
});

describe("the Assignee filter (T-742)", () => {
  const chevron = (button: HTMLElement) =>
    button.querySelector("svg.lucide-chevron-down");

  it("is drawn as the Status menu beside it, ▾ and all", () => {
    renderBar({});
    const status = screen.getByRole("button", { name: "Status" });
    const assignee = screen.getByRole("button", { name: "Assignee" });
    expect(chevron(status)).not.toBeNull();
    expect(chevron(assignee)).not.toBeNull();
    expect(assignee.dataset.slot).toBe(status.dataset.slot);
    const statusPart = readPart(status, "button");
    const assigneePart = readPart(assignee, "button");
    expect(statusPart).not.toBeNull();
    expect(assigneePart).not.toBeNull();
    expect(assigneePart?.size).toBe(statusPart?.size);
  });

  it("keeps the ▾ after the person picked", () => {
    renderBar({ assignee: 1 }, { members: [alice] });
    const assignee = screen.getByRole("button", { name: "Assignee Alice" });
    expect(chevron(assignee)).not.toBeNull();
  });
});

describe("the sort menu (T-740)", () => {
  it("picks one order, the current one checked", async () => {
    const { onChange } = renderBar({});
    const menu = await openMenu("Sort");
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

  it("is its icon while the order is the list's own (T-1187)", () => {
    renderBar({});
    expect(screen.getByRole("button", { name: "Sort" }).textContent).toBe("");
  });

  it("names any other order", () => {
    renderBar({ sort: "created", order: "asc" });
    expect(
      screen.getByRole("button", { name: "Sort Oldest" }).textContent,
    ).toContain("Oldest");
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

  // orz draws a toolbar toggle as on from Radix's `data-state="on"`, which a
  // lone `aria-pressed` button never gets: it looks the same either way.
  it("is drawn as on only while grouped (T-850)", () => {
    const state = () =>
      screen.getByRole("button", { name: "Grouped" }).dataset.state;
    const grouped = renderBar({});
    expect(state()).toBe("on");
    grouped.unmount();
    renderBar({ group: "none" });
    expect(state()).toBe("off");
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
    expect(screen.getByRole("button", { name: "Keyword" })).toBeTruthy();
  });

  it("opens a box with the focus in it, and keeps what was typed on Enter", async () => {
    renderWithClient(<TypedBar />);
    const button = screen.getByRole("button", { name: "Keyword" });
    fireEvent.click(button);
    const box = await screen.findByRole("searchbox", {
      name: "Title or body contains",
    });
    await waitFor(() => expect(document.activeElement).toBe(box));
    expect(box.getAttribute("placeholder")).toBe("Title or body contains…");
    fireEvent.change(box, { target: { value: "bug" } });
    fireEvent.keyDown(box, { key: "Enter" });
    await waitFor(() => expect(screen.queryByRole("searchbox")).toBeNull());
    const named = screen.getByRole("button", { name: "Keyword “bug”" });
    await waitFor(() => expect(document.activeElement).toBe(named));
  });

  it("keeps what was typed on Escape", async () => {
    renderWithClient(<TypedBar />);
    fireEvent.click(screen.getByRole("button", { name: "Keyword" }));
    const box = await screen.findByRole("searchbox", {
      name: "Title or body contains",
    });
    fireEvent.change(box, { target: { value: "dirt" } });
    fireEvent.keyDown(box, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("searchbox")).toBeNull());
    expect(screen.getByRole("button", { name: "Keyword “dirt”" })).toBeTruthy();
  });

  it("clears from its Clear button, which only a value shows", async () => {
    renderWithClient(<TypedBar />);
    fireEvent.click(screen.getByRole("button", { name: "Keyword" }));
    const box = await screen.findByRole("searchbox", {
      name: "Title or body contains",
    });
    expect(screen.queryByRole("button", { name: "Clear" })).toBeNull();
    fireEvent.change(box, { target: { value: "dirt" } });
    fireEvent.click(screen.getByRole("button", { name: "Clear" }));
    expect((box as HTMLInputElement).value).toBe("");
    expect(document.activeElement).toBe(box);
  });

  it("holds its button still while the box is open, so the bar does not re-lay out under it", async () => {
    renderWithClient(<TypedBar initial="ab" />);
    fireEvent.click(screen.getByRole("button", { name: "Keyword “ab”" }));
    const box = await screen.findByRole("searchbox", {
      name: "Title or body contains",
    });
    fireEvent.change(box, { target: { value: "abcdef" } });
    expect(screen.getByRole("button", { name: "Keyword “ab”" })).toBeTruthy();
    fireEvent.keyDown(box, { key: "Enter" });
    await screen.findByRole("button", { name: "Keyword “abcdef”" });
  });

  it("shows a value it arrives with, cut short past 16 characters", () => {
    renderWithClient(<TypedBar initial="a very long filter word" />);
    expect(
      screen.getByRole("button", { name: "Keyword “a very long filt…”" }),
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
    // Its icon alone: the filters have the room its words took (T-1187).
    const markAll = await screen.findByRole("button", {
      name: "Mark all read in this project",
    });
    expect(markAll.textContent).toBe("");
    // Mute waits in the ⋯, so that the filters keep their words (T-1085).
    expect(
      screen.queryByRole("button", { name: "Mute project alpha" }),
    ).toBeNull();
    // Always in the ⋯, so the ⋯ is there from the start.
    const more = screen.getByRole("button", { name: "More actions" });
    fireEvent.pointerDown(more, { button: 0, pointerType: "mouse" });
    const trash = await screen.findByRole("menuitem", { name: "Trash" });
    expect(
      screen.getAllByRole("menuitem").map((entry) => entry.textContent),
    ).toEqual(["Mute project", "Trash"]);
    expect(trash.tagName).toBe("A");
    expect(trash.getAttribute("href")).toBe("/projects/alpha?deleted=true");
    await act(async () => {});
    expect(router.state.location.pathname).toBe("/");
  });

  const readersBar = (client = testQueryClient()) =>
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
      client,
    );

  it("has the mute alone in the ⋯ for anyone else, and mutes from there", async () => {
    const mute = vi.spyOn(api, "muteProject").mockResolvedValue(undefined);
    readersBar();
    const more = await screen.findByRole("button", { name: "More actions" });
    fireEvent.pointerDown(more, { button: 0, pointerType: "mouse" });
    const entry = await screen.findByRole("menuitem", { name: "Mute project" });
    expect(screen.getAllByRole("menuitem")).toEqual([entry]);
    fireEvent.click(entry);
    await waitFor(() => expect(mute).toHaveBeenCalledWith("alpha"));
  });

  it("brings the mute out onto the bar once the project is muted (T-1085)", async () => {
    const client = testQueryClient();
    client.setQueryData(mutesQuery.queryKey, {
      projects: [
        {
          slug: "alpha",
          name: "Alpha",
          icon_url: null,
          muted_at: "2026-09-10T00:00:00Z",
        },
      ],
      issues: [],
    });
    readersBar(client);
    const unmute = await screen.findByRole("button", {
      name: "Unmute project alpha",
    });
    expect(unmute.closest("[role=toolbar]")).not.toBeNull();
    // Nothing is left for a ⋯ to hold.
    expect(screen.queryByRole("button", { name: "More actions" })).toBeNull();
  });
});

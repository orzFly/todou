import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { happyDom, pageUser, renderIssuePage } from "./issue-page.tsx";

/**
 * Where the card's details live (T-800): a column beside the timeline from
 * `lg` up; under it, a row below the title (status, assignees, Details) and a
 * sheet the Details button opens — one `Sidebar` in the DOM either way.
 */

const user = pageUser;
const alice = { ...pageUser, id: 2, login: "alice", display_name: "Alice Liu" };
const renderPage = renderIssuePage;

const statusSections = () =>
  document.querySelectorAll('[data-sidebar-section="status"]');

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  happyDom.happyDOM.setViewport({ width: 1024 });
});

describe("the details of a card below lg", () => {
  it("are a sheet the Details button opens, and only ever one sidebar", async () => {
    const view = renderPage(390);
    const row = await view.findByTestId("issue-title-controls");
    // No column, no sidebar until asked for.
    expect(view.container.querySelector("aside")).toBeNull();
    expect(statusSections()).toHaveLength(0);

    fireEvent.click(within(row).getByRole("button", { name: "Details" }));
    const sheet = await screen.findByRole("dialog", { name: "Details" });
    await waitFor(() => expect(statusSections()).toHaveLength(1));
    expect(sheet.contains(statusSections()[0] as Node)).toBe(true);
  });

  it("put the status and the people under the title", async () => {
    const view = renderPage(390, { assignees: [alice, user] });
    const row = await view.findByTestId("issue-title-controls");
    expect(within(row).getByRole("button", { name: "Todo" })).toBeTruthy();
    const people = within(row).getByRole("button", {
      name: "Assignees: Alice Liu, User",
    });
    expect(people.getAttribute("aria-haspopup")).toBeTruthy();
  });

  it("leave the people out of that row when nobody has the card", async () => {
    const view = renderPage(390);
    const row = await view.findByTestId("issue-title-controls");
    expect(
      within(row).queryByRole("button", { name: /^Assignees/ }),
    ).toBeNull();
    // Status and Details, and nothing else.
    expect(within(row).getAllByRole("button")).toHaveLength(2);
  });

  it("change nothing from that row on a card in the trash", async () => {
    const view = renderPage(390, { assignees: [alice], trashed: true });
    const row = await view.findByTestId("issue-title-controls");
    expect(row.textContent).toContain("Todo");
    // Details is the one button left: the status is text, the people are
    // not offered.
    expect(
      within(row)
        .getAllByRole("button")
        .map((b) => b.getAttribute("aria-label")),
    ).toEqual(["Details"]);
  });

  it("follow the reader into the title bar, as controls a screen reader reaches", async () => {
    const view = renderPage(390);
    await view.findByTestId("issue-title-controls");
    const controls = view.getByTestId("issue-return-row-controls");
    expect(within(controls).getByRole("button", { name: "Details" })).toBe(
      within(controls).getAllByRole("button").at(-1),
    );
    expect(within(controls).getByRole("button", { name: "Todo" })).toBeTruthy();
    expect(controls.closest("[aria-hidden='true']")).toBeNull();
  });
});

describe("the details of a card from lg up", () => {
  it("are the column beside the timeline, with no Details button and no row", async () => {
    const view = renderPage(1280, { assignees: [alice] });
    const aside = await view.findByRole("complementary", { name: "Details" });
    await waitFor(() => expect(statusSections()).toHaveLength(1));
    expect(aside.contains(statusSections()[0] as Node)).toBe(true);
    expect(view.queryByTestId("issue-title-controls")).toBeNull();
    expect(view.queryByRole("button", { name: "Details" })).toBeNull();
    expect(
      within(view.getByTestId("issue-return-row")).queryAllByRole("button"),
    ).toHaveLength(0);
  });
});

// orz writes `--orz-vv-bottom` only on an element marked to read it (UI-521),
// and both of these stand on it, clear of an on-screen keyboard.
describe("what rides the keyboard's edge on a card", () => {
  it("is the comment box", async () => {
    const view = renderPage(390);
    const box = await view.findByLabelText("Write a comment");
    const pane = box.closest('[data-slot="pane"]') as HTMLElement;
    expect(pane.hasAttribute("data-vv-follow")).toBe(true);
  });

  it("is the phone's Comment button", async () => {
    const view = renderPage(390);
    await view.findByLabelText("Write a comment");
    const layer = document.querySelector("[data-composer-opener]")
      ?.parentElement as HTMLElement;
    expect(layer.hasAttribute("data-vv-follow")).toBe(true);
  });
});

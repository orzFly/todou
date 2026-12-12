import { fireEvent, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { mountPane } from "./pane-fixtures.tsx";

/**
 * A project's list in the shell's pane (T-936): the same list, scrolled where
 * the reader left it, across opening and closing a card beside it.
 */

afterEach(() => {
  vi.unstubAllGlobals();
  (
    window as unknown as {
      happyDOM: { setViewport: (viewport: { width: number }) => void };
    }
  ).happyDOM.setViewport({ width: 1024 });
});

const LIST = "/projects/alpha";

const column = () =>
  document.querySelector<HTMLElement>('[data-pane-collection="list"]');
const listRoot = () =>
  column()?.querySelector<HTMLElement>("[data-return-id]")?.closest("ul");

describe("the list in the pane (T-936)", () => {
  it("is the list's page where the window has room, and `<main>` draws none", async () => {
    mountPane([LIST], 1800);
    await screen.findByRole("link", { name: /water the potatoes/ });
    const main = document.querySelector("main") as HTMLElement;
    expect(main.querySelector("[data-return-id]")).toBeNull();
    expect(column()?.querySelectorAll("[data-return-id]")).toHaveLength(3);
  });

  it("keeps the list it was and where it was scrolled across opening and closing a card", async () => {
    const view = mountPane([LIST], 1800);
    await screen.findByRole("link", { name: /water the potatoes/ });
    const scroller = column() as HTMLElement;
    const before = listRoot();
    expect(before).toBeTruthy();
    scroller.scrollTop = 120;

    fireEvent.click(screen.getByRole("link", { name: /water the potatoes/ }));
    await screen.findByTestId("card");
    expect(column()).toBe(scroller);
    expect(listRoot()).toBe(before);
    expect(scroller.scrollTop).toBe(120);

    fireEvent.click(screen.getByRole("link", { name: "Back to Issues" }));
    await waitFor(() => expect(view.router.state.location.pathname).toBe(LIST));
    expect(column()).toBe(scroller);
    expect(listRoot()).toBe(before);
    expect(scroller.scrollTop).toBe(120);
  });

  it.each([
    ["two columns, the sidebar moved off", 1600, true],
    ["three columns, the sidebar still there", 1800, false],
  ])(
    "leads its bar with the places' button in %s: %s",
    async (_what, width, shown) => {
      mountPane([LIST], width);
      fireEvent.click(
        await screen.findByRole("link", { name: /water the potatoes/ }),
      );
      await screen.findByTestId("card");
      const bar = within(column() as HTMLElement).getByRole("toolbar", {
        name: "Issues",
      });
      const first = within(bar).getAllByRole("button")[0];
      expect(first?.getAttribute("aria-label") === "Projects").toBe(shown);
      expect(
        within(bar).queryByRole("button", { name: "Projects" }) !== null,
      ).toBe(shown);
      // The sidebar is on screen exactly where the button is not.
      expect(screen.queryByRole("navigation", { name: "Home" }) !== null).toBe(
        !shown,
      );
    },
  );
});

import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { mountPane } from "./pane-fixtures.tsx";

/**
 * A card over the collection it was opened from (T-936), where the two do
 * not fit side by side: a page of its own over the pane, orz's ModalPage,
 * with the list held inert under it. Escape and the scrim close it as its
 * ✕ does: a step back when the list is the entry before, a replaced
 * address anywhere else.
 */

const setWidth = (width: number) =>
  (
    window as unknown as {
      happyDOM: { setViewport: (viewport: { width: number }) => void };
    }
  ).happyDOM.setViewport({ width });

afterEach(() => {
  vi.unstubAllGlobals();
  setWidth(1024);
});

const FLOAT = 1152;
const LIST = "/projects/alpha";

type Mounted = ReturnType<typeof mountPane>;

const at = (view: Mounted) => ({
  pathname: view.router.state.location.pathname,
  index: view.router.history.location.state.__TSR_index,
  length: view.router.history.length,
});

const page = () =>
  document.querySelector<HTMLElement>('[data-slot="modal-page-content"]');
const behind = () =>
  document.querySelector<HTMLElement>('[data-slot="modal-page-behind"]');
const column = () =>
  document.querySelector<HTMLElement>('[data-pane-collection="list"]');

async function openRow(view: Mounted) {
  fireEvent.click(
    await screen.findByRole("link", { name: /water the potatoes/ }),
  );
  await waitFor(() =>
    expect(view.router.state.location.pathname).toBe(`${LIST}/issues/2`),
  );
  await screen.findByTestId("card");
}

describe("a card over its collection (T-936)", () => {
  it("stands on a page over the list, which waits inert under it", async () => {
    const view = mountPane([LIST], FLOAT);
    await openRow(view);
    const card = screen.getByTestId("card");
    expect(page()?.getAttribute("role")).toBe("dialog");
    expect(page()?.contains(card)).toBe(true);
    expect(page()?.contains(document.querySelector("main"))).toBe(true);
    expect(behind()?.dataset.state).toBe("covered");
    expect(behind()?.inert).toBe(true);
    expect(behind()?.contains(column())).toBe(true);
  });

  it("steps back to the list on Escape, as its ✕ does", async () => {
    const view = mountPane([LIST], FLOAT);
    await openRow(view);
    expect(at(view)).toMatchObject({ index: 1, length: 2 });
    fireEvent.keyDown(document.activeElement ?? document.body, {
      key: "Escape",
    });
    await waitFor(() => expect(view.router.state.location.pathname).toBe(LIST));
    expect(at(view)).toMatchObject({ index: 0, length: 2 });
    await waitFor(() => expect(page()).toBeNull());
    expect(behind()?.inert).toBe(false);
  });

  it("steps back to the list on a click on the scrim", async () => {
    const view = mountPane([LIST], FLOAT);
    await openRow(view);
    const scrim = document.querySelector<HTMLElement>(
      '[data-slot="modal-page-scrim"]',
    );
    expect(scrim).not.toBeNull();
    fireEvent.click(scrim as HTMLElement);
    await waitFor(() => expect(view.router.state.location.pathname).toBe(LIST));
    expect(at(view)).toMatchObject({ index: 0, length: 2 });
  });

  it("replaces a card opened in a tab of its own with the list on Escape", async () => {
    const view = mountPane([`${LIST}/issues/2?from=list`], FLOAT);
    await screen.findByTestId("card");
    expect(page()).not.toBeNull();
    fireEvent.keyDown(document.activeElement ?? document.body, {
      key: "Escape",
    });
    await waitFor(() => expect(view.router.state.location.pathname).toBe(LIST));
    // So the tab's next Back leaves rather than opening the card again.
    expect(at(view)).toMatchObject({ index: 0, length: 1 });
  });

  it("is the same card and the same list across 1472, over and beside", async () => {
    const view = mountPane([LIST], 1600);
    await openRow(view);
    const main = document.querySelector("main");
    const card = screen.getByTestId("card");
    const list = column();
    expect(page()).toBeNull();

    act(() => setWidth(FLOAT));
    await waitFor(() => expect(page()).not.toBeNull());
    expect(document.querySelector("main")).toBe(main);
    expect(screen.getByTestId("card")).toBe(card);
    expect(column()).toBe(list);
    expect(page()?.contains(card)).toBe(true);

    act(() => setWidth(1600));
    await waitFor(() => expect(page()).toBeNull());
    expect(document.querySelector("main")).toBe(main);
    expect(screen.getByTestId("card")).toBe(card);
    expect(column()).toBe(list);
    expect(at(view).pathname).toBe(`${LIST}/issues/2`);
  });
});

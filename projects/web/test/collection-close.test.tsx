import { fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { mountPane } from "./pane-fixtures.tsx";

const { reportSettled } = vi.hoisted(() => ({ reportSettled: vi.fn() }));
vi.mock("../src/lib/card-transition.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/lib/card-transition.ts")>()),
  reportSettled,
}));

/**
 * The ✕ of a card beside its collection (T-936): a link to the collection's
 * address that steps back over the card's entry when the entry before it is
 * that collection, opened from it in this tab, and replaces the address
 * anywhere else. On TanStack's memory history, whose `replace` keeps the
 * entries after it as a browser's does; happy-dom's own drops them.
 */

afterEach(() => {
  vi.unstubAllGlobals();
  (
    window as unknown as {
      happyDOM: { setViewport: (viewport: { width: number }) => void };
    }
  ).happyDOM.setViewport({ width: 1024 });
});

const WIDE = 1800;
const LIST = "/projects/alpha";

type Mounted = ReturnType<typeof mountPane>;

const at = (view: Mounted) => ({
  pathname: view.router.state.location.pathname,
  index: view.router.history.location.state.__TSR_index,
  length: view.router.history.length,
});

async function openRow(view: Mounted, title: RegExp, number: number) {
  fireEvent.click(await screen.findByRole("link", { name: title }));
  await waitFor(() =>
    expect(view.router.state.location.pathname).toBe(
      `${LIST}/issues/${number}`,
    ),
  );
  await screen.findByTestId("card");
}

const close = () => screen.findByRole("link", { name: "Back to Issues" });

async function closeAndLand(view: Mounted) {
  fireEvent.click(await close());
  await waitFor(() => expect(view.router.state.location.pathname).toBe(LIST));
}

describe("closing a card back to its collection (T-936)", () => {
  it("steps back to the collection it was opened from in this tab", async () => {
    const view = mountPane([LIST], WIDE);
    await openRow(view, /water the potatoes/, 2);
    expect(at(view)).toMatchObject({ index: 1, length: 2 });
    expect(view.router.state.location.search).toEqual({ from: "list" });
    await closeAndLand(view);
    // Back, not a new address: the card is still there to go Forward to.
    expect(at(view)).toMatchObject({ index: 0, length: 2 });
  });

  it("replaces a card opened in a tab of its own with the collection", async () => {
    const view = mountPane([`${LIST}/issues/2?from=list`], WIDE);
    await screen.findByTestId("card");
    expect(at(view).length).toBe(1);
    await closeAndLand(view);
    // So the tab's next Back leaves rather than opening the card again.
    expect(at(view)).toMatchObject({ index: 0, length: 1 });
  });

  it("still steps back after another row has taken the card's place", async () => {
    const view = mountPane([LIST], WIDE);
    await openRow(view, /water the potatoes/, 2);
    // Beside the card, a row replaces its entry rather than adding one.
    await openRow(view, /dig up the potatoes/, 3);
    expect(at(view)).toMatchObject({ index: 1, length: 2 });
    await closeAndLand(view);
    expect(at(view)).toMatchObject({ index: 0, length: 2 });
  });

  it("replaces once a link in the card has added an entry after it", async () => {
    const view = mountPane([LIST], WIDE);
    await openRow(view, /water the potatoes/, 2);
    fireEvent.click(screen.getByRole("link", { name: "the next card" }));
    await waitFor(() =>
      expect(view.router.state.location.pathname).toBe(`${LIST}/issues/3`),
    );
    // The collection goes along to the next card of the same project.
    expect(view.router.state.location.search).toEqual({ from: "list" });
    expect(at(view)).toMatchObject({ index: 2, length: 3 });
    await closeAndLand(view);
    expect(at(view)).toMatchObject({ index: 2, length: 3 });
  });

  it("leaves a click with a modifier to the browser", async () => {
    const view = mountPane([LIST], WIDE);
    await openRow(view, /water the potatoes/, 2);
    const link = await close();
    expect(link.getAttribute("href")).toBe(LIST);
    for (const init of [
      { metaKey: true },
      { ctrlKey: true },
      { shiftKey: true },
      { button: 1 },
    ]) {
      const event = new MouseEvent("click", {
        bubbles: true,
        cancelable: true,
        ...init,
      });
      fireEvent(link, event);
      expect(event.defaultPrevented).toBe(false);
    }
    expect(at(view)).toMatchObject({
      pathname: `${LIST}/issues/2`,
      index: 1,
      length: 2,
    });
  });
});

describe("a transition closing the card waits for the collection (T-962)", () => {
  it("is told once the collection beside the card has its width back", async () => {
    const view = mountPane([LIST], WIDE);
    await openRow(view, /water the potatoes/, 2);
    reportSettled.mockClear();
    fireEvent.click(await close());
    await waitFor(() =>
      expect(reportSettled.mock.calls).toEqual([["collection"]]),
    );
    expect(view.router.state.location.pathname).toBe(LIST);
  });
});

import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { mountPane } from "./pane-fixtures.tsx";

const { reportSettled } = vi.hoisted(() => ({ reportSettled: vi.fn() }));
vi.mock("../src/lib/card-transition.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/lib/card-transition.ts")>()),
  reportSettled,
}));

/**
 * The ✕ of a card beside its collection (T-936): a link to the collection's
 * address that adds its entry however the card was reached (T-995). On
 * TanStack's memory history, whose `replace` keeps the entries after it as a
 * browser's does; happy-dom's own drops them.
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

async function backTo(view: Mounted, number: number) {
  act(() => view.router.history.back());
  await waitFor(() =>
    expect(view.router.state.location.pathname).toBe(
      `${LIST}/issues/${number}`,
    ),
  );
}

describe("closing a card back to its collection (T-936, T-995)", () => {
  it("adds the collection's address after a card opened from it", async () => {
    const view = mountPane([LIST], WIDE);
    await openRow(view, /water the potatoes/, 2);
    expect(at(view)).toMatchObject({ index: 1, length: 2 });
    expect(view.router.state.location.search).toEqual({ from: "list" });
    await closeAndLand(view);
    expect(at(view)).toMatchObject({ index: 2, length: 3 });
    await backTo(view, 2);
  });

  it("adds the collection's address after a card opened in a tab of its own", async () => {
    const view = mountPane([`${LIST}/issues/2?from=list`], WIDE);
    await screen.findByTestId("card");
    expect(at(view).length).toBe(1);
    await closeAndLand(view);
    expect(at(view)).toMatchObject({ index: 1, length: 2 });
  });

  it("adds the collection's address after another row was picked", async () => {
    const view = mountPane([LIST], WIDE);
    await openRow(view, /water the potatoes/, 2);
    await openRow(view, /dig up the potatoes/, 3);
    expect(at(view)).toMatchObject({ index: 2, length: 3 });
    await closeAndLand(view);
    expect(at(view)).toMatchObject({ index: 3, length: 4 });
    await backTo(view, 3);
    await backTo(view, 2);
  });

  it("adds the collection's address once a link in the card has added an entry after it", async () => {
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
    expect(at(view)).toMatchObject({ index: 3, length: 4 });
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

describe("picking rows beside a card (T-995)", () => {
  it("adds an entry for each row picked beside the card, and Back is the card before (T-995)", async () => {
    const view = mountPane([LIST], WIDE);
    await openRow(view, /water the potatoes/, 2);
    expect(at(view)).toMatchObject({ index: 1, length: 2 });
    await openRow(view, /dig up the potatoes/, 3);
    expect(at(view)).toMatchObject({ index: 2, length: 3 });

    act(() => view.router.history.back());
    await waitFor(() =>
      expect(view.router.state.location.pathname).toBe(`${LIST}/issues/2`),
    );
    expect(view.router.state.location.search).toEqual({ from: "list" });
    expect(at(view).index).toBe(1);
    await waitFor(() =>
      expect(
        screen
          .getByRole("link", { name: /water the potatoes/ })
          .getAttribute("aria-current"),
      ).toBe("page"),
    );

    act(() => view.router.history.back());
    await waitFor(() => expect(view.router.state.location.pathname).toBe(LIST));
    expect(at(view).index).toBe(0);
  });

  it("takes its own entry again for the row of the card on screen (T-995)", async () => {
    const view = mountPane([LIST], WIDE);
    await openRow(view, /water the potatoes/, 2);
    expect(at(view)).toMatchObject({ index: 1, length: 2 });
    const own = screen.getByRole("link", { name: /water the potatoes/ });
    // A real click presses first, and the collection writes its view into
    // the entry at the press: a click alone would leave the state unchanged
    // and the router would add nothing whatever the link asked for.
    fireEvent.pointerDown(own);
    fireEvent.click(own);
    await waitFor(() => expect(view.router.state.status).toBe("idle"));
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

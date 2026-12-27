import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mountPane } from "./pane-fixtures.tsx";

const { reportSettled } = vi.hoisted(() => ({ reportSettled: vi.fn() }));
vi.mock("../src/lib/card-transition.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/lib/card-transition.ts")>()),
  reportSettled,
}));

/**
 * A card alone (T-965): where it does not fit beside the collection it was
 * opened from, it is laid out as the same card opened on its own, the pane
 * still mounted under it but not drawn, so the collection comes back as it
 * was left. No page over the collection, no scrim, nothing Escape closes.
 * Where the window has room for the sidebar as well, the sidebar stays
 * (T-1085), whichever way the card was opened.
 */

const setWidth = (width: number) =>
  (
    window as unknown as {
      happyDOM: { setViewport: (viewport: { width: number }) => void };
    }
  ).happyDOM.setViewport({ width });

/**
 * `<main>` lays out 900px, which happy-dom, laying nothing out, reports as
 * 0, and the shell takes for no box at all. Everything else stays as it was.
 */
const native = Object.getOwnPropertyDescriptor(
  HTMLElement.prototype,
  "clientWidth",
);
beforeEach(() => {
  Object.defineProperty(HTMLElement.prototype, "clientWidth", {
    configurable: true,
    get(this: HTMLElement) {
      if (this.localName === "main") return 900;
      return native?.get?.call(this) ?? 0;
    },
  });
});

afterEach(() => {
  if (native)
    Object.defineProperty(HTMLElement.prototype, "clientWidth", native);
  vi.unstubAllGlobals();
  setWidth(1024);
});

const ALONE = 1152;
/** Room for a card and the sidebar, and not for the list as well. */
const FRAMED = 1300;
const LIST = "/projects/alpha";

type Mounted = ReturnType<typeof mountPane>;

const pane = () => document.querySelector<HTMLElement>("[data-pane]");
const column = () =>
  document.querySelector<HTMLElement>('[data-pane-collection="list"]');
const main = () => document.querySelector("main");
const modalPage = () => document.querySelector('[data-slot^="modal-page"]');
const card = () => screen.getByTestId("card");

async function openRow(view: Mounted) {
  fireEvent.click(
    await screen.findByRole("link", { name: /water the potatoes/ }),
  );
  await waitFor(() =>
    expect(view.router.state.location.pathname).toBe(`${LIST}/issues/2`),
  );
  await screen.findByTestId("card");
}

describe("a card alone over its collection (T-965)", () => {
  it("is laid out as the card on its own, the list mounted and not drawn", async () => {
    const lone = mountPane([`${LIST}/issues/2`], ALONE);
    await screen.findByTestId("card");
    const own = main()?.className;
    expect(pane()).toBeNull();
    lone.unmount();

    const view = mountPane([LIST], ALONE);
    await openRow(view);
    expect(view.router.state.location.search).toEqual({ from: "list" });
    expect(modalPage()).toBeNull();
    expect(pane()?.classList.contains("hidden")).toBe(true);
    expect(column()).not.toBeNull();
    expect(main()?.className).toBe(own);
    // The page that slides in is the layer around `<main>`.
    expect(main()?.parentElement?.dataset.vt).toBe("card");
    expect(main()?.dataset.vt).toBeUndefined();
    // The card asks the window how wide it is, as on its own.
    expect(card().dataset.contentWidth).toBe("null");
    // No ✕: the card's way back is its arrow, as on a narrow window.
    expect(screen.queryByRole("link", { name: "Back to Issues" })).toBeNull();
  });

  it("keeps the sidebar beside it where both fit, only the list not drawn (T-1085)", async () => {
    const lone = mountPane([`${LIST}/issues/2`], FRAMED);
    await screen.findByTestId("card");
    const own = main()?.className;
    const asked = card().dataset.contentWidth;
    expect(pane()?.classList.contains("hidden")).toBe(false);
    expect(pane()?.childElementCount).toBe(1);
    lone.unmount();

    const view = mountPane([LIST], FRAMED);
    await openRow(view);
    expect(pane()?.classList.contains("hidden")).toBe(false);
    // The sidebar, and the list.
    expect(pane()?.childElementCount).toBe(2);
    expect(
      column()?.closest('[data-vt="collection"]')?.classList.contains("hidden"),
    ).toBe(true);
    expect(main()?.className).toBe(own);
    expect(card().dataset.contentWidth).toBe(asked);

    // Too narrow for the two, the sidebar goes as well.
    act(() => setWidth(ALONE));
    await waitFor(() =>
      expect(pane()?.classList.contains("hidden")).toBe(true),
    );
  });

  it("measures the column beside the list, as before", async () => {
    const view = mountPane([LIST], 1600);
    await openRow(view);
    expect(pane()?.classList.contains("hidden")).toBe(false);
    expect(card().dataset.contentWidth).toBe("900");
    expect(view.router.state.location.pathname).toBe(`${LIST}/issues/2`);
  });

  it("leaves Escape alone", async () => {
    const view = mountPane([LIST], ALONE);
    await openRow(view);
    fireEvent.keyDown(document.activeElement ?? document.body, {
      key: "Escape",
    });
    // A navigation the shell's unsaved-changes guard lets through lands a
    // task later.
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(view.router.state.location.pathname).toBe(`${LIST}/issues/2`);
    expect(view.router.history.location.state.__TSR_index).toBe(1);
  });

  it("is the same card and the same list across 1480, beside and alone", async () => {
    const view = mountPane([LIST], 1600);
    await openRow(view);
    const page = main();
    const opened = card();
    const list = column();
    expect(pane()?.classList.contains("hidden")).toBe(false);

    act(() => setWidth(ALONE));
    await waitFor(() =>
      expect(pane()?.classList.contains("hidden")).toBe(true),
    );
    expect(main()).toBe(page);
    expect(card()).toBe(opened);
    expect(column()).toBe(list);

    act(() => setWidth(1600));
    await waitFor(() =>
      expect(pane()?.classList.contains("hidden")).toBe(false),
    );
    expect(main()).toBe(page);
    expect(card()).toBe(opened);
    expect(column()).toBe(list);
    expect(view.router.state.location.pathname).toBe(`${LIST}/issues/2`);
  });

  it("comes back to the list it was opened from, where it was scrolled", async () => {
    const view = mountPane([LIST], ALONE);
    await screen.findByRole("link", { name: /water the potatoes/ });
    const list = column() as HTMLElement;
    list.scrollTop = 120;
    await openRow(view);
    reportSettled.mockClear();
    act(() => view.router.history.back());
    await waitFor(() => expect(view.router.state.location.pathname).toBe(LIST));
    await waitFor(() =>
      expect(pane()?.classList.contains("hidden")).toBe(false),
    );
    expect(column()).toBe(list);
    expect(list.scrollTop).toBe(120);
    // A transition closing the card can draw the list at once (T-962).
    expect(reportSettled.mock.calls).toEqual([["collection"]]);
  });
});

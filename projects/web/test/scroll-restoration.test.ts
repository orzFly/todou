import { fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CARD_ROUTE_ID, SPEC_ROUTE_ID } from "../src/lib/card-from.ts";
import {
  BOARD_ROUTE,
  HOME_ROUTE,
  INSIGHTS_ROUTE,
  LIST_ROUTE,
  NEW_ISSUE_ROUTE,
  SEARCH_ROUTE,
  SETTINGS_ROUTE,
  USER_ROUTE,
} from "../src/lib/layout.ts";
import {
  placedByShell,
  scrollRestorationFor,
} from "../src/lib/scroll-restoration.ts";
import { mountPane } from "./pane-fixtures.tsx";

afterEach(() => {
  vi.unstubAllGlobals();
  (
    window as unknown as {
      happyDOM: { setViewport: (viewport: { width: number }) => void };
    }
  ).happyDOM.setViewport({ width: 1024 });
  window.history.scrollRestoration = "auto";
});

describe("whether the browser restores a page's scroll (T-962)", () => {
  it("does not for a collection", () => {
    for (const route of [HOME_ROUTE, LIST_ROUTE, BOARD_ROUTE]) {
      expect(scrollRestorationFor(route)).toBe("manual");
    }
  });

  // The card puts its reader back itself (T-1005).
  it("does not for a card", () => {
    expect(scrollRestorationFor(CARD_ROUTE_ID)).toBe("manual");
  });

  // Their return view turns it off for as long as it has a place to put back.
  it("does for the search results and a user's page", () => {
    for (const route of [SEARCH_ROUTE, USER_ROUTE]) {
      expect(scrollRestorationFor(route)).toBe("auto");
      expect(placedByShell(route)).toBe(false);
    }
  });

  it("does not for every other page, which the shell puts back (T-1139)", () => {
    for (const route of [
      SPEC_ROUTE_ID,
      INSIGHTS_ROUTE,
      NEW_ISSUE_ROUTE,
      SETTINGS_ROUTE,
    ]) {
      expect(scrollRestorationFor(route)).toBe("manual");
      expect(placedByShell(route)).toBe(true);
    }
  });

  it("leaves a page the shell does not know to the browser", () => {
    expect(scrollRestorationFor(undefined)).toBe("auto");
    expect(placedByShell(undefined)).toBe(false);
  });

  it("is a collection's and a card's own business", () => {
    for (const route of [HOME_ROUTE, LIST_ROUTE, BOARD_ROUTE, CARD_ROUTE_ID]) {
      expect(placedByShell(route)).toBe(false);
    }
  });
});

describe("the shell keeps the entry's scroll restoration to its page (T-962)", () => {
  const LIST = "/projects/alpha";

  /**
   * `history.scrollRestoration` as the browser keeps it, a value per entry,
   * which a new entry takes from the one it was opened from. The router's
   * memory history moves no entry of the window's own, so the entry is the
   * router's, and every write is recorded against it.
   */
  function perEntry(view: ReturnType<typeof mountPane>) {
    const entry = () => view.router.history.location.state.__TSR_index;
    const values = new Map<number, ScrollRestoration>();
    const writes: { entry: number; value: ScrollRestoration }[] = [];
    const read = (index: number): ScrollRestoration => {
      for (let at = index; at >= 0; at--) {
        const value = values.get(at);
        if (value !== undefined) return value;
      }
      return "auto";
    };
    Object.defineProperty(window.history, "scrollRestoration", {
      configurable: true,
      get: () => read(entry()),
      set: (value: ScrollRestoration) => {
        values.set(entry(), value);
        writes.push({ entry: entry(), value });
      },
    });
    return {
      writes,
      read,
      restore() {
        delete (window.history as { scrollRestoration?: unknown })
          .scrollRestoration;
      },
    };
  }

  it("is manual on the list's entry and on a card's opened from it, and stays manual on the list's through Back", async () => {
    const view = mountPane([LIST], 1800);
    const history = perEntry(view);
    try {
      const row = await screen.findByRole("link", {
        name: /water the potatoes/,
      });
      await waitFor(() => expect(history.read(0)).toBe("manual"));
      fireEvent.click(row);
      await screen.findByTestId("card");
      await waitFor(() =>
        expect(history.writes).toContainEqual({ entry: 1, value: "manual" }),
      );
      expect(history.read(1)).toBe("manual");

      history.writes.length = 0;
      fireEvent.click(
        await screen.findByRole("link", { name: "Back to Issues" }),
      );
      await waitFor(() =>
        expect(view.router.state.location.pathname).toBe(LIST),
      );
      await waitFor(() => expect(screen.queryByTestId("card")).toBeNull());
      // Not once while the card was still up: the history is on the list's
      // entry by then, and `auto` there lets the browser scroll the card
      // before the transition captures it.
      expect(history.writes).not.toContainEqual({ entry: 0, value: "auto" });
      expect(history.read(0)).toBe("manual");
    } finally {
      history.restore();
    }
  });
});

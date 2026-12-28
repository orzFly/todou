import {
  act,
  fireEvent,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { RETURN_VIEW_VERSION } from "../src/lib/return-view.ts";
import { me, mountPane } from "./pane-fixtures.tsx";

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

  it("stays the list it was as a card's spec opens and closes beside it (T-1139)", async () => {
    const view = mountPane([LIST], 1800);
    await screen.findByRole("link", { name: /water the potatoes/ });
    const scroller = column() as HTMLElement;
    const header = document.querySelector("header");
    fireEvent.click(screen.getByRole("link", { name: /water the potatoes/ }));
    await screen.findByTestId("card");
    scroller.scrollTop = 120;

    await act(async () =>
      view.router.history.push(`${LIST}/issues/2/spec?from=list`),
    );
    await screen.findByTestId("spec");
    expect(document.querySelector("header")).toBe(header);
    expect(column()).toBe(scroller);
    expect(scroller.scrollTop).toBe(120);

    fireEvent.click(screen.getByRole("link", { name: "Back to Issues" }));
    await waitFor(() => expect(view.router.state.location.pathname).toBe(LIST));
    expect(document.querySelector("header")).toBe(header);
    expect(column()).toBe(scroller);
    expect(scroller.scrollTop).toBe(120);
  });

  it("is never another view of itself on the way back from a card reloaded beside it (T-1144)", async () => {
    const { router } = mountPane(
      [`${LIST}?group=none`, `${LIST}/issues/1?from=list`],
      1800,
    );
    await router.navigate({
      href: `${LIST}/issues/1?from=list`,
      replace: true,
      state: (previous) => ({
        ...previous,
        todouReturn: {
          origin: {
            v: RETURN_VIEW_VERSION,
            userId: me.id,
            snapshotId: "s1",
            target: {
              kind: "list",
              slug: "alpha",
              search: { group: "none" },
            },
          },
        },
      }),
    });
    // Ungrouped, its rows are no section's.
    await waitFor(() => expect(listRoot()?.closest("section")).toBeNull());
    const before = listRoot();
    expect(before).toBeTruthy();

    router.history.back();
    await waitFor(() => expect(router.state.location.pathname).toBe(LIST));
    await waitFor(() => expect(screen.queryByTestId("card")).toBeNull());
    expect(listRoot()).toBe(before);
  });

  it.each([
    ["two columns, the sidebar moved off", 1600, true, LIST, "Issues"],
    ["three columns, the sidebar still there", 1800, false, LIST, "Issues"],
    ["two columns, over the trash", 1600, true, `${LIST}?deleted=1`, "Trash"],
  ])(
    "leads its bar with the places' button in %s: %s",
    async (_what, width, shown, entry, name) => {
      mountPane([entry], width);
      fireEvent.click(
        await screen.findByRole("link", { name: /water the potatoes/ }),
      );
      await screen.findByTestId("card");
      const bar = within(column() as HTMLElement).getByRole("toolbar", {
        name,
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

/**
 * What the column holds until the account is known, which has to be the page
 * that comes: `<main>` picks its own placeholder by the same address, and is
 * not on screen here.
 */
describe("the column's placeholder (T-1087)", () => {
  const waiting = () =>
    column()
      ?.querySelector('[data-testid="page-skeleton"]')
      ?.getAttribute("data-kind");
  const wait = { account: undefined };

  it.each([
    [LIST, "list"],
    [`${LIST}?deleted=1`, "trash"],
    [`${LIST}?group=none`, "flat-list"],
    [`${LIST}?category=closed`, "flat-list"],
  ])("draws %s as the %s", async (entry, kind) => {
    mountPane([entry], 1800, wait);
    await waitFor(() => expect(waiting()).toBe(kind));
  });

  it("stays the trash's beside a card opened from the trash", async () => {
    const { router } = mountPane([`${LIST}?deleted=1`], 1800, wait);
    await waitFor(() => expect(waiting()).toBe("trash"));
    await router.navigate({ href: `${LIST}/issues/1?from=list` });
    await screen.findByTestId("card");
    expect(waiting()).toBe("trash");
  });

  /** A card's entry as a reload finds it, opened from the trash by `userId`. */
  const reloaded = async (
    { router }: ReturnType<typeof mountPane>,
    userId: number,
  ) => {
    await router.navigate({
      href: `${LIST}/issues/1?from=list`,
      replace: true,
      state: (previous) => ({
        ...previous,
        todouReturn: {
          origin: {
            v: RETURN_VIEW_VERSION,
            userId,
            snapshotId: "s1",
            target: { kind: "list", slug: "alpha", search: { deleted: true } },
          },
        },
      }),
    });
    await screen.findByTestId("card");
  };
  const CARD = `${LIST}/issues/1?from=list`;

  it("is the trash's after a reload beside a card opened from the trash", async () => {
    const view = mountPane([CARD], 1800, wait);
    await waitFor(() => expect(waiting()).toBe("list"));
    await reloaded(view, me.id);
    await waitFor(() => expect(waiting()).toBe("trash"));
  });

  it("takes nothing from another account's entry once the account is known", async () => {
    const view = mountPane([CARD], 1800);
    // Its reads hang, so the column stays at the placeholder it suspends to.
    vi.stubGlobal("fetch", () => new Promise(() => {}));
    view.client.removeQueries({ queryKey: ["statuses", "alpha"] });
    await reloaded(view, me.id + 1);
    await waitFor(() => expect(waiting()).toBe("list"));
    expect(view.client.getQueryData(["statuses", "alpha"])).toBeUndefined();
  });
});

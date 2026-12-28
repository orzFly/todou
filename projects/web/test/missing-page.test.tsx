import { cleanup, screen, waitFor, within } from "@testing-library/react";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { drawnMatches, layoutOf } from "../src/lib/layout.ts";
import { clearReturnMemory } from "../src/lib/return-view-history.ts";
import { router } from "../src/router.tsx";
import { openPage, servePages } from "./app-pages.tsx";
import { restoreAppRouterPage, teardownAppRouter } from "./app-router.tsx";

/**
 * An address nothing answers to (T-1248): it says so under the header, with a
 * way on, as a project that does not exist always has.
 */

const missing = (what: string) =>
  `${what} does not exist, or you do not have access to it`;
const PAGE = missing("This page");
const ALL = ["All projects", "/projects"];
const ISSUES = ["Issues", "/projects/p"];

async function notice(text: string): Promise<HTMLElement> {
  const title = await screen.findByRole("heading", { name: text });
  return title.closest("[data-slot=empty-state]") as HTMLElement;
}

const links = (within_: HTMLElement) =>
  within(within_)
    .getAllByRole("link")
    .map((link) => [link.textContent, link.getAttribute("href")]);

afterEach(() => {
  cleanup();
  restoreAppRouterPage();
  clearReturnMemory();
  vi.unstubAllGlobals();
});

afterAll(teardownAppRouter);

describe("an address nothing answers to (T-1248)", () => {
  it.each([
    ["/projects/P", missing("This project"), [ALL]],
    ["/projects/P/board", missing("This project"), [ALL]],
    ["/projects/P/issues/1", missing("This project"), [ALL]],
    ["/projects/nope/nowhere", missing("This project"), [ALL]],
    ["/projects/p/issues/abc", missing("This issue"), [ISSUES, ALL]],
    ["/projects/p/issues/1.5", missing("This issue"), [ISSUES, ALL]],
    ["/projects/p/issues/0", missing("#0"), [ISSUES, ALL]],
    ["/projects/p/issues/abc/spec", missing("This issue"), [ISSUES, ALL]],
    ["/projects/p/issues", PAGE, [ISSUES, ALL]],
    ["/projects/p/nowhere", PAGE, [ISSUES, ALL]],
    ["/nowhere", PAGE, [ALL]],
    ["/nowhere/at/all", PAGE, [ALL]],
    ["/admin", PAGE, [ALL]],
    ["/admin/users", PAGE, [ALL]],
  ])("%s says so under the header", async (url, text, out) => {
    servePages("reader");
    await openPage(url);
    expect(links(await notice(text))).toEqual(out);
    expect(document.querySelector("header")).not.toBeNull();
    expect(document.body.textContent).not.toMatch(
      /Not Found|Something went wrong/,
    );
  });

  it.each([
    ["/projects/p/settings/nowhere", "Project settings"],
    ["/settings/nowhere", "Account settings"],
  ])("%s keeps the categories beside it", async (url, label) => {
    servePages("reader");
    await openPage(url);
    await notice(PAGE);
    expect(screen.getByRole("navigation", { name: label })).toBeTruthy();
  });

  it("keeps the administration's categories for whoever may see them", async () => {
    servePages("operator");
    await openPage("/admin/nowhere");
    await notice(PAGE);
    expect(
      screen.getByRole("navigation", { name: "Administration" }),
    ).toBeTruthy();
  });

  // The two are to look the same: what tells them apart says there is an
  // administration.
  it("draws /admin as it draws an address no page has", async () => {
    const drawn: string[] = [];
    for (const url of ["/nowhere", "/admin"]) {
      servePages("reader");
      await openPage(url);
      await notice(PAGE);
      await waitFor(() =>
        expect(document.querySelector("nav,aside")).not.toBeNull(),
      );
      drawn.push((document.querySelector("main") as HTMLElement).outerHTML);
      cleanup();
    }
    expect(drawn[1]).toBe(drawn[0]);
  });

  it("does not name the tab by a number that is none", async () => {
    servePages("reader");
    await openPage("/projects/p/issues/abc");
    await notice(missing("This issue"));
    await waitFor(() => expect(document.title).toBe("Potato field"));
  });

  it("asks a visitor to log in first, and to come back", async () => {
    servePages("nobody");
    await openPage("/nowhere");
    await waitFor(() => expect(router.state.location.pathname).toBe("/login"));
    expect(router.state.location.search).toMatchObject({
      redirect: "/nowhere",
    });
  });
});

describe("the layout round an address no page has (T-1248)", () => {
  it.each([
    ["__root__", {}],
    ["/authed/projects/$slug", { slug: "p" }],
  ])("%s stands beside the sidebar", (routeId, params) => {
    expect(layoutOf({ routeId, params, search: {}, width: 1280 })).toEqual({
      sidebar: true,
      collection: null,
      card: null,
      tier: "float",
    });
  });

  it("reads no further than the match that answered not found", () => {
    const refused = { id: "root", error: { isNotFound: true } };
    const plain = { id: "root", error: undefined };
    const page = { id: "admin", error: undefined };
    expect(drawnMatches([refused, page])).toEqual([refused]);
    expect(drawnMatches([plain, page])).toEqual([plain, page]);
  });
});

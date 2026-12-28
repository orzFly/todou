import { cleanup, screen, waitFor, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { mountPane } from "./pane-fixtures.tsx";

/**
 * T-1201: with the room for it the site's name stands beside the project's,
 * over the sidebar where there is one, else ahead of a slash. Where the parts
 * are is measured in `scripts/page-head-smoke.mjs`.
 */

afterEach(() => {
  delete document.documentElement.dataset.skin;
  vi.unstubAllGlobals();
  (
    window as unknown as {
      happyDOM: { setViewport: (viewport: { width: number }) => void };
    }
  ).happyDOM.setViewport({ width: 1024 });
});

const LIST = "/projects/alpha";
const CARD = "/projects/alpha/issues/1";
const NAME = "[mark]todou";

async function crumbs(url: string, width: number, skin?: string) {
  if (skin !== undefined) document.documentElement.dataset.skin = skin;
  mountPane([url], width);
  const header = await screen.findByRole("banner");
  await within(header).findByRole("link", { name: "List" });
  const crumb = header.querySelector(".todou-masthead-breadcrumb");
  const brand = within(header).getByRole("link", { name: "todou" });
  const mark = brand.querySelector(".todou-site-logo") ? "[mark]" : "";
  return {
    brand: `${mark}${brand.textContent}`,
    slash: crumb?.querySelector(".todou-masthead-separator") !== null,
    overSidebar: crumb?.querySelector("[data-in-step]") !== null,
    sidebar: screen.queryByRole("navigation", { name: "Home" }) !== null,
  };
}

it("is over the sidebar beside a list, and nothing is between it and the project", async () => {
  expect(await crumbs(LIST, 1280)).toEqual({
    brand: NAME,
    slash: false,
    overSidebar: true,
    sidebar: true,
  });
});

it.each([
  ["a card beside its list", `${CARD}?from=list`, 1500],
  ["a card alone", CARD, 1200],
])("is ahead of a slash where %s has no sidebar", async (_what, url, width) => {
  const saw = await crumbs(url, width);
  await waitFor(() =>
    expect(screen.queryByRole("navigation", { name: "Home" })).toBeNull(),
  );
  expect(saw).toMatchObject({ brand: NAME, slash: true, overSidebar: false });
});

it("comes from 1100px, and under that a project's header has the mark alone", async () => {
  expect(await crumbs(LIST, 1100)).toMatchObject({ brand: NAME, slash: false });
  cleanup();
  expect(await crumbs(LIST, 1099)).toEqual({
    brand: "[mark]",
    slash: true,
    overSidebar: false,
    sidebar: true,
  });
});

it("is left to a look that has a brand of its own", async () => {
  expect(await crumbs(LIST, 1280, "luna-desk")).toMatchObject({
    brand: "[mark]",
    slash: true,
    overSidebar: false,
  });
});

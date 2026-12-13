import { describe, expect, it } from "vitest";
import {
  type Collection,
  cardMove,
  collectionShift,
  type Layout,
  layoutOf,
  type Tier,
  transitionTypes,
} from "../src/lib/layout.ts";

/**
 * The two tables of T-936's design, "where the card goes" and "which pages
 * stand beside the sidebar" (with T-973's new card and search added to the
 * latter), cell by cell. Written out rather than derived, so a change to the
 * rules has to change this table too.
 */

const WIDTHS = [900, 1024, 1471, 1472, 1711, 1712, 1920] as const;
const TIER: Record<(typeof WIDTHS)[number], Tier> = {
  900: "narrow",
  1024: "float",
  1471: "float",
  1472: "two",
  1711: "two",
  1712: "three",
  1920: "three",
};

const CARD = "/authed/projects/$slug/issues/$number";
const SPEC = "/authed/projects/$slug/issues/$number/spec";
const FROMS = [undefined, "inbox", "list", "board", "nonsense"] as const;

type Shape = Omit<Layout, "tier">;
const nothing: Shape = { sidebar: false, collection: null, card: null };
const sidebarOnly: Shape = { sidebar: true, collection: null, card: null };

/** A page that is not a card: `from` means nothing on it. */
const PAGES: {
  name: string;
  routeId: string;
  wide: Shape;
}[] = [
  {
    name: "home",
    routeId: "/authed/",
    wide: { sidebar: true, collection: { kind: "inbox" }, card: null },
  },
  { name: "Muted", routeId: "/authed/inbox/muted", wide: sidebarOnly },
  { name: "All projects", routeId: "/authed/projects", wide: sidebarOnly },
  {
    name: "the list",
    routeId: "/authed/projects/$slug/",
    wide: {
      sidebar: true,
      collection: { kind: "list", slug: "alpha" },
      card: null,
    },
  },
  {
    name: "the board",
    routeId: "/authed/projects/$slug/board",
    wide: {
      sidebar: true,
      collection: { kind: "board", slug: "alpha" },
      card: null,
    },
  },
  {
    name: "Insights",
    routeId: "/authed/projects/$slug/insights",
    wide: sidebarOnly,
  },
  {
    name: "project Settings",
    routeId: "/authed/projects/$slug/settings/",
    wide: sidebarOnly,
  },
  {
    name: "project Settings, Members",
    routeId: "/authed/projects/$slug/settings/members",
    wide: sidebarOnly,
  },
  {
    name: "account settings",
    routeId: "/authed/settings/profile",
    wide: nothing,
  },
  { name: "a user's page", routeId: "/authed/users/$ref", wide: nothing },
  {
    name: "project search",
    routeId: "/authed/projects/$slug/search",
    wide: sidebarOnly,
  },
  {
    name: "a new card",
    routeId: "/authed/projects/$slug/issues/new",
    wide: sidebarOnly,
  },
];

it("names routes by the ids the app's router gives them", async () => {
  const { router } = await import("../src/router.tsx");
  for (const id of [
    CARD,
    SPEC,
    ...PAGES.map((page) => page.routeId),
    "/authed/projects/$slug/settings",
  ]) {
    expect(Object.keys(router.routesById)).toContain(id);
  }
});

const at = (routeId: string, from: string | undefined, width: number): Layout =>
  layoutOf({
    routeId,
    params: { slug: "alpha" },
    search: from === undefined ? {} : { from },
    width,
  });

describe("pages that are not a card", () => {
  for (const page of PAGES) {
    for (const from of FROMS) {
      for (const width of WIDTHS) {
        it(`${page.name}, from=${from}, ${width}px`, () => {
          const shape = width < 1024 ? nothing : page.wide;
          expect(at(page.routeId, from, width)).toEqual({
            ...shape,
            tier: TIER[width],
          });
        });
      }
    }
  }
});

/** A card or a spec, by where it was opened from and how wide the window is. */
function cardShape(from: string | undefined, width: number): Shape {
  if (from !== "inbox" && from !== "list" && from !== "board") return nothing;
  if (width < 1024) return { ...nothing, card: "alone" };
  const collection: Collection =
    from === "inbox" ? { kind: "inbox" } : { kind: from, slug: "alpha" };
  // The pane keeps the collection under a card alone (T-965).
  if (from === "board" || width < 1472) {
    return { sidebar: true, collection, card: "alone" };
  }
  return { sidebar: width >= 1712, collection, card: "beside" };
}

describe("a card and its spec", () => {
  for (const [name, routeId] of [
    ["card", CARD],
    ["spec", SPEC],
  ] as const) {
    for (const from of FROMS) {
      for (const width of WIDTHS) {
        it(`${name}, from=${from}, ${width}px`, () => {
          expect(at(routeId, from, width)).toEqual({
            ...cardShape(from, width),
            tier: TIER[width],
          });
        });
      }
    }
  }

  it("stands alone over the board at every width", () => {
    for (const width of WIDTHS) {
      expect(at(CARD, "board", width).card).toBe("alone");
    }
  });

  it("is never over the collection, wherever the pane is drawn (T-965)", () => {
    for (const routeId of [CARD, SPEC]) {
      for (const from of FROMS) {
        for (const width of WIDTHS) {
          expect(["beside", "alone", null]).toContain(
            at(routeId, from, width).card,
          );
        }
      }
    }
  });

  it("keeps the collection in the pane under a card alone, not on a narrow window", () => {
    expect(at(CARD, "list", 1471)).toEqual({
      sidebar: true,
      collection: { kind: "list", slug: "alpha" },
      card: "alone",
      tier: "float",
    });
    expect(at(CARD, "board", 1920)).toEqual({
      sidebar: true,
      collection: { kind: "board", slug: "alpha" },
      card: "alone",
      tier: "three",
    });
    expect(at(CARD, "list", 900)).toEqual({
      sidebar: false,
      collection: null,
      card: "alone",
      tier: "narrow",
    });
  });

  it("puts the inbox and a list in three columns from 1712, two from 1472", () => {
    expect(at(CARD, "inbox", 1712)).toMatchObject({
      sidebar: true,
      card: "beside",
    });
    expect(at(CARD, "inbox", 1711)).toMatchObject({
      sidebar: false,
      card: "beside",
    });
    expect(at(CARD, "list", 1472)).toMatchObject({
      sidebar: false,
      card: "beside",
    });
    expect(at(CARD, "list", 1471)).toMatchObject({
      sidebar: true,
      card: "alone",
    });
  });
});

describe("transitionTypes (T-936)", () => {
  const HOME = "/authed/";
  const LIST = "/authed/projects/$slug/";
  const BOARD = "/authed/projects/$slug/board";
  const MUTED = "/authed/inbox/muted";
  const place = (routeId: string, slug = "alpha", from?: string) => ({
    routeId,
    params: { slug },
    search: from === undefined ? {} : { from },
  });
  const TIERS: Tier[] = ["three", "two", "float", "narrow"];
  // Where the card does not fit beside the collection it slides in alone
  // (T-965).
  const OPEN: Record<Tier, string[] | false> = {
    three: ["card-open-three"],
    two: ["card-open-two"],
    float: ["card-slide-in"],
    narrow: ["card-slide-in"],
  };
  const CLOSE: Record<Tier, string[] | false> = {
    three: ["card-close-three"],
    two: ["card-close-two"],
    float: ["card-slide-out"],
    narrow: ["card-slide-out"],
  };

  for (const tier of TIERS) {
    it(`opens and closes a card beside the inbox and the list, ${tier}`, () => {
      for (const [collection, from] of [
        [HOME, "inbox"],
        [LIST, "list"],
      ] as const) {
        for (const routeId of [CARD, SPEC]) {
          const card = place(routeId, "alpha", from);
          expect(transitionTypes(place(collection), card, tier)).toEqual(
            OPEN[tier],
          );
          expect(transitionTypes(card, place(collection), tier)).toEqual(
            CLOSE[tier],
          );
        }
      }
    });

    it(`slides a card in over the board and back out, ${tier}`, () => {
      for (const routeId of [CARD, SPEC]) {
        const card = place(routeId, "alpha", "board");
        expect(transitionTypes(place(BOARD), card, tier)).toEqual([
          "card-slide-in",
        ]);
        expect(transitionTypes(card, place(BOARD), tier)).toEqual([
          "card-slide-out",
        ]);
      }
    });

    it(`plays nothing for any other move, ${tier}`, () => {
      const none: [ReturnType<typeof place>, ReturnType<typeof place>][] = [
        // From one card to the next, in another project too (T-965).
        [place(CARD, "alpha", "list"), place(CARD, "alpha", "list")],
        [place(CARD, "alpha", "inbox"), place(SPEC, "alpha", "inbox")],
        [place(CARD, "alpha", "list"), place(CARD, "beta", "list")],
        [place(CARD, "alpha", "board"), place(CARD, "beta", "board")],
        // A card on its own.
        [place(LIST), place(CARD)],
        [place(CARD), place(LIST)],
        // A card whose collection is not the page it came from or goes to.
        [place(LIST, "beta"), place(CARD, "alpha", "list")],
        [place(CARD, "alpha", "inbox"), place(LIST)],
        [place(MUTED), place(CARD, "alpha", "inbox")],
        [place(HOME), place(CARD, "alpha", "nonsense")],
        // No card at all.
        [place(HOME), place(LIST)],
      ];
      for (const [from, to] of none) {
        expect(transitionTypes(from, to, tier)).toBe(false);
      }
    });
  }
});

describe("cardMove (T-962)", () => {
  const HOME = "/authed/";
  const LIST = "/authed/projects/$slug/";
  const place = (routeId: string, slug = "alpha", from?: string) => ({
    routeId,
    params: { slug },
    search: from === undefined ? {} : { from },
  });

  it("opens from a collection to its card, and closes back", () => {
    for (const [collection, from] of [
      [HOME, "inbox"],
      [LIST, "list"],
    ] as const) {
      const card = place(CARD, "alpha", from);
      expect(cardMove(place(collection), card)).toBe("open");
      expect(cardMove(card, place(collection))).toBe("close");
    }
  });

  it("is no move from a card to a card, or to another collection's card", () => {
    expect(
      cardMove(place(CARD, "alpha", "list"), place(SPEC, "alpha", "list")),
    ).toBeNull();
    expect(
      cardMove(place(LIST, "beta"), place(CARD, "alpha", "list")),
    ).toBeNull();
    expect(cardMove(place(HOME), place(CARD, "alpha", "list"))).toBeNull();
  });
});

describe("collectionShift (T-962)", () => {
  // The collection's content stands centred beside the sidebar at its widest,
  // 1152px; a card beside it puts it at the left edge of its column.
  it.each([
    [1880, "three", (1880 - 240 - 1152) / 2],
    [1712, "three", (1712 - 240 - 1152) / 2],
    [2560, "three", (2560 - 240 - 1152) / 2],
    [1711, "two", 240 + (1711 - 240 - 1152) / 2],
    [1600, "two", 240 + (1600 - 240 - 1152) / 2],
  ] as const)("at %i, %s, moves %f", (width, tier, shift) => {
    expect(collectionShift(width, tier)).toBe(shift);
  });

  it("does not move where the collection never stood centred", () => {
    expect(collectionShift(1300, "float")).toBe(0);
    expect(collectionShift(900, "narrow")).toBe(0);
  });
});

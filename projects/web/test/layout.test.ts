import { describe, expect, it } from "vitest";
import {
  type Collection,
  cardMove,
  collectionShift,
  coversCollection,
  gutterFits,
  type Layout,
  layoutOf,
  type Tier,
  tierOf,
  transitionTypes,
} from "../src/lib/layout.ts";
import type { SkinShell } from "../src/lib/skin-shell.ts";

/**
 * The two tables of T-936's design, "where the card goes" and "which pages
 * stand beside the sidebar" (with T-973's new card and search added to the
 * latter), cell by cell. Written out rather than derived, so a change to the
 * rules has to change this table too.
 */

const WIDTHS = [
  900, 1024, 1267, 1268, 1363, 1364, 1479, 1480, 1691, 1692, 1920,
] as const;
const TIER: Record<(typeof WIDTHS)[number], Tier> = {
  900: "narrow",
  1024: "float",
  1267: "float",
  1268: "float",
  1363: "float",
  1364: "float",
  1479: "float",
  1480: "two",
  1691: "two",
  1692: "three",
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
  { name: "a user's page", routeId: "/authed/users/$ref", wide: sidebarOnly },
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

/**
 * A card or its spec, by where it was opened from and how wide the window is.
 * From 1268 a card that has the window to itself leaves the sidebar where it
 * is (T-1085); its spec from 1364, where it is no narrower for it (T-1186).
 */
function cardShape(
  routeId: string,
  from: string | undefined,
  width: number,
): Shape {
  const framed = width >= (routeId === CARD ? 1268 : 1364);
  if (from !== "inbox" && from !== "list" && from !== "board") {
    return framed ? sidebarOnly : nothing;
  }
  if (width < 1024) return { ...nothing, card: "alone" };
  const collection: Collection =
    from === "inbox" ? { kind: "inbox" } : { kind: from, slug: "alpha" };
  // The pane keeps the collection under a card alone (T-965).
  if (from === "board" || width < 1480) {
    return { sidebar: true, collection, card: framed ? "framed" : "alone" };
  }
  return { sidebar: width >= 1692, collection, card: "beside" };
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
            ...cardShape(routeId, from, width),
            tier: TIER[width],
          });
        });
      }
    }
  }

  it("stands in the board's place at every width", () => {
    for (const width of WIDTHS) {
      expect(coversCollection(at(CARD, "board", width)), `${width}`).toBe(true);
      expect(coversCollection(at(SPEC, "board", width)), `${width}`).toBe(true);
    }
  });

  it("is never over the collection, wherever the pane is drawn (T-965)", () => {
    for (const routeId of [CARD, SPEC]) {
      for (const from of FROMS) {
        for (const width of WIDTHS) {
          expect(["beside", "alone", "framed", null]).toContain(
            at(routeId, from, width).card,
          );
        }
      }
    }
  });

  it("keeps the collection in the pane under a card alone, not on a narrow window", () => {
    expect(at(CARD, "list", 1267)).toEqual({
      sidebar: true,
      collection: { kind: "list", slug: "alpha" },
      card: "alone",
      tier: "float",
    });
    expect(at(CARD, "list", 1268)).toEqual({
      sidebar: true,
      collection: { kind: "list", slug: "alpha" },
      card: "framed",
      tier: "float",
    });
    expect(at(CARD, "board", 1920)).toEqual({
      sidebar: true,
      collection: { kind: "board", slug: "alpha" },
      card: "framed",
      tier: "three",
    });
    expect(at(CARD, "list", 900)).toEqual({
      sidebar: false,
      collection: null,
      card: "alone",
      tier: "narrow",
    });
  });

  it("puts the inbox and a list in three columns from 1692, two from 1480", () => {
    expect(at(CARD, "inbox", 1692)).toMatchObject({
      sidebar: true,
      card: "beside",
    });
    expect(at(CARD, "inbox", 1691)).toMatchObject({
      sidebar: false,
      card: "beside",
    });
    expect(at(CARD, "list", 1480)).toMatchObject({
      sidebar: false,
      card: "beside",
    });
    expect(at(CARD, "list", 1479)).toMatchObject({
      sidebar: true,
      card: "framed",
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
    [1880, "three", (1880 - 212 - 1152) / 2],
    [1692, "three", (1692 - 212 - 1152) / 2],
    [2560, "three", (2560 - 212 - 1152) / 2],
    [1691, "two", 212 + (1691 - 212 - 1152) / 2],
    [1600, "two", 212 + (1600 - 212 - 1152) / 2],
  ] as const)("at %i, %s, moves %f", (width, tier, shift) => {
    expect(collectionShift(width, tier)).toBe(shift);
  });

  it("does not move where the collection never stood centred", () => {
    expect(collectionShift(1300, "float")).toBe(0);
    expect(collectionShift(900, "narrow")).toBe(0);
  });
});

describe("gutterFits (T-1186)", () => {
  it("hangs a control beside the column wherever the window is 1440px wide", () => {
    // Less the scrollbar's gutter, with the sidebar and without it.
    expect(gutterFits(1430, false)).toBe(true);
    expect(gutterFits(1430, true)).toBe(true);
  });

  it("does not where the sidebar and the column leave nothing between them", () => {
    expect(gutterFits(212 + 1152, true)).toBe(false);
    const wider: SkinShell = {
      sidebarWidth: 204,
      contentMaxWidth: Number.POSITIVE_INFINITY,
      pageMaxWidth: 1240,
      cardKeepsSidebar: true,
      nativeScrollbars: true,
      headerInStep: false,
      brandOnColor: true,
    };
    expect(gutterFits(1485, true, wider)).toBe(false);
    expect(gutterFits(1485, false, wider)).toBe(true);
    expect(gutterFits(1508, true, wider)).toBe(true);
  });
});

describe("a look that keeps the sidebar beside a card (T-1075)", () => {
  const shell: SkinShell = {
    sidebarWidth: 200,
    contentMaxWidth: Number.POSITIVE_INFINITY,
    pageMaxWidth: 1240,
    cardKeepsSidebar: true,
    nativeScrollbars: false,
    headerInStep: false,
    brandOnColor: false,
  };
  const under = (routeId: string, from: string | undefined, width: number) =>
    layoutOf({
      routeId,
      params: { slug: "alpha" },
      search: from === undefined ? {} : { from },
      width,
      shell,
    });
  /** The sidebar and the least a card is laid out for. */
  const ROOM = 200 + 1056;

  it("draws a card of its own beside the sidebar where both fit", () => {
    expect(under(CARD, undefined, ROOM)).toEqual({
      sidebar: true,
      collection: null,
      card: null,
      tier: "float",
    });
    expect(under(CARD, undefined, ROOM - 1).sidebar).toBe(false);
  });

  it("frames a card that covers its collection", () => {
    const covering = under(CARD, "list", ROOM);
    expect(covering).toEqual({
      sidebar: true,
      collection: { kind: "list", slug: "alpha" },
      card: "framed",
      tier: "float",
    });
    expect(coversCollection(covering)).toBe(true);
    expect(under(CARD, "board", 2000).card).toBe("framed");
    expect(under(CARD, "list", ROOM - 1).card).toBe("alone");
  });

  it("leaves a card beside its collection as it is", () => {
    expect(under(CARD, "list", 2000).card).toBe("beside");
  });

  it("gives a spec all it takes first, the more where its pages are wider (T-1186)", () => {
    const room = 200 + 1240;
    expect(under(SPEC, undefined, room)).toMatchObject({ sidebar: true });
    expect(under(SPEC, undefined, room - 1)).toMatchObject({ sidebar: false });
    expect(under(SPEC, "board", room).card).toBe("framed");
    expect(under(SPEC, "board", room - 1).card).toBe("alone");
  });

  it.each([
    ["a card", CARD],
    ["a spec", SPEC],
  ])("gives %s the whole window where the look says so", (_, routeId) => {
    const whole = { ...shell, cardKeepsSidebar: false };
    for (const from of [undefined, "inbox", "list", "board"]) {
      const { sidebar, card } = layoutOf({
        routeId,
        params: { slug: "alpha" },
        search: from === undefined ? {} : { from },
        width: from === "board" || from === undefined ? 2000 : ROOM,
        shell: whole,
      });
      expect({ sidebar, card }, from).toEqual(
        from === undefined
          ? { sidebar: false, card: null }
          : { sidebar: true, card: "alone" },
      );
    }
  });

  it("has three panes as soon as its own sidebar leaves the room", () => {
    expect(tierOf(200 + 424 + 1056, shell)).toBe("three");
    expect(tierOf(200 + 424 + 1056 - 1, shell)).toBe("two");
  });

  it("moves a collection that fills the window by nothing but the sidebar", () => {
    expect(collectionShift(1800, "three", shell)).toBe(0);
    expect(collectionShift(1600, "two", shell)).toBe(200);
  });
});

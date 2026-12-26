import { beforeAll, describe, expect, it } from "vitest";
import {
  ONE_LINE,
  type TodouLook,
  TWO_BANDS,
  todouLook,
} from "./todou-look.ts";

/**
 * The reader of `src/css` answers for assertions that used to read a class
 * string, so its own answers are held here: against made-up rules whose winner
 * is known, and against the rows of the real sheets.
 */
describe("which declaration wins", () => {
  let look: TodouLook;

  beforeAll(async () => {
    look = await todouLook({
      extra: `
        @layer components {
          @layer default {
            .x { color: base; padding: 1px 2px; opacity: 0.1 }
            .x:not([data-off]):hover { color: hover }
            .x[data-on] { color: on }
            .x[data-on]:hover { color: on-hover }
            .y.y.y { color: heavy }
            .x::after { color: after }
            .p:hover .x { opacity: 1 }
            .p > .x:last-child { margin: 3px }
            @media (prefers-reduced-motion: no-preference) {
              .x { animation-name: spin }
            }
            @media (width < 40rem) { .z { order: 1 } }
            @container pane (width >= 30rem) { .z { order: 2 } }
            @container (20rem <= width < 30rem) { .v { order: 4 } }
            @media (forced-colors: active) { .x { outline-width: 1px } }
            @media (forced-colors: none) { .x { outline-width: 2px } }
            .w:has(> i) { order: 3 }
            .u:has(i:focus-visible) { order: 5 }
            .u:is() { order: 8 }
            .r { --near: 1 }
            .r.s { --near: 0 }
            @container style(--near: 1) { .t { order: 6 } }
            @container style(--nowhere: 1) { .q { order: 7 } }
          }
          @layer context { .y { color: context } }
          .skin { color: skin }
        }
        .loud { color: unlayered }
        @layer base { .loud { color: important !important } }
      `,
    });
  });

  it("goes by specificity, then by order, within a layer", () => {
    expect(look.of(".x").color).toBe("base");
    expect(look.of(".x:hover").color).toBe("hover");
    expect(look.of(".x[data-on]").color).toBe("on");
    // Both weigh two classes and a pseudo-class: the later one.
    expect(look.of(".x[data-on]:hover").color).toBe("on-hover");
    expect(look.of(".x[data-off]:hover").color).toBe("base");
  });

  it("goes by layer before anything else", () => {
    expect(look.of(".x.y").color).toBe("context");
    // What stands in `components` itself wins over both of its sublayers.
    expect(look.of(".x.y.skin").color).toBe("skin");
    expect(look.of(".x.text-primary").color).toBe("var(--orz-primary)");
    expect(look.of(".x.text-primary.loud").color).toBe("important");
  });

  it("follows the elements around, and takes a pseudo-element by itself", () => {
    expect(look.of(".x").opacity).toBe("0.1");
    expect(look.of(".p .x").opacity).toBe("0.1");
    expect(look.of(".p:hover .x").opacity).toBe("1");
    expect(look.of(".p:hover i .x").opacity).toBe("1");
    expect(look.of(".p .x:last-child")["margin-top"]).toBe("3px");
    // What Tailwind resets every margin to.
    expect(look.of(".p i .x:last-child")["margin-top"]).toBe("0");
    expect(look.of(".x::after").color).toBe("after");
    expect(look.of(".x::after").opacity).toBeUndefined();
  });

  it("asks what a drawn element holds, and how deep", () => {
    const order = (inside: string) => {
      const host = document.createElement("div");
      host.innerHTML = `<p class="w">${inside}</p>`;
      return look.on(host.firstElementChild as Element).order;
    };
    expect(order("<i></i>")).toBe("3");
    expect(order("<b><i></i></b>")).toBeUndefined();
  });

  it("takes nothing inside a written element for focused or pointed at", () => {
    expect(look.of(".u").order).toBeUndefined();
    expect(() => look.of(".u:focus-within")).toThrow("hand it a drawn one");
    expect(() => look.of(".w")).toThrow("hand it a drawn one");
  });

  it("asks the window, the container and the pointer", () => {
    expect(look.of(".x")["animation-name"]).toBe("spin");
    expect(
      look.of(".x", { reducedMotion: true })["animation-name"],
    ).toBeUndefined();
    const narrow = { container: { pane: 100 } };
    expect(look.of(".z", narrow).order).toBeUndefined();
    expect(look.of(".z", { ...narrow, width: 600 }).order).toBe("1");
    expect(look.of(".z", { container: { pane: 480 } }).order).toBe("2");
    const under = "i.hover\\:underline.touch\\:p-2.dark\\:bg-primary";
    expect(look.of(`${under}:hover`)["text-decoration-line"]).toBe("underline");
    expect(
      look.of(`${under}:hover`, { touch: true })["text-decoration-line"],
    ).toBeUndefined();
    const says = look.words("p-2")["padding-top"];
    expect(look.of(under)["padding-top"]).not.toBe(says);
    expect(look.of(under, { touch: true })["padding-top"]).toBe(says);
    expect(look.of(under)["background-color"]).toBeUndefined();
    expect(look.of(under, { dark: true })["background-color"]).toBe(
      "var(--orz-primary)",
    );
  });

  it("asks what comes down from the elements around", () => {
    expect(look.of(".r i .t").order).toBe("6");
    expect(look.of(".r .r.s .t").order).toBeUndefined();
    // Of what is around it, never of the element itself.
    expect(look.of("i .r.t").order).toBeUndefined();
    expect(() => look.of(".r .q")).toThrow("which nothing here sets");
  });

  it("reads a range open at one end or closed at both", () => {
    const at = (px: number) => look.of(".v", { container: px }).order;
    expect([319, 320, 479, 480].map(at)).toEqual([
      undefined,
      "4",
      "4",
      undefined,
    ]);
  });

  it("is out of Windows' high contrast unless asked", () => {
    const line = (forcedColors?: boolean) =>
      look.of(".x", { forcedColors })["outline-width"];
    expect([line(), line(false), line(true)]).toEqual(["2px", "2px", "1px"]);
  });

  it("takes the widths it was made with where a question says none", async () => {
    const wide = await todouLook({
      container: { pane: 480, other: 1 },
      extra: "@container pane (width >= 30rem) { .z { order: 2 } }",
    });
    expect(wide.of(".z").order).toBe("2");
    expect(wide.of(".z", { container: { other: 2 } }).order).toBe("2");
    expect(wide.of(".z", { container: { pane: 1 } }).order).toBeUndefined();
    expect(wide.of(".z", { container: 1 }).order).toBeUndefined();
  });

  // What an assertion on a class string would have caught: each of these is
  // off by the one thing that Tailwind keeps in a variable (T-1077).
  it.each([
    ["ring-2 ring-background", "ring-2 ring-destructive"],
    ["ring-2 ring-background", "ring-8 ring-background"],
    ["ring-2 ring-background", "ring-2"],
    ["shadow-raised", "shadow-overlay"],
    ["shadow-raised ring-2", "shadow-raised"],
    ["tabular-nums", "oldstyle-nums"],
    ["backdrop-blur-sm", "backdrop-blur-lg"],
    ["border border-dashed", "border"],
    ["transition-colors duration-300", "transition-colors duration-75"],
    ["text-sm leading-none", "text-sm"],
  ])("tells %s from %s", (drawn, wrong) => {
    const chain = `i.${drawn.replaceAll(" ", ".")}`;
    expect(look.of(chain)).toMatchObject(look.words(drawn));
    expect(look.of(chain)).not.toMatchObject(look.words(wrong));
  });

  it("puts what one class hands to another where it is drawn with", () => {
    expect(look.of(".todou-user-chip-live")).toMatchObject(
      look.words("size-2 rounded-full bg-success ring-2 ring-background"),
    );
    const shadow = look.of(".todou-user-chip-live")["box-shadow"];
    expect(shadow).toContain("calc(2px + 0px) var(--orz-background)");
    expect(shadow).not.toContain("--tw-");
    expect(look.of("i.tabular-nums")["font-variant-numeric"]).toBe(
      "tabular-nums",
    );
  });

  it("takes shorthands apart", () => {
    expect(look.of(".x")).toMatchObject({
      "padding-top": "1px",
      "padding-right": "2px",
      "padding-bottom": "1px",
      "padding-left": "2px",
    });
  });

  it("says so when it is asked about something it cannot know", () => {
    expect(() => look.of(".x, .y")).toThrow("one element");
    expect(() => look.of(".z")).toThrow("say `container`");
    expect(() => look.of(".x:has(i)")).toThrow("one element");
  });

  it("says so when a class says nothing, which would match anything", () => {
    for (const typo of ["bg-destructve", "text-muted-forground bg-primary"]) {
      expect(() => look.words(typo), typo).toThrow("no rule for");
    }
    expect(() => look.of("li.todou-isue-row")).toThrow("no rule for");
    expect(() => look.of(".todou-watcher-stack .orz-buton")).toThrow(
      "no rule for orz-buton",
    );
    for (const [classes, media, state] of [
      ["ring-destructive"],
      ["hover:bg-destructive"],
      ["bg-primary hover:underline"],
      ["hover:underline", { touch: true }, ":hover"],
      ["touch:p-2"],
      ["max-sm:p-2", { width: 1280 }],
      ["before:bg-primary"],
      ["space-y-2"],
      ["bg-primary bg-muted"],
    ] as const) {
      expect(() => look.words(classes, media, state), classes).toThrow(
        "says nothing here",
      );
    }
    expect(() => look.words(" ")).toThrow("no class");
  });
});

describe("the row of a list", () => {
  /** Every state a row can be in at once with another. */
  const STATES = [
    "",
    "[data-unread]",
    "[data-selected]",
    "[data-current]",
    "[data-selected][data-current]",
  ].flatMap((state) => [state, `${state}:hover`, `${state}:last-child`]);

  /** The second of three rows in orz's framed list, in `state`. */
  function drawnRow(state: string): Element {
    const row = (attributes = "") =>
      `<li class="orz-list-item todou-issue-row" ${attributes}></li>`;
    const host = document.createElement("div");
    host.innerHTML = `<div class="orz-list" data-framed="">${row()}${row(
      state,
    )}${row()}</div>`;
    return host.querySelectorAll("li")[1];
  }

  it("leaves its ground to orz's list in every state and at every width", async () => {
    const look = await todouLook({ orz: ["list"] });
    const ours = await todouLook();
    for (const container of [ONE_LINE, TWO_BANDS]) {
      for (const state of STATES) {
        expect(
          ours.of(`li.todou-issue-row${state}`, { container }),
          state,
        ).not.toHaveProperty("background-color");
      }
      const ground = (state: string) =>
        look.on(drawnRow(state), { container })["background-color"];
      expect(ground("")).toBe("var(--orz-list-row)");
      expect(ground("data-selected")).toBe("var(--orz-list-row-picked)");
      // The open row stands on a shape of its own, which has its point.
      expect(ground("data-current")).toBe("#0000");
      expect(ground("data-selected data-current")).toBe("#0000");
    }
  });

  it("is one line in a wide list and two bands in a narrow one", async () => {
    const look = await todouLook({ container: ONE_LINE });
    const row = "li.todou-issue-row";
    expect(look.of(row).display).toBe("flex");
    expect(look.of(row, { container: TWO_BANDS }).display).not.toBe("flex");
    const at = (px: number) =>
      look.of(row, { container: { rows: px } }).display === "flex";
    expect([671, 672].map(at)).toEqual([false, true]);
  });

  it("is a skin's in every state, with one class in `components`", async () => {
    const look = await todouLook({
      orz: ["list"],
      container: ONE_LINE,
      extra: "@layer components { .todou-issue-row { background: red } }",
    });
    for (const state of ["", "data-unread", "data-selected", "data-current"]) {
      const row = drawnRow(state);
      for (const held of ["", ":hover"]) {
        const ground = look.on(row, { state: held })["background-color"];
        expect(ground, `${state}${held}`).toBe("red");
      }
    }
  });
});

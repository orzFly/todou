import { beforeAll, describe, expect, it } from "vitest";
import { type TodouLook, todouLook } from "./todou-look.ts";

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
            .w:has(> i) { order: 3 }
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

  // What an assertion on a class string would have caught: each of these is
  // off by the one thing that Tailwind keeps in a variable (T-1077).
  it.each([
    ["ring-2 ring-background", "ring-2 ring-destructive"],
    ["ring-2 ring-background", "ring-8 ring-background"],
    ["ring-2 ring-background", "ring-2"],
    ["shadow-menu", "shadow-overlay"],
    ["shadow-menu ring-2", "shadow-menu"],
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

  it("keeps the ground of the open card, then of a ticked one, under the pointer", async () => {
    const look = await todouLook();
    const ground = (state: string) =>
      look.of(`li.todou-issue-row${state}`)["background-color"];
    const says = (word: string) => look.words(word)["background-color"];
    expect(ground("")).toBeUndefined();
    expect(ground(":hover")).toBe(says("bg-muted/50"));
    for (const hover of ["", ":hover"]) {
      expect(ground(`[data-selected]${hover}`)).toBe(says("bg-primary/10"));
      expect(ground(`[data-current]${hover}`)).toBe(says("bg-accent"));
      expect(ground(`[data-selected][data-current]${hover}`)).toBe(
        says("bg-accent"),
      );
      // A placeholder answers to no pointer.
      expect(ground(`[data-loading]${hover}`)).toBeUndefined();
    }
  });

  it("is a skin's in every state, with one class in `components`", async () => {
    const look = await todouLook({
      extra: "@layer components { .todou-issue-row { background: red } }",
    });
    for (const state of STATES) {
      const row = look.of(`li.todou-issue-row${state}`);
      expect(row["background-color"], state).toBe("red");
    }
  });
});

import {
  type Condition,
  classesIn,
  classesOf,
  flatten,
  type StyleSheet,
  sheetFiles,
  splitTop,
  stylesCompiler,
} from "./look-css.ts";
import {
  type Complex,
  type Compound,
  compareSpecificity,
  HELD,
  matches,
  parseSelector,
  type Specificity,
  type Subject,
  specificityOf,
} from "./look-selector.ts";

/**
 * What a part looks like, read off the compiled stylesheet: happy-dom applies
 * none, and a class on a tag no longer says it. In place of an assertion on a
 * class string:
 *
 * ```ts
 * const look = await todouLook();
 * // was: expect(row.className).toContain("bg-primary/10")
 * expect(look.of("li.todou-issue-row[data-selected]")).toMatchObject(
 *   look.words("bg-primary/10"),
 * );
 * // under the pointer, in the dark, on touch, in a container 400px wide
 * look.of(".todou-issue-row:hover .todou-issue-row-select");
 * look.of(".todou-agent-badge::before", { dark: true });
 * look.on(rendered, { touch: true, container: 400 }, "::after");
 * ```
 *
 * A row of cards is drawn on one line or on two by how wide its list is, so a
 * rule of `issue-row.css` cannot be weighed without a width. Say one where
 * the look is made, and another where a test is about the other form:
 *
 * ```ts
 * const look = await todouLook({ container: ONE_LINE });
 * look.of("li.todou-issue-row");
 * look.of("li.todou-issue-row", { container: TWO_BANDS });
 * ```
 *
 * The answer holds the declaration that wins for each property, taking
 * layers, specificity and order into account, with its value as the sheet
 * writes it: `var(--orz-primary)`, never a colour. A shorthand is taken apart
 * into its longhands, left to right, top to bottom: `padding-inline` is
 * `padding-left` and `padding-right`, `background` its colour and its image.
 * What Tailwind hands from one class to another in a `--tw-` variable stands
 * where it is drawn with: a ring's width and colour in `box-shadow`.
 * What a property inherits is not here: ask about the ancestor.
 *
 * A class that says nothing throws, in `words` and in the chain of `of`: an
 * empty answer matches everything.
 *
 * It cannot see how wide anything is, a rule that a script writes, or a
 * stylesheet other than `src/styles.css` and the orz parts asked for in
 * `todouLook({ orz: ["button"] })`. A selector or a query it does not know
 * throws.
 */

export type Look = Record<string, string>;

/** No border on any side: what Tailwind's reset leaves an element with. */
export const NO_BORDER: Look = {
  "border-top-width": "0",
  "border-right-width": "0",
  "border-bottom-width": "0",
  "border-left-width": "0",
};

export type Media = {
  /** `(hover: hover)`; on unless `touch` is. */
  hover?: boolean;
  /** `(pointer: coarse)`, as `touch:` reads it. */
  touch?: boolean;
  /** The theme's dark side, as `dark:` reads it. */
  dark?: boolean;
  /** `(prefers-reduced-motion: reduce)`. */
  reducedMotion?: boolean;
  /** Windows' high contrast mode; off unless said, as for most readers. */
  forcedColors?: boolean;
  /** The window's width in px, 1280 unless said. */
  width?: number;
  /**
   * The nearest container's width in px; by name where they are named. What
   * `todouLook` was given stands for the names that are not said here.
   */
  container?: Containers;
};

export type Containers = number | Record<string, number>;

/** A list of cards wide enough to hold a row on one line, and one that is not. */
export const ONE_LINE = { rows: 900 };
export const TWO_BANDS = { rows: 400 };

export type TodouLook = {
  /**
   * The last element of a chain written as a selector, each compound the
   * parent of the next: `[data-selecting] li.todou-issue-row:hover`. A
   * pseudo-class in it is a state the element is in; a structural one that is
   * not written does not hold. What is inside the last one is not known, and a
   * rule that asks throws, unless it asks for something pointed at or focused.
   */
  of: (chain: string, media?: Media) => Look;
  /**
   * A rendered element, in the state its attributes put it in and the one
   * that `state` puts it in, or puts `at` in: `{ state: ":hover", at: row }`.
   */
  on: (
    element: Element,
    media?: Media & { state?: string; at?: Element },
    pseudoElement?: string,
  ) => Look;
  /**
   * What a list of Tailwind classes says by itself, to compare with. Each has
   * to say something in the state and the media asked for: `hover:underline`
   * wants `":hover"`, and `ring-primary`, a colour, a `ring-2` to give it to.
   */
  words: (classes: string, media?: Media, state?: string) => Look;
};

const REM = 16;

function subjectOf(compound: Compound, parent: Subject | null): Subject {
  const states = new Set(
    compound.pseudos.map((p) => {
      if (p.list !== undefined) {
        throw new Error(`:${p.name}() says nothing about one element`);
      }
      return p.argument === undefined ? p.name : `${p.name}(${p.argument})`;
    }),
  );
  return {
    tag: compound.tag ?? "div",
    hasClass: (name) => compound.classes.includes(name),
    attribute: (name) => {
      const found = compound.attributes.find((a) => a.name === name);
      return found === undefined ? null : (found.value ?? "");
    },
    is: (pseudo) => states.has(pseudo),
    parent,
    previous: null,
    descendants: null,
  };
}

/**
 * `el` for the matcher. The states in `held` stand on `at`, and `hover`,
 * `active` and `focus-within` on what it is in too, as in a page. One subject
 * an element, kept in `made`: `:has(> …)` looks for the one it started from.
 */
function drawn(
  el: Element,
  at: Element,
  held: ReadonlySet<string>,
  made = new Map<Element, Subject>(),
): Subject {
  const known = made.get(el);
  if (known) return known;
  const is = (state: string) => {
    if (el === at) return held.has(state);
    if (!el.contains(at)) return false;
    return state === "focus-within"
      ? held.has("focus") || held.has(state)
      : (state === "hover" || state === "active") && held.has(state);
  };
  const other = (next: Element | null) =>
    next === null ? null : drawn(next, at, held, made);
  const subject: Subject = {
    tag: el.tagName.toLowerCase(),
    hasClass: (name) => el.classList.contains(name),
    attribute: (name) => el.getAttribute(name),
    is: (pseudo) => (HELD.test(pseudo) ? is(pseudo) : el.matches(`:${pseudo}`)),
    get parent() {
      return other(el.parentElement);
    },
    get previous() {
      return other(el.previousElementSibling);
    },
    descendants: () =>
      [...el.querySelectorAll("*")].map((inner) =>
        drawn(inner, at, held, made),
      ),
  };
  made.set(el, subject);
  return subject;
}

function lengthOf(text: string): number {
  const m = /^(-?[\d.]+)(px|rem|em)?$/.exec(text.trim());
  if (!m) throw new Error(`cannot read the length ${text}`);
  return Number(m[1]) * (m[2] === undefined || m[2] === "px" ? 1 : REM);
}

function widthHolds(feature: string, width: number): boolean | null {
  const range = /^(?:width|inline-size)\s*(<=|>=|<|>|=)\s*(\S+)$/.exec(feature);
  if (range) {
    const at = lengthOf(range[2]);
    if (range[1] === "<") return width < at;
    if (range[1] === "<=") return width <= at;
    if (range[1] === ">") return width > at;
    if (range[1] === ">=") return width >= at;
    return width === at;
  }
  const between =
    /^(\S+)\s*(<=|<)\s*(?:width|inline-size)\s*(<=|<)\s*(\S+)$/.exec(feature);
  if (between) {
    const [, low, above, below, high] = between;
    return (
      (above === "<" ? lengthOf(low) < width : lengthOf(low) <= width) &&
      (below === "<" ? width < lengthOf(high) : width <= lengthOf(high))
    );
  }
  const old = /^(min|max)-(?:width|inline-size)\s*:\s*(\S+)$/.exec(feature);
  if (!old) return null;
  return old[1] === "min"
    ? width >= lengthOf(old[2])
    : width <= lengthOf(old[2]);
}

function mediaHolds(query: string, media: Media): boolean {
  return splitTop(query).some((one) =>
    one.split(/\s+and\s+/).every((term) => {
      const m = /^(not\s+)?(?:\((.*)\)|(\w+))$/.exec(term.trim());
      if (!m) throw new Error(`cannot read the media query ${query}`);
      return feature(m[2] ?? m[3]) !== (m[1] !== undefined);
    }),
  );
  function feature(text: string): boolean {
    const touch = media.touch === true;
    switch (text.replace(/\s+/g, "")) {
      case "screen":
      case "all":
        return true;
      case "print":
        return false;
      case "hover:hover":
        return media.hover ?? !touch;
      case "hover:none":
        return !(media.hover ?? !touch);
      case "pointer:coarse":
        return touch;
      case "pointer:fine":
        return !touch;
      case "forced-colors:active":
        return media.forcedColors === true;
      case "forced-colors:none":
        return media.forcedColors !== true;
      case "prefers-reduced-motion:reduce":
        return media.reducedMotion === true;
      case "prefers-reduced-motion:no-preference":
        return media.reducedMotion !== true;
    }
    const wide = widthHolds(text.trim(), media.width ?? 1280);
    if (wide === null) throw new Error(`cannot read the media query ${query}`);
    return wide;
  }
}

/**
 * `inherited` is what a custom property comes down with from the elements
 * around, `null` where none of them sets it, and throws for one that no rule
 * at hand sets anywhere.
 */
function containerHolds(
  query: string,
  media: Media,
  inherited: (name: string) => string | null,
): boolean {
  const m = /^(?:([\w/-]+)\s+)??(not\s+)?(style)?\((.*)\)$/.exec(query.trim());
  if (!m) throw new Error(`cannot read the container query ${query}`);
  const [, name, not, style, feature] = m;
  const holds = () => {
    if (style !== undefined) {
      const wanted = feature.replace(/\s+/g, "");
      if (wanted === "--orz-scheme:dark") return media.dark === true;
      // What `data-pointer` declares; the app has none.
      if (/^--orz-pointer:(coarse|fine)$/.test(wanted)) return false;
      const set = /^(--[\w-]+):(.+)$/.exec(wanted);
      if (!set) throw new Error(`cannot read the container query ${query}`);
      return inherited(set[1])?.replace(/\s+/g, "") === set[2];
    }
    const { container } = media;
    const width =
      typeof container === "object" ? container[name ?? ""] : container;
    if (width === undefined) {
      throw new Error(
        `a rule asks how wide ${name ?? "the container"} is: say \`container\``,
      );
    }
    const wide = widthHolds(feature, width);
    if (wide === null) {
      throw new Error(`cannot read the container query ${query}`);
    }
    return wide;
  };
  return holds() !== (not !== undefined);
}

/** `asked` over `given`, name by name where both go by names. */
const widths = (given?: Containers, asked?: Containers) =>
  typeof given === "object" && typeof asked === "object"
    ? { ...given, ...asked }
    : (asked ?? given);

/** Every engine the app is built for has what Tailwind asks after. */
const conditionHolds = (
  condition: Condition,
  media: Media,
  inherited: (name: string) => string | null,
) =>
  condition.kind === "supports" ||
  (condition.kind === "media"
    ? mediaHolds(condition.query, media)
    : containerHolds(condition.query, media, inherited));

const SIDES = ["top", "right", "bottom", "left"] as const;
const CORNERS = ["top-left", "top-right", "bottom-right", "bottom-left"];
const AXES: Record<string, readonly string[]> = {
  "": SIDES,
  "-inline": ["left", "right"],
  "-block": ["top", "bottom"],
  "-inline-start": ["left"],
  "-inline-end": ["right"],
  "-block-start": ["top"],
  "-block-end": ["bottom"],
};

/** A shorthand's longhands; anything else as it is. */
function longhands(prop: string, value: string): Array<[string, string]> {
  const parts = () => splitTop(value, /\s/);
  const four = (names: readonly string[]): Array<[string, string]> => {
    const p = parts();
    const pick =
      names.length === 4
        ? [p[0], p[1] ?? p[0], p[2] ?? p[0], p[3] ?? p[1] ?? p[0]]
        : [p[0], p[1] ?? p[0]];
    return names.map((name, i) => [name, pick[i]]);
  };
  const box = /^(padding|margin|inset)(-inline|-block)?(-start|-end)?$/.exec(
    prop,
  );
  if (box) {
    const sides = AXES[`${box[2] ?? ""}${box[3] ?? ""}`];
    if (sides !== undefined) {
      return four(
        sides.map((side) => (box[1] === "inset" ? side : `${box[1]}-${side}`)),
      );
    }
  }
  const edge =
    /^border(-inline|-block)?(-start|-end)?(-(?:width|style|color))$/.exec(
      prop,
    );
  if (edge) {
    const sides = AXES[`${edge[1] ?? ""}${edge[2] ?? ""}`];
    if (sides !== undefined) {
      return four(sides.map((side) => `border-${side}${edge[3]}`));
    }
  }
  const line = /^border(?:-(top|right|bottom|left))?$/.exec(prop);
  if (line) {
    const STYLE =
      /^(?:none|hidden|dotted|dashed|solid|double|var\(--tw-border)/;
    const WIDTH = /^(?:[\d.]|thin|medium|thick|calc)/;
    const style = parts().find((p) => STYLE.test(p));
    const width = parts().find((p) => WIDTH.test(p));
    const color = parts().find((p) => p !== style && p !== width);
    return (line[1] ? [line[1]] : SIDES).flatMap((side) => [
      [`border-${side}-width`, width ?? "medium"],
      [`border-${side}-style`, style ?? "none"],
      [`border-${side}-color`, color ?? "currentcolor"],
    ]);
  }
  if (prop === "border-radius") {
    return four(CORNERS.map((corner) => `border-${corner}-radius`));
  }
  if (prop === "background") {
    const plain = parts().length === 1 && !/url\(|gradient\(/.test(value);
    return [
      ["background-color", plain && value !== "none" ? value : "transparent"],
      ["background-image", plain ? "none" : value],
    ];
  }
  if (prop === "gap") {
    return four(["row-gap", "column-gap"]);
  }
  if (prop === "overflow") return four(["overflow-x", "overflow-y"]);
  return [[prop, value]];
}

/**
 * `text` with each `var(--tw-…)` in it replaced by what `of` says it holds,
 * or by its fallback where that is nothing.
 */
function filled(text: string, of: (name: string) => string | null): string {
  const from = text.indexOf("var(--tw-");
  if (from < 0) return text;
  let end = from + "var(".length;
  for (let depth = 1; depth > 0; end++) {
    if (text[end] === undefined) throw new Error(`no closing ) in ${text}`);
    if (text[end] === "(") depth++;
    else if (text[end] === ")") depth--;
  }
  const [, name, fallback] = /^var\(([\w-]+)\s*(?:,(.*))?\)$/s.exec(
    text.slice(from, end),
  ) as RegExpExecArray;
  const value = of(name) ?? fallback;
  return (
    text.slice(0, from) +
    (value === undefined ? text.slice(from, end) : filled(value, of)) +
    filled(text.slice(end), of)
  );
}

type Candidate = {
  rule: ReadRule;
  value: string;
  important: boolean;
  layer: number;
  specificity: Specificity;
  order: number;
};

/** Whether `a` wins over `b`. */
function beats(a: Candidate, b: Candidate): boolean {
  if (a.important !== b.important) return a.important;
  // An important declaration wins from the weakest layer, not the strongest.
  if (a.layer !== b.layer) return a.layer > b.layer !== a.important;
  const weight = compareSpecificity(a.specificity, b.specificity);
  return weight === 0 ? a.order >= b.order : weight > 0;
}

type ReadRule = {
  conditions: Condition[];
  layer: number;
  order: number;
  selector: Complex[];
  /** Every class the selector names, wherever in it. */
  classes: string[];
  declarations: StyleSheet["rules"][number]["declarations"];
};

function readRules(sheet: StyleSheet): ReadRule[] {
  return sheet.rules.map((rule, order) => ({
    conditions: rule.conditions,
    layer:
      rule.layer === ""
        ? sheet.layers.length
        : sheet.layers.indexOf(rule.layer),
    order,
    selector: parseSelector(rule.selector),
    classes: classesIn(rule.selector),
    declarations: rule.declarations,
  }));
}

/** A look, as `src/styles.css` and the orz parts named in `orz` draw it. */
export async function todouLook({
  web = process.cwd(),
  orz = [],
  extra = "",
  container,
}: {
  /** `projects/web`, where vitest runs. */
  web?: string;
  /**
   * orz's own looks to weigh in, for a class of ours on a part of its own:
   * `button`, or a whole specifier for another package's.
   */
  orz?: readonly string[];
  /** CSS written after the app's, such as a skin's. */
  extra?: string;
  /** How wide the containers are where a question does not say. */
  container?: Containers;
} = {}): Promise<TodouLook> {
  // Imported rather than read in: a sheet of orz's imports what is beside it.
  const looks = orz.flatMap((name) => {
    const files = name.startsWith("@")
      ? [name]
      : [`@orz/ui/css/${name}.base.css`, `@orz/ui/css/${name}.css`];
    return files.map((file) => `@import "${file}";`);
  });
  const compiler = await stylesCompiler(web, [...looks, extra].join("\n"));
  const asked = new Set<string>();
  let rules: ReadRule[] | null = null;
  let initial: StyleSheet["initial"] = new Map();
  // One that only a skin draws has a rule with nothing in it.
  const ours = new Set(
    [...sheetFiles(web).values()].flatMap((css) => [...classesOf(css)]),
  );
  /** Throws for a class of `names` that no rule asks after. */
  const known = (names: readonly string[], from: ReadRule[]) => {
    for (const name of names) {
      if (ours.has(name)) continue;
      if (!from.some(({ classes }) => classes.includes(name))) {
        throw new Error(
          name.startsWith("orz-")
            ? `no rule for ${name}: ask for its part in \`orz\``
            : `no rule for ${name}`,
        );
      }
    }
  };
  /** The rules, with a utility for every class of Tailwind's in `classes`. */
  const rulesFor = (classes: Iterable<string>): ReadRule[] => {
    let fresh = rules === null;
    for (const name of classes) {
      if (/^(todou|orz)-/.test(name) || asked.has(name)) continue;
      asked.add(name);
      fresh = true;
    }
    if (fresh || rules === null) {
      const sheet = flatten(compiler.build(asked));
      rules = readRules(sheet);
      initial = sheet.initial;
    }
    return rules;
  };

  /** What wins, and the rules it came from. */
  const winners = (
    from: ReadRule[],
    subject: Subject,
    pseudoElement: string | null,
    asked: Media,
  ): { look: Look; by: Set<ReadRule> } => {
    const media = {
      ...asked,
      container: widths(container, asked.container),
    };
    const inherited = (name: string): string | null => {
      const setting = from.filter(({ declarations }) =>
        declarations.some(({ prop }) => prop === name),
      );
      if (setting.length === 0) {
        throw new Error(`a rule asks for ${name}, which nothing here sets`);
      }
      for (let up = subject.parent; up !== null; up = up.parent) {
        const value = winners(setting, up, null, media).look[name];
        if (value !== undefined && value !== "inherit") return value;
      }
      return null;
    };
    const best = new Map<string, Candidate>();
    for (const rule of from) {
      let specificity: Specificity | null = null;
      for (const complex of rule.selector) {
        if (complex[complex.length - 1].compound.element !== pseudoElement) {
          continue;
        }
        const weight = specificityOf(complex);
        if (
          (specificity === null ||
            compareSpecificity(weight, specificity) > 0) &&
          matches(complex, subject)
        ) {
          specificity = weight;
        }
      }
      if (specificity === null) continue;
      if (!rule.conditions.every((c) => conditionHolds(c, media, inherited))) {
        continue;
      }
      for (const { prop, value, important } of rule.declarations) {
        for (const [name, part] of longhands(prop, value)) {
          const next: Candidate = {
            rule,
            value: part,
            important,
            layer: rule.layer,
            specificity,
            order: rule.order,
          };
          const held = best.get(name);
          if (held === undefined || beats(next, held)) best.set(name, next);
        }
      }
    }
    const by = new Set<ReadRule>();
    const handed = (name: string): string | null => {
      const held = best.get(name);
      const value = held?.value ?? initial.get(name) ?? null;
      if (value === null || value === "initial") return null;
      if (held !== undefined) by.add(held.rule);
      return value;
    };
    const look: Look = {};
    for (const [name, { rule, value }] of best) {
      if (name.startsWith("--tw-")) continue;
      by.add(rule);
      const whole = filled(value, handed);
      // An empty fallback leaves its spaces behind.
      look[name] = whole === value ? value : whole.replace(/\s+/g, " ").trim();
    }
    return { look, by };
  };

  const root = subjectOf(parseSelector("html:root")[0][0].compound, null);
  const body = subjectOf(parseSelector("body")[0][0].compound, root);

  return {
    of(chain, media = {}) {
      const list = parseSelector(chain);
      if (list.length !== 1) throw new Error(`one element, not ${chain}`);
      let subject = body;
      for (const { compound } of list[0]) {
        subject = subjectOf(compound, subject);
      }
      const names = list[0].flatMap(({ compound }) => compound.classes);
      const from = rulesFor(names);
      known(names, from);
      const { element } = list[0][list[0].length - 1].compound;
      return winners(from, subject, element, media).look;
    },
    on(element, { state = "", at = element, ...media } = {}, pseudoElement) {
      const classes: string[] = [];
      for (let el: Element | null = element; el; el = el.parentElement) {
        classes.push(...el.classList);
      }
      const held = new Set(state.split(":").filter(Boolean));
      return winners(
        rulesFor(classes),
        drawn(element, at, held),
        pseudoElement ?? null,
        media,
      ).look;
    },
    words(classes, media = {}, state = "") {
      const names = classes.split(/\s+/).filter(Boolean);
      if (names.length === 0) throw new Error("no class to say anything");
      const states = new Set(state.split(":").filter(Boolean));
      const subject: Subject = {
        ...subjectOf(parseSelector("div")[0][0].compound, body),
        hasClass: (name) => names.includes(name),
        is: (pseudo) => states.has(pseudo),
      };
      const from = rulesFor(names);
      known(names, from);
      const { look, by } = winners(
        from.filter((rule) => rule.classes.some((n) => names.includes(n))),
        subject,
        null,
        media,
      );
      for (const name of names) {
        if (![...by].some(({ classes }) => classes.includes(name))) {
          throw new Error(
            `${name} says nothing here: it asks for another state or medium, ` +
              "draws a pseudo-element or a child, hands a value to a class " +
              "that is not there, or is outdone by the others",
          );
        }
      }
      return look;
    },
  };
}

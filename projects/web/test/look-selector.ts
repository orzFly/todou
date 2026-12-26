/**
 * CSS selectors, taken apart, weighed and matched against an element that may
 * be described rather than drawn. What `todou-look.ts` decides a cascade with.
 *
 * A pseudo-class nothing here knows throws instead of counting as a miss: a
 * rule that silently never matches reads the same as a look that is not there.
 */

export type Attribute = {
  name: string;
  /** Absent for `[name]`. */
  operator?: string;
  value?: string;
};

export type Pseudo = {
  name: string;
  /** The list inside `:is()`, `:where()`, `:not()` and `:has()`. */
  list?: Complex[];
  /** Any other argument, as written: `2n + 1`. */
  argument?: string;
};

export type Compound = {
  tag: string | null;
  ids: string[];
  classes: string[];
  attributes: Attribute[];
  pseudos: Pseudo[];
  /** `::before`; only ever on the last compound of a selector. */
  element: string | null;
};

/** Compounds from left to right, each with what joins it to the one before. */
export type Complex = Array<{
  combinator: " " | ">" | "+" | "~" | null;
  compound: Compound;
}>;

export type Specificity = [number, number, number];

/** What a compound is matched against. */
export type Subject = {
  tag: string;
  hasClass: (name: string) => boolean;
  /** `null` where the attribute is absent. */
  attribute: (name: string) => string | null;
  /** Any pseudo-class without a list: `hover`, `last-child`, `nth-child(2)`. */
  is: (pseudo: string) => boolean;
  parent: Subject | null;
  previous: Subject | null;
  /** The elements below it, for `:has()`; `null` where nobody said. */
  descendants: (() => Subject[]) | null;
};

/** States a script holds and no attribute does. */
export const HELD =
  /^(hover|active|focus|focus-visible|focus-within|target|visited|active-view-transition.*)$/;

const LISTED = new Set(["is", "where", "not", "has"]);
/** Pseudo-elements that may be written with one colon. */
const OLD_ELEMENTS = new Set(["before", "after", "first-line", "first-letter"]);
const IDENT = /[\w-]|[^\p{ASCII}]/u;

class Reader {
  at = 0;
  readonly text: string;
  constructor(text: string) {
    this.text = text;
  }
  get done() {
    return this.at >= this.text.length;
  }
  peek() {
    return this.text[this.at] ?? "";
  }
  fail(what: string): never {
    throw new Error(`${what} at ${this.at} of selector \`${this.text}\``);
  }
  space() {
    const from = this.at;
    while (/\s/.test(this.peek())) this.at++;
    return this.at > from;
  }
  ident(): string {
    let out = "";
    for (;;) {
      const c = this.peek();
      if (c === "\\") {
        const hex = /^\\([0-9a-f]{1,6})\s?/i.exec(this.text.slice(this.at));
        if (hex) {
          out += String.fromCodePoint(Number.parseInt(hex[1], 16));
          this.at += hex[0].length;
        } else {
          out += this.text[this.at + 1] ?? "";
          this.at += 2;
        }
      } else if (c !== "" && IDENT.test(c)) {
        out += c;
        this.at++;
      } else break;
    }
    return out || this.fail("no name");
  }
  /** What stands between the bracket here and the one that closes it. */
  enclosed(open: string, close: string): string {
    if (this.peek() !== open) this.fail(`no ${open}`);
    const from = ++this.at;
    let depth = 1;
    let quote = "";
    for (; !this.done; this.at++) {
      const c = this.peek();
      if (c === "\\") this.at++;
      else if (quote) quote = c === quote ? "" : quote;
      else if (c === '"' || c === "'") quote = c;
      else if (c === open) depth++;
      else if (c === close && --depth === 0) {
        return this.text.slice(from, this.at++);
      }
    }
    return this.fail(`no closing ${close}`);
  }
}

function attributeOf(text: string): Attribute {
  const m =
    /^\s*([\w-]+)\s*(?:([~|^$*]?=)\s*(?:"([^"]*)"|'([^']*)'|([^\s"']+))\s*([is])?\s*)?$/.exec(
      text,
    );
  if (!m) throw new Error(`cannot read the attribute selector [${text}]`);
  return m[2] === undefined
    ? { name: m[1] }
    : { name: m[1], operator: m[2], value: m[3] ?? m[4] ?? m[5] };
}

function compound(r: Reader): Compound {
  const out: Compound = {
    tag: null,
    ids: [],
    classes: [],
    attributes: [],
    pseudos: [],
    element: null,
  };
  const from = r.at;
  if (r.peek() === "*") r.at++;
  else if (IDENT.test(r.peek() || " ")) out.tag = r.ident().toLowerCase();
  for (;;) {
    const c = r.peek();
    if (c === ".") {
      r.at++;
      out.classes.push(r.ident());
    } else if (c === "#") {
      r.at++;
      out.ids.push(r.ident());
    } else if (c === "[") {
      out.attributes.push(attributeOf(r.enclosed("[", "]")));
    } else if (c === ":") {
      r.at++;
      const double = r.peek() === ":";
      if (double) r.at++;
      const name = r.ident().toLowerCase();
      if (double || OLD_ELEMENTS.has(name)) {
        const argument =
          r.peek() === "(" ? `(${r.enclosed("(", ")").trim()})` : "";
        out.element = `::${name}${argument}`;
      } else if (r.peek() === "(") {
        const argument = r.enclosed("(", ")");
        out.pseudos.push(
          LISTED.has(name)
            ? // `:is()` of nothing is no element.
              {
                name,
                list: argument.trim()
                  ? parseSelector(argument, name === "has")
                  : [],
              }
            : { name, argument: argument.trim() },
        );
      } else {
        out.pseudos.push({ name });
      }
    } else break;
  }
  if (r.at === from) r.fail("no compound");
  return out;
}

/** `relative`: may open with a combinator, as the list of `:has()` does. */
export function parseSelector(text: string, relative = false): Complex[] {
  const r = new Reader(text.trim());
  const list: Complex[] = [];
  do {
    r.space();
    const complex: Complex = [];
    let combinator: Complex[number]["combinator"] = null;
    if (relative) {
      combinator = " ";
      if (/[>+~]/.test(r.peek())) {
        combinator = r.peek() as ">" | "+" | "~";
        r.at++;
        r.space();
      }
    }
    for (;;) {
      complex.push({ combinator, compound: compound(r) });
      const spaced = r.space();
      const c = r.peek();
      if (r.done || c === ",") break;
      if (/[>+~]/.test(c)) {
        combinator = c as ">" | "+" | "~";
        r.at++;
        r.space();
      } else if (spaced) combinator = " ";
      else r.fail(`unexpected ${c}`);
    }
    list.push(complex);
    if (r.done) break;
    r.at++;
  } while (!r.done);
  return list;
}

export const compareSpecificity = (a: Specificity, b: Specificity) =>
  a[0] - b[0] || a[1] - b[1] || a[2] - b[2];

const heaviest = (list: Complex[]): Specificity =>
  list.map(specificityOf).sort(compareSpecificity).at(-1) ?? [0, 0, 0];

export function specificityOf(complex: Complex): Specificity {
  const sum: Specificity = [0, 0, 0];
  for (const { compound: c } of complex) {
    sum[0] += c.ids.length;
    if (c.tag !== null) sum[2]++;
    if (c.element !== null) sum[2]++;
    sum[1] += c.classes.length + c.attributes.length;
    for (const p of c.pseudos) {
      if (p.name === "where") continue;
      if (p.list === undefined) {
        sum[1]++;
        continue;
      }
      const inner = heaviest(p.list);
      for (const i of [0, 1, 2]) sum[i] += inner[i];
    }
  }
  return sum;
}

function attributeMatches(a: Attribute, subject: Subject): boolean {
  const actual = subject.attribute(a.name);
  if (actual === null) return false;
  if (a.operator === undefined) return true;
  const wanted = a.value ?? "";
  switch (a.operator) {
    case "=":
      return actual === wanted;
    case "~=":
      return actual.split(/\s+/).includes(wanted);
    case "^=":
      return wanted !== "" && actual.startsWith(wanted);
    case "$=":
      return wanted !== "" && actual.endsWith(wanted);
    case "*=":
      return wanted !== "" && actual.includes(wanted);
    case "|=":
      return actual === wanted || actual.startsWith(`${wanted}-`);
    default:
      throw new Error(`cannot match an attribute by ${a.operator}`);
  }
}

/**
 * Whether `complex` is after something pointed at or focused inside `subject`,
 * which is said to be in no such state itself: then there is nothing like it
 * in there, whatever else is.
 */
const wantsMore = (complex: Complex, subject: Subject): boolean =>
  complex.some(({ compound: c }) =>
    c.pseudos.some(
      ({ name }) =>
        HELD.test(name) &&
        !subject.is(name.startsWith("focus") ? "focus-within" : name),
    ),
  );

function pseudoMatches(p: Pseudo, subject: Subject): boolean {
  const list = p.list;
  if (list === undefined) {
    return p.name === "root"
      ? subject.parent === null
      : subject.is(
          p.argument === undefined ? p.name : `${p.name}(${p.argument})`,
        );
  }
  if (p.name === "has") {
    if (subject.descendants === null) {
      if (list.every((complex) => wantsMore(complex, subject))) return false;
      throw new Error(
        "a rule asks what is inside the element (`:has()`): hand it a drawn one",
      );
    }
    // Each candidate matched on its own, with the element as the place a
    // leading combinator starts from.
    return subject
      .descendants()
      .some((inner) => list.some((c) => matches(c, inner, subject)));
  }
  const hit = list.some((complex) => matches(complex, subject));
  return p.name === "not" ? !hit : hit;
}

function compoundMatches(c: Compound, subject: Subject): boolean {
  return (
    (c.tag === null || c.tag === subject.tag) &&
    c.ids.every((id) => subject.attribute("id") === id) &&
    c.classes.every(subject.hasClass) &&
    c.attributes.every((a) => attributeMatches(a, subject)) &&
    c.pseudos.every((p) => pseudoMatches(p, subject))
  );
}

/**
 * Whether `complex` picks `subject`, its pseudo-element left to the caller.
 * `scope` is the element a relative selector starts from.
 */
export function matches(
  complex: Complex,
  subject: Subject,
  scope?: Subject,
): boolean {
  const step = (index: number, at: Subject): boolean => {
    if (!compoundMatches(complex[index].compound, at)) return false;
    const { combinator } = complex[index];
    const above = (
      from: Subject | null,
      next: (s: Subject) => Subject | null,
    ) => {
      for (let s = from; s !== null; s = next(s)) {
        if (index === 0 ? s === scope : step(index - 1, s)) return true;
      }
      return false;
    };
    switch (combinator) {
      case null:
        return index === 0;
      case " ":
        return above(at.parent, (s) => s.parent);
      case ">":
        return above(at.parent, () => null);
      case "+":
        return above(at.previous, () => null);
      case "~":
        return above(at.previous, (s) => s.previous);
    }
  };
  return step(complex.length - 1, subject);
}

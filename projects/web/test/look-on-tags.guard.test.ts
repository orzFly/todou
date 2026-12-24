import { existsSync } from "node:fs";
import { join } from "node:path";
import { beforeAll, describe, expect, it } from "vitest";
import {
  checkImports,
  classesOf,
  outOfReach,
  type SheetRule,
  sheetFiles,
  sheetRules,
} from "./look-css.ts";
import {
  type ClassList,
  type Kind,
  kindsOf,
  pendingFiles,
  Sources,
} from "./look-on-tags.ts";
import { parseSelector } from "./look-selector.ts";

/**
 * How a part looks is written in `src/css`, on a class that opens with
 * `todou-`, and its tag keeps how it is laid out (T-1077). A look on the tag
 * is one a skin cannot change.
 *
 * 1. Beside a `todou-` class there is no look and no spacing on the tag:
 *    colour, edge, corner, shadow, opacity, type, motion, cursor; padding,
 *    the gap between children, a height that is a number. In every file.
 * 2. In a file whose look has moved, and in a new one, no look at all.
 *    Padding and gaps may stand where they lay out a page. The files still to
 *    move are listed in `look-on-tags.pending.txt`; when the last one is
 *    gone, delete the list and what reads it (`pendingFiles`, `WAITING`).
 * 3. Every `todou-` class in the source has a rule in `src/css`, and every
 *    one in `src/css` is written in the source. One that only a skin draws
 *    has a rule holding nothing but a comment. `index.css` imports every
 *    sheet; `sheetFiles` throws where it does not.
 * 4. Every exemption and every pending file is still one.
 * 5. Every rule of `src/css` is in `components.default` or
 *    `components.context` and nothing in it is `!important`, so that a skin
 *    wins over it, and it says which elements it picks (see `picksAnything`).
 *
 * What Tailwind compiles a class to decides which it is, so there is no list
 * of classes here. The source is read as text, so no module graph reaches it
 * and `vitest related` never lists this file: run it after touching `src/`.
 *
 * What it cannot see: a class a function returns or a caller passes in, set
 * beside a `todou-` class (each is read where it is written); a class list in
 * a prop whose name does not end in `class` or `className`; an inline
 * `style`; and a rule on a `todou-` class in `styles.css`.
 */
const WEB = process.cwd();

type Exemption = { word: string; file: string; why: string };

/** Words that are also the name of a class. */
const EXEMPT: Exemption[] = [
  {
    word: "outline",
    file: "components/issue/spec-entry.tsx",
    why: "a variant of orz's Badge, held in an object",
  },
  {
    word: "outline",
    file: "components/spec/annotated-markdown.tsx",
    why: "a variant of orz's Badge, held in an object",
  },
  {
    word: "italic",
    file: "lib/editor/metadata-bulk-lang.ts",
    why: "the font style of a comment, handed to CodeMirror",
  },
];

/** `todou-…` that name no class. */
const NO_CLASS: Exemption[] = [
  {
    word: "todou-theme",
    file: "lib/theme-store.ts",
    why: "a key in localStorage",
  },
  {
    word: "todou-spec-fold",
    file: "pages/spec-view.tsx",
    why: "a key in localStorage",
  },
  {
    word: "todou-spec-diff-wrap",
    file: "pages/spec-view.tsx",
    why: "a key in localStorage",
  },
  {
    word: "todou-edit-history-wrap",
    file: "components/shared/revision-history.tsx",
    why: "a key in localStorage",
  },
];

/**
 * The sheets every unit of the move draws from, written ahead of the files
 * that will use them. A class of theirs may wait for its first user as long
 * as a file is pending, and not a day longer.
 */
const WAITING = [
  "code.css",
  "emphasis.css",
  "note.css",
  "online-dot.css",
  "page-title.css",
  "plain-link.css",
  "quiet-button.css",
  "quiet-icon.css",
];

const isClass = (word: string) => /^todou-[a-z0-9-]+$/.test(word);
const exempts = (list: Exemption[], word: string, file: string) =>
  list.some((e) => e.word === word && e.file === file);

/** What rule 1 finds in the lists of one file. */
function besidePart(
  lists: ClassList[],
  kinds: ReadonlyMap<string, Kind>,
): string[] {
  return lists.flatMap(({ words }) => {
    const part = words.find(({ text }) => isClass(text));
    if (!part) return [];
    return words.flatMap(({ text, file, line }) => {
      const kind = kinds.get(text) ?? "layout";
      return kind === "layout"
        ? []
        : [`${file}:${line} ${text} (${kind}) beside ${part.text}`];
    });
  });
}

/**
 * What rule 2 finds: look in a class list. A string elsewhere is one when
 * half its words are classes, which prose never is. A constant is read where it
 * is written, not where it is named.
 */
function lookOnTags(
  file: string,
  lists: ClassList[],
  kinds: ReadonlyMap<string, Kind>,
): Array<{ word: string; at: string }> {
  return lists.flatMap(({ onTag, words }) => {
    const known = words.filter(
      ({ text }) => kinds.has(text) || /^(?:todou|orz)-/.test(text),
    );
    if (!onTag && known.length * 2 < words.length) return [];
    return known.flatMap(({ text, line, named }) =>
      kinds.get(text) === "look" && !named
        ? [{ word: text, at: `${file}:${line} ${text}` }]
        : [],
    );
  });
}

/** What rule 3 finds: a class without a rule, or put together at run time. */
function strayClasses(
  file: string,
  lists: ClassList[],
  drawn: ReadonlySet<string>,
): Array<{ word: string; at: string }> {
  return lists.flatMap(({ words }) =>
    words.flatMap(({ text, line, cut, named }) => {
      if (named || !/^todou-[a-z0-9-]*$/.test(text)) return [];
      if (cut) {
        return [
          {
            word: text,
            at: `${file}:${line} ${text}… is put together: write each class out`,
          },
        ];
      }
      return drawn.has(text)
        ? []
        : [
            {
              word: text,
              at: `${file}:${line} ${text} has no rule in src/css`,
            },
          ];
    }),
  );
}

/**
 * The rules whose last element is any that stands somewhere: `.x:is(… *)`,
 * which is how Tailwind writes `group-…/x:`, `peer-…:`, `*:` and `**:`. When
 * what is around it turns, Chromium cannot tell which elements to restyle and
 * takes all of them: `data-selecting` on the board's root restyled the whole
 * board (T-969). `.around .x` and `in-…:` name `.x`, and only that goes.
 */
const picksAnything = (rules: readonly SheetRule[]): string[] =>
  rules
    .filter(({ selector }) =>
      parseSelector(selector).some((complex) =>
        complex[complex.length - 1].compound.pseudos.some(
          ({ name, list }) =>
            name !== "has" &&
            list?.some((inner) => {
              const { compound } = inner[inner.length - 1];
              return (
                inner.length > 1 &&
                compound.tag === null &&
                compound.ids.length +
                  compound.classes.length +
                  compound.attributes.length +
                  compound.pseudos.length ===
                  0
              );
            }),
        ),
      ),
    )
    .map(({ sheet, selector }) => `${sheet} ${selector}`);

const wordsIn = (lists: ClassList[]) =>
  lists.flatMap(({ words }) => words.map(({ text }) => text));

/** A source file of its own, with what the rules find in it. */
async function sample(text: string) {
  const lists = new Sources(WEB, new Map([["sample.tsx", text]])).lists(
    "sample.tsx",
  );
  const kinds = await kindsOf(WEB, new Set(wordsIn(lists)));
  return {
    beside: besidePart(lists, kinds),
    look: lookOnTags("sample.tsx", lists, kinds).map(({ at }) => at),
    stray: strayClasses("sample.tsx", lists, new Set(["todou-part"])).map(
      ({ at }) => at,
    ),
  };
}

describe("looks are drawn by src/css, not on the tag (T-1077)", () => {
  const sources = new Sources(WEB);
  const lists = new Map(sources.files.map((f) => [f, sources.lists(f)]));
  const pending = pendingFiles(WEB);
  const sheets = new Map(
    [...sheetFiles(WEB)].map(([name, css]) => [name, classesOf(css)]),
  );
  const drawn = new Set([...sheets.values()].flatMap((names) => [...names]));
  let kinds: Map<string, Kind>;
  let rules: SheetRule[];

  beforeAll(async () => {
    kinds = await kindsOf(
      WEB,
      new Set([...lists.values()].flatMap((l) => wordsIn(l))),
    );
    rules = await sheetRules(WEB);
  });

  it("finds what it exists to find", async () => {
    const found = await sample(
      `const BOX = "px-3 todou-part";
      const WIDE = { yes: "h-9", no: "w-9" };
      export const A = ({ on, className }) => (
        <>
          <p className="todou-part bg-muted flex" />
          <p className={clsx("todou-part", on && "gap-2 min-w-0", className)} />
          <p className={\`\${BOX} hover:underline\`} />
          <p className={clsx("todou-part", WIDE[on])} />
          <p className={cx("rounded-md", on ? "text-sm" : "truncate")} />
          <p className={\`todou-part--size-\${on}\`} />
          <p className="todou-prat" />
          <p className="space-y-2 p-4" />
          <p className="fade-in-0 slide-out-to-top-2 -translate-y-1" />
          <Box parts={[{ name: "one of three", box: "shadow-menu" }]} />
        </>
      );`,
    );
    expect(found.beside).toEqual([
      "sample.tsx:1 px-3 (spacing) beside todou-part",
      "sample.tsx:5 bg-muted (look) beside todou-part",
      "sample.tsx:6 gap-2 (spacing) beside todou-part",
      "sample.tsx:7 hover:underline (look) beside todou-part",
      "sample.tsx:1 px-3 (spacing) beside todou-part",
      "sample.tsx:2 h-9 (spacing) beside todou-part",
    ]);
    expect(found.look).toEqual([
      "sample.tsx:5 bg-muted",
      "sample.tsx:7 hover:underline",
      "sample.tsx:9 rounded-md",
      "sample.tsx:9 text-sm",
      "sample.tsx:13 fade-in-0",
      "sample.tsx:13 slide-out-to-top-2",
      "sample.tsx:14 shadow-menu",
    ]);
    expect(found.stray).toEqual([
      "sample.tsx:10 todou-part--size-… is put together: write each class out",
      "sample.tsx:11 todou-prat has no rule in src/css",
    ]);
  });

  it("leaves alone what is laid out on the tag, and what is no class", async () => {
    const found = await sample(
      `export const A = ({ kind }) => (
        <Box variant={kind ? "outline" : "underline"} title="The border of a shadow" className="
          todou-part relative -top-1 z-1 flex h-lh max-h-60 min-h-0 w-9 min-w-4
          max-w-full shrink-0 flex-wrap items-center overflow-hidden truncate
          mt-2 -mx-1 align-middle max-sm:hidden empty:hidden sr-only
          touch:min-h-touch touch:hit-area
          touch:gap-y-[calc(var(--orz-spacing-touch)-1rem)]
        " style={{ fontStyle: "italic" }}>
          {kind === "underline" ? t("Draws an outline round it") : null}
        </Box>
      );`,
    );
    expect(found).toEqual({ beside: [], look: [], stray: [] });
  });

  it("finds a rule that a skin cannot reach, and one that picks anything", async () => {
    const found = await sheetRules(
      WEB,
      new Map([
        [
          "loose.css",
          `.todou-a { @apply font-mono; }
          @layer components {
            .todou-b { @apply font-mono; }
            @layer default { .todou-c { @apply font-mono; } }
            @layer context { .todou-d { @apply font-mono; } }
            @layer other { .todou-e { @apply font-mono; } }
            @layer default { .todou-h { @apply p-0! text-sm; } }
          }
          @layer base { .todou-f { @apply font-mono; } }
          @media (width < 40rem) { .todou-g { @apply font-mono; } }`,
        ],
        [
          "wide.css",
          `@layer components {
            @layer default {
              .todou-a { @apply in-data-on:underline space-y-1 last:border-0; }
              .todou-b { @apply group-data-on/list:underline; }
              .todou-c:is([data-on] *) { @apply underline; }
              .todou-d { @apply *:underline; }
              .todou-e:not([data-on] *) { @apply underline; }
              [data-on] .todou-f > * { @apply underline; }
              .todou-g:is([data-on] li, :hover):has(> *) { @apply underline; }
            }
          }`,
        ],
      ]),
    );
    expect(outOfReach(found)).toEqual([
      "loose.css .todou-a is in no layer",
      "loose.css .todou-b is in @layer components",
      "loose.css .todou-e is in @layer components.other",
      "loose.css .todou-h has an !important padding",
      "loose.css .todou-f is in @layer base",
      "loose.css .todou-g is in no layer",
    ]);
    expect(
      picksAnything(found).map((line) =>
        line.replace(/^(\S+ \.[\w-]+).*/, "$1"),
      ),
    ).toEqual([
      "wide.css .todou-b",
      "wide.css .todou-c",
      "wide.css :is(.todou-d > *)",
      "wide.css .todou-e",
    ]);
  });

  it("finds a sheet that the app does not import", () => {
    const list = (...names: string[]) =>
      `@layer components { @layer default, context; }\n${names
        .map((name) => `@import "./${name}.css";`)
        .join("\n")}`;
    const check = (index: string) => () => checkImports(index, ["a", "a-b"]);
    expect(check(list("a", "a-b"))).not.toThrow();
    expect(check(list("a"))).toThrow('not imported: "./a-b.css"');
    expect(check(list("a", "a-b", "a"))).toThrow('twice: "./a.css"');
    expect(check(list("a", "a-b", "c"))).toThrow("no such sheet, or");
    expect(check(list("a-b", "a"))).toThrow(
      'the order is "./a.css" "./a-b.css"',
    );
    expect(check(`${list("a")}\n@import "./a-b.css" print;`)).toThrow(
      'not imported: "./a-b.css"',
    );
    expect(check(`${list("a")}\n/* @import "./a-b.css"; */`)).toThrow(
      'not imported: "./a-b.css"',
    );
  });

  it("reads the source tree", () => {
    // A wrong root would read nothing and pass everything below.
    expect(sources.files.length).toBeGreaterThan(100);
    expect(drawn.size).toBeGreaterThan(20);
    expect(rules.length).toBeGreaterThan(50);
    expect([...kinds.values()]).toContain("look");
  });

  it("finds no look and no spacing beside a class of ours", () => {
    expect([...lists.values()].flatMap((l) => besidePart(l, kinds))).toEqual(
      [],
    );
  });

  it("finds no look at all in a file that is not pending", () => {
    expect(
      [...lists]
        .filter(([file]) => !pending.includes(file))
        .flatMap(([file, l]) =>
          lookOnTags(file, l, kinds)
            .filter(({ word }) => !exempts(EXEMPT, word, file))
            .map(({ at }) => at),
        ),
    ).toEqual([]);
  });

  it("has a rule for every class in the source", () => {
    expect(
      [...lists].flatMap(([file, l]) =>
        strayClasses(file, l, drawn)
          .filter(({ word }) => !exempts(NO_CLASS, word, file))
          .map(({ at }) => at),
      ),
    ).toEqual([]);
  });

  it("has a user for every class in src/css", () => {
    const written = new Set([...lists.values()].flatMap((l) => wordsIn(l)));
    expect(
      [...sheets]
        .filter(([sheet]) => pending.length === 0 || !WAITING.includes(sheet))
        .flatMap(([sheet, names]) =>
          [...names]
            .filter((name) => isClass(name) && !written.has(name))
            .map((name) => `${sheet} ${name}`),
        ),
    ).toEqual([]);
  });

  it("draws only where a skin wins over it", () => {
    expect(outOfReach(rules)).toEqual([]);
  });

  it("picks no element by where it stands alone", () => {
    expect(picksAnything(rules)).toEqual([]);
  });

  it("has no exemption and no pending file left that is none", () => {
    const words = (file: string) => wordsIn(lists.get(file) ?? []);
    expect(
      [...EXEMPT, ...NO_CLASS]
        .filter(({ word, file }) => !words(file).includes(word))
        .map(({ word, file }) => `${file} ${word}`),
    ).toEqual([]);
    expect(
      pending.filter(
        (file) =>
          !existsSync(join(WEB, "src", file)) ||
          lookOnTags(file, lists.get(file) ?? [], kinds).length === 0,
      ),
    ).toEqual([]);
    expect(pending).toEqual([...new Set(pending)].sort());
  });
});

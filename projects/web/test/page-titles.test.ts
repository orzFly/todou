import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { todouLook } from "./todou-look.ts";

/**
 * Every page title in orz's page-title tier (T-760).
 *
 * Each page wrote its own `h1` until the sizes drifted apart: 2xl on one, xl
 * on the next, an `h2` at lg on a third. The tier is the class list orz's
 * Typography guideline gives a page heading, or one of `PARTS`, whose rules in
 * `src/css` say the same (T-1077). An `h1` wearing anything else is either
 * declared below, with the reason it differs, or a failure here.
 *
 * What this reads: every `.tsx` under `src/`, as text. What it cannot see: a
 * heading not written as a literal `<h1` (one built with `createElement`, or
 * rendered inside another component), headings in markdown content, and the
 * tiers of `h2` and `h3`. A `className` that is not one string literal before
 * the tag's first `>` cannot be read, and fails, which errs loud.
 */
const SRC = resolve(process.cwd(), "src");

const TIER = ["font-heading", "text-title", "font-semibold"];
const PARTS = [
  "todou-page-title",
  "todou-auth-page-title",
  // An account's page is titled with whose it is, in the header it opens with.
  "todou-account-header-name",
];

// With a breakpoint or state prefix too: `lg:text-2xl` beside the tier wins
// at that width and undoes it there.
const SIZE =
  /^(?:[^:\s]+:)*text-(?:(?:xs|sm|base|lg|[2-9]?xl|title|data|ui(?:-[a-z0-9]+)?|prose(?:-[a-z0-9]+)?|heading-[a-z0-9-]+|display(?:-[a-z]+)?)(?:\/\S+)?|\[(?:length:|[\d.]).*\])$/;
const WEIGHT =
  /^(?:[^:\s]+:)*font-(?:thin|extralight|light|normal|medium|semibold|bold|extrabold|black)$/;

/**
 * Titles that are not the page's name. Each must match exactly one `h1` in
 * its file, so a declaration outlives nothing it was written for: change the
 * heading and this list has to change with it.
 */
const DECLARED: Array<{ file: string; className: string; reason: string }> = [
  {
    file: "pages/grant-access.tsx",
    className: "todou-grant-access-title mb-1 sm:mb-2",
    reason:
      "a page of one card, whose title says what the page is for over the " +
      "question the card asks; the user chose the picture it is drawn from " +
      "(T-1225)",
  },
  {
    file: "pages/issue-detail.tsx",
    className: "todou-issue-title wrap-anywhere",
    reason:
      "the issue's own title is the page's content; the user chose 20px for " +
      "it (T-800, question 4)",
  },
  {
    file: "pages/user-profile.tsx",
    className: "todou-user-profile-name truncate",
    reason:
      "a person's name beside their avatar, not the page's name; the user " +
      "chose 20px at every width (T-802, question 4)",
  },
  {
    file: "pages/attachment-frame.tsx",
    className: "todou-attachment-frame-name min-w-0 truncate whitespace-nowrap",
    reason:
      "the last crumb of the path in the bar over somebody else's page, as " +
      "large as the crumbs before it (T-1165)",
  },
];

/**
 * What names a page for a screen reader where the page draws no name of its
 * own (T-1165): the list and the board under their toolbars, a page that is
 * one notice. Nothing of it is drawn, so it has no size to drift.
 */
const UNDRAWN = "sr-only";

type PageTitle = { line: number; className: string | null };

/** Every `<h1` in `source`, with its literal `className` if it has one. */
function pageTitles(source: string): PageTitle[] {
  return [...source.matchAll(/<h1\b/g)].map((m) => {
    const at = m.index as number;
    const rest = source.slice(at);
    const end = rest.indexOf(">");
    const tag = end === -1 ? rest : rest.slice(0, end);
    return {
      line: source.slice(0, at).split("\n").length,
      className: /\sclassName="([^"]*)"/.exec(tag)?.[1] ?? null,
    };
  });
}

function inTier(className: string): boolean {
  const tokens = className.split(/\s+/).filter(Boolean);
  const part = PARTS.some((name) => tokens.includes(name));
  return (
    (part || TIER.every((t) => tokens.includes(t))) &&
    !tokens.some(
      (t) =>
        (SIZE.test(t) && (part || t !== "text-title")) ||
        (WEIGHT.test(t) && (part || t !== "font-semibold")),
    )
  );
}

/** `file:line className` for each title neither in the tier nor declared. */
function strays(file: string, source: string): string[] {
  return pageTitles(source)
    .filter(
      ({ className }) =>
        className === null ||
        !(
          inTier(className) ||
          className === UNDRAWN ||
          DECLARED.some((d) => d.file === file && d.className === className)
        ),
    )
    .map(
      ({ line, className }) =>
        `${file}:${line} ${className ?? "(no literal className)"}`,
    );
}

function sources(): Array<{ file: string; text: string }> {
  const out: Array<{ file: string; text: string }> = [];
  const walk = (path: string) => {
    if (statSync(path).isDirectory()) {
      for (const name of readdirSync(path)) walk(join(path, name));
    } else if (path.endsWith(".tsx") && !path.includes(".test.")) {
      out.push({ file: relative(SRC, path), text: readFileSync(path, "utf8") });
    }
  };
  walk(SRC);
  return out;
}

describe("page titles (T-760)", () => {
  it("finds what it exists to find", () => {
    // A guard that cannot fail is no guard: the shapes the card recorded, one
    // that mixes a second size into the tier, and one it cannot read.
    const stale = [
      '<h1 className="text-2xl font-semibold">New issue</h1>',
      '<h1 className="text-xl font-semibold">Inbox</h1>',
      '<h1 className="text-lg">Authorize the CLI</h1>',
      '<h1 className="font-heading text-title font-semibold lg:text-2xl">',
      '<h1 className="font-heading text-title font-semibold font-medium">',
      '<h1 className={clsx("font-heading text-title", bold)}>',
      '<h1 className="todou-page-title lg:text-2xl">',
      '<h1 className="todou-auth-page-title text-lg">',
      '<h1 className="todou-account-header-name font-medium">',
    ].join("\n");
    expect(strays("pages/sample.tsx", stale)).toEqual([
      "pages/sample.tsx:1 text-2xl font-semibold",
      "pages/sample.tsx:2 text-xl font-semibold",
      "pages/sample.tsx:3 text-lg",
      "pages/sample.tsx:4 font-heading text-title font-semibold lg:text-2xl",
      "pages/sample.tsx:5 font-heading text-title font-semibold font-medium",
      "pages/sample.tsx:6 (no literal className)",
      "pages/sample.tsx:7 todou-page-title lg:text-2xl",
      "pages/sample.tsx:8 todou-auth-page-title text-lg",
      "pages/sample.tsx:9 todou-account-header-name font-medium",
    ]);
    // And leaves alone what is in the tier, however it is laid out, along
    // with a declared title in its own file only.
    const fine = [
      '<h1 className="me-2 font-heading text-title font-semibold">Inbox</h1>',
      "<h1",
      '  className="truncate font-heading text-title font-semibold"',
      ">",
      '<h1 className="todou-page-title truncate">Tokens</h1>',
      '<h1 className="todou-auth-page-title">Authorize todou CLI</h1>',
      '<h1 className="todou-account-header-name truncate">Alice</h1>',
      '<h2 className="text-lg font-semibold">Their cards</h2>',
      '<h1 className="todou-issue-title wrap-anywhere">A card</h1>',
    ].join("\n");
    expect(strays("pages/issue-detail.tsx", fine)).toEqual([]);
    expect(strays("pages/search.tsx", fine)).toEqual([
      "pages/search.tsx:9 todou-issue-title wrap-anywhere",
    ]);
  });

  it("reads the source tree", () => {
    // A wrong root would read nothing and pass everything below.
    const titles = sources().flatMap(({ text }) => pageTitles(text));
    expect(titles.length).toBeGreaterThan(0);
  });

  it("puts every h1 in the page-title tier or declares why not", () => {
    expect(sources().flatMap(({ file, text }) => strays(file, text))).toEqual(
      [],
    );
  });

  it.each(PARTS)("draws %s in the tier", async (part) => {
    const look = await todouLook();
    expect(look.of(`h1.${part}`)).toMatchObject(look.words(TIER.join(" ")));
  });

  it.each(["todou-issue-title", "todou-user-profile-name"])(
    "draws %s at the size chosen for it",
    async (part) => {
      const look = await todouLook();
      const { "line-height": _, ...said } = look.words("text-xl font-semibold");
      // An issue's title has a line of its own, tighter for the two it may
      // take (T-1085).
      expect(look.of(`h1.${part}`)).toMatchObject(said);
    },
  );

  // Written by hand, a title is as high as what stands beside it on that page,
  // and moves as the reader goes from one page to the next (T-1182).
  it("draws each page's title in the one row, or in a bar", () => {
    const BARS = [
      "components/inbox/inbox-panel.tsx",
      "pages/insights.tsx",
      "pages/issue-list.tsx",
    ];
    const by = sources()
      .filter(({ text }) => /<h1\s+className="todou-page-title/.test(text))
      .map(({ file }) => file);
    expect(by.sort()).toEqual(
      [...BARS, "components/shared/page-head.tsx"].sort(),
    );
  });

  // Seven of them made the right edge jump from page to page (T-1182). A form
  // is `FORM_WIDTH`, a sample beside its control `SAMPLE_WIDTH`, and a list
  // fills the page; a dialog has a width of its own, with a breakpoint.
  it("gives a settings page no width of its own", () => {
    const widths = sources()
      .filter(({ file }) =>
        /^(?:pages\/(?:.*settings|admin-.*)|components\/(?:settings|admin)\/.*)\.tsx$/.test(
          file,
        ),
      )
      .flatMap(({ file, text }) =>
        // A share of the row a thing stands in is no width of the page's.
        [
          ...text.matchAll(
            /(?<=["\s])max-w-(?!full\b|\d+\/\d+|\[calc\(100%)[\w[\].-]+/g,
          ),
        ].map(([width]) => `${file} ${width}`),
      );
    expect(widths).toEqual([]);
  });

  it("matches each declaration to exactly one h1 in its file", () => {
    const byFile = new Map(sources().map(({ file, text }) => [file, text]));
    const unmatched = DECLARED.filter(({ file, className }) => {
      const text = byFile.get(file);
      return (
        text === undefined ||
        pageTitles(text).filter((t) => t.className === className).length !== 1
      );
    }).map(({ file, className }) => `${file} ${className}`);
    expect(unmatched).toEqual([]);
  });
});

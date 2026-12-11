import { readdirSync, readFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import type { Completion } from "@codemirror/autocomplete";
import { completionRowClass } from "@orz/ui-codemirror/extensions/completion";
import { describe, expect, it } from "vitest";
import { PICKER_ROW } from "../src/components/issue/picker-row.ts";
import {
  faceOptionClass,
  withLabel,
  withStatus,
} from "../src/lib/editor/face-completion.tsx";
import {
  issueOptionClass,
  withIssue,
} from "../src/lib/editor/issue-completion.tsx";
import {
  projectOptionClass,
  withProject,
} from "../src/lib/editor/project-completion.tsx";
import {
  userOptionClass,
  withUser,
} from "../src/lib/editor/user-completion.tsx";

// Anchored on the package directory vitest runs from, not on
// `import.meta.url`: under this setup that is not a `file:` URL.
const SRC = resolve(process.cwd(), "src");

/**
 * A label has one drawing and a status has one drawing (T-715). Twice before,
 * a component was shared but a second way of using it was not ruled out, and
 * the sidebar and the timeline ended up drawing the same label differently.
 *
 * The components themselves take no styling props, so choosing another look
 * through them fails `pnpm typecheck`; the label and status completion pools
 * are typed to carry the entity for the same reason. This test covers what
 * the type checker cannot: drawing one by hand, around the components.
 *
 * Blind spots, stated so nobody mistakes this for a proof:
 * - Only `.tsx` under `src/` is read. A `.ts` helper that returns a style
 *   object built from a colour is not seen.
 * - A name is recognised by the variable holding it (`status`, `s`, `label`,
 *   `l`, `from`, `to`, anything ending in `Status` or `Label`). A status held
 *   in `x` and printed as `{x.name}` is not seen.
 * - A drawing that never reads `.color` and never prints a name — a label
 *   rendered from a hard-coded string — is not seen.
 * - Comments are not stripped, so a comment mentioning `status.color` counts
 *   as a read. That errs loud.
 */

/** The files that own a drawing. Everything they do is the drawing. */
const OWNERS = new Set([
  "components/issue/label-chip.tsx",
  "components/issue/status-pill.tsx",
]);

/**
 * Reads of `.color` that are not drawing a label or a status, with how many
 * each file holds. Exact counts: a new read beside an old one fails, and so
 * does an exception that no longer exists, so this list cannot rot.
 */
const COLOR_EXCEPTIONS: Record<string, { count: number; reason: string }> = {
  "components/insights/status-flow-chart.tsx": {
    count: 2,
    reason: "a status is a series in a chart, coloured as its fill",
  },
  "components/insights/chart-frame.tsx": {
    count: 1,
    reason: "a chart legend's swatch, whatever the series is",
  },
  "components/shared/issue-link.tsx": {
    count: 2,
    reason: "the open/closed glyph of a reference draws the issue, tinted",
  },
  "pages/project-settings.tsx": {
    count: 3,
    reason: "the label editor's draft edits a colour",
  },
  "components/settings/statuses-section.tsx": {
    count: 11,
    reason:
      "the status editor's draft edits a colour, and hands it to StatusPill " +
      "as the open row's preview",
  },
};

/** Uses of the prefix split outside the drawing, with the same exact counts. */
const SPLIT_EXCEPTIONS: Record<string, { count: number; reason: string }> = {
  "components/issue/label-picker.tsx": {
    count: 2,
    reason: "offering `prefix:` + typed text as names to create",
  },
};

const NAME_HOLDER = /^(s|l|st|lbl|from|to|status|label|\w+Status|\w+Label)$/;

type Hit = { file: string; line: number; text: string };

function hits(file: string, source: string, pattern: RegExp): Hit[] {
  const out: Hit[] = [];
  source.split("\n").forEach((text, i) => {
    for (const _ of text.matchAll(pattern)) {
      out.push({ file, line: i + 1, text: text.trim() });
    }
  });
  return out;
}

function colorReads(file: string, source: string): Hit[] {
  return hits(file, source, /\b[A-Za-z_$][\w$]*\??\.color\b/g);
}

/**
 * `{status.name}` as a JSX child — not `name={status.name}`, which hands the
 * name to a prop, and not `${status.name}` inside a string.
 */
function namesAsText(file: string, source: string): Hit[] {
  const out: Hit[] = [];
  source.split("\n").forEach((text, i) => {
    for (const m of text.matchAll(
      /(?<![=$])\{\s*(?:[\w$]+\??\.)*([\w$]+)\??\.name\s*\}/g,
    )) {
      if (NAME_HOLDER.test(m[1] as string)) {
        out.push({ file, line: i + 1, text: text.trim() });
      }
    }
  });
  return out;
}

function prefixSplits(file: string, source: string): Hit[] {
  return hits(file, source, /\b(splitLabelName|groupLabelsByPrefix)\b/g);
}

/**
 * The props each owner component may take: the entity, plus behaviour that
 * changes no pixel of the label itself. A `valueOnly`, `bordered` or
 * `className` is a second drawing waiting for a caller.
 */
const ALLOWED_PROPS: Record<string, string[]> = {
  LabelChip: ["label"],
  LabelChips: ["labels"],
  // `dot` splits the pill rather than restyling it: an issue row opens its
  // byline with `StatusDot` and names the status without one (T-935).
  StatusPill: ["status", "dot"],
  // The dot's cell doubles as a board column's or list group's select-all
  // box (T-732, T-768). `as` and `id` make the name its section's heading,
  // an element and its address with no look of their own (T-797).
  StatusHeading: ["status", "select", "as", "id"],
  // The same cell for one row's box (T-935).
  StatusDot: ["status", "select"],
};

function extraProps(file: string, source: string): Hit[] {
  const out: Hit[] = [];
  for (const m of source.matchAll(/export function (\w+)\(\{([^}]*)\}/g)) {
    const allowed = ALLOWED_PROPS[m[1] as string] ?? [];
    const props = (m[2] as string)
      .split(",")
      .map((p) => p.split("=")[0]?.trim() ?? "")
      .filter((p) => p !== "");
    if (props.some((p) => !allowed.includes(p))) {
      const line = source.slice(0, m.index).split("\n").length;
      out.push({ file, line, text: `${m[1]}(${props.join(",").trim()})` });
    }
  }
  return out;
}

function tsxFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...tsxFiles(path));
    else if (entry.name.endsWith(".tsx")) out.push(path);
  }
  return out;
}

function sources(): Array<{ file: string; source: string }> {
  return tsxFiles(SRC).map((path) => ({
    file: relative(SRC, path),
    source: readFileSync(path, "utf8"),
  }));
}

function countBy(list: Hit[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const hit of list) out[hit.file] = (out[hit.file] ?? 0) + 1;
  return out;
}

const expectedCounts = (exceptions: Record<string, { count: number }>) =>
  Object.fromEntries(Object.entries(exceptions).map(([f, e]) => [f, e.count]));

// Each fixture is a drawing this codebase actually had before T-715, kept
// verbatim, so the scanner is shown to catch the thing it exists for.
const BEFORE = {
  filterBarStatus: `            <>
              <span
                className="size-2 shrink-0 rounded-full"
                style={{ backgroundColor: s.color }}
                aria-hidden
              />
              {s.name}
            </>`,
  pickerSelectedLabel: `              const { prefix } = splitLabelName(label.name);`,
  listGroupHeader: `            style={{ backgroundColor: status.color }}
          <span className="font-medium">{status.name}</span>`,
  blocksClearAt: `              {status.name} or later`,
  labelChipVariants: `export function LabelChip({
  label,
  valueOnly = false,
  bordered = true,
  truncate = false,
  className,
}: {`,
};

describe("the scanner catches the drawings it exists for", () => {
  it("flags a hand-drawn status dot and name", () => {
    expect(colorReads("x.tsx", BEFORE.filterBarStatus)).toHaveLength(1);
    expect(namesAsText("x.tsx", BEFORE.filterBarStatus)).toHaveLength(1);
    expect(colorReads("x.tsx", BEFORE.listGroupHeader)).toHaveLength(1);
    expect(namesAsText("x.tsx", BEFORE.listGroupHeader)).toHaveLength(1);
  });

  it("flags a status name printed as plain text", () => {
    expect(namesAsText("x.tsx", BEFORE.blocksClearAt)).toHaveLength(1);
    expect(namesAsText("x.tsx", "<b>{row.item.status.name}</b>")).toHaveLength(
      1,
    );
  });

  it("flags a hand-split label prefix", () => {
    expect(prefixSplits("x.tsx", BEFORE.pickerSelectedLabel)).toHaveLength(1);
  });

  it("flags a component that grew a styling prop", () => {
    expect(extraProps("x.tsx", BEFORE.labelChipVariants)).toHaveLength(1);
    expect(
      extraProps("x.tsx", "export function StatusPill({ status }: {"),
    ).toHaveLength(0);
    expect(
      extraProps(
        "x.tsx",
        "export function StatusPill({ status, className }: {",
      ),
    ).toHaveLength(1);
  });

  it("leaves names handed to props and strings alone", () => {
    for (const ok of [
      // biome-ignore lint/suspicious/noTemplateCurlyInString: source text the scanner reads
      "aria-label={`delete ${status.name}`}",
      "name={status.name}",
      "<span>{project.name}</span>",
      // biome-ignore lint/suspicious/noTemplateCurlyInString: source text the scanner reads
      "text: `moved ${from.name} → ${to.name}`,",
    ]) {
      expect(namesAsText("x.tsx", ok)).toEqual([]);
    }
  });
});

describe("labels and statuses are drawn only by their components (T-715)", () => {
  const all = sources();
  const others = all.filter(({ file }) => !OWNERS.has(file));

  it("finds the source tree and both owners", () => {
    // An empty scan agrees with every assertion below.
    expect(all.length).toBeGreaterThan(100);
    for (const owner of OWNERS) {
      expect(all.map((s) => s.file)).toContain(owner);
    }
  });

  it("reads .color only in the owners and the listed exceptions", () => {
    const found = others.flatMap((s) => colorReads(s.file, s.source));
    expect(countBy(found), JSON.stringify(found, null, 1)).toEqual(
      expectedCounts(COLOR_EXCEPTIONS),
    );
  });

  it("prints no label or status name as bare text", () => {
    expect(others.flatMap((s) => namesAsText(s.file, s.source))).toEqual([]);
  });

  it("splits label prefixes only in the owner and the listed exceptions", () => {
    const found = others.flatMap((s) => prefixSplits(s.file, s.source));
    expect(countBy(found), JSON.stringify(found, null, 1)).toEqual(
      expectedCounts(SPLIT_EXCEPTIONS),
    );
  });

  it("gives the owner components no styling props", () => {
    const owners = all.filter(({ file }) => OWNERS.has(file));
    expect(owners.flatMap((s) => extraProps(s.file, s.source))).toEqual([]);
    // The six entry points, so a seventh is a decision rather than a drift.
    // The fifth, a board column's colour, was T-915's; the sixth, a row's
    // dot, T-935's.
    const exported = owners.flatMap((s) =>
      [...s.source.matchAll(/export function (\w+)/g)].map((m) => m[1]),
    );
    expect(exported.sort()).toEqual([
      "LabelChip",
      "LabelChips",
      "StatusDot",
      "StatusHeading",
      "StatusPill",
      "statusColumnColor",
    ]);
  });
});

/**
 * A status is offered for choice in one way, at one row height (T-739). The
 * new-issue page once picked its status from a `Select` of its own, whose
 * rows were 4px shorter than the card page's `StatusMenu`; the user chose the
 * shorter row, which `PICKER_ROW` now is, and every status row is held to it.
 *
 * Blind spots, stated so nobody mistakes this for a proof:
 * - A picker is a `.tsx` that draws a `StatusPill` and holds a row. A status
 *   held in some other element than a pill — a bare `<option>` — is not seen,
 *   though the T-715 scan above flags its name printed as text.
 * - Rows are told apart from other tags by name, by `role="option"`, or by
 *   spreading the search box's `QueryBox` row props (`{...option}`). A
 *   hand-built `<div onClick>` list is not a row to this scan.
 * - In the search box a row's height is `QueryBox`'s, not `PICKER_ROW`: its
 *   rows pad 6px where the pickers pad 4px. What holds a status row there to
 *   30px is `IN_ROW`'s 18px slot, which is asserted by text, not measured;
 *   a pill or chip that outgrows the slot is not seen.
 * - A row is recognised as narrow by naming `PICKER_ROW` in its opening tag.
 *   A class placed after it in `cn()` that overrides the height is not seen;
 *   `picker-row-geometry.test.tsx` covers that for the rendered pickers.
 * - Counted per file, not per row: a picker with an exception may skip
 *   `PICKER_ROW` on rows that hold no status, so a wide status row added
 *   there goes unseen only if one of those rows is removed in the same change.
 * - The toolbar's status menus (T-797) are exempt by file: a `PICKER_ROW` row
 *   or a `min-h-` anywhere in such a file fails, but a status row there in
 *   some other element than orz's menu rows is not seen.
 */

/** Opening tags that are a row of a menu, a select or a listbox. */
const ROW_TAG =
  /^(SelectItem|DropdownMenuItem|DropdownMenuCheckboxItem|DropdownMenuRadioItem|CommandItem)$/;

/**
 * Every opening JSX tag in a source, as text, with its line. Braces are
 * counted so that an arrow function in a handler does not end the tag.
 */
function openingTags(source: string): Array<{ line: number; text: string }> {
  const out: Array<{ line: number; text: string }> = [];
  for (const m of source.matchAll(/<([A-Za-z][\w.]*)\b/g)) {
    let depth = 0;
    let quote: string | null = null;
    let end = -1;
    for (let i = (m.index as number) + m[0].length; i < source.length; i++) {
      const c = source[i] as string;
      if (quote !== null) {
        if (c === quote) quote = null;
      } else if (c === '"' || c === "`" || (depth > 0 && c === "'")) {
        quote = c;
      } else if (c === "{") depth++;
      else if (c === "}") depth--;
      else if (c === ">" && depth === 0) {
        end = i;
        break;
      }
    }
    if (end === -1) continue;
    out.push({
      line: source.slice(0, m.index).split("\n").length,
      text: `${m[1]} ${source.slice((m.index as number) + m[0].length, end)}`,
    });
  }
  return out;
}

function rows(file: string, source: string): Hit[] {
  return openingTags(source)
    .filter(
      ({ text }) =>
        ROW_TAG.test(text.split(" ")[0] as string) ||
        /role="option"|\.\.\.optionProps\(|\{\.\.\.option\}/.test(text),
    )
    .map(({ line, text }) => ({ file, line, text: text.trim() }));
}

/**
 * A row is narrow if its opening tag names `PICKER_ROW`, or is one of the
 * search box's `QueryBox` rows, whose pills and chips `IN_ROW` holds to the
 * same 30px — asserted below rather than trusted.
 */
const narrow = (row: Hit) => /PICKER_ROW|\{\.\.\.option\}/.test(row.text);

const isStatusPicker = (file: string, source: string) =>
  /<StatusPill\b/.test(source) && rows(file, source).length > 0;

/**
 * The pickers that offer a status in rows of their own sizing. With the radio
 * menu below, a fifth is a decision, not a drift.
 */
const STATUS_PICKERS = [
  "components/issue/bulk-status-menu.tsx",
  "components/issue/filter-bar.tsx",
  "components/search-box.tsx",
];

/**
 * Pickers whose statuses are orz's radio menu (T-800): every row is a
 * `DropdownMenuRadioItem`, the library's row at the library's height, so a
 * row names no size of its own — no `PICKER_ROW`, no `min-h-`, no `h-`, no
 * `py-` — and the current status is the radio's own mark.
 */
const RADIO_MENU_STATUS_PICKERS = ["components/issue/status-menu.tsx"];

/** Every row of the source is a radio item, and none of them is sized. */
function radioRowsOnly(file: string, source: string): boolean {
  const found = rows(file, source);
  return (
    found.length > 0 &&
    found.every(
      (row) =>
        row.text.startsWith("DropdownMenuRadioItem ") &&
        !/\bPICKER_ROW\b|\b(min-)?h-|\bpy-/.test(row.text),
    )
  );
}

/**
 * Pickers that show a status inside orz's `FilterMenu` (T-798). Their row is
 * the library's, so they must not size it: no `PICKER_ROW`, no `min-h-`.
 */
const FILTER_MENU_STATUS_PICKERS = ["components/issue/ref-picker.tsx"];

const isFilterMenuStatusPicker = (source: string) =>
  /<StatusPill\b/.test(source) && /<FilterMenu\b/.test(source);

const sizesFilterMenuRow = (source: string) =>
  /\bPICKER_ROW\b|\bmin-h-/.test(source);

/**
 * Status pickers whose rows are an orz `ToolbarMenu`'s (T-797): the list's
 * Status filter and the selection's Set status. A menu of the bar's own
 * follows it into the ⋯ as a submenu, its rows the library's, so these must
 * not size them either.
 */
const TOOLBAR_MENU_STATUS_PICKERS = [
  "components/issue/bulk-status-menu.tsx",
  "components/issue/filter-bar.tsx",
];

/** Rows in a status picker that hold no status, with exact counts. */
const WIDE_ROW_EXCEPTIONS: Record<string, { count: number; reason: string }> =
  {};

// Verbatim from before T-739, as the T-715 fixtures above are.
const BEFORE_T739 = {
  newIssueSelect: `                <Select value={statusId} onValueChange={setStatusId}>
                  <SelectTrigger className="w-full">
                    <SelectValue
                      placeholder={defaultStatus?.name ?? "Status"}
                    />
                  </SelectTrigger>
                  <SelectContent>
                    {statuses.data.map((s) => (
                      <SelectItem key={s.id} value={String(s.id)}>
                        <StatusPill status={s} />
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>`,
  searchOption: `const OPTION = "flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-sm";`,
};

describe("the T-739 scanner catches the drawings it exists for", () => {
  it("flags the new-issue page's own status select", () => {
    expect(isStatusPicker("x.tsx", BEFORE_T739.newIssueSelect)).toBe(true);
    const found = rows("x.tsx", BEFORE_T739.newIssueSelect);
    expect(found).toHaveLength(1);
    expect(found.filter((r) => !narrow(r))).toHaveLength(1);
  });

  it("flags a status row that left PICKER_ROW out", () => {
    const found = rows(
      "x.tsx",
      `<DropdownMenuItem key={s.id} className="cursor-pointer" onSelect={() => onStatus(s)}>`,
    );
    expect(found).toHaveLength(1);
    expect(narrow(found[0] as Hit)).toBe(false);
  });

  it("does not end a row's tag at an arrow function", () => {
    const [row] = rows(
      "x.tsx",
      `<DropdownMenuItem onSelect={() => go()} className={cn(PICKER_ROW)}>`,
    );
    expect(row && narrow(row)).toBe(true);
  });

  it("flags a header search option not built from PICKER_ROW", () => {
    expect(BEFORE_T739.searchOption).not.toMatch(
      /const OPTION = cn\([^)]*PICKER_ROW/,
    );
  });
});

describe("the FilterMenu status pickers leave the row to it (T-798)", () => {
  it("tells a FilterMenu picker that sizes its row from one that does not", () => {
    const picker = `<FilterMenu renderRow={(row) => <StatusPill status={row.status} />} />`;
    expect(isFilterMenuStatusPicker(picker)).toBe(true);
    expect(sizesFilterMenuRow(picker)).toBe(false);
    expect(
      sizesFilterMenuRow(`renderRow={(row) => <span className="min-h-8" />}`),
    ).toBe(true);
    expect(sizesFilterMenuRow("className={cn(PICKER_ROW)}")).toBe(true);
  });
});

describe("the radio menu scan catches what it exists for (T-800)", () => {
  it("passes a status menu built from unsized radio items", () => {
    const menu = `<DropdownMenuRadioGroup value={id}>
      {statuses.map((s) => (
        <DropdownMenuRadioItem key={s.id} value={String(s.id)}>
          <StatusPill status={s} />
        </DropdownMenuRadioItem>
      ))}
    </DropdownMenuRadioGroup>`;
    expect(radioRowsOnly("x.tsx", menu)).toBe(true);
  });

  it("flags the menu T-800 replaced: plain items in PICKER_ROW, a hand-drawn check", () => {
    const before = `<DropdownMenuItem
            key={s.id}
            className={cn(PICKER_ROW, "cursor-pointer")}
            onSelect={() => onStatus(s)}
          >
            <StatusPill status={s} />
            <span className="ml-auto w-4 shrink-0">
              {s.id === status.id && <CheckIcon className="size-4" />}
            </span>
          </DropdownMenuItem>`;
    expect(radioRowsOnly("x.tsx", before)).toBe(false);
  });

  it("flags a radio item given a height of its own", () => {
    for (const sized of [
      `<DropdownMenuRadioItem value="1" className={cn(PICKER_ROW)}>`,
      `<DropdownMenuRadioItem value="1" className="min-h-8">`,
      `<DropdownMenuRadioItem value="1" className="py-2">`,
    ]) {
      expect(radioRowsOnly("x.tsx", sized), sized).toBe(false);
    }
  });
});

/**
 * Every property name declared inside `issueRowTheme`'s rules, at any depth,
 * comments dropped. A nested selector counts as a name too, which errs loud.
 */
function issueRowThemeProperties(source: string): string[] {
  const start = source.indexOf(
    "export const issueRowTheme = EditorView.theme({",
  );
  if (start === -1) throw new Error("issueRowTheme not found");
  const text = source.slice(start).replace(/\/\/[^\n]*/g, "");
  let depth = 0;
  let inside = "";
  for (const c of text.slice(text.indexOf("{"))) {
    if (c === "{") depth++;
    else if (c === "}") depth--;
    if (depth === 0) break;
    inside += depth >= 2 && c !== "{" ? c : " ";
  }
  return [...inside.matchAll(/([A-Za-z][\w-]*|"[^"]*")\s*:/g)].map((m) =>
    (m[1] ?? "").replaceAll('"', ""),
  );
}

describe("one status picker, one row height (T-739)", () => {
  const all = sources();

  it("offers a status in a FilterMenu only through the listed pickers, unsized", () => {
    const found = all.filter((s) => isFilterMenuStatusPicker(s.source));
    expect(found.map((s) => s.file)).toEqual(FILTER_MENU_STATUS_PICKERS);
    expect(
      found.filter((s) => sizesFilterMenuRow(s.source)).map((s) => s.file),
    ).toEqual([]);
  });

  it("offers a status only through the listed pickers", () => {
    expect(
      all.filter((s) => isStatusPicker(s.file, s.source)).map((s) => s.file),
    ).toEqual([...STATUS_PICKERS, ...RADIO_MENU_STATUS_PICKERS].sort());
  });

  it("builds the radio menu pickers from unsized radio items only", () => {
    const found = all.filter((s) => RADIO_MENU_STATUS_PICKERS.includes(s.file));
    expect(found.map((s) => s.file)).toEqual(RADIO_MENU_STATUS_PICKERS);
    expect(
      found.filter((s) => !radioRowsOnly(s.file, s.source)).map((s) => s.file),
    ).toEqual([]);
  });

  it("leaves the toolbar's status menus to orz's rows (T-797)", () => {
    const found = all.filter((s) =>
      TOOLBAR_MENU_STATUS_PICKERS.includes(s.file),
    );
    expect(found.map((s) => s.file)).toEqual(TOOLBAR_MENU_STATUS_PICKERS);
    for (const { file, source } of found) {
      expect(/<ToolbarMenu\b/.test(source), file).toBe(true);
      // The row's opening tag, not the file: the filter bar sizes its own
      // bar with a `min-h-`.
      expect(/\bPICKER_ROW\b/.test(source), file).toBe(false);
      expect(
        rows(file, source).filter((row) => /\bmin-h-/.test(row.text)),
        file,
      ).toEqual([]);
    }
  });

  it("holds every row of a status picker to PICKER_ROW", () => {
    const found = all
      .filter(
        (s) =>
          STATUS_PICKERS.includes(s.file) &&
          !TOOLBAR_MENU_STATUS_PICKERS.includes(s.file),
      )
      .flatMap((s) => rows(s.file, s.source).filter((r) => !narrow(r)));
    expect(countBy(found), JSON.stringify(found, null, 1)).toEqual(
      expectedCounts(WIDE_ROW_EXCEPTIONS),
    );
    // An 18px slot between the box's two 6px pads makes a 30px row, and
    // every pill and chip the box draws sits in that slot.
    const search = all.find((s) => s.file === "components/search-box.tsx");
    const source = search?.source ?? "";
    expect(source).toMatch(/const IN_ROW = "[^"]*\bh-4\.5\b/);
    const drawn = source.match(/<(StatusPill|LabelChip)\b/g) ?? [];
    const pulled =
      source.match(
        /<span className=\{IN_ROW\}>\s*<(StatusPill|LabelChip)\b/g,
      ) ?? [];
    expect(drawn.length).toBeGreaterThan(0);
    expect(pulled).toHaveLength(drawn.length);
  });

  it("keeps PICKER_ROW the narrow row the user chose", () => {
    // 30px, held there by `min-h-7.5`: the status inside has had no box of
    // its own since T-798. The 34px row the card page had is the one T-739
    // retired.
    expect(PICKER_ROW.split(" ")).toEqual(
      expect.arrayContaining(["min-h-7.5", "py-1"]),
    );
    expect(
      all.flatMap((s) => hits(s.file, s.source, /\bmin-h-8\.5\b/g)),
    ).toEqual([]);
  });

  it("draws the editor's status, label, person, project and card rows as orz's rows", () => {
    // The completion panel's rows are @orz/ui-codemirror's (T-805): their
    // height and the place of a drawn part come with its row classes, which
    // only a row tagged with one of them gets.
    const person = withUser(
      { label: "alice" },
      {
        id: 2,
        login: "alice",
        display_name: "Alice",
        kind: "human",
        avatar_url: null,
      },
    );
    const project = withProject(
      { label: "mirror" },
      { slug: "mirror", name: "Mirror", prefix: null, icon_url: null },
    );
    const status = withStatus(
      { label: "Todo" },
      { name: "Todo", color: "#6b7280" },
    );
    const label = withLabel(
      { label: "bug" },
      { id: 1, name: "bug", color: "red" },
    );
    const card = withIssue(
      { label: "T-1" },
      {
        title: "First",
        body_preview: null,
        status: {
          id: 1,
          name: "Todo",
          category: "open",
          color: "#6b7280",
          position: 0,
          is_default: true,
        },
      },
    );
    const rowClass = (completion: Completion) =>
      userOptionClass(completion) ||
      projectOptionClass(completion) ||
      faceOptionClass(completion) ||
      issueOptionClass(completion);
    expect([person, project, status, label].map(rowClass)).toEqual([
      completionRowClass.drawn,
      completionRowClass.drawn,
      completionRowClass.face,
      completionRowClass.face,
    ]);
    // A card's row carries classes of its own beside orz's, for its colours.
    expect(rowClass(card).split(" ")).toContain(completionRowClass.icon);
    expect(rowClass({ label: "T-1" })).toBe("");
  });

  it("leaves a card row's height and parts to orz (T-747)", () => {
    // Blind spot: only the `issueRowTheme` block is read. A height or a
    // part's place given to a card's row anywhere else is not seen here;
    // the browser measurements on T-747 cover that.
    const source = readFileSync(
      join(SRC, "lib/editor/issue-completion.tsx"),
      "utf8",
    );
    // The one width is the ref column every card row shares (T-879): it
    // moves where the title starts and nothing about the row's height.
    expect(issueRowThemeProperties(source)).toEqual([
      "color",
      "minWidth",
      "color",
      "color",
    ]);
    const grown = source.replace(
      'color: "inherit",',
      'color: "inherit",\n    minHeight: "2rem",',
    );
    expect(grown).not.toBe(source);
    expect(issueRowThemeProperties(grown)).toContain("minHeight");
  });
});

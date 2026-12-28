import { readdirSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { CAPITALS_FIELD, VERBATIM_FIELD } from "../src/lib/composed-input.ts";

/**
 * Every one-line field either takes something spelled one way, a login or a
 * label, and tells a phone's keyboard so, or takes words and is listed here
 * (T-1261). A login typed on an iPhone began with a capital, and was changed
 * into a word the keyboard knew as the form was sent.
 *
 * This reads the source as text, so `vitest related` never lists it: run it
 * after touching `src/`.
 *
 * What it cannot see: the fields inside orz's own components, whose searches
 * say the same for themselves, a `Textarea`, and an editor.
 */
const SRC = resolve(process.cwd(), "src");

/** The fields that take words or no text at all, and what they take. */
const WORDS: Record<string, string> = {
  "components/admin/account-edit-dialog.tsx admin-user-edit-display":
    "a person's name",
  "components/create-project-dialog.tsx project-name": "a project's name",
  "components/issue/staged-files.tsx type=file": "files",
  "components/macros/macro-dialog.tsx name": "a macro's name",
  "components/macros/macro-dialog.tsx title": "a card's title",
  "components/settings/statuses-section.tsx ${id}-name": "a status's name",
  "pages/admin-branding.tsx name": "the site's name",
  "pages/agent-settings.tsx agent-edit-display": "an agent's name",
  "pages/agents-settings.tsx agent-display": "an agent's name",
  "pages/insights.tsx type=date": "a day",
  "pages/issue-detail.tsx Title": "a card's title",
  "pages/new-issue.tsx new-issue-title": "a card's title",
  "pages/profile-settings.tsx profile-display": "a person's name",
  "pages/project-settings.tsx project-settings-name": "a project's name",
};

/**
 * Each `<Input …/>` of a file: its name, by its type where that is no text,
 * its id, its label or what the server calls it, and whether it takes what is typed as it is. A tag ends
 * at the first `/>` after it: nothing inside one here draws an element.
 */
function fields(file: string, source: string) {
  return source
    .split(/<[Ii]nput(?=\s)/)
    .slice(1)
    .map((rest) => {
      const tag = rest.slice(0, rest.indexOf("/>"));
      const type = /\btype="(file|date)"/.exec(tag);
      const named =
        /\b(?:id|aria-label)=(?:"([^"]*)"|\{`([^`]*)`|\{(\w+))/.exec(tag) ??
        /\brefused\.box\("(\w+)"\)/.exec(tag);
      const name = type
        ? `type=${type[1]}`
        : (named?.slice(1).find((part) => part !== undefined) ?? "?");
      return {
        field: `${file} ${name}`,
        verbatim: /\{\.\.\.(?:VERBATIM|CAPITALS)_FIELD\}/.test(tag),
      };
    });
}

const all = readdirSync(SRC, { recursive: true, encoding: "utf8" })
  .filter((file) => file.endsWith(".tsx"))
  .sort()
  .flatMap((file) => fields(file, readFileSync(join(SRC, file), "utf8")));

describe("what a phone's keyboard is told of a field (T-1261)", () => {
  it("tells it not to capitalize, correct or complete", () => {
    expect(VERBATIM_FIELD).toEqual({
      autoCapitalize: "none",
      autoComplete: "off",
      autoCorrect: "off",
      spellCheck: false,
    });
    expect(CAPITALS_FIELD).toEqual({
      ...VERBATIM_FIELD,
      autoCapitalize: "characters",
    });
  });

  it("finds a field, and what it says", () => {
    const source = `
      <Input id="agent-login" {...VERBATIM_FIELD} onChange={(e) => set(e)} />
      <Input id={inputId} value={name} />
      <input type="file" id="x" />`;
    expect(fields("x.tsx", source)).toEqual([
      { field: "x.tsx agent-login", verbatim: true },
      { field: "x.tsx inputId", verbatim: false },
      { field: "x.tsx type=file", verbatim: false },
    ]);
  });

  it("says so of every field but those that take words", () => {
    expect(all.length).toBeGreaterThan(25);
    const words = all.filter(({ verbatim }) => !verbatim);
    expect([...new Set(words.map(({ field }) => field))].sort()).toEqual(
      Object.keys(WORDS).sort(),
    );
  });
});

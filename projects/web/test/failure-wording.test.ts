import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * Whatever failed, a load (T-758) or an action (T-859), says "Couldn't …".
 *
 * Nobody had chosen, so the verbs grew up side by side: "Could not",
 * "Failed to", "Couldn't", and for actions "Muting failed" and bare server
 * words besides. The user picked `Couldn't`, the verb @orz/ui writes into its
 * own failures and every guideline example, so every failure speaks in one
 * voice.
 *
 * Two checks, because neither covers the other:
 * - No line in `src` says "Could not", "Failed to" or "Unable to". This is
 *   what holds the lines under forms, which are plain JSX.
 * - `toast.error` is called only by `toastFailure`, whose message is typed
 *   `Couldn't …`: the type, not this file, holds each toast to the verb.
 *
 * This reads the source as text, so no module graph reaches it and
 * `vitest related` never lists it: run it on purpose after touching `src/`.
 *
 * What it cannot see: a failure worded around some other verb outside a
 * toast (the search page's "Search failed" was one, "Sign-in failed" another),
 * and strings inside @orz packages, which the screen tests pin where todou
 * shows them — the pagination tests hold `LoadMoreFailure` to
 * "Couldn't load more.".
 */
const SRC = resolve(process.cwd(), "src");
const OTHER_VERB = /\b(?:Could not|Failed to|Unable to)\b/;
const RAW_TOAST = /\btoast\.error\(/;

/**
 * Where `toast.error` may be called directly. Each entry says why; adding one
 * is a decision, not a fix for a red run.
 */
const RAW_TOAST_ALLOWED: Record<string, string> = {
  "lib/failure-toast.ts": "toastFailure itself",
  "components/shared/agent-badge.tsx":
    "@orz/ui's own copy failure, word for word, so todou's copy buttons fail alike",
};

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sources(path);
    return /\.tsx?$/.test(name) ? [path] : [];
  });
}

function linesMatching(files: string[], pattern: RegExp): string[] {
  return files.flatMap((file) =>
    readFileSync(file, "utf8")
      .split("\n")
      .flatMap((line, index) =>
        pattern.test(line)
          ? [`${relative(SRC, file)}:${index + 1}: ${line.trim()}`]
          : [],
      ),
  );
}

describe("failure wording", () => {
  const files = sources(SRC);

  it("reads the source tree", () => {
    // An empty walk would pass the checks below without reading anything.
    expect(files.length).toBeGreaterThan(100);
  });

  it("tells the other verbs from the chosen one", () => {
    // The pattern is the whole check, so it is checked against the shapes
    // that used to ship, and against the one that replaced them.
    for (const old of [
      'message="Could not load the issues"',
      "message={`Failed to load timeline: …`}",
      "Could not reach the server",
      "toast.error(`Could not move issue: …`);",
      "Failed to send: {entry.comment.body}",
      "Unable to save",
    ]) {
      expect(OTHER_VERB.test(old), old).toBe(true);
    }
    expect(OTHER_VERB.test('message="Couldn\'t load the issues"')).toBe(false);
    expect(OTHER_VERB.test("Couldn't move the issue")).toBe(false);
  });

  it("finds no failure worded with another verb", () => {
    expect(linesMatching(files, OTHER_VERB)).toEqual([]);
  });

  it("tells a direct toast.error from one through toastFailure", () => {
    expect(
      RAW_TOAST.test("onError: (error) => toast.error(error.message),"),
    ).toBe(true);
    expect(
      RAW_TOAST.test('toastFailure("Couldn\'t move the issue", error);'),
    ).toBe(false);
  });

  it("sends every failure toast through toastFailure", () => {
    const direct = linesMatching(files, RAW_TOAST).filter(
      (hit) => !(hit.split(":")[0] in RAW_TOAST_ALLOWED),
    );
    expect(direct).toEqual([]);
  });

  it("allows no file that has stopped calling toast.error", () => {
    // A stale entry would quietly let the next direct call in that file pass.
    for (const file of Object.keys(RAW_TOAST_ALLOWED)) {
      const text = readFileSync(join(SRC, file), "utf8");
      expect(RAW_TOAST.test(text), file).toBe(true);
    }
  });
});

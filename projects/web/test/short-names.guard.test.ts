import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parseSync, transformWithOxc } from "vite";
import { expect, it } from "vitest";
import {
  classNames,
  longNames,
  shortenScript,
  whatOf,
} from "../vite/short-names.ts";

/**
 * What a production build of `src` would fail on, found without one: a string
 * that opens with `todou-` and is neither a class nor known to be something
 * else, and a class put together from pieces. See vite/short-names.ts.
 *
 * The source is read as text, so `vitest related` never lists this file: run
 * it after touching `src/`.
 */
const SRC = resolve(process.cwd(), "src");
const names = classNames(SRC);

async function problemsOf(file: string, source: string): Promise<string[]> {
  const { code } = await transformWithOxc(source, file, { sourcemap: false });
  const { program, comments } = parseSync("a.js", code);
  let bare = code;
  for (const { start, end } of comments)
    bare = bare.slice(0, start) + " ".repeat(end - start) + bare.slice(end);
  try {
    return longNames(shortenScript(bare, program, names) ?? bare, names).map(
      (name) => whatOf(name, names),
    );
  } catch (error) {
    return [(error as Error).message];
  }
}

it("finds every todou- string of the source to be a class or a known name", async () => {
  expect(names.size).toBeGreaterThan(800);
  const files = readdirSync(SRC, { recursive: true, encoding: "utf8" }).filter(
    (file) => /\.tsx?$/.test(file),
  );
  const problems = await Promise.all(
    files.map(async (file) => {
      const source = readFileSync(resolve(SRC, file), "utf8");
      if (!/(?:todou|spec|diff)-/.test(source)) return [];
      return (await problemsOf(file, source)).map((what) => `${file}: ${what}`);
    }),
  );
  expect(problems.flat()).toEqual([]);
});

it.each([
  [`localStorage.getItem("todou-new-key")`, "todou-new-key: no stylesheet"],
  [`f(\`todou-composer--\${x}\`)`, "todou-composer--: a class put together"],
  [`f(/todou-composer/)`, "todou-composer: still the long name"],
])("would say so of %s", async (source, problem) => {
  expect(await problemsOf("a.tsx", source)).toEqual([
    expect.stringContaining(problem),
  ]);
});

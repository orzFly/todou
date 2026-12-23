import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const SRC = fileURLToPath(new URL("../src", import.meta.url));

/**
 * The files that may take the global `fetch` themselves. Nothing below it ends
 * a request the server never answers: Node waits five minutes, and the
 * single-file build forever (T-1064).
 */
const MAY_FETCH: Record<string, string> = {
  "api-command.ts": "serverFetch, which puts the limits around it",
  "commands/upgrade.ts": "the probes, each with a signal that ends it",
};

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sources(path);
    return entry.name.endsWith(".ts") ? [path] : [];
  });
}

/** The code of each file: prose about `fetch` is not a use of it. */
const files = sources(SRC)
  // The omp and pi extensions run inside those programs, on their runtimes.
  .filter((path) => !relative(SRC, path).startsWith("integrations"))
  .map((path) => ({
    name: relative(SRC, path).replaceAll("\\", "/"),
    code: readFileSync(path, "utf8")
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/(^|\s)\/\/.*$/gm, "$1"),
  }));

describe("requests that nothing would end", () => {
  it("takes the global fetch only in the files listed here", () => {
    const takes = files
      .filter(({ code }) =>
        /(?<!typeof |[\w.#"'`-])fetch(?![\w:?"'`-])/.test(code),
      )
      .map(({ name }) => name)
      .sort();
    expect(takes).toEqual(Object.keys(MAY_FETCH));
  });

  it("gives every client a fetch of its own", () => {
    const without = files.flatMap(({ name, code }) =>
      [...code.matchAll(/new TodouClient\(\{([\s\S]*?)\n\s*\}\)/g)]
        .filter(([, options]) => !/^\s*fetch[:,]/m.test(options as string))
        .map(() => name),
    );
    const clients = files.flatMap(({ code }) => [
      ...code.matchAll(/new TodouClient\(/g),
    ]);
    expect(clients.length).toBeGreaterThan(0);
    expect(without).toEqual([]);
  });

  it("ends every probe of an upgrade by itself", () => {
    const sourcesFile = files.find(({ name }) => name === "upgrade/sources.ts");
    const code = sourcesFile?.code ?? "";
    const calls = [...code.matchAll(/await fetchImpl\(([\s\S]*?)\n\s*\}\);/g)];
    expect(calls.length).toBe([...code.matchAll(/fetchImpl\(/g)].length);
    for (const [call] of calls) expect(call).toMatch(/signal: AbortSignal\./);
  });
});

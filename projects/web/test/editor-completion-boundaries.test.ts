import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

// A source-text guard for this directory's current style: standalone comments,
// static ESM declarations, unaliased named imports and direct panel calls.
// This is not a TypeScript parser or a transitive dependency analysis. Indirect
// calls, dynamic module forwarding and other source layouts need a new guard.
function readSource(relative: string): string {
  return readFileSync(new URL(relative, import.meta.url), "utf8")
    .replace(/^[\t ]*\/\*[\s\S]*?\*\//gm, "")
    .replace(/^[\t ]*\/\/.*$/gm, "");
}

function declarations(source: string) {
  return Array.from(
    source.matchAll(
      /^[\t ]*(import|export)\s+(?:([^;"']*?)\s+from\s+)?["']([^"'\r\n]+)["']\s*;?/gm,
    ),
    (match) => ({
      kind: match[1],
      clause: match[2]?.trim() ?? "",
      module: match[3],
    }),
  );
}

function namedMembers(clause: string): string[] {
  // Fail on namespace/default imports instead of silently missing their calls.
  expect(clause).toMatch(/^(?:type\s+)?\{[\s\S]*\}$/);
  return clause
    .replace(/^(?:type\s+)?\{/, "")
    .replace(/\}$/, "")
    .split(",")
    .map((name) => name.trim())
    .filter(Boolean);
}

const shared = readSource("../src/lib/ref-completion.ts");
const adapter = readSource("../src/lib/editor/ref-completion.ts");
const sourceFiles = readdirSync(resolve(process.cwd(), "src"), {
  recursive: true,
  encoding: "utf8",
})
  .filter((name) => /\.tsx?$/.test(name))
  .map((name) => ({ name, source: readSource(`../src/${name}`) }));

/**
 * Where a file builds a completion panel of its own rather than through
 * orz's `completionWith`: an `autocompletion` import or call.
 */
function ownPanels(files: Array<{ name: string; source: string }>): string[] {
  return files.flatMap(({ name, source }) => {
    const imported = declarations(source)
      .filter((entry) => entry.module === "@codemirror/autocomplete")
      .some((entry) =>
        /\bautocompletion\b/.test(entry.clause.replace(/^type\s+/, "")),
      );
    const called = /\bautocompletion\s*\(/.test(source);
    return imported || called ? [name] : [];
  });
}

function editorCompletionBody(): { parameter: string; body: string } {
  const match =
    /^export function editorCompletion\s*\(\s*(\w+)\s*:[^{]*\{([\s\S]*?)^\}/m.exec(
      adapter,
    );
  if (!match?.[1] || !match[2]) {
    throw new Error("editorCompletion must declare caller sources and a body");
  }
  return { parameter: match[1], body: match[2] };
}

// File reads are invisible to related-test selection; run this file explicitly.
describe("editor completion boundaries", () => {
  it("keeps shared reference imports and re-exports in the domain layer", () => {
    const dependencies = declarations(shared);
    expect(dependencies.length).toBeGreaterThan(0);
    expect(
      dependencies.filter((entry) => entry.module !== "@todou/shared"),
    ).toEqual([]);
    // Every line-start import must be understood, including type-only imports.
    expect(
      dependencies.filter((entry) => entry.kind === "import"),
    ).toHaveLength(Array.from(shared.matchAll(/^[\t ]*import\b/gm)).length);
    // Dynamic imports, import types and CommonJS require are outside this layer.
    expect(shared).not.toMatch(/\b(?:import|require)\s*\(/);
  });

  // A second `autocompletion()` on a surface is a second panel competing for
  // the same keys, and one built here would draw its rows apart from orz's.
  it("builds no completion panel of its own", () => {
    expect(sourceFiles.length).toBeGreaterThan(0);
    expect(ownPanels(sourceFiles)).toEqual([]);
  });

  it("would catch a panel built outside orz's completionWith", () => {
    const planted = [
      ...sourceFiles,
      {
        name: "lib/editor/planted.ts",
        source:
          'import { autocompletion } from "@codemirror/autocomplete";\n' +
          "export const panel = autocompletion({ override: [] });\n",
      },
    ];
    expect(ownPanels(planted)).toEqual(["lib/editor/planted.ts"]);
  });

  it("hands the caller's sources to orz's completionWith", () => {
    const orz = declarations(adapter).find(
      (entry) => entry.module === "@orz/ui-codemirror/extensions/completion",
    );
    expect(namedMembers(orz?.clause ?? "{}")).toContain("completionWith");
    const { parameter, body } = editorCompletionBody();
    expect(
      Array.from(
        body.matchAll(
          new RegExp(`\\bcompletionWith\\s*\\(\\s*${parameter}\\b`, "g"),
        ),
      ),
    ).toHaveLength(1);
  });
});

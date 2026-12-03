import { readFileSync, realpathSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const EXACT = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;

// The CLI warns that a diagram fails exactly when @orz/ui-mermaid would show
// its source instead of drawing it, and that holds only while both run the
// same pele. Lives here rather than in projects/cli because an @orz/*
// upgrade, the change that moves the web's pele, runs this package's tests.
function pelePinProblems(
  cliPin: string | undefined,
  webPele: string,
): string[] {
  const fix = `run: pnpm --filter @todou/cli add --save-exact pele@${webPele}`;
  if (cliPin === undefined) {
    return [`projects/cli does not depend on pele; ${fix}`];
  }
  if (!EXACT.test(cliPin)) {
    return [`projects/cli: pele "${cliPin}" is not an exact version; ${fix}`];
  }
  if (cliPin !== webPele) {
    return [
      `projects/cli pins pele ${cliPin}, @orz/ui-mermaid uses ${webPele}; ${fix}`,
    ];
  }
  return [];
}

// Not `import.meta.url`: under this setup that is not a `file:` URL.
const projects = resolve(process.cwd(), "..");

/** The pele @orz/ui-mermaid itself resolves, not one hoisted near the web. */
function webPele(): string {
  const uiMermaid = realpathSync(
    join(projects, "web/node_modules/@orz/ui-mermaid/package.json"),
  );
  const manifest = createRequire(uiMermaid).resolve("pele/package.json");
  return JSON.parse(readFileSync(manifest, "utf8")).version;
}

const cliPin: string | undefined = JSON.parse(
  readFileSync(join(projects, "cli/package.json"), "utf8"),
).dependencies?.pele;

describe("the CLI's pele", () => {
  it("is the one @orz/ui-mermaid draws with", () => {
    expect(pelePinProblems(cliPin, webPele())).toEqual([]);
  });

  const version = webPele();

  it("reports another version with the command that re-pins it", () => {
    expect(pelePinProblems("1.0.0", version)).toEqual([
      `projects/cli pins pele 1.0.0, @orz/ui-mermaid uses ${version}; run: pnpm --filter @todou/cli add --save-exact pele@${version}`,
    ]);
  });

  it("reports a range, even one the right version satisfies", () => {
    expect(pelePinProblems(`^${version}`, version)).toEqual([
      expect.stringMatching(/is not an exact version; run: pnpm/),
    ]);
  });

  it("reports a CLI without pele", () => {
    expect(pelePinProblems(undefined, version)).toEqual([
      expect.stringMatching(/does not depend on pele; run: pnpm/),
    ]);
  });
});

import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { skinAddresses, themePaintGuard } from "../vite.config.ts";

const INDEX = readFileSync(resolve(process.cwd(), "index.html"), "utf8");

const LUNA = "src/skins/luna-desk/skin.css";
const built = (from: string) => ({ type: "asset", originalFileNames: [from] });

function transform(
  html: string,
  path = "/index.html",
  bundle?: Record<string, object>,
): string {
  const hook = themePaintGuard().transformIndexHtml as (
    html: string,
    ctx: { path: string; bundle?: Record<string, object> },
  ) => string;
  return hook(html, { path, bundle });
}

const inlineScripts = (html: string) =>
  [...html.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/g)].map(
    (m) => ({ body: m[1] as string, at: m.index as number }),
  );

describe("theme paint guard", () => {
  it("puts one guard into index.html, after <meta charset>", () => {
    const html = transform(INDEX);
    const guards = inlineScripts(html).filter((s) =>
      s.body.includes('"todou-theme-paint"'),
    );
    expect(guards).toHaveLength(1);
    const charset = html.search(/<meta charset=/i);
    expect(charset).toBeGreaterThanOrEqual(0);
    expect(guards[0]?.at).toBeGreaterThan(charset);
    expect(html).not.toContain("<!-- theme-paint-guard -->");
  });

  it("refuses a page with no placeholder rather than dropping the guard", () => {
    const bare = INDEX.replace("<!-- theme-paint-guard -->", "");
    expect(() => transform(bare)).toThrow(/theme-paint-guard/);
  });

  it("waits for this build's stylesheet of a skin, not the last one loaded", () => {
    const html = transform(INDEX, "/index.html", {
      "assets/skin-NEW.css": built(LUNA),
      "assets/index-A.css": built("src/styles.css"),
    });
    expect(html).toContain('"luna-desk":"/assets/skin-NEW.css"');
    // Dev has no bundle, and serves the file where the store says it is.
    expect(transform(INDEX)).not.toContain("/assets/skin-");
  });

  it("fails a build that has a skin's stylesheet nowhere, or twice", () => {
    expect(() => skinAddresses({})).toThrow(LUNA);
    expect(() =>
      skinAddresses({ "a.css": built(LUNA), "b.css": built(LUNA) }),
    ).toThrow("2 files");
  });

  it("leaves the browser fixtures' own pages alone", () => {
    const fixture = "<!doctype html><html><head></head><body></body></html>";
    expect(transform(fixture, "/test/browser/user-baseline.html")).toBe(
      fixture,
    );
  });
});

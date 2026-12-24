import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { layerStatement } from "@orz/ui/vite";
import { compile, optimize } from "@tailwindcss/node";
import type { HtmlTagDescriptor, Plugin, PluginOption } from "vite";
import { describe, expect, it } from "vitest";
import { plugins } from "../vite.config.ts";
import { partLayers } from "./look-css.ts";

const INDEX = readFileSync(resolve(process.cwd(), "index.html"), "utf8");

function flat(options: PluginOption[]): Plugin[] {
  return options.flatMap((option) =>
    Array.isArray(option)
      ? flat(option)
      : option && typeof option === "object" && "name" in option
        ? [option]
        : [],
  );
}

describe("layer order", () => {
  it("states orz's layers at the top of <head>, keeping <meta charset> in the first 1024 bytes", () => {
    const plugin = flat(plugins()).find((p) => p.name === "orz");
    expect(plugin).toBeDefined();
    const hook = plugin?.transformIndexHtml as () => HtmlTagDescriptor[];
    expect(hook()).toEqual([
      { tag: "style", children: layerStatement(), injectTo: "head-prepend" },
    ]);

    const html = INDEX.replace(
      /<head>/i,
      (head) => `${head}<style>${layerStatement()}</style>`,
    );
    const charset = html.search(/<meta charset=/i);
    expect(charset).toBeGreaterThan(html.indexOf(layerStatement()));
    expect(charset).toBeLessThan(1024);
  });

  // A build gathers the blocks of a layer in one place, which nothing that
  // reads what Tailwind writes can see: `todouLook` answered right while the
  // page was drawn wrong (T-1077).
  it("keeps `context` over `default` in a build, whichever sublayer the first sheet opens with", async () => {
    const src = resolve(process.cwd(), "src");
    const index = readFileSync(resolve(src, "css/index.css"), "utf8");
    const first = index.indexOf("@import");
    const sheets =
      index.slice(0, first) +
      "@layer components { @layer context { .first { color: red } } }\n" +
      index.slice(first).replaceAll('"./', '"./css/');
    const styles = readFileSync(resolve(src, "styles.css"), "utf8");
    const whole = styles.replace('@import "./css/index.css";', sheets);
    expect(whole).toContain(".first");
    const compiled = await compile(whole, { base: src, onDependency() {} });
    const built = optimize(compiled.build([]), { minify: true }).code;
    expect(built).toContain(".first");
    expect(partLayers(built)).toEqual(["default", "context"]);
  });
});

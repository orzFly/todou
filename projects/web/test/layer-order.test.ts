import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { layerStatement } from "@orz/ui/vite";
import type { HtmlTagDescriptor, Plugin, PluginOption } from "vite";
import { describe, expect, it } from "vitest";
import { plugins } from "../vite.config.ts";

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
});

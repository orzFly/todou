import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { layerStatement } from "@orz/ui/vite";
import { compile } from "@tailwindcss/node";
import postcss, {
  type AtRule,
  type ChildNode,
  type Node,
  type Root,
} from "postcss";

/**
 * The app's stylesheet as Tailwind compiles it, taken apart into rules. The
 * one place that does it: `look-on-tags.guard.test.ts` sorts classes by the
 * properties it finds here, `todou-look.ts` works out which declaration wins,
 * and `scripts/look-compare` tells the rules of `src/css/` from the rest.
 *
 * Node runs this file as it is for that script, so it holds no syntax that
 * has to be compiled away and imports by relative path.
 *
 * `web` is always the package's directory, `projects/web`.
 */

export type Condition = {
  kind: "media" | "container" | "supports";
  query: string;
};

export type Declared = { prop: string; value: string; important: boolean };

export type FlatRule = {
  /** The cascade layer's full name, `components.default`; `""` for none. */
  layer: string;
  /** Every condition around it, outermost first. */
  conditions: Condition[];
  /** Nesting resolved; a list stays a list. */
  selector: string;
  declarations: Declared[];
};

export type StyleSheet = {
  rules: FlatRule[];
  /** Every layer's full name, the weakest first. A sublayer follows its parent. */
  layers: string[];
  /** What each registered custom property starts from; `null` for nothing. */
  initial: Map<string, string | null>;
};

/**
 * Throws unless `index`, the text of `index.css`, imports each of `modules`
 * once, in their order. Every branch that adds a sheet edits that list, and a
 * line lost in a merge takes a part's whole look out of the app while the
 * sheet still lies in the directory.
 */
export function checkImports(index: string, modules: readonly string[]): void {
  const wanted = modules.map((module) => `"./${module}.css"`);
  const found = postcss
    .parse(index)
    .nodes.flatMap((node) =>
      node.type === "atrule" && node.name === "import" ? [node.params] : [],
    );
  if (found.join("\n") === wanted.join("\n")) return;
  const lost = wanted.filter((sheet) => !found.includes(sheet));
  const odd = found.filter(
    (sheet, i) => !wanted.includes(sheet) || found.indexOf(sheet) !== i,
  );
  throw new Error(
    [
      "src/css/index.css has to import every sheet beside it once, by name",
      ...lost.map((sheet) => `not imported: ${sheet}`),
      ...odd.map((sheet) => `no such sheet, or imported twice: ${sheet}`),
      ...(lost.length + odd.length === 0
        ? [`the order is ${wanted.join(" ")}`]
        : []),
    ].join("\n"),
  );
}

/**
 * Each sheet of `src/css/`, by its file name, `index.css` left out. Throws
 * where the app does not draw with all of them (`checkImports`).
 */
export function sheetFiles(web: string): Map<string, string> {
  const dir = join(web, "src/css");
  const modules = readdirSync(dir)
    .filter((name) => name.endsWith(".css") && name !== "index.css")
    .map((name) => name.slice(0, -".css".length))
    .sort();
  checkImports(readFileSync(join(dir, "index.css"), "utf8"), modules);
  return new Map(
    modules.map((module) => [
      `${module}.css`,
      readFileSync(join(dir, `${module}.css`), "utf8"),
    ]),
  );
}

export type Compiler = {
  /**
   * The stylesheet with a utility for each of `words` that Tailwind knows,
   * besides those asked for before: a word once asked for stays.
   */
  build: (words: Iterable<string>) => Root;
};

/**
 * `src/styles.css` and all it imports, with `extra` written after it, under
 * the order of layers that orz's Vite plugin states ahead of every sheet.
 */
export async function stylesCompiler(
  web: string,
  extra = "",
): Promise<Compiler> {
  const src = join(web, "src");
  const compiled = await compile(
    `${readFileSync(join(src, "styles.css"), "utf8")}\n${extra}`,
    { base: src, onDependency() {} },
  );
  return {
    build: (words) =>
      postcss.parse(`${layerStatement()}\n${compiled.build([...words])}`),
  };
}

/** Splits at top-level commas, or at whatever `at` matches. */
export function splitTop(text: string, at = /,/): string[] {
  const parts = [""];
  let depth = 0;
  let quote = "";
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (c === "\\") {
      parts[parts.length - 1] += c + (text[++i] ?? "");
      continue;
    }
    if (quote) quote = c === quote ? "" : quote;
    else if (c === '"' || c === "'") quote = c;
    else if ("([{".includes(c)) depth++;
    else if (")]}".includes(c)) depth--;
    else if (depth === 0 && at.test(c)) {
      parts.push("");
      continue;
    }
    parts[parts.length - 1] += c;
  }
  return parts.map((part) => part.trim()).filter((part) => part !== "");
}

/** `inner` as nested in a rule whose selector is `outer`. */
function nest(outer: string, inner: string): string {
  return splitTop(inner)
    .map((part) => {
      // Pasted in, a lone selector that opens the inner one means the same as
      // `:is()` of it, and reads as the rule was written.
      const plain = splitTop(outer).length === 1;
      if (!part.includes("&"))
        return `${plain ? outer : `:is(${outer})`} ${part}`;
      const compound = plain && splitTop(outer, /[\s>+~]/).length === 1;
      return part.replaceAll("&", (_, at: number) =>
        compound || (plain && at === 0) ? outer : `:is(${outer})`,
      );
    })
    .join(", ");
}

/** The rules of a stylesheet in the order they stand, and its layers in theirs. */
export function flatten(root: Root): StyleSheet {
  const rules: FlatRule[] = [];
  const initial: StyleSheet["initial"] = new Map();
  const tree = new Map<string, string[]>([["", []]]);
  const layerAt = (parent: string, name: string) => {
    let full = parent;
    for (const step of name.trim().split(".")) {
      const next = full === "" ? step : `${full}.${step}`;
      if (!tree.has(next)) {
        tree.set(next, []);
        tree.get(full)?.push(next);
      }
      full = next;
    }
    return full;
  };

  const walk = (
    nodes: ChildNode[],
    at: Pick<FlatRule, "layer" | "conditions"> & { selector: string | null },
  ) => {
    // A rule's own declarations, cut where a nested rule stands between two of
    // them: the later ones come after it in the cascade.
    let run: Declared[] = [];
    const flush = () => {
      if (run.length > 0 && at.selector !== null) {
        rules.push({
          layer: at.layer,
          conditions: at.conditions,
          selector: at.selector,
          declarations: run,
        });
      }
      run = [];
    };
    for (const node of nodes) {
      if (node.type === "decl") {
        run.push({
          prop: node.prop,
          value: node.value,
          important: node.important === true,
        });
      } else if (node.type === "rule") {
        flush();
        walk(node.nodes, {
          ...at,
          selector:
            at.selector === null
              ? node.selector
              : nest(at.selector, node.selector),
        });
      } else if (node.type === "atrule") {
        flush();
        intoAtRule(node, at);
      }
    }
    flush();
  };
  const intoAtRule = (
    node: AtRule,
    at: Pick<FlatRule, "layer" | "conditions"> & { selector: string | null },
  ) => {
    if (node.name === "layer") {
      if (node.nodes === undefined) {
        for (const name of splitTop(node.params)) layerAt(at.layer, name);
        return;
      }
      walk(node.nodes, { ...at, layer: layerAt(at.layer, node.params) });
    } else if (
      node.name === "media" ||
      node.name === "container" ||
      node.name === "supports"
    ) {
      walk(node.nodes ?? [], {
        ...at,
        conditions: [...at.conditions, { kind: node.name, query: node.params }],
      });
    } else if (node.name === "property") {
      initial.set(node.params, null);
      node.walkDecls("initial-value", ({ value }) => {
        initial.set(node.params, value);
      });
    } else if (
      !/^(keyframes|font-face|charset|view-transition|starting-style)$/.test(
        node.name,
      )
    ) {
      throw new Error(`do not know what is in @${node.name} ${node.params}`);
    }
  };
  walk(root.nodes, { layer: "", conditions: [], selector: null });

  const layers: string[] = [];
  const list = (name: string) => {
    for (const child of tree.get(name) ?? []) {
      // A layer's own rules win over its sublayers', so it is listed after.
      list(child);
      layers.push(child);
    }
  };
  list("");
  return { rules, layers, initial };
}

export type SheetRule = FlatRule & {
  /** The file of `src/css/` it is written in. */
  sheet: string;
};

const MARK = "look-css-sheet-";

/**
 * The rules of each of `sheets`, compiled with the app's stylesheet. That
 * says nothing of the files it came from, so this is a second copy of them
 * after it, each behind a rule that names its file. One more ends the last:
 * Tailwind closes with rules of its own.
 */
export async function sheetRules(
  web: string,
  sheets: ReadonlyMap<string, string> = sheetFiles(web),
): Promise<SheetRule[]> {
  const mark = (name: string) => `.${MARK}${name} { --at: 1 }`;
  const marked = [...sheets].map(
    ([name, css]) => `${mark(name.replace(".css", ""))}\n${css}`,
  );
  const compiler = await stylesCompiler(web, [...marked, mark("")].join("\n"));
  const out: SheetRule[] = [];
  let sheet: string | null = null;
  for (const rule of flatten(compiler.build([])).rules) {
    if (rule.selector.startsWith(`.${MARK}`)) {
      const name = rule.selector.slice(MARK.length + 1);
      sheet = name === "" ? null : `${name}.css`;
    } else if (sheet !== null) out.push({ ...rule, sheet });
  }
  return out;
}

/**
 * What a skin's rule, in `components` itself, does not win over whatever it
 * weighs. That is all that stands outside the two sublayers of `components`:
 * a rule in no layer beats the skin, and one beside it is weighed against it.
 * And it is what is `!important`, where the deeper layer is the stronger.
 */
export const outOfReach = (rules: readonly SheetRule[]): string[] =>
  rules.flatMap(({ sheet, selector, layer, declarations }) => [
    ...(/^components\.(?:default|context)$/.test(layer)
      ? []
      : [
          `${sheet} ${selector} is in ${layer === "" ? "no layer" : `@layer ${layer}`}`,
        ]),
    ...declarations
      .filter(({ important }) => important)
      .map(({ prop }) => `${sheet} ${selector} has an !important ${prop}`),
  ]);

/**
 * The sublayers of `components` in the order a stylesheet first names them,
 * which is the order they are weighed in. For a built one, whose rules
 * `flatten` need not know.
 */
export function partLayers(css: string): string[] {
  const found = new Set<string>();
  postcss.parse(css).walkAtRules("layer", (node) => {
    let around = "";
    for (let up: Node | undefined = node.parent; up; up = up.parent) {
      if (up.type === "atrule" && (up as AtRule).name === "layer") {
        around = `${(up as AtRule).params}.${around}`;
      }
    }
    for (const name of splitTop(node.params)) {
      const [, inner] = /^components\.(.+)$/.exec(`${around}${name}`) ?? [];
      if (inner !== undefined) found.add(inner);
    }
  });
  return [...found];
}

/** Every class a selector names, unescaped, `:not()` and the like included. */
export function classesIn(selector: string): string[] {
  return [
    ...selector.matchAll(
      /\.((?:\\[0-9a-f]{1,6}\s?|\\.|[\w-]|[^\p{ASCII}])+)/giu,
    ),
  ].map((m) =>
    m[1].replace(/\\(?:([0-9a-f]{1,6})\s?|(.))/gi, (_, hex, char) =>
      hex ? String.fromCodePoint(Number.parseInt(hex, 16)) : char,
    ),
  );
}

/** The classes a sheet has a rule for, orz's own left out. */
export function classesOf(css: string): Set<string> {
  const found = new Set<string>();
  postcss.parse(css).walkRules((rule) => {
    for (const name of classesIn(rule.selector)) {
      if (!name.startsWith("orz-")) found.add(name);
    }
  });
  return found;
}

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import contract from "@orz/ui/contract.json";
import { build, type Plugin, parseAst } from "vite";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import {
  checkBuild,
  KEPT,
  shortenCss,
  shortenScript,
  shortName,
  shortNames,
} from "../vite/short-names.ts";

const names = new Map(
  ["todou-note", "todou-note--open", "todou-note-icon", "spec-del"].map(
    (name) => [name, shortName(name)],
  ),
);
const N = names.get("todou-note") as string;
const OPEN = names.get("todou-note--open") as string;
const DEL = names.get("spec-del") as string;
const ICON = names.get("todou-note-icon") as string;

const script = (code: string) => shortenScript(code, parseAst(code), names);

describe("shortName", () => {
  it("gives what orz gives, so the name of a class is the same in every build", () => {
    const orz = Object.entries(contract.names);
    expect(orz.length).toBeGreaterThan(700);
    for (const [name, short] of orz) expect(shortName(name)).toBe(short);
    expect(shortName("todou-composer")).toBe("PJkbY");
  });
});

describe("shortenScript", () => {
  it.each([
    ["a class list", `f("todou-note todou-note--open flex")`],
    ["over several lines", "f(`a\n  todou-note\n  todou-note--open`)"],
    [
      "the pieces round a value",
      `f(\`\${a} todou-note \${b} todou-note--open\`)`,
    ],
    ["a selector", `el.closest("a.todou-note.todou-note--open:hover, li")`],
    // In two pieces, or Tailwind, which reads the tests too, would draw it.
    ["a variant's selector", `f("[&_.todou-note]:${"p-0"} todou-note--open")`],
    ["the key of an object", `f({ "todou-note": a, "todou-note--open": b })`],
  ])("renames the classes in %s", (_, code) => {
    expect(script(code)).toBe(
      code
        .replaceAll("todou-note--open", OPEN)
        .replaceAll(/todou-note(?!-)/g, N),
    );
  });

  it("renames the marks on a spec's text, and nothing else that opens as they do", () => {
    expect(
      script(
        `f(["spec-del"], ".spec-del, .x", "spec-files", "todou-spec-del:v1", \`spec-files:\${a}\`)`,
      ),
    ).toBe(
      `f(["${DEL}"], ".${DEL}, .x", "spec-files", "todou-spec-del:v1", \`spec-files:\${a}\`)`,
    );
    expect(() => script(`f(\`spec-\${kind}\`)`)).toThrow("put together");
  });

  it("finds its place behind letters that take more than one byte", () => {
    expect(script(`f("🥔 “土豆”", "todou-note")`)).toBe(
      `f("🥔 “土豆”", "${N}")`,
    );
  });

  it.each([
    [
      "a key of the browser's storage",
      `localStorage.getItem("todou-theme"); f(\`todou-spec-review:\${a}\`)`,
    ],
    ["a name with a class's in front", `f("todou-note:v1", "todou-note/x")`],
    ["a style variable", `f("var(--todou-note)", "x-todou-note")`],
    ["a module's address", `import a from "./todou-note.js"; f(a)`],
    ["what the user reads", `f("Sign in to todou-server")`],
  ])("leaves %s", (_, code) => {
    expect(script(code)).toBeNull();
  });

  it.each([
    ["in a template", `f(\`todou-note--\${state}\`)`],
    ["behind a value", `f(\`\${name}todou-note\`)`],
    ["with +", `f("todou-note" + suffix)`],
    ["with + in front", `f(prefix + "todou-note")`],
  ])("refuses a class put together %s", (_, code) => {
    expect(() => script(code)).toThrow("put together from pieces");
  });

  it("leaves out what a tag has for tests", () => {
    expect(
      script(
        `jsx(Row, { "data-testid": \`a-\${b}\`, className: "todou-note", testId: "x", ...rest, "data-slot": "c" });`,
      ),
    ).toBe(`jsx(Row, { className: "${N}", ...rest,  });`);
    expect(script(`jsx("p", { "data-testid": "a" })`)).toBe(`jsx("p", {  })`);
    expect(script("f({ [testId]: a })")).toBeNull();
    expect(script(`f(({ rowTestId = "row", b = "todou-note" }) => b)`)).toBe(
      `f(({ rowTestId, b = "${N}" }) => b)`,
    );
  });
});

describe("shortenCss", () => {
  it("renames a highlight with the class that stands in for it", () => {
    expect(
      shortenCss(
        ".a ::highlight(spec-del){}.spec-del{}::highlight(spec-x){}",
        names,
      ),
    ).toBe(`.a ::highlight(${DEL}){}.${DEL}{}::highlight(spec-x){}`);
  });

  it("renames classes, and nothing that only looks like one", () => {
    expect(
      shortenCss(
        ".todou-note:has(>.todou-note--open)::view-transition-new(todou-card){--todou-note:1}.\\[\\&_\\.todou-note\\]\\:p-0 .todou-note{}",
        names,
      ),
    ).toBe(
      `.${N}:has(>.${OPEN})::view-transition-new(todou-card){--todou-note:1}.\\[\\&_\\.${N}\\]\\:p-0 .${N}{}`,
    );
  });
});

describe("checkBuild", () => {
  const MAP = ".vite/orz-class-map.json";
  const asset = (source: string) => ({ type: "asset" as const, source });
  const chunk = (code: string) => ({ type: "chunk" as const, code });
  const clean = { [MAP]: asset('{"orz-button":"XXfZR"}') };

  it("lets a build through that holds only what is kept", () => {
    const kept = [...KEPT].map((name) => `"${name}"`).join();
    checkBuild(
      {
        ...clean,
        "a.js": chunk(`f(${kept}, "x-todou-act-as", "var(--todou-note)")`),
        "a.css": asset(`.${N}{color:var(--todou-status)}`),
        "a.woff2": asset("todou-note"),
      },
      names,
    );
  });

  it.each([
    ["a script", { "a.js": chunk(`f("${N} todou-note-icon")`) }],
    ["a stylesheet", { "a.css": asset(`.${N} .todou-note-icon{}`) }],
    ["a mark on a text", { "a.js": chunk(`f("spec-del")`) }, "spec-del"],
    ["the page", { "index.html": asset(`<b class="todou-note-icon">`) }],
  ])(
    "fails on one class left long in %s",
    (_, files, name = "todou-note-icon") => {
      expect(() => checkBuild({ ...clean, ...files }, names)).toThrow(
        `${name}: still the long name of a class`,
      );
    },
  );

  it("fails on a name that is no class and not known to be anything else", () => {
    expect(() =>
      checkBuild({ ...clean, "a.js": chunk(`f("todou-new-key")`) }, names),
    ).toThrow("todou-new-key: no stylesheet has this class");
  });

  it("fails where two classes have one short name, orz's among them", () => {
    expect(() =>
      checkBuild({ [MAP]: asset(`{"orz-button":"${ICON}"}`) }, names),
    ).toThrow(
      `orz-button and todou-note-icon have one short name, ${ICON}; rename one`,
    );
    expect(() => checkBuild(clean, new Map([...names, ["b", N]]))).toThrow(
      `todou-note and b have one short name, ${N}`,
    );
    expect(() => checkBuild({}, names)).toThrow(`the build has no ${MAP}`);
  });
});

describe("a build", () => {
  const root = mkdtempSync(join(tmpdir(), "short-names-"));
  afterAll(() => rmSync(root, { recursive: true, force: true }));

  const write = (files: Record<string, string>) => {
    for (const [name, text] of Object.entries(files)) {
      mkdirSync(dirname(join(root, name)), { recursive: true });
      writeFileSync(join(root, name), text);
    }
  };
  beforeEach(() =>
    write({
      "index.html": `<div id="root"></div><script type="module" src="/src/main.tsx"></script>`,
      "src/main.tsx": `
        import skin from "./skins/skin.css?url";
        import { other } from "other";
        import "./main.css";
        const key: string = "todou-theme";
        document.body.append(<p data-testid="note" className="todou-note flex" />);
        console.log(localStorage[key], skin, other, document.querySelector(".todou-note--open"));`,
      "src/main.css": ".todou-note{color:red}.todou-note--open{color:blue}",
      "src/skins/skin.css": ".todou-note{color:green}",
      "node_modules/other/package.json": `{"name":"other","type":"module","main":"index.js"}`,
      "node_modules/other/index.js": `export const other = "other";`,
    }),
  );

  const orzMap: Plugin = {
    name: "orz-map",
    generateBundle() {
      this.emitFile({
        type: "asset",
        fileName: ".vite/orz-class-map.json",
        source: "{}",
      });
    },
  };
  const run = async () => {
    const result = await build({
      root,
      configFile: false,
      logLevel: "silent",
      build: { write: false, assetsInlineLimit: 0 },
      oxc: { jsx: { runtime: "classic", pragma: "h", development: false } },
      plugins: [orzMap, shortNames()],
    });
    if (!("output" in result)) throw new Error("not one build");
    return new Map(
      result.output.map((file) => [
        file.fileName,
        file.type === "chunk" ? file.code : String(file.source),
      ]),
    );
  };

  it("has one short name for a class in its scripts, its stylesheets and a skin, and a map of them", async () => {
    const files = await run();
    const all = (end: string) =>
      [...files].filter(([name]) => name.endsWith(end)).map(([, text]) => text);
    const [js] = all(".js");
    expect(js).toContain(`${N} flex`);
    expect(js).toContain(`.${OPEN}`);
    expect(js).toContain("todou-theme");
    expect(js).not.toContain("testid");
    expect(all(".css").sort()).toEqual([
      expect.stringMatching(`^\\.${N}{color:green}`),
      expect.stringMatching(`^\\.${N}{color:red}\\.${OPEN}{color:`),
    ]);
    expect(
      JSON.parse(files.get(".vite/todou-class-map.json") as string),
    ).toMatchObject({ "todou-note": N, "todou-note--open": OPEN });
    // The same source, the same files, to the byte and to the name.
    expect(await run()).toEqual(files);
  });

  it("fails on a class it never came to rename", async () => {
    write({
      "node_modules/other/index.js": `export const other = "todou-note";`,
    });
    await expect(run()).rejects.toThrow(
      /\.js: todou-note: still the long name of a class/,
    );
  });

  it("fails on a class that something else is called too", async () => {
    write({ "src/main.css": ".todou-theme{color:red}" });
    await expect(run()).rejects.toThrow("todou-theme: a class, and in KEPT");
  });
});

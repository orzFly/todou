import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { parseAst } from "vitest/node";
import { commands } from "../src/commands/index.ts";

const SRC = fileURLToPath(new URL("../src", import.meta.url));

/**
 * Text that reads like a command and is not one to paste: the file, and what
 * stands before the value.
 */
const NOT_A_COMMAND: Record<string, string> = {
  "commands/config.ts: todou ": "the version `config show` opens with",
  "commands/question.ts: --select ":
    "an error naming the value it was given; what to write instead follows",
  "commands/upgrade.ts: todou ": "the version that was put in place",
  "integrations/omp/extension.ts: todou watch - ":
    "the widget's title, listing what is being followed",
  "integrations/omp/extension.ts: todou watch - … and ":
    "the same title, when the list is cut",
  "integrations/registry.ts: TODOU_INTEGRATION_ID=":
    "the marker line in an installed extension",
  "integrations/registry.ts: // TODOU_INTEGRATION_VERSION=":
    "the version line in an installed extension",
  "login-trust.ts: --same-as ":
    "an error naming the value it was given; what to do instead follows",
  "watch-follow.ts: --follow=": "which transport stopped, a word of ours",
  'watch-loop.ts: unknown --type "':
    "an error naming the value it was given; the known ones follow",
};

const paths = commands.flatMap((command) => command.paths ?? []);
const first = [...new Set(paths.map(([word]) => word))].join("|");
const pairs = paths
  .filter((path) => path.length > 1)
  .map((path) => path.join(" "))
  .join("|");

/** From the start of a command to a value in it; `…` is an earlier value. */
const IN_COMMAND = new RegExp(
  [
    `\\btodou (?:${first})(?![\\w-])[^\`\\n]*$`,
    `(?<=^|['"\`\\n])todou (?:…[^\`\\n]*)?$`,
    `\\b(?:${pairs}) [^\`\\n]*$`,
  ].join("|"),
);

/** The same for a part of one: a flag or a variable, and its value. */
const AFTER_NAME =
  /(?<=^|[\s`"'(])(?:--?[a-z][a-z-]*[ =]|[A-Z][A-Z0-9_]+=)["']?$/;

type Node = { type: string; [key: string]: unknown };

const isNode = (value: unknown): value is Node =>
  typeof value === "object" && value !== null && "type" in value;

const isString = (node: Node): boolean =>
  (node.type === "Literal" && typeof node.value === "string") ||
  node.type === "TemplateLiteral" ||
  (node.type === "BinaryExpression" &&
    node.operator === "+" &&
    (isString(node.left as Node) || isString(node.right as Node)));

const quotes = (node: Node): boolean =>
  node.type === "CallExpression" &&
  ["shellArg", "shellArgs"].includes((node.callee as { name: string }).name);

/**
 * What stands before every value that `code` puts into a command without
 * `shellArg`, or with it but inside quotes, where it no longer protects.
 * `found` counts the values that are quoted as they should be.
 */
function audit(code: string): { bare: string[]; found: number } {
  const bare: string[] = [];
  let found = 0;

  /** Reads one string from the left; returns its text up to there. */
  const read = (node: Node, before: string): string => {
    if (node.type === "Literal") return before + String(node.value);
    if (node.type === "TemplateLiteral") {
      const values = node.expressions as Node[];
      let text = before;
      (node.quasis as { value: { cooked: string } }[]).forEach((quasi, i) => {
        text += quasi.value.cooked;
        const value = values[i];
        if (value !== undefined) text = read(value, text);
      });
      return text;
    }
    if (isString(node)) {
      return read(node.right as Node, read(node.left as Node, before));
    }
    if (node.type === "ConditionalExpression") {
      visit(node.test);
      read(node.consequent as Node, before);
      return read(node.alternate as Node, before);
    }
    const command = (IN_COMMAND.exec(before) ?? AFTER_NAME.exec(before))?.[0];
    if (command !== undefined) {
      const open = [`"`, "'"].some(
        (quote) => command.split(quote).length % 2 === 0,
      );
      if (quotes(node) && !open) found += 1;
      else bare.push(before.slice(before.lastIndexOf("\n") + 1));
    }
    visit(node);
    return `${before}…`;
  };

  const visit = (value: unknown): void => {
    if (Array.isArray(value)) for (const item of value) visit(item);
    else if (!isNode(value)) return;
    else if (isString(value)) read(value, "");
    else for (const child of Object.values(value)) visit(child);
  };

  visit(parseAst(code, { lang: "ts" }).body);
  return { bare, found };
}

const files = readdirSync(SRC, { recursive: true, encoding: "utf8" })
  .filter((name) => name.endsWith(".ts") && !name.endsWith(".generated.ts"))
  .map((name) => ({
    name: relative(SRC, join(SRC, name)).replaceAll("\\", "/"),
    code: readFileSync(join(SRC, name), "utf8"),
  }));

describe("commands the CLI suggests", () => {
  it("quotes every value in them for the shell", () => {
    const results = files.map(({ name, code }) => ({ name, ...audit(code) }));
    const bare = results.flatMap(({ name, bare }) =>
      bare.map((before) => `${name}: ${before}`),
    );
    expect([...new Set(bare)].sort()).toEqual(
      Object.keys(NOT_A_COMMAND).sort(),
    );
    const found = results.reduce((sum, result) => sum + result.found, 0);
    expect(found).toBeGreaterThan(60);
  });

  // biome-ignore-start lint/suspicious/noTemplateCurlyInString: source code
  it.each([
    ["a template", "`run \\`todou login ${server}\\` first`"],
    ["a second value", "`todou login ${shellArg(server)} --profile ${name}`"],
    ["a concatenation", "'run `todou login ' + server + '`'"],
    ["a line continued", "`todou issue edit 3 ` + `--add-label ${name}`"],
    ["a line of its own", "`fix it:\\n    todou issue edit ${number}`"],
    ["a branch", "`todou watch ${all ? '--all-projects' : `-p ${project}`}`"],
    ["a subcommand alone", "`(spec wait ${ref} --since <cursor>)`"],
    ["the subcommand itself", "`did you mean 'todou ${name}'?`"],
    ["a flag alone", "`run it with --server ${server}`"],
    ["a variable", "`set TODOU_SERVER=${server} first`"],
    ["another way to quote", "`todou label list -p '${escaped(project)}'`"],
    ["a quote around it", '`todou issue list --status "${shellArg(name)}"`'],
  ])("sees one without quotes in %s", (_, code) => {
    expect(audit(`const text = ${code};`).bare).toHaveLength(1);
  });

  it.each([
    "`todou login ${shellArg(server)}`, to ${server}",
    "upgraded todou ${from} to ${to}",
    "the todou extension registers a ${tool} tool",
  ])("leaves the prose around one alone: %s", (text) => {
    const code = `const text = \`${text.replaceAll("`", "\\`")}\`;`;
    expect(audit(code).bare).toEqual([]);
  });
  // biome-ignore-end lint/suspicious/noTemplateCurlyInString: source code
});

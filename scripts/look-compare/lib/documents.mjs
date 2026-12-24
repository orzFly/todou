/**
 * The documents of the common data: a file of every kind the client draws, in
 * two versions, and Markdown holding every form it knows, whose two versions
 * differ in each of them.
 */
import { pdf, png, wav } from "./seeding.mjs";

const TEXT = "text/plain";
const lines = (...rows) => `${rows.join("\n")}\n`;
const either = (version, first, second) => (version === 1 ? first : second);

const typescript = (v) =>
  lines(
    'import { sleep } from "./time.ts";',
    "",
    `export const RETRIES = ${either(v, 3, 5)};`,
    "",
    "/** Waits a little longer each time. */",
    "export async function retry<T>(run: () => Promise<T>): Promise<T> {",
    "  for (let attempt = 0; ; attempt++) {",
    "    try {",
    "      return await run();",
    "    } catch (error) {",
    ...either(
      v,
      [
        "      if (attempt === RETRIES) throw error;",
        "      await sleep(100);",
      ],
      [
        "      if (attempt >= RETRIES) throw error;",
        "      await sleep(100 * 2 ** attempt);",
        '      console.warn("retrying", attempt);',
      ],
    ),
    "    }",
    "  }",
    "}",
  );

const markdown = (v) =>
  lines(
    "# Release notes",
    "",
    `The importer reads **${either(v, "CSV files", "CSV and JSON files")}** and writes one row per record.`,
    "",
    "- Runs every hour",
    ...either(
      v,
      ["- Stops at the first bad row"],
      ["- Skips a bad row and reports it", "- Keeps the last ten runs"],
    ),
    "",
    "| Field | Default |",
    "|---|---|",
    `| limit | ${either(v, 100, 250)} |`,
  );

const json = (v) =>
  `${JSON.stringify(
    {
      name: "importer",
      limit: either(v, 100, 250),
      formats: either(v, ["csv"], ["csv", "json"]),
      keep: true,
    },
    null,
    2,
  )}\n`;

const log = (v) =>
  lines(
    ...Array.from({ length: 6 }, (_, i) => {
      const at = `2026-12-23T10:00:0${i}Z`;
      if (i !== 3) return `${at} INFO  step ${i} done`;
      return either(
        v,
        `${at} ERROR row 17 is not a record`,
        `${at} WARN  row 17 skipped`,
      );
    }),
  );

const mail = (v) =>
  [
    "From: Alice <alice@example.com>",
    "To: user@example.com",
    `Subject: Import ${either(v, "failed", "finished")}`,
    `Date: Wed, 23 Dec 2026 1${v}:00:00 +0000`,
    "MIME-Version: 1.0",
    "Content-Type: text/plain; charset=utf-8",
    "",
    "Hello,",
    "",
    either(
      v,
      "the import stopped at row 17.",
      "the import finished, one row was skipped.",
    ),
    "",
  ].join("\r\n");

const patch = (v) =>
  lines(
    "diff --git a/src/a.ts b/src/a.ts",
    "index 1111111..2222222 100644",
    "--- a/src/a.ts",
    "+++ b/src/a.ts",
    `@@ -2,3 +2,${either(v, 3, 4)} @@ export`,
    " const ctx = 1;",
    "-const base = 2;",
    `+const ${either(v, "first", "second")} = 2;`,
    ...either(v, [], ["+const more = 3;"]),
    " const tail = 4;",
  );

const yaml = (v) =>
  lines(
    "name: importer",
    `limit: ${either(v, 100, 250)}`,
    "formats:",
    "  - csv",
    ...either(v, [], ["  - json"]),
  );

const ESC = "\u001b";
const ansi = (v) =>
  lines(
    `${ESC}[32mok${ESC}[0m   read 100 rows`,
    either(
      v,
      `${ESC}[31mfail${ESC}[0m row 17`,
      `${ESC}[33mskip${ESC}[0m row 17`,
    ),
    `${ESC}[32mok${ESC}[0m   done`,
  );

/** By kind: the file's name in either version, its type, and what it holds. */
export const FILES = {
  ts: ["one.ts", "two.ts", TEXT, typescript],
  txt: [
    "one.txt",
    "two.txt",
    TEXT,
    (v) =>
      lines(
        "The importer runs every hour.",
        either(
          v,
          "It stops at the first bad row.",
          "It skips a bad row and reports it.",
        ),
        "It writes one row per record.",
      ),
  ],
  md: ["one.md", "two.md", "text/markdown", markdown],
  json: ["one.json", "two.json", "application/json", json],
  yaml: ["one.yaml", "two.yaml", TEXT, yaml],
  toml: [
    "one.toml",
    "two.toml",
    TEXT,
    (v) => lines('name = "importer"', `limit = ${either(v, 100, 250)}`),
  ],
  log: ["one.log", "two.log", TEXT, log],
  ansi: ["one.ansi", "two.ansi", TEXT, ansi],
  eml: ["one.eml", "two.eml", "message/rfc822", mail],
  patch: ["one.patch", "two.patch", TEXT, patch],
  mmd: [
    "one.mmd",
    "two.mmd",
    TEXT,
    (v) =>
      lines(
        "flowchart LR",
        `  a[Read] --> b[${either(v, "Stop", "Skip")}]`,
        ...either(v, [], ["  b --> c[Report]"]),
      ),
  ],
  html: [
    "one.html",
    "two.html",
    "text/html",
    (v) =>
      `<!doctype html><title>t</title><body><h2>Report</h2><p>${either(v, 100, 250)} rows</p>`,
  ],
  pdf: [
    "one.pdf",
    "two.pdf",
    "application/pdf",
    (v) => pdf(either(v, "first", "second")),
  ],
  audio: ["one.wav", "two.wav", "audio/wav", (v) => wav(either(v, 220, 660))],
  zip: [
    "one.zip",
    "two.zip",
    "application/zip",
    (v) => Buffer.from(`PK\u0005\u0006${"\0".repeat(18)}${v}`),
  ],
  png: [
    "one.png",
    "two.png",
    "image/png",
    (v) =>
      either(
        v,
        png(480, 160, [70, 110, 180], 0.2),
        png(480, 160, [70, 140, 90], 0.6),
      ),
  ],
  long: [
    "long-one.ts",
    "long-two.ts",
    TEXT,
    (v) =>
      lines(
        ...Array.from({ length: 120 }, (_, i) =>
          i === 60
            ? `export const ${either(v, "first", "second")} = ${i};`
            : `export const line${i} = ${i};`,
        ),
      ),
  ],
  // Under one name in both versions, changed and unchanged.
  same: ["report.json", "report.json", "application/json", json],
  copy: ["copy.ts", "copy.ts", TEXT, () => typescript(1)],
};

/** Uploads both versions of every kind: `{ ts: [first, second], … }`. */
export async function uploadFiles(
  kit,
  slug,
  number,
  kinds = Object.keys(FILES),
) {
  const out = {};
  for (const kind of kinds) {
    const [first, second, type, body] = FILES[kind];
    out[kind] = [
      await kit.upload(slug, number, first, type, body(1)),
      await kit.upload(slug, number, second, type, body(2)),
    ];
  }
  return out;
}

const F = "```";
const fence = (language, ...rows) => lines(F + language, ...rows, F);

/** Every form of Markdown the client draws, `word` in each of them changed. */
export function everyForm(v, files) {
  const word = either(v, "oldword", "newword");
  const section = either(v, "Removed", "Added");
  return [
    lines(
      "---",
      `title: Rich ${word}`,
      "owner: alice",
      either(v, "gone: field", "added: field"),
      "nested:",
      "  a: 1",
      "---",
    ),
    `# Heading one ${word}`,
    `A paragraph with **bold**, _italic_, \`inline code ${word}\`, ~~struck~~, a [link](https://example.com), a bare https://example.com/x, ALP-2, @claude-agent and EXT-12. ${word}.`,
    "## Heading two",
    lines(
      "- item one",
      `- item ${word}`,
      "  - nested one",
      `  - nested ${word}`,
      `    1. deep ${word}`,
      "- item three",
    ),
    lines("1. first", `2. second ${word}`, "3. third"),
    lines(`- [ ] task ${word}`, "- [x] done"),
    lines(`> A quote ${word}`, ">", "> - in a quote"),
    `### Heading three ${word}`,
    lines(
      `| a | b ${word} |`,
      "|---|---|",
      `| 1 | ${word} |`,
      "| 2 | same |",
      "| 3 | `code` |",
    ),
    "#### Heading four",
    fence("ts", `const x = "${word}";`, "export const y = 1;"),
    fence(
      "diff",
      "--- a/x.ts",
      "+++ b/x.ts",
      "@@ -1,2 +1,2 @@",
      " const a = 1;",
      "-const b = 1;",
      `+const ${word} = 2;`,
    ),
    fence("mermaid", "flowchart LR", `  a[Read] --> b[${word}]`),
    fence("json", `{ "a": 1, "b": "${word}", "c": [1, 2, { "d": null }] }`),
    fence("", `plain fence ${word}`),
    "##### Heading five",
    `<details><summary>Fold ${word}</summary>\n\nInside the fold ${word}.\n\n</details>`,
    "---",
    `###### Heading six ${word}`,
    `A footnote[^1] ${word}.`,
    `[^1]: The note ${word}.`,
    `A chip [one.ts](${files.ts[0].href}) and [one.pdf](${files.pdf[0].href}) and ${files.pdf[0].markdown} in words.`,
    `## ${section} section`,
    `This paragraph has [a link](https://example.com) and \`code\`, ${section}.`,
    lines(`- ${section} item`, "- another"),
    lines(`1. ${section} number`),
    `> ${section} quote`,
    lines("| r | s |", "|---|---|", "| 1 | 2 |"),
    fence("ts", `const ${section.toLowerCase()} = 1;`),
    "Unchanged one.",
    "Unchanged two.",
    "Unchanged three.",
    lines("- unchanged list", "- unchanged two"),
    `Last ${word}.`,
  ].join("\n\n");
}

/** A file embedded everywhere Markdown lets one stand. */
export function embedPlaces(v, files, { gone, kept }) {
  const embed = (kind) => files[kind][v - 1].markdown;
  const section = (title, ...rows) => lines(`## ${title}`, "", ...rows);
  return [
    section("list", "- item before", `- ${embed("ts")}`, "- item after"),
    section("item text", `- words ${embed("txt")} words after`),
    section(
      "table",
      "| h | c |",
      "|---|---|",
      `| one | ${embed("ts")} |`,
      `| two | ${embed("png")} |`,
      `| three | ${embed("md")} |`,
    ),
    section("sentence", `Read this ${embed("txt")} before you go.`),
    section("sentence png", `Read this ${embed("png")} before you go.`),
    section("quote", "> quoted", ">", `> ${embed("json")}`),
    section("two in one", embed("ts"), embed("yaml")),
    section("emphasis", `Some **bold ${embed("txt")} words** here.`),
    section("link", `A [link ${embed("txt")}](https://example.com) here.`),
    section(
      "pair",
      `![left](${files.ts[0].href}) -> ![right](${files[either(v, "txt", "ts")][1].href})`,
    ),
    section("gone", either(v, gone, kept).markdown),
    section(
      "missing",
      either(
        v,
        "![](/api/projects/alpha/attachments/99999/download/missing.ts)",
        embed("ts"),
      ),
    ),
    section(
      "table cell removed",
      "| h | c |",
      "|---|---|",
      `| one | ${either(v, files.ts[0].markdown, "nothing")} |`,
      `| two | ${either(v, "nothing", files.txt[1].markdown)} |`,
    ),
    section(
      "alt only",
      either(
        v,
        files.ts[0].markdown,
        files.ts[0].markdown.replace("![]", "![new words]"),
      ),
    ),
  ].join("\n");
}

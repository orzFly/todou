import { fireEvent, waitFor, within } from "@testing-library/react";
import type { Attachment } from "@todou/shared";
import { describe, expect, it, vi } from "vitest";
import {
  attachmentsQuery,
  attachmentTextQuery,
  deletedAttachmentsQuery,
} from "../src/api/attachments.ts";
import {
  AnnotatedMarkdown,
  anchorRangeForNode,
} from "../src/components/spec/annotated-markdown.tsx";
import { attachmentImages } from "../src/lib/external-content.ts";
import { changedLineRanges } from "../src/lib/spec-changes.ts";
import { renderWithProviders, testQueryClient } from "./render.tsx";

// pierre draws nothing here: a stand-in shows what it was handed. The theme is
// what the real one waits for before it draws a file's changes.
vi.mock("@orz/ui-code", async (original) => ({
  ...(await original<typeof import("@orz/ui-code")>()),
  usePierreSyntaxTheme: () => ({ light: "l", dark: "d" }),
}));
vi.mock("@pierre/diffs/react", () => ({
  CodeView: ({ items }: { items: Array<{ file: { contents: string } }> }) => (
    <pre data-testid="code">{items.map((i) => i.file.contents).join("\n")}</pre>
  ),
  MultiFileDiff: ({
    oldFile,
    newFile,
  }: {
    oldFile: { contents: string };
    newFile: { contents: string };
  }) => (
    <pre data-testid="fence-diff" data-old={oldFile.contents}>
      {newFile.contents}
    </pre>
  ),
  FileDiff: ({
    fileDiff,
    options,
  }: {
    fileDiff: { additionLines: string[]; deletionLines: string[] };
    options: { expandUnchanged: boolean };
  }) => (
    <pre
      data-testid="file-diff"
      data-old={fileDiff.deletionLines.join("")}
      data-expanded={options.expandUnchanged}
    >
      {fileDiff.additionLines.join("")}
    </pre>
  ),
}));

const uploader = {
  id: 1,
  login: "user",
  display_name: "User",
  kind: "human" as const,
  avatar_url: null,
  owner: null,
};

const TYPES: Record<string, string> = {
  ts: "text/plain",
  txt: "text/plain",
  log: "text/plain",
  md: "text/markdown",
  eml: "message/rfc822",
  pdf: "application/pdf",
  png: "image/png",
};

/**
 * One of the card's files, and its text where something reads it, which may
 * embed the others.
 */
type Given = {
  name: string;
  text?: string | ((embeds: string[]) => string);
  size?: number;
  gone?: boolean;
};

let nextId = 1;

/** The files, and the markdown that embeds each. */
function upload(client: ReturnType<typeof testQueryClient>, given: Given[]) {
  const urls = given.map(
    ({ name }) => `/api/projects/p/attachments/${nextId++}/download/${name}`,
  );
  const embeds = urls.map((url) => `![](${url})`);
  const files = given.map(({ name, text: written, size }, at) => {
    const url = urls[at] as string;
    const text = typeof written === "function" ? written(embeds) : written;
    if (text !== undefined) {
      client.setQueryData(attachmentTextQuery(url).queryKey, text);
    }
    const file: Attachment = {
      id: Number(url.split("/")[5]),
      filename: name,
      content_type: TYPES[name.split(".").at(-1) ?? ""] ?? "text/plain",
      size: size ?? text?.length ?? 100,
      url,
      uploader,
      created_at: "2026-01-01T00:00:00.000Z",
      aliases: [],
    };
    return file;
  });
  client.setQueryData(
    attachmentsQuery("p", 1).queryKey,
    files.filter((_, at) => given[at]?.gone !== true),
  );
  client.setQueryData(
    deletedAttachmentsQuery("p", 1).queryKey,
    files
      .filter((_, at) => given[at]?.gone === true)
      .map(({ id, filename }) => ({
        id,
        filename,
        deleted_by: uploader,
        deleted_at: "2026-01-02T00:00:00.000Z",
      })),
  );
  return embeds;
}

/** The comparison of two versions of a document, each written from its embeds. */
async function compare(
  given: Given[],
  write: (embeds: string[]) => [before: string, after: string],
  { fold = false }: { fold?: boolean } = {},
) {
  const client = testQueryClient();
  const [before, after] = write(upload(client, given));
  const view = renderWithProviders(
    <AnnotatedMarkdown
      source={null}
      slug="p"
      issueNumber={1}
      body={after}
      baselineBody={before}
      annotations={[]}
      changedRanges={changedLineRanges(before, after)}
      foldUnchanged={fold}
      onStage={() => {}}
      onEditDraft={() => {}}
      onRemoveDraft={() => {}}
      onResolve={() => {}}
    />,
    client,
  );
  return within(view.container).findByTestId("annotated-markdown");
}

/** One file swapped for another, in a paragraph of its own. */
const swap = (old: Given, fresh: Given, options?: { fold?: boolean }) =>
  compare(
    [old, fresh],
    ([a, b]) => [`# T\n\n${a}\n`, `# T\n\n${b}\n`],
    options,
  );

async function find<T extends Element = HTMLElement>(
  root: Element,
  selector: string,
): Promise<T> {
  return waitFor(() => {
    const found = root.querySelector<T>(selector);
    if (found === null) throw new Error(`no ${selector}`);
    return found;
  });
}

const CARD = '[data-slot="swapped-file"]';
const PICTURES = '[data-slot="media-compare"]';
const GONE = ".spec-del-structure";

/** A mark is a box around what orz draws: on a part of orz's own it would take
    the part's corners, edge and ground away (T-1085). */
function expectOrzUnmarked(root: Element) {
  const both = [...root.querySelectorAll('[class*="spec-"]')]
    .map((el) => el.className)
    .filter((name) => /(?:^|\s)orz-(?!markdown-)/.test(name));
  expect(both).toEqual([]);
}

describe("a text file swapped for another (T-1037)", () => {
  it("shows which lines changed, in one card named after both", async () => {
    const root = await swap(
      { name: "one.ts", text: "same\nold\n" },
      { name: "two.ts", text: "same\nnew\n" },
    );
    const diff = await find(root, `${CARD} [data-testid="file-diff"]`);
    expect(diff.dataset.old).toBe("same\nold\n");
    expect(diff.textContent).toBe("same\nnew\n");
    expect(root.querySelector(CARD)?.textContent).toContain("one.ts → two.ts");
    expect(root.querySelector(PICTURES)).toBeNull();
    expect(root.querySelector(GONE)).toBeNull();
  });

  it("is one stop of ↑↓, and no paragraph wash", async () => {
    const root = await swap(
      { name: "one.ts", text: "old\n" },
      { name: "two.ts", text: "new\n" },
    );
    const card = await find(root, CARD);
    expect([...(card.parentElement?.classList ?? [])]).toEqual(
      expect.arrayContaining(["spec-ins-block", "spec-img-compare"]),
    );
    // The wash is taken off a block that holds the class as a child.
    expect(card.parentElement?.parentElement?.className).toContain(
      "orz-markdown-paragraph",
    );
  });

  it("saves and copies the new file, under its own name", async () => {
    const root = await swap(
      { name: "one.ts", text: "old\n" },
      { name: "two.ts", text: "new\n" },
    );
    await find(root, '[data-testid="file-diff"]');
    const download = root.querySelector(`${CARD} a[download]`);
    expect(download?.getAttribute("download")).toBe("two.ts");
    expect(root.querySelector(`${CARD} [aria-label^="Copy"]`)).not.toBeNull();
  });

  it("says one name once, where both have it", async () => {
    const root = await swap(
      { name: "same.ts", text: "old\n" },
      { name: "same.ts", text: "new\n" },
    );
    const card = await find(root, CARD);
    expect(card.textContent).toContain("same.ts");
    expect(card.textContent).not.toContain("→");
  });

  it("leaves out the lines that stayed of a long file alone", async () => {
    const lines = (count: number, last: string) =>
      `${"line\n".repeat(count - 1)}${last}\n`;
    for (const [count, expanded] of [
      [30, "true"],
      [31, "false"],
    ] as const) {
      const root = await swap(
        { name: "one.ts", text: lines(count, "old") },
        { name: "two.ts", text: lines(count, "new") },
      );
      const diff = await find(root, '[data-testid="file-diff"]');
      expect(diff.dataset.expanded).toBe(expanded);
    }
  });

  it("compares a terminal's words without its colours", async () => {
    const root = await swap(
      { name: "one.log", text: "\u001b[31mfailed\u001b[0m\n" },
      { name: "two.log", text: "\u001b[32mpassed\u001b[0m\n" },
    );
    const diff = await find(root, '[data-testid="file-diff"]');
    expect(diff.dataset.old).toContain("failed");
    expect(`${diff.dataset.old}${diff.textContent}`).not.toContain("\u001b");
  });

  it("draws the new file alone where the two say the same", async () => {
    const root = await swap(
      { name: "one.ts", text: "same\n" },
      { name: "two.ts", text: "same\n" },
    );
    await waitFor(() => expect(root.textContent).toContain("two.ts"));
    await waitFor(() => expect(root.querySelector(CARD)).toBeNull());
    expect(root.querySelector(`${GONE}, ${PICTURES}`)).toBeNull();
    // One bar: the paragraph's own is taken off, as around a comparison.
    const box = root.querySelector(".spec-ins-block .spec-ins-block");
    expect(box?.textContent).toContain("two.ts");
    expect(box?.parentElement?.className).toContain("spec-img-compare");
    expectOrzUnmarked(root);
  });

  it("answers a selection with the line that embeds it (T-1036)", async () => {
    const root = await swap(
      { name: "one.ts", text: "old\n" },
      { name: "two.ts", text: "new\n" },
    );
    const diff = await find(root, '[data-testid="file-diff"]');
    expect(anchorRangeForNode(diff.firstChild as Node)).toEqual({
      start: 3,
      end: 3,
    });
  });
});

describe("a markdown file swapped for another (T-1037)", () => {
  const OLD = "# Notes\n\nReads old files.\n\n- stays\n- goes\n";
  const NEW = "# Notes\n\nReads new files.\n\n- stays\n";
  const files: [Given, Given] = [
    { name: "one.md", text: OLD },
    { name: "two.md", text: NEW },
  ];

  it("marks the words that changed, drawn as a document", async () => {
    const root = await swap(...files);
    const word = await find(root, `${CARD} ins.spec-ins`);
    expect(word.textContent).toBe("new");
    expect(root.querySelector(`${CARD} del.spec-del`)?.textContent).toBe("old");
    expect(root.querySelector(`${CARD} li${GONE}`)?.textContent).toBe("goes");
  });

  it("switches to the lines of its source and back", async () => {
    const root = await swap(...files);
    await find(root, `${CARD} ins.spec-ins`);
    const toggle = [
      ...root.querySelectorAll<HTMLElement>(`${CARD} button`),
    ].find((button) => button.textContent === "Source");
    if (toggle === undefined) throw new Error("no Source");
    fireEvent.click(toggle);
    const diff = await find(root, `${CARD} [data-testid="file-diff"]`);
    expect(diff.dataset.old).toBe(OLD);
    expect(root.querySelector(`${CARD} ins.spec-ins`)).toBeNull();
    fireEvent.click(toggle);
    await find(root, `${CARD} ins.spec-ins`);
  });

  it("stamps no line of its own, which would pass for the document's", async () => {
    const root = await swap(...files);
    const word = await find(root, `${CARD} ins.spec-ins`);
    expect(root.querySelectorAll(`${CARD} [data-loc]`)).toHaveLength(0);
    expect(anchorRangeForNode(word.firstChild as Node)).toEqual({
      start: 3,
      end: 3,
    });
  });

  it("draws a code block edited in it as its diff", async () => {
    const doc = (word: string) =>
      `Kept.\n\n\`\`\`ts\nsame\n\`\`\`\n\n\`\`\`ts\n${word}\n\`\`\`\n`;
    const root = await swap(
      { name: "one.md", text: doc("old") },
      { name: "two.md", text: doc("new") },
    );
    const diff = await find(root, `${CARD} [data-testid="fence-diff"]`);
    expect(diff.dataset.old).toContain("old");
    expect(diff.textContent).toContain("new");
    expect(
      root.querySelectorAll(`${CARD} [data-testid="fence-diff"]`),
    ).toHaveLength(1);
    expect(root.querySelector("[data-fence-baseline]")).toBeNull();
  });

  it("folds what stayed when the page does, apart from the page's own folds", async () => {
    const stays = Array.from({ length: 8 }, (_, i) => `Stays ${i}.`);
    const doc = (word: string) => [`Says ${word}.`, ...stays].join("\n\n");
    const embeds: Given[] = [
      { name: "one.md", text: doc("old") },
      { name: "two.md", text: doc("new") },
    ];
    const write = ([a, b]: string[]): [string, string] => [
      [a, ...stays].join("\n\n"),
      [b, ...stays].join("\n\n"),
    ];
    const open = await compare(embeds, write);
    await find(open, `${CARD} ins.spec-ins`);
    expect(open.querySelector("[data-fold-key]")).toBeNull();

    const root = await compare(embeds, write, { fold: true });
    const inner = await find(root, `${CARD} [data-fold-key]`);
    expect(root.querySelectorAll("[data-fold-key]")).toHaveLength(2);
    fireEvent.click(inner);
    await waitFor(() =>
      expect(root.querySelector(`${CARD} [data-fold-key]`)).toBeNull(),
    );
    expect(root.querySelectorAll("[data-fold-key]")).toHaveLength(1);
  });

  it("names a file swapped inside it, and draws no card in the card", async () => {
    const deep: Given[] = [
      { name: "deep-one.ts", text: "old\n" },
      { name: "deep-two.ts", text: "new\n" },
    ];
    // In the document itself the two are compared.
    const root = await compare(deep, ([a, b]) => [`${a}\n`, `${b}\n`]);
    await find(root, '[data-testid="file-diff"]');

    const hosted = await compare(
      [
        ...deep,
        { name: "one.md", text: ([a]) => `Kept.\n\n${a}\n` },
        { name: "two.md", text: ([, b]) => `Kept.\n\n${b}\n` },
      ],
      ([, , a, b]) => [`${a}\n`, `${b}\n`],
    );
    const gone = await find(hosted, `${CARD} ${GONE}`);
    expect(gone.textContent).toContain("deep-one.ts");
    expect(gone.nextElementSibling?.textContent).toContain("deep-two.ts");
    expect(hosted.querySelectorAll(CARD)).toHaveLength(1);
    expect(hosted.querySelector('[data-testid="file-diff"]')).toBeNull();
    // Two links, as an embed in an embedded document is anyway.
    expect(hosted.querySelectorAll(`${CARD} a[href*="deep-"]`)).toHaveLength(2);
  });
});

describe("a swap with nothing to compare line by line (T-1037)", () => {
  /** What stands for the old file, and what for the new one after it. */
  async function apart(root: Element) {
    const old = await find(root, GONE);
    return { old, fresh: old.nextElementSibling as HTMLElement };
  }

  it("strikes the old one out above the new one", async () => {
    for (const [old, fresh] of [
      ["one.pdf", "two.pdf"],
      ["one.eml", "two.eml"],
      ["one.ts", "two.md"],
    ] as const) {
      const root = await swap(
        { name: old, text: "Subject: a\n\nold\n" },
        { name: fresh, text: "Subject: b\n\nnew\n" },
      );
      const sides = await apart(root);
      expect(sides.old.textContent).toContain(old);
      expect(sides.fresh.textContent).toContain(fresh);
      expect(root.querySelector(`${CARD}, ${PICTURES}`)).toBeNull();
      expect([...sides.fresh.classList]).toContain("spec-ins-block");
      expectOrzUnmarked(root);
    }
  });

  it("draws a picture and a text file each as what it is", async () => {
    const picture: Given = { name: "one.png" };
    const text: Given = { name: "two.ts", text: "code\n" };
    const gone = await apart(await swap(picture, text));
    expect(gone.old.querySelector("img")?.getAttribute("src")).toContain(
      "one.png",
    );
    expect(gone.fresh.textContent).toContain("two.ts");
    expect(gone.fresh.querySelector("img")).toBeNull();

    const came = await apart(await swap(text, picture));
    expect(came.old.textContent).toContain("two.ts");
    expect(came.old.querySelector("img")).toBeNull();
    expect(came.old.parentElement?.querySelector("img")?.src).toContain(
      "one.png",
    );
  });

  it("says a deleted file is gone, and still draws the new one", async () => {
    const { old, fresh } = await apart(
      await swap(
        { name: "one.ts", text: "old\n", gone: true },
        { name: "two.ts", text: "new\n" },
      ),
    );
    expect(old.textContent).toContain("one.ts");
    expect(old.textContent).toContain("deleted");
    expect(fresh.textContent).toContain("two.ts");
  });

  it("does not read a file too large to preview, nor draw a rewritten one", async () => {
    const over = await swap(
      { name: "one.txt", text: "old\n", size: 2 * 1024 * 1024 },
      { name: "two.txt", text: "new\n" },
    );
    await apart(over);
    expect(over.querySelector(CARD)).toBeNull();

    const rows = (word: string) =>
      Array.from({ length: 1001 }, (_, i) => `${word} ${i}`).join("\n");
    const rewritten = await swap(
      { name: "one.txt", text: rows("old") },
      { name: "two.txt", text: rows("new") },
    );
    await apart(rewritten);
    expect(rewritten.querySelector(CARD)).toBeNull();
  });

  it("keeps two names in the text they were written in", async () => {
    const root = await compare(
      [{ name: "one.ts" }, { name: "two.ts" }],
      ([a, b]) => [`Some **bold ${a}** text.\n`, `Some **bold ${b}** text.\n`],
    );
    const old = await find(root, "p strong del.spec-del");
    expect(old.textContent).toContain("one.ts");
    expect(root.querySelector("p strong ins.spec-ins")?.textContent).toContain(
      "two.ts",
    );
    expectOrzUnmarked(root);
    // A `<p>` holds no block.
    expect(root.querySelector("p div, p pre")).toBeNull();
  });

  it("keeps two links in their sentence, and a file of its own on its own", async () => {
    const write = ([a, b]: string[]): [string, string] => [
      `Read ${a} first.\n`,
      `Read ${b} first.\n`,
    ];
    const pdfs = await compare([{ name: "a.pdf" }, { name: "b.pdf" }], write);
    await find(pdfs, "del.spec-del");
    expect(pdfs.querySelector(GONE)).toBeNull();
    const mails = await compare([{ name: "a.eml" }, { name: "b.eml" }], write);
    await find(mails, GONE);
    expect(mails.querySelector("del.spec-del")).toBeNull();
  });
});

describe("a file that went from a table cell (T-1037)", () => {
  it("wears the class that marks it gone, and offers no line to comment on", async () => {
    const root = await compare([{ name: "one.ts", text: "old\n" }], ([a]) => [
      `| a | b |\n|---|---|\n| 1 | words ${a} |\n`,
      "| a | b |\n|---|---|\n| 1 | words |\n",
    ]);
    const card = await find(root, "td .spec-del-img");
    expect(card.tagName).not.toBe("IMG");
    expect(card.textContent).toContain("one.ts");
    expectOrzUnmarked(root);
    const name = [...card.querySelectorAll("*")].find(
      (el) => el.textContent === "one.ts",
    );
    expect(anchorRangeForNode(name?.firstChild as Node)).toBeNull();
  });
});

describe("the outside images of a swapped file", () => {
  const url = (id: number, project = "p") =>
    `/api/projects/${project}/attachments/${id}/download/a.md`;

  it("are looked for in the file it replaced as well", () => {
    expect(attachmentImages(url(2), url(1))).toEqual({
      slug: "p",
      at: [
        { kind: "attachment", attachment: 2 },
        { kind: "attachment", attachment: 1 },
      ],
    });
  });

  it("are the new file's alone where the old one is another project's", () => {
    expect(attachmentImages(url(2), url(1, "other"))?.at).toHaveLength(1);
    expect(attachmentImages(url(2), "https://img.example/a.png")?.at).toEqual([
      { kind: "attachment", attachment: 2 },
    ]);
  });
});

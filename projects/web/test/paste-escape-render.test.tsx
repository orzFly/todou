import { escapeMarkdown } from "@orz/ui-codemirror/extensions/escape-markdown";
import { waitFor } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { QUOTE_HOST } from "../src/components/issue/entry-actions-menu.tsx";
import { MarkdownView } from "../src/components/shared/markdown-view.tsx";
import { renderWithProviders } from "./render.tsx";

/**
 * orz proves `escapeMarkdown` against its own `Markdown`; a comment here is
 * drawn with todou's reference and attachment plugins on top, so the promise
 * that an escaped paste shows the clipboard as it was is checked again
 * through the renderer a comment actually goes through (T-1003).
 */

/** Whatever any of these builds, some of the source was read as syntax. */
const FORMATTING =
  "blockquote, em, strong, code, pre, h1, h2, h3, h4, h5, h6, ul, ol, table, hr, img, del, b, details";

type Row = {
  name: string;
  source: string;
  /** Every link the page may draw: the addresses written in the source. */
  links: Array<{ href: string; text: string }>;
};

const ROWS: Row[] = [
  {
    name: "a pasted chat log",
    source: [
      "[3 12 2026 18:09] alice: 我最近打算做个宏",
      "[3 12 2026 18:09] bob in reply to alice:",
      "> Photo",
      "就是这个",
    ].join("\n"),
    links: [],
  },
  {
    name: "inline emphasis, code and strikethrough",
    source: "*重要* 和 _斜体_ 和 `code` 和 ~~删除~~",
    links: [],
  },
  {
    name: "block markers at the start of a line",
    source: [
      "# 不是标题",
      "- 不是列表",
      "1. 不是编号",
      "+ 加号",
      "> 不是引用",
    ].join("\n"),
    links: [],
  },
  {
    name: "HTML, character references, a link and an image",
    source: "<b>粗</b> &amp; &#64; [链接](https://example.com) ![图](x.png)",
    links: [{ href: "https://example.com", text: "https://example.com" }],
  },
  {
    name: "a table and a setext heading",
    source: ["a | b", "--|--", "c | d", "", "标题", "---"].join("\n"),
    links: [],
  },
  {
    name: "a fence",
    source: ["```", "围栏", "```"].join("\n"),
    links: [],
  },
  {
    name: "underscores and asterisks inside words",
    source: "snake_case_name 和 2*3*4",
    links: [],
  },
];

async function mountComment(source: string): Promise<HTMLElement> {
  const { container } = renderWithProviders(
    <MarkdownView source={null} slug="demo" issueNumber={7} host={QUOTE_HOST}>
      {source}
    </MarkdownView>,
  );
  await waitFor(() => {
    expect(container.querySelector(".markdown-body")).not.toBeNull();
  });
  return container.querySelector(".markdown-body") as HTMLElement;
}

/** `textContent` runs paragraphs and broken lines together; lines are what a reader sees. */
function linesOf(text: string): string[] {
  return text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "");
}

function renderedLines(body: HTMLElement): string[] {
  const copy = body.cloneNode(true) as HTMLElement;
  for (const br of copy.querySelectorAll("br")) br.replaceWith("\n");
  for (const block of copy.querySelectorAll("p")) block.append("\n");
  return linesOf(copy.textContent ?? "");
}

describe("an escaped paste drawn as a comment", () => {
  it.each(ROWS.map((row): [string, Row] => [row.name, row]))(
    "shows %s as it was",
    async (_name, row) => {
      const body = await mountComment(escapeMarkdown(row.source));
      expect(
        [...body.querySelectorAll(FORMATTING)].map((el) => el.outerHTML),
      ).toEqual([]);
      expect(
        [...body.querySelectorAll("a")].map((a) => ({
          href: a.getAttribute("href"),
          text: a.textContent,
        })),
      ).toEqual(row.links);
      expect(renderedLines(body)).toEqual(linesOf(row.source));
    },
  );
});

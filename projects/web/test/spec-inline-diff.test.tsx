import { readPart } from "@orz/ui-content/names";
import { QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, waitFor } from "@testing-library/react";
import type { SpecCommentItem } from "@todou/shared";
import { describe, expect, it, vi } from "vitest";
import {
  attachmentsQuery,
  deletedAttachmentsQuery,
} from "../src/api/attachments.ts";
import { FENCE_DIFF_CLASS } from "../src/components/shared/markdown-view.tsx";
import {
  AnnotatedMarkdown,
  type DisplayedAnnotation,
} from "../src/components/spec/annotated-markdown.tsx";
import { changedLineRanges } from "../src/lib/spec-changes.ts";
import {
  changeDecorations,
  pairedFences,
} from "../src/lib/spec-decorations.ts";
import {
  buildSegmentIndex,
  type CellPart,
} from "../src/lib/spec-source-index.ts";
import { FENCE_SHAPES } from "./fence-shapes.ts";
import { compareImage, type Side } from "./orz-part.ts";
import { renderWithProviders, testQueryClient } from "./render.tsx";

// Same pin as spec-review-web: fences go through pierre's lazy surfaces. The
// ref callback emits pierre's first-line lifecycle signal synchronously, as
// its hot-cache path does before the parent wrapper's ref has run.
vi.mock("@pierre/diffs/react", () => {
  type Options = {
    onPostRender?: (
      node: HTMLElement,
      instance: unknown,
      phase: string,
    ) => void;
  };
  const markReady = (node: HTMLElement | null, options: Options) => {
    if (node === null || node.querySelector("diffs-container") !== null) return;
    const host = document.createElement("diffs-container");
    const line = document.createElement("div");
    line.dataset.line = "1";
    // pierre's own `diffs-container` attaches its shadow root itself once a
    // code view has loaded pierre; until then this stands in for it.
    (host.shadowRoot ?? host.attachShadow({ mode: "open" })).appendChild(line);
    node.appendChild(host);
    options.onPostRender?.(host, {}, "mount");
  };
  return {
    CodeView: ({
      items,
      options,
      containerRef,
    }: {
      items: Array<{ file: { contents: string } }>;
      options: Options;
      containerRef?: (node: HTMLDivElement | null) => void;
    }) => (
      <div
        ref={(node) => {
          containerRef?.(node);
          markReady(node, options);
        }}
      >
        <pre>
          <code>{items.map((item) => item.file.contents).join("\n")}</code>
        </pre>
      </div>
    ),
    // The real one draws per-line rows this environment has no layout for;
    // what a test here can still pin is which fence got which two bodies.
    MultiFileDiff: ({
      oldFile,
      newFile,
      options,
    }: {
      oldFile: { contents: string };
      newFile: { contents: string };
      options: Options;
    }) => (
      <div
        ref={(node) => markReady(node, options)}
        data-testid="fence-diff"
        data-old={oldFile.contents}
      >
        {newFile.contents}
      </div>
    ),
  };
});

async function renderDiff(
  before: string,
  after: string,
  annotations: DisplayedAnnotation[] = [],
  compareLabels?: { before: string; after: string },
) {
  // Nothing on the card: every image is this project's file drawn as written,
  // with nothing left to look up.
  const client = testQueryClient();
  client.setQueryData(attachmentsQuery("p", 1).queryKey, []);
  client.setQueryData(deletedAttachmentsQuery("p", 1).queryKey, []);
  const view = renderWithProviders(
    <AnnotatedMarkdown
      source={null}
      slug="p"
      issueNumber={1}
      body={after}
      baselineBody={before}
      annotations={annotations}
      compareLabels={compareLabels}
      changedRanges={changedLineRanges(before, after)}
      onStage={() => {}}
      onEditDraft={() => {}}
      onRemoveDraft={() => {}}
      onResolve={() => {}}
    />,
    client,
  );
  const container = await waitFor(() => {
    const el = view.getByTestId("annotated-markdown");
    if (el.querySelector("[data-loc]") === null) {
      throw new Error("not rendered yet");
    }
    return el;
  });
  return { view, container };
}

const texts = (container: HTMLElement, selector: string) =>
  [...container.querySelectorAll(selector)].map((el) => el.textContent);

/** A legal whole-block placement restores one semantic node, not its source. */
function restoredBlock(container: HTMLElement, tag: string): Element {
  const restored = container.querySelectorAll(`${tag}.spec-del-structure`);
  expect(restored).toHaveLength(1);
  expect(container.querySelectorAll(".spec-del-structure")).toHaveLength(1);
  expect(container.querySelector("del.spec-del-block")).toBeNull();
  const node = restored.item(0);
  if (node === null) throw new Error(`no restored ${tag}`);
  return node;
}

/** T-163's repro, verbatim from the card: a paragraph replaced by a table. */
const REPRO_BEFORE =
  "## 结论\n\n这一段会被整段删掉，用来看纯删除的 marker 还在不在。\n";
const REPRO_AFTER = [
  "## 结论",
  "",
  "| 引擎 | 渠道 | 判定 |",
  "| --- | --- | --- |",
  "| 行证据 | 纯新增 pair | `blocksFullyInLines` |",
  "| 覆盖证据 | 重写 pair | `blocksFullyCoveredByText` |",
  "",
].join("\n");

describe("word-level diff in the rendered view (T-142)", () => {
  it("marks the edited Chinese word instead of the paragraph", async () => {
    const { container } = await renderDiff(
      "# 设计\n\n这是一个中文段落，需要微调其中的措辞。\n",
      "# 设计\n\n这是一个中文段落，需要调整其中的措辞。\n",
    );
    expect(texts(container, "ins.spec-ins")).toEqual(["调整"]);
    expect(texts(container, "del.spec-del")).toEqual(["微调"]);
    // The block wash still marks the paragraph — it drives the ↑↓ nav.
    expect(container.querySelector("p.spec-changed")).not.toBeNull();
  });

  it("marks the replaced English word", async () => {
    const { container } = await renderDiff(
      "The quick brown fox jumps over the lazy dog.\n",
      "The quick brown cat jumps over the lazy dog.\n",
    );
    expect(texts(container, "ins.spec-ins")).toEqual(["cat"]);
    expect(texts(container, "del.spec-del")).toEqual(["fox"]);
  });

  // The indent and the `>` that open a line are in the source and not in the
  // text drawn from it, which used to leave the whole run unmarkable (T-1171).
  it.each([
    { name: "a list item", first: "- ", next: "  " },
    { name: "a quotation", first: "> ", next: "> " },
  ])("marks a word on a later line of $name", async ({ first, next }) => {
    const body = (word: string) =>
      `${first}The quick brown\n${next}${word} jumps over\n${next}the lazy dog.\n`;
    const { container } = await renderDiff(body("fox"), body("cat"));
    expect(texts(container, "ins.spec-ins")).toEqual(["cat"]);
    expect(texts(container, "del.spec-del")).toEqual(["fox"]);
  });

  it("shows a word removed from a later line of a list item", async () => {
    const { container } = await renderDiff(
      "- The quick brown\n  fox jumps over the lazy dog.\n",
      "- The quick brown\n  fox jumps over the dog.\n",
    );
    expect(texts(container, "del.spec-del").join("").trim()).toBe("lazy");
    expect(container.querySelector("ins.spec-ins")).toBeNull();
  });

  it("paints a comment on its own words in a wrapped list item", async () => {
    const body = "- alpha one\n  beta two\n  gamma three\n";
    const draft = (
      key: string,
      [start, colStart]: [number, number],
      [end, colEnd]: [number, number],
    ): DisplayedAnnotation => ({
      kind: "draft",
      key,
      start,
      end,
      colStart,
      colEnd,
      draft: {
        id: key,
        anchor: {
          path: "design.md",
          version: 1,
          line_start: start,
          line_end: end,
          col_start: colStart,
          col_end: colEnd,
        },
        quote: "",
        body: "why",
      },
    });
    const { container } = await renderDiff(body, body, [
      draft("word", [2, 3], [2, 6]),
      draft("over", [2, 8], [3, 7]),
    ]);
    expect(texts(container, '[data-mark-key="word"]')).toEqual(["beta"]);
    // One mark over the break, as in a paragraph: two would be drawn apart.
    expect(texts(container, '[data-mark-key="over"]')).toEqual(["two\ngamma"]);
  });

  it("keeps emphasis markers out of the highlight", async () => {
    const { container } = await renderDiff(
      "这是 **强调** 的段落。\n",
      "这是 **重点** 的段落。\n",
    );
    expect(texts(container, "ins.spec-ins")).toEqual(["重点"]);
    expect(container.querySelector("strong .spec-ins")).not.toBeNull();
  });

  it("lights the changed table row, not the whole table", async () => {
    const { container } = await renderDiff(
      "| 甲 | 乙 |\n| --- | --- |\n| 一 | 二 |\n| 三 | 四 |\n",
      "| 甲 | 乙 |\n| --- | --- |\n| 一 | 贰 |\n| 三 | 四 |\n",
    );
    const table = container.querySelector("table");
    expect(table?.classList.contains("spec-changed")).toBe(false);
    const changedRows = container.querySelectorAll("tr.spec-changed");
    expect(changedRows).toHaveLength(1);
    expect(changedRows[0]?.textContent).toContain("一");
    expect(texts(container, "ins.spec-ins")).toEqual(["贰"]);
    expect(texts(container, "del.spec-del")).toEqual(["二"]);
  });

  it("restores a removed paragraph after the retained paragraph", async () => {
    const { container } = await renderDiff(
      "# 设计\n\n第一段。\n\n第二段。\n",
      "# 设计\n\n第一段。\n",
    );
    const removed = restoredBlock(container, "p");
    expect(removed.textContent).toBe("第二段。");
    expect(removed.previousElementSibling?.textContent).toBe("第一段。");
    expect(removed.parentElement).toBe(
      container.querySelector("h1")?.parentElement,
    );
    expect(removed.nextElementSibling).toBeNull();
    expect(texts(container, "p")).toEqual(["第一段。", "第二段。"]);
  });

  it("leaves code fences alone", async () => {
    const { container } = await renderDiff(
      "intro\n\n```ts\nconst a = 1;\n```\n",
      "outro\n\n```ts\nconst a = 2;\n```\n",
    );
    expect(container.querySelector("pre .spec-ins")).toBeNull();
    await waitFor(() => {
      expect(
        container.querySelector("[data-testid='fence-diff']")?.textContent,
      ).toBe("const a = 2;\n");
    });
    expect(texts(container, "ins.spec-ins")).toEqual(["outro"]);
  });

  it("renders nothing extra without a baseline", async () => {
    const view = renderWithProviders(
      <AnnotatedMarkdown
        source={null}
        slug="p"
        issueNumber={1}
        body={"这是一个中文段落，需要调整其中的措辞。\n"}
        annotations={[]}
        onStage={() => {}}
        onEditDraft={() => {}}
        onRemoveDraft={() => {}}
        onResolve={() => {}}
      />,
    );
    const container = await waitFor(() => {
      const el = view.getByTestId("annotated-markdown");
      if (el.querySelector("[data-loc]") === null) throw new Error("waiting");
      return el;
    });
    expect(container.querySelector(".spec-ins")).toBeNull();
    expect(container.querySelector(".spec-del")).toBeNull();
  });

  it("keeps text-node identity across a re-render with decorations on (T-60)", async () => {
    const before = "这是一个中文段落，需要微调其中的措辞。\n";
    const after = "这是一个中文段落，需要调整其中的措辞。\n";
    const annotations: DisplayedAnnotation[] = [];
    const client = testQueryClient();
    const tree = (
      <QueryClientProvider client={client}>
        <AnnotatedMarkdown
          source={null}
          slug="p"
          issueNumber={1}
          body={after}
          baselineBody={before}
          annotations={annotations}
          changedRanges={changedLineRanges(before, after)}
          onStage={() => {}}
          onEditDraft={() => {}}
          onRemoveDraft={() => {}}
          onResolve={() => {}}
        />
      </QueryClientProvider>
    );
    const view = render(tree);
    const paragraph = await waitFor(() => {
      const el = view.container.querySelector("p[data-loc]");
      if (el === null) throw new Error("not rendered yet");
      return el;
    });
    const mark = view.container.querySelector("ins.spec-ins");
    view.rerender(tree);
    expect(view.container.querySelector("p[data-loc]")).toBe(paragraph);
    expect(view.container.querySelector("ins.spec-ins")).toBe(mark);
  });
});

describe("wholly-new blocks get one highlight (T-158)", () => {
  it("marks a brand-new paragraph as a block, with no marks inside", async () => {
    const { container } = await renderDiff(
      "# 设计\n\n第一段。\n",
      "# 设计\n\n第一段。\n\n第二段完全是新的内容。\n",
    );
    const added = container.querySelector("p.spec-ins-block");
    expect(added?.textContent).toBe("第二段完全是新的内容。");
    expect(added?.querySelector("ins.spec-ins")).toBeNull();
    // The 6% "something changed" wash would only sit under the 12% one.
    expect(added?.classList.contains("spec-changed")).toBe(false);
  });

  it("keeps word-level marks for words inserted into a heading", async () => {
    const { container } = await renderDiff(
      "## 5. 引擎矩阵\n",
      "## 5. 引擎与渠道矩阵\n",
    );
    expect(texts(container, "ins.spec-ins")).toEqual(["与渠道"]);
    expect(container.querySelector(".spec-ins-block")).toBeNull();
  });

  it("marks a brand-new table once, not once per cell", async () => {
    const { container } = await renderDiff(
      "## 矩阵\n",
      "## 矩阵\n\n| 引擎 | 渠道 |\n| --- | --- |\n| A | B |\n",
    );
    expect(container.querySelector("table.spec-ins-block")).not.toBeNull();
    expect(container.querySelectorAll("tr.spec-ins-block")).toHaveLength(0);
    expect(container.querySelector("table .spec-ins")).toBeNull();
  });

  it("marks a row added to an existing table, not the table", async () => {
    const { container } = await renderDiff(
      "| 甲 | 乙 |\n| --- | --- |\n| 一 | 二 |\n",
      "| 甲 | 乙 |\n| --- | --- |\n| 一 | 二 |\n| 三 | 四 |\n",
    );
    const rows = container.querySelectorAll("tr.spec-ins-block");
    expect(rows).toHaveLength(1);
    expect(rows[0]?.textContent).toContain("三");
    expect(container.querySelector("table.spec-ins-block")).toBeNull();
    expect(container.querySelector("ins.spec-ins")).toBeNull();
  });

  it("marks a brand-new list once, not once per item", async () => {
    const { container } = await renderDiff(
      "## 要点\n",
      "## 要点\n\n- 甲项\n- 乙项\n",
    );
    expect(container.querySelector("ul.spec-ins-block")).not.toBeNull();
    expect(container.querySelectorAll("li.spec-ins-block")).toHaveLength(0);
    expect(container.querySelector("ul .spec-ins")).toBeNull();
  });

  it("marks an item added to an existing list, not the list", async () => {
    const { container } = await renderDiff(
      "- 甲项\n- 乙项\n",
      "- 甲项\n- 乙项\n- 丙项\n",
    );
    const items = container.querySelectorAll("li.spec-ins-block");
    expect(items).toHaveLength(1);
    expect(items[0]?.textContent).toBe("丙项");
    expect(container.querySelector("ul.spec-ins-block")).toBeNull();
  });

  it("still finds the new block when jsdiff merged it with an edit", async () => {
    // No unchanged line between the two edits, so they arrive as one
    // rewrite pair and the line range proves nothing about either half.
    const { container } = await renderDiff(
      "## 引擎矩阵\n",
      "## 引擎与渠道矩阵\n\n新增的一整段说明文字。\n",
    );
    const added = container.querySelector("p.spec-ins-block");
    expect(added?.textContent).toBe("新增的一整段说明文字。");
    expect(added?.querySelector("ins.spec-ins")).toBeNull();
    expect(texts(container, "h2 ins.spec-ins")).toEqual(["与渠道"]);
  });

  it("restores a whole paragraph removed inside a rewrite", async () => {
    const { container } = await renderDiff(
      "段落甲。\n\n段落乙。\n",
      "段落甲改。\n",
    );
    const removed = restoredBlock(container, "p");
    expect(removed.textContent).toBe("段落乙。");
    expect(texts(container, "del.spec-del")).not.toContain("段落乙。");
    // Nothing new follows it, so it settles after the block that stayed.
    expect(removed.previousElementSibling?.textContent).toBe("段落甲改。");
    expect(removed.previousElementSibling?.tagName).toBe("P");
    expect(removed.nextElementSibling).toBeNull();
    expect(texts(container, "p")).toEqual(["段落甲改。", "段落乙。"]);
  });

  it("carries the block class across the pre → CodeBlock swap", async () => {
    const { container } = await renderDiff(
      "## 示例\n",
      "## 示例\n\n```ts\nconst a = 1;\n```\n",
    );
    const wrapper = container.querySelector("div[data-loc].spec-ins-block");
    expect(wrapper?.querySelector("pre")).not.toBeNull();
  });

  it("takes the whole table when a paragraph became one (T-163)", async () => {
    const { container } = await renderDiff(REPRO_BEFORE, REPRO_AFTER);
    expect(container.querySelector("table.spec-ins-block")).not.toBeNull();
    // The old paragraph's words used to match into the cells, leaving word
    // boxes behind and striking the paragraph through the header row.
    expect(container.querySelector("table .spec-ins")).toBeNull();
    expect(container.querySelector("table .spec-del")).toBeNull();
    const removed = restoredBlock(container, "p");
    expect(removed.textContent).toBe(REPRO_BEFORE.trimEnd().split("\n")[2]);
    expect(removed.previousElementSibling).toBe(container.querySelector("h2"));
    expect(removed.nextElementSibling).toBe(
      container.querySelector("table.spec-ins-block"),
    );
    expect(removed.parentElement).toBe(
      container.querySelector("table")?.parentElement,
    );
  });

  it("still paints an annotation anchored inside a wholly-new block", async () => {
    const { container } = await renderDiff(
      "# 设计\n",
      "# 设计\n\n这是新增的一整段。\n",
      [
        {
          key: "c1",
          kind: "comment",
          item: comment(1, { line_start: 3, line_end: 3 }),
          start: 3,
          end: 3,
          colStart: 1,
          colEnd: 2,
        },
      ],
    );
    const added = container.querySelector("p.spec-ins-block");
    expect(added).not.toBeNull();
    expect(added?.querySelector("mark.spec-mark-comment")?.textContent).toBe(
      "这是",
    );
  });
});

describe("what the engine emits for T-163's repro", () => {
  it("plans one restored paragraph, one new table, and no word marks", () => {
    // A paragraph never pairs with a table cell, so no word marks leak into
    // the new table when the old paragraph is restored beside it.
    const decorations = changeDecorations(
      buildSegmentIndex(REPRO_BEFORE),
      buildSegmentIndex(REPRO_AFTER),
    );
    expect(decorations.spans).toEqual([]);
    expect(decorations.deletions).toEqual([]);
    expect(decorations.structures).toHaveLength(1);
    const structure = decorations.structures[0];
    expect(structure).toMatchObject({
      old: {
        type: "paragraph",
        start: REPRO_BEFORE.indexOf("这一段"),
        end: REPRO_BEFORE.trimEnd().length,
      },
      parent: null,
      after: { type: "heading", start: 0, end: "## 结论".length },
      order: 1,
      fallback: {
        at: "## 结论".length,
        text: REPRO_BEFORE.trimEnd().split("\n")[2],
      },
    });
    expect(structure?.fallback.parts).toBeUndefined();
    expect(decorations.blocks).toHaveLength(1);
    const block = decorations.blocks[0];
    expect(REPRO_AFTER.slice(block?.start ?? 0, block?.end ?? 0)).toBe(
      REPRO_AFTER.trimEnd().split("\n").slice(2).join("\n"),
    );
    // The fallback caret is the predecessor's end, not the table's start.
    expect(structure?.fallback.at).toBeLessThan(block?.start ?? 0);
  });
});

/** T-180's repro, verbatim from the card: one list item rewritten end to end. */
const REWRITE_BEFORE = [
  "## 变更",
  "",
  "- `format.ts` 增加 `displayWidth()`（East Asian Wide/Fullwidth 区间硬编码，不引依赖），`table()` 改用它补齐。CJK 标题的列表从「必错位」变成对齐可读——这是「可读输出」的字面修复。",
  "",
].join("\n");
const REWRITE_AFTER = [
  "## 变更",
  "",
  "- 引入 [`string-width`](https://github.com/sindresorhus/string-width)（sindresorhus，纯 ESM，无 native 依赖），`table()` 的 padding 改按它计宽。CJK 双宽、emoji、零宽符、ANSI 转义都由库处理，比手搓区间表可靠。CJK 标题的列表从「必错位」变成对齐可读——这是「可读输出」的字面修复。",
  "",
].join("\n");

describe("a heavily rewritten line collapses to few coherent chunks (T-180)", () => {
  it("strikes the old line through in two pieces, not eight", async () => {
    const { container } = await renderDiff(REWRITE_BEFORE, REWRITE_AFTER);
    // The card measured eight: `format.ts`→`引入`, `East`→`sindresorhus，纯`
    // and six more pairings that meant nothing.
    expect(texts(container, "del.spec-del")).toEqual([
      "format.ts 增加 displayWidth()（East Asian Wide/Fullwidth 区间硬编码，不引",
      "改用它补齐。CJK",
    ]);
    // The insertion is two spans; the link and its code span cut the first one
    // into neighbouring elements, which reads as one highlight.
    expect(texts(container, "ins.spec-ins").join("")).toBe(
      "引入 string-width（sindresorhus，纯 ESM，无 native 的 padding 改按它计宽。CJK 双宽、emoji、零宽符、ANSI 转义都由库处理，比手搓区间表可靠。CJK ",
    );
  });

  it("leaves the anchors that outweigh the rewrite unmarked", async () => {
    const { container } = await renderDiff(REWRITE_BEFORE, REWRITE_AFTER);
    const marked = texts(container, "ins.spec-ins, del.spec-del").join("");
    // The sentence the edit never touched, and the anchor mid-line that ties
    // with the change beside it and so stands.
    expect(marked).not.toContain("标题的列表从「必错位」");
    expect(marked).not.toContain("依赖）");
    expect(container.querySelector("li.spec-changed")).not.toBeNull();
  });
});

/**
 * T-209's repro: a paragraph is deleted and the heading beneath it renumbered.
 * The line diff used to hand this over as one 1×1 rewrite pair — paragraph
 * against heading — plus a bare deletion of the old heading, because a blank
 * line between them counted as an anchor. Aligning the whole document at once
 * puts both headings in the same run (T-211).
 */
const T209_PARA =
  "上一版把裁决写在评论里，读者要在时间线里翻找才能知道当前版本过没过；这一版把裁决落到卡片头部的固定位置，任何时候打开都能一眼看到，不必回溯历史。";
const T209_BEFORE = [
  "### 5.4 服务端",
  "",
  T209_PARA,
  "",
  "### 5.5 CLI",
  "",
  "CLI 侧只加一个等待命令。",
  "",
].join("\n");
const T209_AFTER = [
  "### 5.4 服务端",
  "",
  "### 5.6 CLI",
  "",
  "CLI 侧只加一个等待命令。",
  "",
].join("\n");

/** A table to take rows out of, and then to take away whole. */
const T209_TABLE_ROWS = [
  "| 引擎 | 渠道 | 判定 |",
  "| --- | --- | --- |",
  "| 行证据 | 纯新增 pair | `blocksFullyInLines` |",
  "| 覆盖证据 | 重写 pair | `blocksFullyCoveredByText` |",
  "| 第三行 | 会被删掉 | 用来看删行 |",
];
const T209_TABLE_BEFORE = [
  "## 矩阵",
  "",
  ...T209_TABLE_ROWS,
  "",
  "后面还有一段话。",
  "",
].join("\n");

describe("removals read as removals (T-209)", () => {
  it("pairs the renumbered heading across the deleted paragraph (T-211)", async () => {
    const { container } = await renderDiff(T209_BEFORE, T209_AFTER);
    // The pair used to hang all 72 characters off `5.6 CLI` as one `<del>`;
    // T-209 then refused the pair outright, which cost the renumbering its
    // word-level diff and put a second marker on the heading that survived.
    expect(texts(container, "h3 del.spec-del")).toEqual(["5.5"]);
    expect(texts(container, "h3 ins.spec-ins")).toEqual(["5.6"]);
    expect(container.querySelector(".spec-ins-block")).toBeNull();
    const removed = restoredBlock(container, "p");
    expect(removed.textContent).toBe(T209_PARA);
    expect(removed.previousElementSibling?.textContent).toBe("5.4 服务端");
    expect(removed.nextElementSibling).toBe(
      container.querySelectorAll("h3")[1],
    );
    expect(removed.parentElement).toBe(
      container.querySelector("h3")?.parentElement,
    );
  });

  it("shows a removed paragraph whole, well past the old 48-character cut", async () => {
    const { container } = await renderDiff(
      `## 结论\n\n${T209_PARA}\n\n留下的一段。\n`,
      "## 结论\n\n留下的一段。\n",
    );
    const removed = restoredBlock(container, "p");
    expect(removed.textContent).toBe(T209_PARA);
    expect(removed.textContent).not.toContain("…");
    expect(removed.previousElementSibling).toBe(container.querySelector("h2"));
    expect(removed.nextElementSibling?.textContent).toBe("留下的一段。");
    expect(texts(container, "p")).toEqual([T209_PARA, "留下的一段。"]);
  });

  it("shows a removed table row in place (T-221)", async () => {
    const { container } = await renderDiff(
      T209_TABLE_BEFORE,
      T209_TABLE_BEFORE.replace(`${T209_TABLE_ROWS[4]}\n`, ""),
    );
    // T-209 quoted the row's source above the table, because a cell that had
    // no counterpart had nowhere else to go. The table is one leaf now, so the
    // row goes back into it, struck through, where it used to be.
    expect(container.querySelector("del.spec-del-block")).toBeNull();
    const removed = container.querySelectorAll("tr.spec-del-row");
    expect(removed).toHaveLength(1);
    expect(texts(container, "tr.spec-del-row td")).toEqual([
      "第三行",
      "会被删掉",
      "用来看删行",
    ]);
    const body = container.querySelector("tbody");
    expect([...(body?.children ?? [])].at(-1)).toBe(removed[0]);
  });

  it("restores every row and the formatting of a removed table in place", async () => {
    const { container } = await renderDiff(
      T209_TABLE_BEFORE,
      "## 矩阵\n\n后面还有一段话。\n",
    );
    const removed = restoredBlock(container, "table");
    expect(container.querySelectorAll("table")).toHaveLength(1);
    expect(texts(container, "table thead th")).toEqual([
      "引擎",
      "渠道",
      "判定",
    ]);
    const rows = removed.querySelectorAll("tbody > tr");
    expect(rows).toHaveLength(3);
    expect(
      [...rows].map((row) =>
        [...row.querySelectorAll("td")].map((cell) => cell.textContent),
      ),
    ).toEqual([
      ["行证据", "纯新增 pair", "blocksFullyInLines"],
      ["覆盖证据", "重写 pair", "blocksFullyCoveredByText"],
      ["第三行", "会被删掉", "用来看删行"],
    ]);
    expect(texts(container, "table code")).toEqual([
      "blocksFullyInLines",
      "blocksFullyCoveredByText",
    ]);
    expect(removed.querySelector(".spec-del-row, .spec-del-cell")).toBeNull();
    expect(removed.previousElementSibling).toBe(container.querySelector("h2"));
    expect(removed.nextElementSibling?.textContent).toBe("后面还有一段话。");
    expect(removed.parentElement).toBe(
      container.querySelector("h2")?.parentElement,
    );
  });
});

describe("whole-block deletions preserve semantic structure", () => {
  it("restores paragraph formatting and links once between retained siblings", async () => {
    const { container } = await renderDiff(
      "## Section\n\nRemoved **bold** and *emphasis*, `code`, [reference](/guide).\n\nRetained body.\n",
      "## Section\n\nRetained body.\n",
    );
    const removed = restoredBlock(container, "p");
    expect(removed.textContent).toBe(
      "Removed bold and emphasis, code, reference.",
    );
    expect(removed.querySelector("strong")?.textContent).toBe("bold");
    expect(removed.querySelector("em")?.textContent).toBe("emphasis");
    expect(removed.querySelector("code")?.textContent).toBe("code");
    expect(removed.querySelector("a")?.textContent).toBe("reference");
    expect(removed.querySelector("a")?.getAttribute("href")).toBe("/guide");
    expect(removed.previousElementSibling).toBe(container.querySelector("h2"));
    expect(removed.nextElementSibling?.textContent).toBe("Retained body.");
    expect(removed.parentElement).toBe(
      container.querySelector("h2")?.parentElement,
    );
    expect(texts(container, "p")).toEqual([
      "Removed bold and emphasis, code, reference.",
      "Retained body.",
    ]);
  });

  it("restores a removed heading at its original level with inline formatting", async () => {
    const { container } = await renderDiff(
      "Retained intro.\n\n### Removed **heading** with `code`\n\nRetained body.\n",
      "Retained intro.\n\nRetained body.\n",
    );
    const removed = restoredBlock(container, "h3");
    expect(removed.textContent).toBe("Removed heading with code");
    expect(removed.querySelector("strong")?.textContent).toBe("heading");
    expect(removed.querySelector("code")?.textContent).toBe("code");
    expect(container.querySelectorAll("h3")).toHaveLength(1);
    expect(removed.previousElementSibling?.textContent).toBe("Retained intro.");
    expect(removed.nextElementSibling?.textContent).toBe("Retained body.");
    expect(removed.parentElement).toBe(
      container.querySelector("p")?.parentElement,
    );
  });

  it.each([
    ["unordered", "- **First**\n- *Second*", "ul"],
    ["ordered", "3. **First**\n4. *Second*", "ol"],
  ])(
    "restores a whole %s list once, preserving items and formatting",
    async (_kind, source, tag) => {
      const { container } = await renderDiff(
        `## Section\n\n${source}\n\nRetained body.\n`,
        "## Section\n\nRetained body.\n",
      );
      const removed = restoredBlock(container, tag);
      expect(container.querySelectorAll(tag)).toHaveLength(1);
      expect(removed.querySelectorAll(":scope > li")).toHaveLength(2);
      expect(removed.querySelector("li strong")?.textContent).toBe("First");
      expect(removed.querySelector("li em")?.textContent).toBe("Second");
      expect(removed.querySelector("li.spec-del-structure")).toBeNull();
      expect(removed.previousElementSibling).toBe(
        container.querySelector("h2"),
      );
      expect(removed.nextElementSibling?.textContent).toBe("Retained body.");
      expect(removed.parentElement).toBe(
        container.querySelector("h2")?.parentElement,
      );
      if (tag === "ol") {
        expect(removed.getAttribute("start")).toBe("3");
        expect(
          [...removed.querySelectorAll(":scope > li")].map((item) =>
            item.getAttribute("value"),
          ),
        ).toEqual(["3", "4"]);
        expect(texts(container, "ol .spec-list-number-old")).toEqual([
          "3. ",
          "4. ",
        ]);
        expect(texts(container, "ol > li")).toEqual(["3. First", "4. Second"]);
      } else {
        expect(texts(container, "ul > li")).toEqual(["First", "Second"]);
      }
    },
  );

  it("keeps the source-marker fallback when a retained list splits into two containers", async () => {
    // Both retained items match, but their old list maps to two current lists.
    // A table separates them without pairing with the deleted prose item.
    // There is no unique legal list parent for the removed li.
    const before = "- retained alpha\n- **deleted middle**\n- retained omega\n";
    const after =
      "- retained alpha\n\n| separator |\n| --- |\n| divider |\n\n- retained omega\n";
    const decorations = changeDecorations(
      buildSegmentIndex(before),
      buildSegmentIndex(after),
    );
    expect(decorations.structures).toEqual([]);
    expect(decorations.deletions).toEqual([
      {
        at: after.indexOf("| separator |"),
        text: "- **deleted middle**",
        block: true,
      },
    ]);
    const { container } = await renderDiff(before, after);
    const markers = container.querySelectorAll("del.spec-del-block");
    expect(markers).toHaveLength(1);
    expect(markers[0]?.textContent).toBe("- **deleted middle**");
    expect(markers[0]?.querySelector("strong, li")).toBeNull();
    expect(markers[0]?.previousElementSibling).toBe(
      container.querySelector("ul"),
    );
    expect(markers[0]?.nextElementSibling).toBe(
      container.querySelector("table"),
    );
    expect(markers[0]?.parentElement).toBe(
      container.querySelector("ul")?.parentElement,
    );
    expect(container.querySelector(".spec-del-structure")).toBeNull();
    expect(texts(container, "ul > li")).toEqual([
      "retained alpha",
      "retained omega",
    ]);
  });

  it("keeps image parts and source order in an unmapped-list marker fallback", async () => {
    const imageUrl = "/retired-shot.png";
    const removedSource = `- **deleted middle** ![shot](${imageUrl})`;
    const before = `- retained alpha\n${removedSource}\n- retained omega\n`;
    const after =
      "- retained alpha\n\n| separator |\n| --- |\n| divider |\n\n- retained omega\n";
    const decorations = changeDecorations(
      buildSegmentIndex(before),
      buildSegmentIndex(after),
    );
    expect(decorations.structures).toEqual([]);
    expect(decorations.deletions).toEqual([
      {
        at: after.indexOf("| separator |"),
        text: removedSource,
        block: true,
        parts: [
          { kind: "text", text: "- **deleted middle** " },
          { kind: "image", url: imageUrl, alt: "shot" },
        ],
      },
    ]);
    const { container } = await renderDiff(before, after);
    const markers = container.querySelectorAll("del.spec-del-block");
    expect(markers).toHaveLength(1);
    const marker = markers[0];
    expect(marker?.textContent).toBe("- **deleted middle** ");
    expect(
      [...(marker?.childNodes ?? [])].map((node) =>
        node.nodeType === 1 ? (node as Element).tagName : node.textContent,
      ),
    ).toEqual(["- **deleted middle** ", "IMG"]);
    expect(marker?.querySelector("img")?.getAttribute("src")).toBe(imageUrl);
    expect(marker?.querySelector("img")?.getAttribute("alt")).toBe("shot");
    expect(container.querySelectorAll(`img[src="${imageUrl}"]`)).toHaveLength(
      1,
    );
    expect(marker?.previousElementSibling).toBe(container.querySelector("ul"));
    expect(marker?.nextElementSibling).toBe(container.querySelector("table"));
    expect(marker?.parentElement).toBe(
      container.querySelector("ul")?.parentElement,
    );
    expect(container.querySelector(".spec-del-structure")).toBeNull();
    expect(texts(container, "ul > li")).toEqual([
      "retained alpha",
      "retained omega",
    ]);
  });
});

/** T-221's fixtures: one three-column table, edited nine different ways. */
const T221_BEFORE = [
  "## 矩阵",
  "",
  "| 名称 | 渠道 | 判定 |",
  "| --- | --- | --- |",
  "| 行证据 | 纯新增 | A |",
  "| 覆盖证据 | 重写 | B |",
  "| 第三行 | 会被删掉 | C |",
  "",
  "后面还有一段话。",
  "",
].join("\n");
const t221 = (...rows: string[]) =>
  ["## 矩阵", "", ...rows, "", "后面还有一段话。", ""].join("\n");
/** D: the middle column goes. */
const T221_DROP_MIDDLE = t221(
  "| 名称 | 判定 |",
  "| --- | --- |",
  "| 行证据 | A |",
  "| 覆盖证据 | B |",
  "| 第三行 | C |",
);
/** D2: the last column goes. */
const T221_DROP_LAST = t221(
  "| 名称 | 渠道 |",
  "| --- | --- |",
  "| 行证据 | 纯新增 |",
  "| 覆盖证据 | 重写 |",
  "| 第三行 | 会被删掉 |",
);
/** J: a column arrives in the middle. */
const T221_ADD_COLUMN = t221(
  "| 名称 | 渠道 | 备注 | 判定 |",
  "| --- | --- | --- | --- |",
  "| 行证据 | 纯新增 | 甲 | A |",
  "| 覆盖证据 | 重写 | 乙 | B |",
  "| 第三行 | 会被删掉 | 丙 | C |",
);
/** K: two columns change places, and nothing else. */
const T221_SWAP = t221(
  "| 名称 | 判定 | 渠道 |",
  "| --- | --- | --- |",
  "| 行证据 | A | 纯新增 |",
  "| 覆盖证据 | B | 重写 |",
  "| 第三行 | C | 会被删掉 |",
);
/** L: one header is renamed. */
const T221_RENAME = t221(
  "| 名称 | 来源渠道 | 判定 |",
  "| --- | --- | --- |",
  "| 行证据 | 纯新增 | A |",
  "| 覆盖证据 | 重写 | B |",
  "| 第三行 | 会被删掉 | C |",
);
/** M: a row and a column go together. */
const T221_DROP_BOTH = t221(
  "| 名称 | 判定 |",
  "| --- | --- |",
  "| 行证据 | A |",
  "| 第三行 | C |",
);
/** O: one cell is edited while a column goes. */
const T221_EDIT_AND_DROP = t221(
  "| 名称 | 判定 |",
  "| --- | --- |",
  "| 行证据 | A |",
  "| 覆盖证据 | B 改 |",
  "| 第三行 | C |",
);
/** N: two tables with the same header; only the second one loses a column. */
const T221_TWO_TABLES = [
  "## 甲",
  "",
  "| 名称 | 渠道 | 判定 |",
  "| --- | --- | --- |",
  "| 一 | 二 | 三 |",
  "",
  "## 乙",
  "",
  "| 名称 | 渠道 | 判定 |",
  "| --- | --- | --- |",
  "| 四 | 五 | 六 |",
  "",
].join("\n");
const T221_TWO_TABLES_AFTER = T221_TWO_TABLES.replace(
  "| 名称 | 渠道 | 判定 |\n| --- | --- | --- |\n| 四 | 五 | 六 |",
  "| 名称 | 判定 |\n| --- | --- |\n| 四 | 六 |",
);
/** A cell emptied in place; today's engine turns this into a source marker. */
const T221_FILLED = "| a | b |\n| --- | --- |\n| 1 | 2 |\n| 3 | 4 |\n";
const T221_EMPTIED = "| a | b |\n| --- | --- |\n| 1 | 2 |\n| 3 |  |\n";

const decorationsOf = (before: string, after: string) =>
  changeDecorations(buildSegmentIndex(before), buildSegmentIndex(after));

/**
 * A row of stand-in cells that show prose and nothing else — what every
 * expectation below meant when a cell was one string (T-229). That the two
 * readings agree for an image-free cell is `spec-source-index.test.ts`'s
 * assertion; these tests are about which cells the overlay names.
 */
const proseCells = (...texts: string[]): CellPart[][] =>
  texts.map((text) => [{ kind: "text", text }]);

describe("what the engine emits for table edits (T-221)", () => {
  it("turns a dropped column into one overlay, not four markers", () => {
    // The card's measurement: four block deletions stacked above the table,
    // each quoting one cell's source with its leading pipe.
    const decorations = decorationsOf(T221_BEFORE, T221_DROP_MIDDLE);
    expect(decorations.deletions.filter((d) => d.block)).toEqual([]);
    expect(decorations.structures).toEqual([]);
    expect(decorations.blocks).toEqual([]);
    expect(decorations.tables).toHaveLength(1);
    expect(decorations.tables[0]?.columns).toEqual([
      { at: 1, cells: proseCells("渠道", "纯新增", "重写", "会被删掉") },
    ]);
    expect(decorations.tables[0]?.rows).toEqual([]);
    expect(decorations.tables[0]?.lost).toEqual([]);
  });

  it("puts a dropped last column at the end of the final order", () => {
    const decorations = decorationsOf(T221_BEFORE, T221_DROP_LAST);
    expect(decorations.tables[0]?.columns).toEqual([
      { at: 2, cells: proseCells("判定", "A", "B", "C") },
    ]);
  });

  it("keeps a new column as four whole cells and no overlay (J)", () => {
    const decorations = decorationsOf(T221_BEFORE, T221_ADD_COLUMN);
    expect(
      decorations.blocks.map((r) => T221_ADD_COLUMN.slice(r.start, r.end)),
    ).toEqual(["| 备注 ", "| 甲 ", "| 乙 ", "| 丙 "]);
    expect(decorations.tables).toEqual([]);
  });

  it("draws nothing at all when two columns swap places (K)", () => {
    // Cells were anchors document-wide before this card, which put the
    // swapped ones in different runs where they could never meet again.
    expect(decorationsOf(T221_BEFORE, T221_SWAP)).toEqual({
      spans: [],
      deletions: [],
      blocks: [],
      tables: [],
      images: [],
      structures: [],
      baselineIndex: buildSegmentIndex(T221_BEFORE),
      currentIndex: buildSegmentIndex(T221_SWAP),
    });
  });

  it("keeps a renamed header word-level (L)", () => {
    const decorations = decorationsOf(T221_BEFORE, T221_RENAME);
    expect(
      decorations.spans.map((s) => T221_RENAME.slice(s.start, s.end)),
    ).toEqual(["来源"]);
    expect(decorations.deletions).toEqual([]);
    expect(decorations.tables).toEqual([]);
  });

  it("splices a dropped row and a dropped column into one order (M)", () => {
    const decorations = decorationsOf(T221_BEFORE, T221_DROP_BOTH);
    expect(decorations.tables[0]?.columns).toEqual([
      { at: 1, cells: proseCells("渠道", "纯新增", "会被删掉") },
    ]);
    // The row's own cells run in the final column order, so the struck-out
    // column has a slot in it too.
    expect(decorations.tables[0]?.rows).toEqual([
      { at: 2, cells: proseCells("覆盖证据", "重写", "B") },
    ]);
    expect(decorations.deletions.filter((d) => d.block)).toEqual([]);
    expect(decorations.structures).toEqual([]);
  });

  it("never lets one table's cells answer for another's (N)", () => {
    const decorations = decorationsOf(T221_TWO_TABLES, T221_TWO_TABLES_AFTER);
    expect(decorations.tables).toHaveLength(1);
    expect(decorations.tables[0]?.table.start).toBe(
      T221_TWO_TABLES_AFTER.indexOf("| 名称 | 判定 |"),
    );
    expect(decorations.tables[0]?.columns).toEqual([
      { at: 1, cells: proseCells("渠道", "五") },
    ]);
  });

  it("edits one cell while a column goes (O)", () => {
    const decorations = decorationsOf(T221_BEFORE, T221_EDIT_AND_DROP);
    expect(
      decorations.spans.map((s) => T221_EDIT_AND_DROP.slice(s.start, s.end)),
    ).toEqual([" 改"]);
    expect(decorations.tables[0]?.columns).toEqual([
      { at: 1, cells: proseCells("渠道", "纯新增", "重写", "会被删掉") },
    ]);
  });

  it("strikes an emptied cell inside itself, not above the table", () => {
    const decorations = decorationsOf(T221_FILLED, T221_EMPTIED);
    expect(decorations.tables[0]?.lost).toEqual([
      { row: 2, col: 1, parts: [{ kind: "text", text: "4" }] },
    ]);
    expect(decorations.deletions).toEqual([]);
    expect(decorations.structures).toEqual([]);
  });

  it("plans a whole removed table at the root, retaining source as fallback", () => {
    // The deleted table has no counterpart for an overlay, but the retained
    // heading supplies a legal predecessor at the document root.
    const decorations = decorationsOf(
      T209_TABLE_BEFORE,
      "## 矩阵\n\n后面还有一段话。\n",
    );
    expect(decorations.tables).toEqual([]);
    expect(decorations.deletions).toEqual([]);
    expect(decorations.structures).toHaveLength(1);
    expect(decorations.structures[0]).toMatchObject({
      old: {
        type: "table",
        start: T209_TABLE_BEFORE.indexOf("| 引擎"),
        end: T209_TABLE_BEFORE.indexOf("\n\n后面"),
      },
      parent: null,
      after: { type: "heading", start: 0, end: "## 矩阵".length },
      order: 1,
      fallback: { at: "## 矩阵".length, text: T209_TABLE_ROWS.join("\n") },
    });
    expect(decorations.structures[0]?.fallback.parts).toBeUndefined();
  });
});

/** A table inside a list item: the overlay has to recurse to find it. */
const T221_NESTED_BEFORE = [
  "- 说明：",
  "",
  "  | 名称 | 渠道 | 判定 |",
  "  | --- | --- | --- |",
  "  | 行证据 | 纯新增 | A |",
  "",
].join("\n");
const T221_NESTED_AFTER = [
  "- 说明：",
  "",
  "  | 名称 | 判定 |",
  "  | --- | --- |",
  "  | 行证据 | A |",
  "",
].join("\n");

/** Every `th`/`td` of a row, as elements, so a position can be asserted. */
const cellsOf = (row: Element) =>
  [...row.children].filter((el) => el.tagName === "TH" || el.tagName === "TD");

describe("table cells and rows the new version no longer has (T-221)", () => {
  it("puts a dropped column back where it stood, struck through (D)", async () => {
    const { container } = await renderDiff(T221_BEFORE, T221_DROP_MIDDLE);
    expect(container.querySelector("del.spec-del-block")).toBeNull();
    expect(texts(container, "th.spec-del-cell")).toEqual(["渠道"]);
    expect(texts(container, "td.spec-del-cell")).toEqual([
      "纯新增",
      "重写",
      "会被删掉",
    ]);
    // Second cell of every row, header included — the position the column had.
    for (const row of container.querySelectorAll("tr")) {
      expect(cellsOf(row)[1]?.classList.contains("spec-del-cell")).toBe(true);
    }
    expect(texts(container, ".spec-del-cell del.spec-del")).toEqual([
      "渠道",
      "纯新增",
      "重写",
      "会被删掉",
    ]);
  });

  it("keeps a new column as four green cells (J)", async () => {
    const { container } = await renderDiff(T221_BEFORE, T221_ADD_COLUMN);
    const added = container.querySelectorAll(".spec-ins-block");
    expect(added).toHaveLength(4);
    expect([...added].map((el) => el.tagName)).toEqual([
      "TH",
      "TD",
      "TD",
      "TD",
    ]);
    expect(container.querySelector("del.spec-del-block")).toBeNull();
    expect(container.querySelector(".spec-del-cell")).toBeNull();
  });

  it("draws nothing when two columns swap places (K)", async () => {
    const { container } = await renderDiff(T221_BEFORE, T221_SWAP);
    expect(container.querySelector("ins")).toBeNull();
    expect(container.querySelector("del")).toBeNull();
    expect(container.querySelector(".spec-ins-block")).toBeNull();
  });

  it("splices a dropped row and a dropped column into one table (M)", async () => {
    const { container } = await renderDiff(T221_BEFORE, T221_DROP_BOTH);
    expect(texts(container, "th.spec-del-cell")).toEqual(["渠道"]);
    const removed = container.querySelectorAll("tr.spec-del-row");
    expect(removed).toHaveLength(1);
    expect(texts(container, "tr.spec-del-row td")).toEqual([
      "覆盖证据",
      "重写",
      "B",
    ]);
    // Between the two rows that stayed, which is where it used to sit.
    const body = container.querySelector("tbody");
    expect(body?.children[1]).toBe(removed[0]);
    // The row is coloured as a row; its cells carry no column class.
    for (const cell of removed[0]?.children ?? []) {
      expect(cell.classList.contains("spec-del-cell")).toBe(false);
    }
  });

  it("leaves the untouched twin table alone (N)", async () => {
    const { container } = await renderDiff(
      T221_TWO_TABLES,
      T221_TWO_TABLES_AFTER,
    );
    const tables = container.querySelectorAll("table");
    expect(tables).toHaveLength(2);
    expect(tables[0]?.querySelector(".spec-del-cell")).toBeNull();
    expect(texts(tables[1] as HTMLElement, "th.spec-del-cell")).toEqual([
      "渠道",
    ]);
  });

  it("strikes an emptied cell inside the cell itself", async () => {
    const { container } = await renderDiff(T221_FILLED, T221_EMPTIED);
    expect(container.querySelector("del.spec-del-block")).toBeNull();
    const struck = container.querySelector("td del.spec-del");
    expect(struck?.textContent).toBe("4");
    const row = container.querySelectorAll("tbody tr")[1];
    expect(cellsOf(row as Element)[1]?.contains(struck ?? null)).toBe(true);
  });

  it("finds a table nested in a list item", async () => {
    const { container } = await renderDiff(
      T221_NESTED_BEFORE,
      T221_NESTED_AFTER,
    );
    expect(texts(container, "li th.spec-del-cell")).toEqual(["渠道"]);
    expect(texts(container, "li td.spec-del-cell")).toEqual(["纯新增"]);
  });
});

/** A list item whose second half is a fence — one block the prose cannot see. */
const LIST_ONE = "- 甲项说明。\n";
const LIST_TWO = "- 甲项说明改。\n- 乙项：\n\n  ```ts\n  x();\n  ```\n";

describe("the whole document is one alignment (T-211)", () => {
  it("renumbers two headings past one deleted paragraph", async () => {
    const { container } = await renderDiff(
      `${T209_BEFORE}### 5.6 Web\n\n页面照旧。\n`,
      `${T209_AFTER}### 5.7 Web\n\n页面照旧。\n`,
    );
    // Two runs, two 5.x pairs, and the paragraph is the only thing that went.
    expect(texts(container, "h3 del.spec-del")).toEqual(["5.5", "5.6"]);
    expect(texts(container, "h3 ins.spec-ins")).toEqual(["5.6", "5.7"]);
    const removed = restoredBlock(container, "p");
    expect(removed.textContent).toBe(T209_PARA);
    expect(removed.previousElementSibling?.textContent).toBe("5.4 服务端");
    expect(removed.nextElementSibling).toBe(
      container.querySelectorAll("h3")[1],
    );
    expect(texts(container, "p")).toEqual([
      T209_PARA,
      "CLI 侧只加一个等待命令。",
      "页面照旧。",
    ]);
  });

  it("pairs a short pointer with the paragraph that replaced it", async () => {
    const { container } = await renderDiff(
      "## 结论\n\n见下表。\n",
      `## 结论\n\n${T209_PARA}\n`,
    );
    // Expanding a pointer into prose shares no word with what it became, and
    // is still one paragraph rewritten. T-209's gate read the length ratio
    // (0.056) and rendered a marker plus a wholly-new block instead.
    expect(texts(container, "del.spec-del")).toEqual(["见下表"]);
    // The full stop both sides end on is an anchor, so the insertion stops
    // just short of it.
    expect(texts(container, "ins.spec-ins").join("")).toBe(
      T209_PARA.slice(0, -1),
    );
    expect(container.querySelector(".spec-ins-block")).toBeNull();
    expect(container.querySelector(".spec-del-block")).toBeNull();
  });

  it("takes a new list item whole, fence included, even when merged with an edit", async () => {
    const { container } = await renderDiff(LIST_ONE, LIST_TWO);
    // No unchanged line between the two edits, so the item arrives in the same
    // run as the edit above it. The fence used to make its item opaque, which
    // left the prose half highlighted and the code half bare.
    const items = container.querySelectorAll("li.spec-ins-block");
    expect(items).toHaveLength(1);
    expect(items[0]?.textContent).toContain("乙项");
    expect(items[0]?.textContent).toContain("x();");
    expect(items[0]?.querySelector(".spec-ins")).toBeNull();
    expect(texts(container, "ins.spec-ins")).toEqual(["改"]);
  });

  it("restores a removed list item inside its retained list, fence included", async () => {
    const decorations = changeDecorations(
      buildSegmentIndex(LIST_TWO),
      buildSegmentIndex(LIST_ONE),
    );
    expect(decorations.structures).toHaveLength(1);
    expect(decorations.structures[0]).toMatchObject({
      old: {
        type: "listItem",
        start: LIST_TWO.indexOf("- 乙项"),
        end: LIST_TWO.trimEnd().length,
      },
      parent: { type: "list", start: 0, end: LIST_ONE.trimEnd().length },
      after: { type: "listItem", start: 0, end: LIST_ONE.trimEnd().length },
      order: 1,
      fallback: {
        at: LIST_ONE.trimEnd().length,
        text: LIST_TWO.trimEnd().slice(LIST_TWO.indexOf("- 乙项")),
      },
    });
    expect(
      decorations.deletions.map((deletion) => [deletion.block, deletion.text]),
    ).toEqual([[false, "改"]]);
    const { container } = await renderDiff(LIST_TWO, LIST_ONE);
    // A code block shows its plain text for two frames more once pierre has
    // begun on it out of sight, and the page holds both until then (T-1033).
    await waitFor(() => {
      expect(container.querySelector("diffs-container")).not.toBeNull();
      expect(container.querySelectorAll("pre")).toHaveLength(1);
    });
    const removed = restoredBlock(container, "li");
    expect(container.querySelectorAll("ul > li")).toHaveLength(2);
    expect(removed.parentElement).toBe(container.querySelector("ul"));
    expect(removed.previousElementSibling?.textContent).toContain("甲项说明");
    expect(removed.nextElementSibling).toBeNull();
    expect(removed.querySelector("p")?.textContent).toBe("乙项：");
    expect(removed.querySelectorAll("pre")).toHaveLength(1);
    expect(removed.querySelector("pre code")?.textContent?.trimEnd()).toBe(
      "x();",
    );
    expect(container.querySelectorAll("pre")).toHaveLength(1);
    expect(removed.querySelector('[data-testid="fence-diff"]')).toBeNull();
    expect(texts(container, "del.spec-del")).toEqual(["改"]);
  });

  it("keeps an edited fence out of the decorations and pairs it instead", () => {
    const before = buildSegmentIndex("```ts\na = 1;\n```\n");
    const after = buildSegmentIndex("```ts\na = 2;\n```\n");
    // A fence is a leaf and pairs with its counterpart, but pierre owns what
    // is inside it (T-31), so the pair is drawn on with nothing at all.
    expect(changeDecorations(before, after)).toEqual({
      spans: [],
      deletions: [],
      blocks: [],
      tables: [],
      images: [],
      structures: [],
      baselineIndex: before,
      currentIndex: after,
    });
    // The empty object alone proves nothing: a fence's text never enters
    // `segments`, so any decoration computed for one is dropped in silence
    // and this passes whether the pair is skipped or not. What the pair does
    // produce is the baseline body, keyed by the new fence's opening line.
    expect([...pairedFences(before, after)]).toEqual([[1, "a = 1;"]]);
  });

  it("emits one structural paragraph plan and one word pair for T-209's repro", () => {
    const before = buildSegmentIndex(T209_BEFORE);
    const after = buildSegmentIndex(T209_AFTER);
    const decorations = changeDecorations(before, after);
    expect(decorations.spans).toHaveLength(1);
    const span = decorations.spans[0];
    expect(T209_AFTER.slice(span?.start ?? 0, span?.end ?? 0)).toBe("5.6");
    expect(decorations.deletions.map((d) => [d.block, d.text])).toEqual([
      [false, "5.5"],
    ]);
    expect(decorations.structures).toHaveLength(1);
    expect(decorations.structures[0]).toMatchObject({
      old: {
        type: "paragraph",
        start: T209_BEFORE.indexOf(T209_PARA),
        end: T209_BEFORE.indexOf(T209_PARA) + T209_PARA.length,
      },
      parent: null,
      after: { type: "heading", start: 0, end: "### 5.4 服务端".length },
      order: 1,
      fallback: { at: "### 5.4 服务端".length, text: T209_PARA },
    });
    expect(decorations.blocks).toEqual([]);
  });
});

describe("which fences were edited in place (T-343)", () => {
  it.each(FENCE_SHAPES)(
    "takes the old body of %s with no container prefix on it",
    (_name, of) => {
      const fences = pairedFences(
        buildSegmentIndex(of(["const a = 1;", "const b = 2;"])),
        buildSegmentIndex(of(["const a = 1;", "const b = 3;"])),
      );
      expect([...fences.values()]).toEqual(["const a = 1;\nconst b = 2;"]);
    },
  );

  it("leaves out a fence whose frame changed and whose body did not", () => {
    // Each pair has two different source slices — which is what the
    // alignment pairs by — and one identical body. Entering any of them
    // would hand pierre two equal strings, and a hunkless diff with no file
    // header draws nothing: the code would go missing from the page.
    const same: Array<[string, string]> = [
      ["```ts\nconst a = 1;\n```\n", "```typescript\nconst a = 1;\n```\n"],
      ["```ts\nconst a = 1;\n```\n", "~~~ts\nconst a = 1;\n~~~\n"],
      ["```ts\nconst a = 1;\n```\n", "> ```ts\n> const a = 1;\n> ```\n"],
      [
        "- x\n\n  ```ts\n  const a = 1;\n  ```\n",
        "1. x\n\n   ```ts\n   const a = 1;\n   ```\n",
      ],
    ];
    for (const [before, after] of same) {
      expect([
        ...pairedFences(buildSegmentIndex(before), buildSegmentIndex(after)),
      ]).toEqual([]);
    }
  });
});

/** Two fences, the first edited in place and the second left alone. */
const TWO_FENCES = (body: string) =>
  `intro\n\n\`\`\`ts\n${body}\n\`\`\`\n\nmiddle\n\n\`\`\`ts\nuntouched();\n\`\`\`\n`;

describe("an edited fence renders as pierre's diff (T-343)", () => {
  it("hands only that fence both bodies, and leaves the other one plain", async () => {
    const { container } = await renderDiff(
      TWO_FENCES("a = 1;"),
      TWO_FENCES("a = 2;"),
    );
    await waitFor(() => {
      const diffs = [
        ...container.querySelectorAll("[data-testid='fence-diff']"),
      ];
      expect(diffs.map((el) => el.getAttribute("data-old"))).toEqual([
        "a = 1;\n",
      ]);
      expect(diffs.map((el) => el.textContent)).toEqual(["a = 2;\n"]);
      // The untouched fence is its own contents, through plain CodeView.
      expect(texts(container, "pre code")).toEqual(["untouched();"]);
    });
  });

  it("marks that fence's wrapper without costing it its nav stop", async () => {
    const { container } = await renderDiff(
      TWO_FENCES("a = 1;"),
      TWO_FENCES("a = 2;"),
    );
    const marked = [...container.querySelectorAll(`.${FENCE_DIFF_CLASS}`)];
    expect(marked.map((el) => el.getAttribute("data-loc"))).toEqual(["3-5"]);
    // `.spec-changed` is the ↑↓ navigation's own selector; the CSS drops the
    // wash off this wrapper but the class has to survive.
    expect(marked.map((el) => el.classList.contains("spec-changed"))).toEqual([
      true,
    ]);
  });

  it("draws a changed diagram as its two versions, in the marked wrapper (T-724)", async () => {
    const diagram = (node: string) =>
      `\`\`\`mermaid\nflowchart LR\n  ${node}\n\`\`\`\n`;
    const { container } = await renderDiff(diagram("A[旧]"), diagram("A[新]"));
    const fence = container.querySelector(
      `.orz-markdown-fence.${FENCE_DIFF_CLASS}`,
    );
    expect(fence?.getAttribute("data-loc")).toBe("1-4");
    // pele draws here too, so the source diff shown until both versions are
    // drawn lasts a few hundred milliseconds: waiting for it races the
    // drawing (T-920).
    await waitFor(() => {
      const sides = [
        ...(fence?.querySelectorAll(
          "[data-slot='compare-sides'] > [data-slot='compare-cell']",
        ) ?? []),
      ];
      expect(
        sides.map((side) => [
          readPart(side, "compare-cell")?.side,
          side.querySelector("svg[aria-roledescription]")?.textContent,
        ]),
      ).toEqual([
        ["before", "旧"],
        ["after", "新"],
      ]);
    });
  });
});

function comment(
  commentId: number,
  anchor: Partial<SpecCommentItem["anchor"]>,
): SpecCommentItem {
  return {
    comment_id: commentId,
    author: {
      id: 1,
      login: "alice",
      display_name: "alice",
      kind: "human",
      avatar_url: null,
      owner: null,
    },
    created_at: "2026-08-28T00:00:00Z",
    body: "note",
    anchor: {
      path: "design.md",
      version: 1,
      line_start: null,
      line_end: null,
      col_start: null,
      col_end: null,
      quote: "",
      ...anchor,
    },
    resolved: null,
    outdated: false,
    current_line_start: null,
    current_line_end: null,
  };
}

describe("precise annotation highlights (T-142)", () => {
  const body = "这是一个中文段落，需要调整其中的措辞。\n";

  it("paints the anchored columns and drops the block wash", async () => {
    const { container } = await renderDiff(body, body, [
      {
        key: "c1",
        kind: "comment",
        item: comment(1, { line_start: 1, line_end: 1 }),
        start: 1,
        end: 1,
        colStart: 10,
        colEnd: 13,
      },
    ]);
    expect(texts(container, "mark.spec-mark-comment")).toEqual(["需要调整"]);
    expect(container.querySelector("p.spec-annotated")).toBeNull();
  });

  it("keeps the block wash for an anchor without columns", async () => {
    const { container } = await renderDiff(body, body, [
      {
        key: "c1",
        kind: "comment",
        item: comment(1, { line_start: 1, line_end: 1 }),
        start: 1,
        end: 1,
      },
    ]);
    expect(container.querySelector("mark.spec-mark-comment")).toBeNull();
    expect(container.querySelector("p.spec-annotated")).not.toBeNull();
  });
});

/**
 * T-223's fixtures: the same screenshots, swapped in every context we render.
 * The slug is `renderDiff`'s own, so these take the path a spec document's
 * images really take — through `markdown-view.tsx`'s `img:` override and out
 * of `AttachmentInlineImage`, which is where the decoration classes have to
 * survive for any of this to show.
 */
const IMG_A = "/api/projects/p/attachments/929/download/toolbar-v1.png";
const IMG_B = "/api/projects/p/attachments/1401/download/toolbar-v2.png";
const IMG_C = "/api/projects/p/attachments/930/download/panel-v1.png";
const IMG_D = "/api/projects/p/attachments/1402/download/panel-v2.png";
const IMG_E = "/api/projects/p/attachments/932/download/sidebar-v1.png";
const IMG_F = "/api/projects/p/attachments/1403/download/sidebar-v2.png";
/** Where the page loads one of these from: an image's /view (T-937). */
const shown = (url: string) => url.replace("/download/", "/view/");
const imageCell = (url: string) =>
  `| 名 | 图 |\n| --- | --- |\n| a | ![](${url}) |\n`;

const decorationsFor = (before: string, after: string) =>
  changeDecorations(buildSegmentIndex(before), buildSegmentIndex(after));

describe("what the engine emits for image edits (T-223)", () => {
  it("reports one swap and draws nothing else, wherever the image sits", () => {
    const contexts: Array<[string, string, string]> = [
      ["alone in a paragraph", `## 图\n\n![](%s)\n`, ""],
      ["inline in a sentence", `看这张 ![](%s) 就懂了。\n`, ""],
      ["in a table cell", imageCell("%s"), ""],
      ["wrapped in a link", `[![](%s)](%s)\n`, ""],
    ];
    for (const [context, template] of contexts) {
      const after = template.replaceAll("%s", IMG_B);
      const decorations = decorationsFor(
        template.replaceAll("%s", IMG_A),
        after,
      );
      expect(decorations.images, context).toHaveLength(1);
      const swap = decorations.images[0];
      expect(swap?.old?.url, context).toBe(IMG_A);
      expect(after.slice(swap?.at.start ?? -1, swap?.at.end ?? -1)).toBe(
        `![](${IMG_B})`,
      );
      // The table leaf still anchors on its prose and the paragraph on its
      // own words: an image pairs as an image and disturbs neither (T-221).
      expect(
        [
          decorations.spans,
          decorations.deletions,
          decorations.blocks,
          decorations.tables,
          decorations.structures,
        ],
        context,
      ).toEqual([[], [], [], [], []]);
    }
  });

  it("says nothing about the old image when only the alt moved", () => {
    const decorations = decorationsFor(
      `![改前](${IMG_A})\n`,
      `![改后](${IMG_A})\n`,
    );
    expect(decorations.images).toHaveLength(1);
    expect(decorations.images[0]?.old).toBeNull();
  });

  it("gives an added image the whole-block treatment and no swap", () => {
    const after = `## 图\n\n![](${IMG_B})\n\n正文。\n`;
    const decorations = decorationsFor("## 图\n\n正文。\n", after);
    expect(decorations.images).toEqual([]);
    expect(decorations.spans).toEqual([]);
    expect(decorations.blocks.map((b) => after.slice(b.start, b.end))).toEqual([
      `![](${IMG_B})`,
    ]);
  });

  it("plans a removed image paragraph with an image-bearing fallback", () => {
    const source = `![](${IMG_A})`;
    const decorations = decorationsFor(
      `## 图\n\n${source}\n\n正文。\n`,
      "## 图\n\n正文。\n",
    );
    expect(decorations.deletions).toEqual([]);
    expect(decorations.structures).toHaveLength(1);
    expect(decorations.structures[0]).toMatchObject({
      old: {
        type: "paragraph",
        start: "## 图\n\n".length,
        end: "## 图\n\n".length + source.length,
      },
      parent: null,
      after: { type: "heading", start: 0, end: "## 图".length },
      order: 1,
      fallback: {
        at: "## 图".length,
        text: source,
        parts: [{ kind: "image", url: IMG_A, alt: "" }],
      },
    });
    expect(decorations.images).toEqual([]);
  });

  it("keeps the prose around a removed image in order", () => {
    const decorations = decorationsFor(
      `## 图\n\n看这张 ![](${IMG_A}) 就懂了。\n\n正文。\n`,
      "## 图\n\n正文。\n",
    );
    expect(decorations.deletions).toEqual([]);
    expect(decorations.structures).toHaveLength(1);
    expect(decorations.structures[0]).toMatchObject({
      old: { type: "paragraph" },
      parent: null,
      after: { type: "heading", start: 0, end: "## 图".length },
      fallback: { at: "## 图".length, text: `看这张 ![](${IMG_A}) 就懂了。` },
    });
    expect(decorations.structures[0]?.fallback.parts).toEqual([
      { kind: "text", text: "看这张 " },
      { kind: "image", url: IMG_A, alt: "" },
      { kind: "text", text: " 就懂了。" },
    ]);
  });

  it("retains an image-free paragraph's source only as structural fallback", () => {
    // A paragraph never pairs with an image. Restore it at the root before
    // the new image paragraph, without inventing image parts for its fallback.
    const decorations = decorationsFor(
      "这里本来是一段文字说明。\n",
      `![](${IMG_B})\n`,
    );
    expect(decorations.deletions).toEqual([]);
    expect(decorations.structures).toHaveLength(1);
    expect(decorations.structures[0]).toMatchObject({
      old: {
        type: "paragraph",
        start: 0,
        end: "这里本来是一段文字说明。".length,
      },
      parent: null,
      after: null,
      order: 0,
      fallback: { at: 0, text: "这里本来是一段文字说明。" },
    });
    expect(decorations.structures[0]?.fallback.parts).toBeUndefined();
    expect(decorations.blocks).toHaveLength(1);
    expect(decorations.images).toEqual([]);
  });

  it("marks the words and leaves the image alone when only prose moved", () => {
    const after = `看这张 ![](${IMG_A}) 就明白了。\n`;
    const decorations = decorationsFor(
      `看这张 ![](${IMG_A}) 就懂了。\n`,
      after,
    );
    expect(decorations.images).toEqual([]);
    expect(decorations.spans.map((s) => after.slice(s.start, s.end))).toEqual([
      "明白了",
    ]);
    expect(decorations.deletions.map((d) => d.text)).toEqual(["懂了"]);
  });

  it("keeps two images swapped at once from crossing", () => {
    const after = `- 改前 ![](${IMG_B})\n- 改后 ![](${IMG_D})\n`;
    const decorations = decorationsFor(
      `- 改前 ![](${IMG_A})\n- 改后 ![](${IMG_C})\n`,
      after,
    );
    expect(decorations.images.map((i) => i.old?.url)).toEqual([IMG_A, IMG_C]);
    expect(
      decorations.images.map((i) => after.slice(i.at.start, i.at.end)),
    ).toEqual([`![](${IMG_B})`, `![](${IMG_D})`]);
  });

  it("draws nothing at all when an image document did not change", () => {
    const body = `看这张 ![](${IMG_A}) 就懂了。\n`;
    const decorations = decorationsFor(body, body);
    expect([
      decorations.spans,
      decorations.deletions,
      decorations.blocks,
      decorations.tables,
      decorations.images,
      decorations.structures,
    ]).toEqual([[], [], [], [], [], []]);
  });
});

describe("how image edits render (T-223)", () => {
  it("draws a swap outside a table as one comparison of the two (T-722)", async () => {
    const { container } = await renderDiff(
      `## 图\n\n![](${IMG_A})\n`,
      `## 图\n\n![](${IMG_B})\n`,
    );
    expect(container.querySelector(".spec-img-del, .spec-img-new")).toBeNull();
    const compare = container.querySelector('[data-slot="media-compare"]');
    if (compare === null) throw new Error("no comparison");
    // The decoration classes land on the box around the component, so ↑↓ still
    // stops on it and nothing takes the frame's corners away (T-1085).
    const box = compare.parentElement;
    expect([...(box?.classList ?? [])]).toEqual(
      expect.arrayContaining(["spec-ins-block", "spec-img-compare"]),
    );
    expect(compare.className).not.toContain("spec-");
    expect(compareImage(compare, "before")?.getAttribute("src")).toBe(
      shown(IMG_A),
    );
    expect(compareImage(compare, "after")?.getAttribute("src")).toBe(
      shown(IMG_B),
    );
    // Block content: the paragraph it sits in is a `<div>`, never a `<p>`.
    expect(box?.parentElement?.tagName).toBe("DIV");
    expect(
      box?.parentElement?.classList.contains("orz-markdown-paragraph"),
    ).toBe(true);
  });

  it("names a comparison's sides after the versions it is given", async () => {
    const { container } = await renderDiff(
      `![](${IMG_A})\n`,
      `![](${IMG_B})\n`,
      [],
      { before: "v2", after: "v5" },
    );
    expect(texts(container, '[data-slot="compare-label-name"]')).toEqual([
      "v2",
      "v5",
    ]);
  });

  it("names them Before and After when nothing names the versions", async () => {
    const { container } = await renderDiff(
      `![](${IMG_A})\n`,
      `![](${IMG_B})\n`,
    );
    expect(texts(container, '[data-slot="compare-label-name"]')).toEqual([
      "Before",
      "After",
    ]);
  });

  it("opens the overlay modes once both sides have loaded, and not when one fails", async () => {
    const { container } = await renderDiff(
      `![](${IMG_A})\n`,
      `![](${IMG_B})\n`,
    );
    const swipe = () =>
      container.querySelector<HTMLButtonElement>('button[aria-label="Swipe"]');
    expect(swipe()?.disabled).toBe(true);
    const load = (side: Side, width: number, height: number) => {
      const img = compareImage(container, side);
      if (img === null) throw new Error(`no ${side} image`);
      Object.defineProperty(img, "naturalWidth", { value: width });
      Object.defineProperty(img, "naturalHeight", { value: height });
      fireEvent.load(img);
    };
    load("before", 720, 400);
    expect(swipe()?.disabled).toBe(true);
    load("after", 720, 460);
    expect(swipe()?.disabled).toBe(false);
    expect(texts(container, "mark[data-changed]")).toEqual(["400", "460"]);

    const img = compareImage(container, "after");
    if (img === null) throw new Error("no after image");
    fireEvent.error(img);
    expect(swipe()?.disabled).toBe(true);
  });

  it("does not draw the same image twice when only the alt moved", async () => {
    const { container } = await renderDiff(
      `![改前](${IMG_A})\n`,
      `![改后](${IMG_A})\n`,
    );
    expect(container.querySelector(".spec-img-del")).toBeNull();
    const fresh = container.querySelectorAll(".spec-ins-block img");
    expect(fresh).toHaveLength(1);
    expect(fresh[0]?.className).not.toContain("spec-");
    expect(container.querySelector(".spec-img-new")).toBeNull();
  });

  it("draws the new version's alt on it (UI-299)", async () => {
    const { container } = await renderDiff(
      `![改前](${IMG_A})\n`,
      `![改后](${IMG_A})\n`,
    );
    const fresh = container.querySelector(".spec-ins-block img");
    expect(fresh?.getAttribute("alt")).toBe("改后");
  });

  it("leaves the sentence around an inline swap untouched", async () => {
    const { container } = await renderDiff(
      `看这张 ![](${IMG_A}) 就懂了。\n`,
      `看这张 ![](${IMG_B}) 就懂了。\n`,
    );
    const paragraph = container.querySelector(".orz-markdown-paragraph");
    expect(
      [...(paragraph?.childNodes ?? [])].map((node) =>
        node.nodeType === 1
          ? (node as Element).matches(
              '.spec-img-compare:has(> [data-slot="media-compare"])',
            )
            ? "COMPARE"
            : (node as Element).tagName
          : node.textContent,
      ),
    ).toEqual(["看这张 ", "COMPARE", " 就懂了。"]);
    expect(container.querySelector("ins.spec-ins")).toBeNull();
  });

  it("gives an added image the block highlight and no half width", async () => {
    const { container } = await renderDiff(
      "## 图\n\n正文。\n",
      `## 图\n\n![](${IMG_B})\n\n正文。\n`,
    );
    expect(container.querySelector("p.spec-ins-block img")).not.toBeNull();
    expect(container.querySelector(".spec-img-new")).toBeNull();
    expect(container.querySelector(".spec-img-del")).toBeNull();
  });

  it("restores a removed image in its semantic paragraph, not as source", async () => {
    const { container } = await renderDiff(
      `## 图\n\n![](${IMG_A})\n\n正文。\n`,
      "## 图\n\n正文。\n",
    );
    const removed = restoredBlock(container, "p");
    expect(removed.textContent).toBe("");
    expect(removed.children).toHaveLength(1);
    expect(removed.children[0]?.tagName).toBe("IMG");
    expect(removed.children[0]?.getAttribute("src")).toBe(shown(IMG_A));
    // Its empty alt is UI-299's, below.
    expect(
      container.querySelectorAll(`img[src="${shown(IMG_A)}"]`),
    ).toHaveLength(1);
    expect(removed.previousElementSibling).toBe(container.querySelector("h2"));
    expect(removed.nextElementSibling?.textContent).toBe("正文。");
    expect(removed.parentElement).toBe(
      container.querySelector("h2")?.parentElement,
    );
    expect(container.querySelector(".spec-img-del, .spec-img-new")).toBeNull();
  });

  it("keeps a removed image's empty alt (UI-299)", async () => {
    const { container } = await renderDiff(
      `## 图\n\n![](${IMG_A})\n\n正文。\n`,
      "## 图\n\n正文。\n",
    );
    const removed = restoredBlock(container, "p");
    expect(removed.children[0]?.getAttribute("alt")).toBe("");
  });

  it("keeps a swap inside the table cell it happened in", async () => {
    const { container } = await renderDiff(imageCell(IMG_A), imageCell(IMG_B));
    const cell = container.querySelector("td:nth-child(2)");
    const old = cell?.querySelector("del.spec-img-del");
    expect(old?.querySelector("img")?.getAttribute("src")).toBe(shown(IMG_A));
    const fresh = old?.nextElementSibling;
    expect([...(fresh?.classList ?? [])]).toEqual([
      "spec-ins-block",
      "spec-img-new",
    ]);
    expect(fresh?.querySelector("img")?.getAttribute("src")).toBe(shown(IMG_B));
    // The marker never drifts past the table, which is what anchoring on the
    // `<img>` bought over putting the old image at a top-level seam.
    expect(container.querySelector("table del.spec-img-del")).not.toBeNull();
  });

  it("keeps text and image in order inside a removed paragraph", async () => {
    const { container } = await renderDiff(
      `## 图\n\n看这张 ![](${IMG_A}) 就懂了。\n\n正文。\n`,
      "## 图\n\n正文。\n",
    );
    const removed = restoredBlock(container, "p");
    expect(
      [...removed.childNodes].map((node) =>
        node.nodeType === 1 ? (node as Element).tagName : node.textContent,
      ),
    ).toEqual(["看这张 ", "IMG", " 就懂了。"]);
    expect(removed.querySelector("img")?.getAttribute("src")).toBe(
      shown(IMG_A),
    );
    expect(
      container.querySelectorAll(`img[src="${shown(IMG_A)}"]`),
    ).toHaveLength(1);
    expect(removed.previousElementSibling).toBe(container.querySelector("h2"));
    expect(removed.nextElementSibling?.textContent).toBe("正文。");
    expect(removed.parentElement).toBe(
      container.querySelector("h2")?.parentElement,
    );
  });

  it("restores an image-free paragraph before the new image paragraph", async () => {
    const { container } = await renderDiff(
      "这里本来是一段文字说明。\n",
      `![](${IMG_B})\n`,
    );
    const removed = restoredBlock(container, "p");
    expect(removed.textContent).toBe("这里本来是一段文字说明。");
    expect(removed.querySelector("img")).toBeNull();
    expect(removed.previousElementSibling).toBeNull();
    expect(removed.nextElementSibling).toBe(
      container.querySelector("p.spec-ins-block"),
    );
    expect(
      removed.nextElementSibling?.querySelector("img")?.getAttribute("src"),
    ).toBe(shown(IMG_B));
    expect(texts(container, "p")).toEqual(["这里本来是一段文字说明。", ""]);
  });
});

/**
 * T-229's fixtures: a spec's before/after table, where the column that goes is
 * the one holding the screenshots. The card's own repro is the first of them.
 */
const T229_IMAGE_COLUMN = [
  "| 名 | 截图 | 说明 |",
  "| --- | --- | --- |",
  `| 工具栏 | ![](${IMG_A}) | 旧形态 |`,
  "",
].join("\n");
const T229_COLUMN_GONE = [
  "| 名 | 说明 |",
  "| --- | --- |",
  "| 工具栏 | 旧形态 |",
  "",
].join("\n");
/** Two screenshot columns, one of which survives. */
const T229_TWO_IMAGE_COLUMNS = [
  "| 名 | 旧图 | 新图 |",
  "| --- | --- | --- |",
  `| 工具栏 | ![](${IMG_A}) | ![](${IMG_B}) |`,
  "",
].join("\n");
const T229_ONE_IMAGE_COLUMN = [
  "| 名 | 新图 |",
  "| --- | --- |",
  `| 工具栏 | ![](${IMG_B}) |`,
  "",
].join("\n");
const T229_IMAGE_ROW = [
  "| 名 | 截图 |",
  "| --- | --- |",
  "| 工具栏 | 甲 |",
  `| 侧栏 | ![](${IMG_C}) |`,
  "",
].join("\n");
const T229_ROW_GONE = [
  "| 名 | 截图 |",
  "| --- | --- |",
  "| 工具栏 | 甲 |",
  "",
].join("\n");
/** An image and words in one cell, so the order of the two parts shows. */
const T229_IMAGE_AND_WORDS = [
  "| 名 | 证据 | 说明 |",
  "| --- | --- | --- |",
  `| 工具栏 | ![](${IMG_A}) 旧形态 | 甲 |`,
  "",
].join("\n");
const T229_EVIDENCE_GONE = [
  "| 名 | 说明 |",
  "| --- | --- |",
  "| 工具栏 | 甲 |",
  "",
].join("\n");
/** The image goes; the words in the same cell stay. */
const T229_KEEPS_WORDS = [
  "| 名 | 证据 |",
  "| --- | --- |",
  `| 工具栏 | ![](${IMG_A}) 旧形态 |`,
  "",
].join("\n");
const T229_WORDS_ONLY = [
  "| 名 | 证据 |",
  "| --- | --- |",
  "| 工具栏 | 旧形态 |",
  "",
].join("\n");

describe("what the engine emits for a removed cell's image (T-229)", () => {
  it("puts the image of a removed column into the stand-in cell", () => {
    const decorations = decorationsOf(T229_IMAGE_COLUMN, T229_COLUMN_GONE);
    expect(decorations.tables[0]?.columns).toEqual([
      {
        at: 1,
        cells: [
          [{ kind: "text", text: "截图" }],
          [{ kind: "image", url: IMG_A, alt: "" }],
        ],
      },
    ]);
    // The card's second finding: the same image also floated out of the table
    // as a marker quoting the cell's source, pipe and all.
    expect(decorations.deletions.filter((d) => d.block)).toEqual([]);
    expect(decorations.structures).toEqual([]);
  });

  it("puts the image of a removed row into the stand-in row", () => {
    const decorations = decorationsOf(T229_IMAGE_ROW, T229_ROW_GONE);
    expect(decorations.tables[0]?.rows).toEqual([
      {
        at: 2,
        cells: [
          [{ kind: "text", text: "侧栏" }],
          [{ kind: "image", url: IMG_C, alt: "" }],
        ],
      },
    ]);
    expect(decorations.deletions.filter((d) => d.block)).toEqual([]);
    expect(decorations.structures).toEqual([]);
  });

  it("keeps an image and the words beside it in source order", () => {
    const decorations = decorationsOf(T229_IMAGE_AND_WORDS, T229_EVIDENCE_GONE);
    expect(decorations.tables[0]?.columns[0]?.cells[1]).toEqual([
      { kind: "image", url: IMG_A, alt: "" },
      { kind: "text", text: "旧形态" },
    ]);
    expect(decorations.deletions.filter((d) => d.block)).toEqual([]);
    expect(decorations.structures).toEqual([]);
  });

  it("puts an image back into a cell that stayed and lost only that", () => {
    const decorations = decorationsOf(T229_KEEPS_WORDS, T229_WORDS_ONLY);
    expect(decorations.tables[0]?.lost).toEqual([
      { row: 1, col: 1, parts: [{ kind: "image", url: IMG_A, alt: "" }] },
    ]);
    expect(decorations.deletions.filter((d) => d.block)).toEqual([]);
    expect(decorations.structures).toEqual([]);
  });

  it("leaves a swapped image to the swap, even when the words moved too", () => {
    // T-223 draws this one in the cell it happened in, side by side. Putting
    // it back here as well would be the same picture twice.
    const decorations = decorationsOf(
      T229_KEEPS_WORDS,
      T229_KEEPS_WORDS.replace(IMG_A, IMG_B).replace("旧形态", "新形态"),
    );
    expect(decorations.images.map((image) => image.old?.url)).toEqual([IMG_A]);
    expect(decorations.tables).toEqual([]);
  });

  it("leaves a cell whose image was swapped to the swap alone (T-230)", () => {
    // `table()` is asked about this one — the two leaves differ by the url —
    // and draws nothing: the images paired, so there is neither an unpaired
    // image to put back nor a row or column to stand in for. T-223's side by
    // side in the cell itself is the whole picture.
    const decorations = decorationsOf(imageCell(IMG_A), imageCell(IMG_B));
    expect(decorations.tables).toEqual([]);
    expect(decorations.images.map((image) => image.old?.url)).toEqual([IMG_A]);
  });
});

/**
 * T-230's fixtures: the table's prose does not change, only its images do. The
 * first is the card's own repro.
 */
const T230_IMAGE_ROWS = [
  "| 截图 |",
  "| --- |",
  `| ![](${IMG_A}) |`,
  `| ![](${IMG_B}) |`,
  "",
].join("\n");
const T230_FIRST_ROW_GONE = [
  "| 截图 |",
  "| --- |",
  `| ![](${IMG_B}) |`,
  "",
].join("\n");
/** One image cell beside prose that stays; the cell is emptied, not removed. */
const T230_CELL_WITH_IMAGE = [
  "| 名 | 截图 |",
  "| --- | --- |",
  `| 工具栏 | ![](${IMG_A}) |`,
  "",
].join("\n");
const T230_CELL_EMPTIED = [
  "| 名 | 截图 |",
  "| --- | --- |",
  "| 工具栏 |  |",
  "",
].join("\n");
/** Not one word of prose in the whole table, header included. */
const T230_NO_PROSE = [
  `| ![](${IMG_A}) |`,
  "| --- |",
  `| ![](${IMG_B}) |`,
  `| ![](${IMG_C}) |`,
  "",
].join("\n");
const T230_NO_PROSE_ROW_GONE = [
  `| ![](${IMG_A}) |`,
  "| --- |",
  `| ![](${IMG_C}) |`,
  "",
].join("\n");

describe("what the engine emits when only a table's images changed (T-230)", () => {
  it("names the row that went, not the one that stayed", () => {
    // The card's measurement, twice wrong: the image floated out above the
    // table as a marker quoting `| ![](…) |`, and the row it named was the
    // last one, because every key in an all-image column is the empty string.
    const decorations = decorationsOf(T230_IMAGE_ROWS, T230_FIRST_ROW_GONE);
    expect(decorations.tables[0]?.rows).toEqual([
      { at: 1, cells: [[{ kind: "image", url: IMG_A, alt: "" }]] },
    ]);
    expect(decorations.deletions.filter((d) => d.block)).toEqual([]);
  });

  it("puts back the image an otherwise unchanged cell lost", () => {
    const decorations = decorationsOf(T230_CELL_WITH_IMAGE, T230_CELL_EMPTIED);
    expect(decorations.tables[0]?.lost).toEqual([
      { row: 1, col: 1, parts: [{ kind: "image", url: IMG_A, alt: "" }] },
    ]);
    expect(decorations.deletions.filter((d) => d.block)).toEqual([]);
  });

  it("sees a table that holds no prose at all", () => {
    const decorations = decorationsOf(T230_NO_PROSE, T230_NO_PROSE_ROW_GONE);
    expect(decorations.tables[0]?.rows).toEqual([
      { at: 1, cells: [[{ kind: "image", url: IMG_B, alt: "" }]] },
    ]);
    expect(decorations.deletions.filter((d) => d.block)).toEqual([]);
  });
});

describe("how a removed cell's image renders (T-229)", () => {
  it("shows the screenshot in the stand-in cell, not its url", async () => {
    const { container } = await renderDiff(T229_IMAGE_COLUMN, T229_COLUMN_GONE);
    expect(container.querySelector("del.spec-del-block")).toBeNull();
    const image = container.querySelector("td.spec-del-cell img");
    expect(image?.getAttribute("src")).toBe(shown(IMG_A));
    expect(image?.classList.contains("spec-del-img")).toBe(true);
  });

  it("leaves the screenshot that stayed at its own size", async () => {
    const { container } = await renderDiff(
      T229_TWO_IMAGE_COLUMNS,
      T229_ONE_IMAGE_COLUMN,
    );
    expect(container.querySelectorAll("td.spec-del-cell img")).toHaveLength(1);
    const live = container.querySelector("td:not(.spec-del-cell) img");
    expect(live?.getAttribute("src")).toBe(shown(IMG_B));
    expect(live?.classList.contains("spec-del-img")).toBe(false);
  });

  it("shows the screenshot of a removed row too", async () => {
    const { container } = await renderDiff(T229_IMAGE_ROW, T229_ROW_GONE);
    const image = container.querySelector("tr.spec-del-row img");
    expect(image?.getAttribute("src")).toBe(shown(IMG_C));
    expect(image?.classList.contains("spec-del-img")).toBe(true);
  });

  it("puts the image back inside the cell that stayed", async () => {
    const { container } = await renderDiff(T229_KEEPS_WORDS, T229_WORDS_ONLY);
    expect(container.querySelector("del.spec-del-block")).toBeNull();
    const cell = container.querySelectorAll("tbody td")[1];
    expect(cell?.querySelector("img.spec-del-img")?.getAttribute("src")).toBe(
      shown(IMG_A),
    );
    // The words the cell kept are not struck through: they are still there.
    expect(cell?.querySelector("del.spec-del")).toBeNull();
  });

  it("stands in for a row of a table that is all images (T-230)", async () => {
    const { container } = await renderDiff(
      T230_IMAGE_ROWS,
      T230_FIRST_ROW_GONE,
    );
    expect(container.querySelector("del.spec-del-block")).toBeNull();
    const image = container.querySelector("tr.spec-del-row img.spec-del-img");
    expect(image?.getAttribute("src")).toBe(shown(IMG_A));
    // A stand-in row still has to square off against the header, or the table
    // it is spliced into loses its shape.
    expect(
      container.querySelector("tr.spec-del-row")?.querySelectorAll("td"),
    ).toHaveLength(container.querySelectorAll("thead th").length);
  });
});

/**
 * T-239's fixtures. Every url here is `IMG_A`…`IMG_F`, which is to say the
 * real deployed shape — `/api/projects/<slug>/attachments/<id>/download/…`.
 * That is load-bearing, not decoration: the bug this file now guards against
 * was two unrelated tables scoring 0.69 against each other on the path every
 * attachment in a deployment shares, and shortening a url to `/a.png` makes
 * the whole set pass against the very code that failed on the card.
 *
 * The other condition is adjacency. An unchanged leaf between two tables is
 * an anchor, and an anchor cuts them into separate runs where each is the
 * only candidate of its class and pairs with no score asked — so a blank line
 * is all that may separate the two tables below.
 */
const T239_TWO_TABLES = [
  "| 名 | 证据 | 说明 |",
  "| --- | --- | --- |",
  `| 工具栏 | ![](${IMG_C}) 旧形态 | 甲 |`,
  "",
  "| 截图 |",
  "| --- |",
  `| ![](${IMG_D}) |`,
  `| ![](${IMG_E}) |`,
  "",
].join("\n");
const T239_TWO_TABLES_AFTER = [
  "| 名 | 说明 |",
  "| --- | --- |",
  "| 工具栏 | 甲 |",
  "",
  "| 截图 |",
  "| --- |",
  `| ![](${IMG_E}) |`,
  "",
].join("\n");

/** Two tables of nothing but pictures; the first goes, the second edits. */
const T239_ALL_IMAGE_TABLES = [
  "| 截图 |",
  "| --- |",
  `| ![](${IMG_A}) |`,
  `| ![](${IMG_B}) |`,
  "",
  "| 截图 |",
  "| --- |",
  `| ![](${IMG_C}) |`,
  `| ![](${IMG_E}) |`,
  "",
].join("\n");
const T239_ALL_IMAGE_SURVIVOR = [
  "| 截图 |",
  "| --- |",
  `| ![](${IMG_C}) |`,
  `| ![](${IMG_F}) |`,
  "",
].join("\n");

/** The same, with no prose anywhere — the headers are pictures too. */
const T239_IMAGE_HEADERS = [
  `| ![](${IMG_A}) |`,
  "| --- |",
  `| ![](${IMG_B}) |`,
  "",
  `| ![](${IMG_C}) |`,
  "| --- |",
  `| ![](${IMG_E}) |`,
  "",
].join("\n");
const T239_IMAGE_HEADERS_SURVIVOR = [
  `| ![](${IMG_C}) |`,
  "| --- |",
  `| ![](${IMG_F}) |`,
  "",
].join("\n");

/** One screenshot shown in a paragraph and again in a comparison table. */
const T239_SHARED_IMAGE = [
  "看这张：",
  "",
  `![](${IMG_A})`,
  "",
  "| 名 | 截图 |",
  "| --- | --- |",
  `| 甲 | ![](${IMG_B}) |`,
  "",
].join("\n");
const T239_SHARED_IMAGE_AFTER = [
  "看这张：",
  "",
  `![](${IMG_B})`,
  "",
  "| 名 |",
  "| --- |",
  "| 甲 |",
  "",
].join("\n");

/** Two pictures in one cell, and only the first of them replaced. */
const T239_TWO_IN_A_CELL = [
  "| 名 | 截图 |",
  "| --- | --- |",
  `| 甲 | ![](${IMG_A}) ![](${IMG_B}) |`,
  "",
].join("\n");
const T239_FIRST_OF_TWO_SWAPPED = [
  "| 名 | 截图 |",
  "| --- | --- |",
  `| 甲 | ![](${IMG_C}) ![](${IMG_B}) |`,
  "",
].join("\n");

const T239_ALTS = `![甲](${IMG_A})\n\n![乙](${IMG_C})\n`;

describe("pictures pair by identity, inside their own table (T-239)", () => {
  it("decorates both tables when both changed and neither is an anchor", () => {
    // The card's measurement: the two tables paired across each other — the
    // first table's old side with the second table's new side — leaving one
    // overlay, one table quoted whole as a marker, and one declared new.
    const decorations = decorationsOf(T239_TWO_TABLES, T239_TWO_TABLES_AFTER);
    expect(decorations.deletions.filter((d) => d.block)).toEqual([]);
    expect(decorations.structures).toEqual([]);
    expect(decorations.tables).toHaveLength(2);
    expect(decorations.tables[0]?.columns).toEqual([
      {
        at: 1,
        cells: [
          proseCells("证据")[0],
          [
            { kind: "image", url: IMG_C, alt: "" },
            { kind: "text", text: "旧形态" },
          ],
        ],
      },
    ]);
    expect(decorations.tables[1]?.rows).toEqual([
      { at: 1, cells: [[{ kind: "image", url: IMG_D, alt: "" }]] },
    ]);
  });

  it("keeps the survivor with its own table when the other one goes", () => {
    // Weighing a picture at its url's length instead of once got this
    // backwards: the two tables' prose is the same word, so the score could
    // not tell them apart and the first table took the survivor.
    const decorations = decorationsOf(
      T239_ALL_IMAGE_TABLES,
      T239_ALL_IMAGE_SURVIVOR,
    );
    expect(decorations.deletions).toEqual([]);
    expect(decorations.structures).toHaveLength(1);
    const structure = decorations.structures[0];
    expect(structure).toMatchObject({
      old: { type: "table" },
      parent: null,
      after: null,
      order: 0,
    });
    expect(structure?.fallback).toMatchObject({
      at: 0,
      text: T239_ALL_IMAGE_TABLES.split("\n\n")[0],
    });
    expect(structure?.fallback.text).toContain(IMG_A);
    expect(structure?.fallback.text).not.toContain(IMG_C);
    expect(
      structure?.fallback.parts?.filter((part) => part.kind === "image"),
    ).toEqual([
      { kind: "image", url: IMG_A, alt: "" },
      { kind: "image", url: IMG_B, alt: "" },
    ]);
  });

  it("does the same for tables with no prose at all", () => {
    const decorations = decorationsOf(
      T239_IMAGE_HEADERS,
      T239_IMAGE_HEADERS_SURVIVOR,
    );
    expect(decorations.deletions).toEqual([]);
    expect(decorations.structures).toHaveLength(1);
    const structure = decorations.structures[0];
    expect(structure).toMatchObject({
      old: { type: "table" },
      parent: null,
      after: null,
      order: 0,
    });
    expect(structure?.fallback).toMatchObject({
      at: 0,
      text: T239_IMAGE_HEADERS.split("\n\n")[0],
    });
    expect(structure?.fallback.text).toContain(IMG_A);
    expect(structure?.fallback.text).not.toContain(IMG_C);
    expect(
      structure?.fallback.parts?.filter((part) => part.kind === "image"),
    ).toEqual([
      { kind: "image", url: IMG_A, alt: "" },
      { kind: "image", url: IMG_B, alt: "" },
    ]);
  });

  it.each<[string, string, string, number]>([
    ["prose headers", T239_ALL_IMAGE_TABLES, T239_ALL_IMAGE_SURVIVOR, 2],
    ["image headers", T239_IMAGE_HEADERS, T239_IMAGE_HEADERS_SURVIVOR, 1],
  ])(
    "restores the removed image table with %s before its own survivor",
    async (_context, before, after, bodyRows) => {
      const { container } = await renderDiff(before, after);
      const restored = container.querySelectorAll("table.spec-del-structure");
      expect(restored).toHaveLength(1);
      expect(container.querySelectorAll(".spec-del-structure")).toHaveLength(1);
      expect(container.querySelectorAll("table")).toHaveLength(2);
      const removed = restored[0];
      expect(removed?.querySelectorAll("thead > tr")).toHaveLength(1);
      expect(removed?.querySelectorAll("tbody > tr")).toHaveLength(bodyRows);
      expect(
        [...(removed?.querySelectorAll("img") ?? [])].map((image) =>
          image.getAttribute("src"),
        ),
      ).toEqual([shown(IMG_A), shown(IMG_B)]);
      expect(
        container.querySelectorAll(`img[src="${shown(IMG_A)}"]`),
      ).toHaveLength(1);
      expect(
        container.querySelectorAll(`img[src="${shown(IMG_B)}"]`),
      ).toHaveLength(1);
      expect(removed?.querySelector(`img[src="${shown(IMG_C)}"]`)).toBeNull();
      expect(removed?.previousElementSibling).toBeNull();
      const survivor = container.querySelectorAll("table")[1];
      expect(removed?.nextElementSibling).toBe(survivor);
      expect(removed?.parentElement).toBe(survivor?.parentElement);
      expect(
        survivor?.querySelectorAll(`img[src="${shown(IMG_C)}"]`),
      ).toHaveLength(1);
      expect(survivor?.classList.contains("spec-del-structure")).toBe(false);
      // A surviving cell's image swap may still use its dedicated image del;
      // neither table's source may be quoted as a whole-block marker.
      expect(
        container.querySelector("del.spec-del-block:not(.spec-img-del)"),
      ).toBeNull();
      expect(
        removed?.querySelector(".spec-del-row, .spec-del-cell, .spec-img-del"),
      ).toBeNull();
    },
  );

  it("separates a paragraph's picture from the same one in a cell", () => {
    // A picture inside a table used to be cut as a document-level leaf too,
    // and this cell's markdown is byte for byte the paragraph's new markdown
    // — so `diffArrays` read the two as one anchor and split the run between
    // the paragraph and the table before any score was asked for. Nothing was
    // drawn on the swap, and one marker quoted the old picture and the whole
    // table together.
    const decorations = decorationsOf(
      T239_SHARED_IMAGE,
      T239_SHARED_IMAGE_AFTER,
    );
    expect(decorations.deletions.filter((d) => d.block)).toEqual([]);
    expect(decorations.structures).toEqual([]);
    expect(decorations.images).toHaveLength(1);
    expect(decorations.images[0]?.old?.url).toBe(IMG_A);
    expect(decorations.tables[0]?.columns).toEqual([
      {
        at: 1,
        cells: [
          proseCells("截图")[0],
          [{ kind: "image", url: IMG_B, alt: "" }],
        ],
      },
    ]);
  });

  it("leaves the picture a cell did not touch alone", () => {
    // The cell's other picture is byte for byte what it was, so it gets no
    // `ImageSwap` and no block highlight — either would render it as newly
    // added. At document level an identical pair is an anchor and never
    // reaches the decorations; inside a cell that has to be checked for.
    const decorations = decorationsOf(
      T239_TWO_IN_A_CELL,
      T239_FIRST_OF_TWO_SWAPPED,
    );
    expect(decorations.images).toHaveLength(1);
    expect(decorations.images[0]?.old?.url).toBe(IMG_A);
    expect(
      T239_FIRST_OF_TWO_SWAPPED.slice(
        decorations.images[0]?.at.start,
        decorations.images[0]?.at.end,
      ),
    ).toBe(`![](${IMG_C})`);
    expect(decorations.blocks).toEqual([]);
    expect(decorations.deletions.filter((d) => d.block)).toEqual([]);
    expect(decorations.structures).toEqual([]);
  });

  it("swaps two pictures whose alts were rewritten with them", () => {
    // Once a picture is weighed by identity its bag holds nothing but the
    // alt, so rewriting both alts leaves two candidates sharing no word at
    // all. Only a class that draws a word diff answers to the floor, and an
    // image draws none — otherwise both swaps degrade into a marker quoting
    // pictures the page is already showing.
    const decorations = decorationsOf(
      T239_ALTS,
      `![丙](${IMG_B})\n\n![丁](${IMG_D})\n`,
    );
    expect(decorations.deletions.filter((d) => d.block)).toEqual([]);
    expect(decorations.structures).toEqual([]);
    expect(decorations.images.map((swap) => swap.old?.url)).toEqual([
      IMG_A,
      IMG_C,
    ]);
  });

  it("still reads the alt when one of the two pictures went", () => {
    // Position says the survivor is the first picture, the alt says it is the
    // second, and the alt is right. Dropping the alt from the bag and pairing
    // on position alone would pass every other case in this block.
    const decorations = decorationsOf(T239_ALTS, `![乙](${IMG_D})\n`);
    expect(decorations.images).toHaveLength(1);
    expect(decorations.images[0]?.old?.url).toBe(IMG_C);
    expect(decorations.deletions).toEqual([]);
    expect(decorations.structures).toHaveLength(1);
    expect(decorations.structures[0]).toMatchObject({
      old: { type: "paragraph", start: 0, end: `![甲](${IMG_A})`.length },
      parent: null,
      after: null,
      order: 0,
      fallback: {
        at: 0,
        text: `![甲](${IMG_A})`,
        parts: [{ kind: "image", url: IMG_A, alt: "甲" }],
      },
    });
  });

  it("pairs two fences that were replaced by two unrelated ones", () => {
    // A fence draws no word-level mark either — pierre owns its inside — so
    // it answers to no floor for the same reason a picture does not. This is
    // the behaviour T-239 corrected in passing: before it, both fences fell
    // below the floor and left one marker quoting both old sources plus two
    // whole-block highlights.
    const decorations = decorationsOf(
      "```sh\nalpha\n```\n\n```sh\nbeta\n```\n",
      "```sh\ngamma\n```\n\n```sh\ndelta\n```\n",
    );
    expect(decorations.deletions.filter((d) => d.block)).toEqual([]);
    expect(decorations.structures).toEqual([]);
    expect(decorations.blocks).toEqual([]);
  });
});

describe("an edit inside an inline code span (T-695)", () => {
  it("strikes the removed part through inside the span, where it stood", async () => {
    const { container } = await renderDiff(
      "以逗号分隔写入响应头 `X-Router-Unsupported-Fields`。没有时不写。\n",
      "以逗号分隔写入响应头 `X-Unsupported-Fields`。没有时不写。\n",
    );
    expect(texts(container, "del.spec-del")).toEqual(["Router-"]);
    const code = container.querySelector("p code");
    expect(code?.textContent).toBe("X-Router-Unsupported-Fields");
    expect(
      code?.querySelector("del.spec-del")?.previousSibling?.textContent,
    ).toBe("X-");
  });

  it("marks only the inserted part of the span", async () => {
    const { container } = await renderDiff(
      "写入 `X-Unsupported-Fields` 头。\n",
      "写入 `X-Router-Unsupported-Fields` 头。\n",
    );
    expect(texts(container, "p code ins.spec-ins")).toEqual(["Router-"]);
    expect(container.querySelector("del.spec-del")).toBeNull();
  });

  it("finds the content behind double backticks and their padding", async () => {
    const { container } = await renderDiff(
      "写入 `` a`b-old `` 头。\n",
      "写入 `` a`b-new `` 头。\n",
    );
    expect(texts(container, "p code ins.spec-ins")).toEqual(["new"]);
    expect(texts(container, "p code del.spec-del")).toEqual(["old"]);
    expect(container.querySelector("p code")?.textContent).toBe("a`b-oldnew");
  });

  it("still marks a span it cannot enter, as a whole", async () => {
    // Wrapped inside a blockquote, the span's source holds a `>` its content
    // does not, so no offset inside it can be trusted.
    const { container } = await renderDiff(
      "> 写入 `co-old\n> de` 头。\n",
      "> 写入 `co-new\n> de` 头。\n",
    );
    expect(texts(container, "p code ins.spec-ins")).toEqual(["co-new de"]);
    expect(texts(container, "del.spec-del")).toEqual(["old"]);
  });
});

describe("an author's image pair in the spec comparison (T-767)", () => {
  const pair = (a: string, b: string) => `## 图\n\n![旧](${a}) → ![新](${b})\n`;
  const pairBlock = (container: HTMLElement) => {
    const blocks = container.querySelectorAll<HTMLElement>(
      '[data-slot="media-compare"]',
    );
    expect(blocks).toHaveLength(1);
    return blocks[0];
  };
  const srcs = (block: HTMLElement) =>
    (["before", "after"] as const).map((side) =>
      compareImage(block, side)?.getAttribute("src"),
    );

  it("draws the new version's pair, marked changed, when its second image was swapped", async () => {
    const { container } = await renderDiff(
      pair(IMG_A, IMG_C),
      pair(IMG_A, IMG_D),
      [],
      { before: "v1", after: "v2" },
    );
    const block = pairBlock(container);
    expect(block.closest(".spec-ins-block")?.tagName).toBe("SPAN");
    expect(block.className).not.toContain("spec-");
    expect(srcs(block)).toEqual([shown(IMG_A), shown(IMG_D)]);
    expect(texts(container, '[data-slot="compare-label-name"]')).toEqual([
      "旧",
      "新",
    ]);
  });

  it("marks it changed when its first image was swapped", async () => {
    const { container } = await renderDiff(
      pair(IMG_A, IMG_C),
      pair(IMG_B, IMG_C),
    );
    const block = pairBlock(container);
    expect(block.closest(".spec-ins-block")?.tagName).toBe("SPAN");
    expect(block.className).not.toContain("spec-");
    expect(srcs(block)).toEqual([shown(IMG_B), shown(IMG_C)]);
  });

  it("leaves an unchanged pair unmarked", async () => {
    const body = `${pair(IMG_A, IMG_C)}\n正文。\n`;
    const { container } = await renderDiff(body, `${body}\n又一段。\n`);
    const block = pairBlock(container);
    expect(block.closest(".spec-ins-block")).toBeNull();
  });

  it("marks the paragraph of a wholly new pair, and draws it once", async () => {
    const { container } = await renderDiff(
      "## 图\n\n正文。\n",
      `${pair(IMG_A, IMG_C)}\n正文。\n`,
    );
    const block = pairBlock(container);
    expect(
      block
        .closest(".orz-markdown-paragraph")
        ?.classList.contains("spec-ins-block"),
    ).toBe(true);
    expect(srcs(block)).toEqual([shown(IMG_A), shown(IMG_C)]);
  });
});

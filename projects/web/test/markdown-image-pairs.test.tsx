import { waitFor } from "@testing-library/react";
import type { Attachment } from "@todou/shared";
import { describe, expect, it } from "vitest";
import { attachmentsQuery } from "../src/api/attachments.ts";
import { MarkdownView } from "../src/components/shared/markdown-view.tsx";
import { AnnotatedMarkdown } from "../src/components/spec/annotated-markdown.tsx";
import { renderWithProviders, testQueryClient } from "./render.tsx";

const uploader = {
  id: 1,
  login: "user",
  display_name: "User",
  kind: "human" as const,
  avatar_url: null,
  owner: null,
};
const file = (id: number, filename: string): Attachment => ({
  id,
  filename,
  content_type: "image/png",
  size: 1024,
  url: `/api/projects/p/attachments/${id}/download/${filename}`,
  uploader,
  created_at: "2026-01-01T00:00:00.000Z",
  aliases: [],
});
const FILES = [
  file(1, "before.png"),
  file(2, "after.png"),
  file(3, "old.png"),
  file(4, "new.png"),
];

function renderMarkdown(body: string, issueNumber?: number) {
  const client = testQueryClient();
  client.setQueryData(attachmentsQuery("p", 1).queryKey, FILES);
  return renderWithProviders(
    <MarkdownView slug="p" issueNumber={issueNumber}>
      {body}
    </MarkdownView>,
    client,
  );
}

const labels = (root: ParentNode) =>
  [...root.querySelectorAll('[data-slot="compare-label-name"]')].map(
    (el) => el.textContent,
  );

const PAIR = `![master](${FILES[0].url}) → ![T-767](${FILES[1].url})\n`;

describe("an author's image pair (T-767)", () => {
  it("renders as one comparison in a paragraph that is a div, labelled by its alts", async () => {
    const view = renderMarkdown(PAIR, 1);
    const block = await waitFor(() => {
      const el = view.container.querySelector('[data-slot="media-compare"]');
      if (el === null) throw new Error("not rendered yet");
      return el;
    });
    expect(block.parentElement?.closest(".markdown-paragraph")).not.toBeNull();
    expect(view.container.querySelector("p")).toBeNull();
    expect(labels(view.container)).toEqual(["master", "T-767"]);
    // The author's arrow is not left standing as text; the block's own header
    // names the pair with one, as the viewer does.
    const body = view.container.cloneNode(true) as HTMLElement;
    for (const header of body.querySelectorAll(
      '[data-slot="content-header"]',
    )) {
      header.remove();
    }
    expect(body.textContent).not.toContain("→");
  });

  it("falls back to Before / After when the alts are file names", async () => {
    const body = `![before.png](${FILES[0].url}) -> ![after.png](${FILES[1].url})\n`;
    const view = renderMarkdown(body, 1);
    await waitFor(() => {
      expect(labels(view.container)).toEqual(["Before", "After"]);
    });
  });

  it("stays two images and an arrow without an issue", async () => {
    const view = renderMarkdown(PAIR);
    await waitFor(() => {
      expect(view.container.querySelectorAll("img")).toHaveLength(2);
    });
    expect(
      view.container.querySelector('[data-slot="media-compare"]'),
    ).toBeNull();
    expect(view.container.textContent).toContain("→");
  });

  it("leaves two images in a sentence as they were, beside a pair that folds", async () => {
    const sentence = `see ![a](${FILES[2].url}) → ![b](${FILES[3].url}) here`;
    const view = renderMarkdown(`${sentence}\n\n${PAIR}`, 1);
    // The pair beside it shows the plugin has run over this document.
    await waitFor(() => {
      expect(
        view.container.querySelectorAll('[data-slot="media-compare"]'),
      ).toHaveLength(1);
    });
    // Each loads from /view, as any image of the card does (T-937).
    const kept = [...view.container.querySelectorAll("img")].filter((img) =>
      [FILES[2].url, FILES[3].url]
        .map((url) => url.replace("/download/", "/view/"))
        .includes(img.getAttribute("src") ?? ""),
    );
    expect(kept).toHaveLength(2);
    expect(
      kept.every((img) => img.closest('[data-slot="media-compare"]') === null),
    ).toBe(true);
    expect(kept.every((img) => !img.hasAttribute("data-image-pair"))).toBe(
      true,
    );
    expect(kept[0]?.closest("p")?.textContent).toContain("→");
  });

  it("keeps its alts on a page whose comparisons are versions", async () => {
    const client = testQueryClient();
    client.setQueryData(attachmentsQuery("p", 1).queryKey, FILES);
    // The spec view compares v2 with v5: the lone image was replaced, which
    // the review draws as a comparison tagged with the two versions.
    const view = renderWithProviders(
      <AnnotatedMarkdown
        slug="p"
        issueNumber={1}
        body={`${PAIR}\n![new](${FILES[3].url})\n`}
        baselineBody={`${PAIR}\n![old](${FILES[2].url})\n`}
        compareLabels={VERSIONS}
        annotations={[]}
        onStage={() => {}}
        onEditDraft={() => {}}
        onRemoveDraft={() => {}}
        onResolve={() => {}}
      />,
      client,
    );
    await waitFor(() => {
      expect(
        view.container.querySelectorAll('[data-slot="media-compare"]'),
      ).toHaveLength(2);
    });
    expect(labels(view.container)).toEqual(["master", "T-767", "v2", "v5"]);
  });
});

const VERSIONS = { before: "v2", after: "v5" };

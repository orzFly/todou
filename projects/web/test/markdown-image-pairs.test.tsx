import { fireEvent, waitFor } from "@testing-library/react";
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
const file = (
  id: number,
  filename: string,
  dimensions?: Attachment["dimensions"],
  type = "image/png",
): Attachment => ({
  id,
  filename,
  content_type: type,
  size: 1024,
  url: `/api/projects/p/attachments/${id}/download/${filename}`,
  uploader,
  created_at: "2026-01-01T00:00:00.000Z",
  aliases: [],
  ...(dimensions && { dimensions }),
});
const FILES = [
  file(1, "before.png"),
  file(2, "after.png"),
  file(3, "old.png"),
  file(4, "new.png"),
  file(5, "was.png", { width: 1280, height: 800 }),
  file(6, "is.png", { width: 1280, height: 900 }),
  file(7, "retry.ts", undefined, "text/plain"),
  file(8, "retry-backoff.ts", undefined, "text/plain"),
  file(9, "notes.md", undefined, "text/markdown"),
  file(10, "plan.md", undefined, "text/markdown"),
  file(11, "one.pdf", undefined, "application/pdf"),
  file(12, "two.pdf", undefined, "application/pdf"),
];

function renderMarkdown(body: string, issueNumber?: number) {
  const client = testQueryClient();
  client.setQueryData(attachmentsQuery("p", 1).queryKey, FILES);
  return renderWithProviders(
    <MarkdownView source={null} slug="p" issueNumber={issueNumber}>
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
    expect(
      block.parentElement?.closest(".orz-markdown-paragraph"),
    ).not.toBeNull();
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

  it.each([
    ["two text files", "retry.ts", "retry-backoff.ts", 0],
    ["two documents", "notes.md", "plan.md", 0],
    ["two PDFs", "one.pdf", "two.pdf", 0],
    ["a picture and a text file", "before.png", "retry.ts", 1],
  ])(
    "draws each of %s for itself, the arrow between them (T-1038)",
    async (_, from, to, pictures) => {
      const url = (name: string) => FILES.find((f) => f.filename === name)?.url;
      const view = renderMarkdown(
        `![a](${url(from)}) -> ![b](${url(to)})\n`,
        1,
      );
      // A PDF has no text to show in a document: its name is a link.
      const drawn = () =>
        [...view.container.querySelectorAll("a[href]")].map(
          (a) => a.textContent,
        );
      await waitFor(() => expect(drawn()).toContain(to));
      if (pictures === 0) expect(drawn()).toContain(from);
      expect(view.container.querySelectorAll("img")).toHaveLength(pictures);
      expect(
        view.container.querySelector('[data-slot="media-compare"]'),
      ).toBeNull();
      expect(view.container.textContent).toContain("->");
    },
  );

  it("keeps its alts on a page whose comparisons are versions", async () => {
    const client = testQueryClient();
    client.setQueryData(attachmentsQuery("p", 1).queryKey, FILES);
    // The spec view compares v2 with v5: the lone image was replaced, which
    // the review draws as a comparison tagged with the two versions.
    const view = renderWithProviders(
      <AnnotatedMarkdown
        source={null}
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

describe("a comparison before its pictures arrive (T-1022)", () => {
  const [, , OLD, NEW, WAS, IS] = FILES;

  /** The spec view's comparison of one image replaced by another. */
  function renderSwap(before: Attachment, after: Attachment) {
    const client = testQueryClient();
    client.setQueryData(attachmentsQuery("p", 1).queryKey, FILES);
    return renderWithProviders(
      <AnnotatedMarkdown
        source={null}
        slug="p"
        issueNumber={1}
        body={`![now](${after.url})\n`}
        baselineBody={`![then](${before.url})\n`}
        compareLabels={VERSIONS}
        annotations={[]}
        onStage={() => {}}
        onEditDraft={() => {}}
        onRemoveDraft={() => {}}
        onResolve={() => {}}
      />,
      client,
    );
  }
  // Not by role: with nothing laid out, orz's toolbar has not measured what
  // fits and keeps its commands hidden.
  const swipe = () =>
    document.querySelector(
      '[data-slot="media-compare"] button[aria-label="Swipe"]',
    ) as HTMLButtonElement;
  const pictures = async () => {
    await waitFor(() => expect(swipe()).not.toBeNull());
    return [
      ...document.querySelectorAll<HTMLImageElement>(
        '[data-slot="media-compare"] img',
      ),
    ];
  };
  const held = (img: HTMLImageElement | undefined) =>
    ["width", "height", "loading"].map((name) => img?.getAttribute(name));

  it.each([
    [
      "an author's pair",
      () => renderMarkdown(`![a](${WAS.url}) → ![b](${IS.url})\n`, 1),
    ],
    ["a swapped image", () => renderSwap(WAS, IS)],
  ])("lets the reader change how %s is compared at once", async (_, draw) => {
    draw();
    const [before, after] = await pictures();
    expect(held(before)).toEqual(["1280", "800", "lazy"]);
    expect(held(after)).toEqual(["1280", "900", "lazy"]);
    expect(swipe().disabled).toBe(false);
    fireEvent.click(swipe());
    expect(swipe().getAttribute("aria-pressed")).toBe("true");
  });

  it("waits for pictures whose size it does not know", async () => {
    renderSwap(OLD, NEW);
    const [before, after] = await pictures();
    expect(held(before)).toEqual([null, null, null]);
    expect(held(after)).toEqual([null, null, null]);
    expect(swipe().disabled).toBe(true);
  });

  it("draws a swapped picture at its own size once it is there", async () => {
    renderSwap(WAS, IS);
    const [before] = await pictures();
    Object.defineProperties(before as HTMLImageElement, {
      naturalWidth: { value: 640 },
      naturalHeight: { value: 400 },
    });
    fireEvent.load(before as HTMLImageElement);
    const [loaded, waiting] = await pictures();
    expect(held(loaded)).toEqual([null, null, null]);
    expect(held(waiting)).toEqual(["1280", "900", "lazy"]);
    expect(
      document.querySelector('[data-slot="media-compare"]')?.textContent,
    ).toContain("640");
  });

  it("keeps a failed picture's place, and stays side by side", async () => {
    renderSwap(WAS, IS);
    const [before] = await pictures();
    fireEvent.error(before as HTMLImageElement);
    await waitFor(() => expect(swipe().disabled).toBe(true));
    const [failed] = await pictures();
    expect(held(failed).slice(0, 2)).toEqual(["1280", "800"]);
  });
});

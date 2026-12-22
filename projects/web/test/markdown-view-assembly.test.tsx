import { act, waitFor } from "@testing-library/react";
import type { Attachment, ReferenceConfig } from "@todou/shared";
import { describe, expect, it, vi } from "vitest";
import {
  attachmentsQuery,
  attachmentTextQuery,
} from "../src/api/attachments.ts";
import { projectsQuery } from "../src/api/queries.ts";
import {
  referenceConfigQuery,
  referenceDirectoryQuery,
} from "../src/api/references.ts";
import { MarkdownView } from "../src/components/shared/markdown-view.tsx";
import { AnnotatedMarkdown } from "../src/components/spec/annotated-markdown.tsx";
import { renderWithProviders, testQueryClient } from "./render.tsx";

/** How todou puts orz's `Markdown` together, where orz's own tests cannot see. */

vi.mock("@pierre/diffs/react", () => ({
  CodeView: ({ items }: { items: Array<{ file: { contents: string } }> }) => (
    <pre data-testid="code">
      <code>{items.map((item) => item.file.contents).join("\n")}</code>
    </pre>
  ),
  MultiFileDiff: () => null,
}));

const uploader = {
  id: 1,
  login: "bot-one",
  display_name: "bot-one",
  kind: "machine" as const,
  avatar_url: null,
  owner: null,
};

describe("the reference queries arriving (UI-236)", () => {
  it("leave a comment's paragraphs and fences mounted", async () => {
    const client = testQueryClient();
    const view = renderWithProviders(
      <MarkdownView source={null} slug="p" issueNumber={7}>
        {"Filed as JIRA-12 upstream.\n\n```ts\nconst a = 1;\n```\n"}
      </MarkdownView>,
      client,
    );
    const code = await waitFor(() => {
      const el = view.container.querySelector("[data-testid='code']");
      expect(el).not.toBeNull();
      return el as HTMLElement;
    });
    const paragraph = view.container.querySelector("p") as HTMLElement;
    const config: ReferenceConfig = {
      format: { prefix: "T", history: [] },
      autolinks: [
        { id: 1, prefix: "JIRA-", url_template: "https://example.com/<num>" },
      ],
    };
    // One by one, as the three queries land on a page: each rebuilds the
    // reference plugin's passes, and none may change a wrapper.
    await act(async () => {
      client.setQueryData(referenceDirectoryQuery.queryKey, {
        entries: [],
        contested: [],
        slug_entries: [],
      } as never);
    });
    await act(async () => {
      client.setQueryData(projectsQuery.queryKey, [
        {
          id: 1,
          slug: "p",
          name: "p",
          description: "",
          created_at: "2026-01-01T00:00:00.000Z",
        },
      ] as never);
    });
    await act(async () => {
      client.setQueryData(referenceConfigQuery("p").queryKey, config);
    });
    // The last one reparsed the document: the autolink is a link now.
    await waitFor(() =>
      expect(
        view.container.querySelector("a[href='https://example.com/12']"),
      ).not.toBeNull(),
    );
    expect(view.container.querySelector("[data-testid='code']")).toBe(code);
    expect(view.container.querySelector("p")).toBe(paragraph);
  });
});

describe("a text attachment off a card", () => {
  it("is a link to the file, not an image that cannot load", async () => {
    // The comment hover card draws a body with no card to look files up on.
    const href = "/api/projects/p/attachments/9/download/notes.txt";
    const view = renderWithProviders(
      <MarkdownView
        source={null}
        slug="p"
      >{`![notes.txt](${href})`}</MarkdownView>,
    );
    // A tab shows a text file, so the link opens its /view (T-937).
    const tab = href.replace("/download/", "/view/");
    const link = await waitFor(() => {
      const el = view.container.querySelector(`a[href="${tab}"]`);
      expect(el).not.toBeNull();
      return el as HTMLAnchorElement;
    });
    expect(link.textContent).toBe("notes.txt");
    expect(view.container.querySelector("img")).toBeNull();
  });
});

describe("a document the spec embeds", () => {
  it("carries none of the review's marks, stamps or folds", async () => {
    const url = "/api/projects/p/attachments/4/download/inner.md";
    const inner: Attachment = {
      id: 4,
      filename: "inner.md",
      content_type: "text/markdown",
      size: 64,
      url,
      uploader,
      created_at: "2026-01-01T00:00:00.000Z",
      aliases: [],
    };
    const client = testQueryClient();
    client.setQueryData(attachmentsQuery("p", 1).queryKey, [inner]);
    client.setQueryData(
      attachmentTextQuery(url).queryKey,
      "# Inner\n\nchanged words inside\n",
    );
    // A version that changed every line around the embed: the host's own
    // blocks carry marks, so the embed's having none is the plugins' doing.
    const before = "Intro.\n\nOld words.\n\n![inner.md](" + url + ")\n";
    const after = "Intro, changed.\n\nNew words.\n\n![inner.md](" + url + ")\n";
    const view = renderWithProviders(
      <AnnotatedMarkdown
        source={null}
        slug="p"
        issueNumber={1}
        body={after}
        baselineBody={before}
        annotations={[]}
        changedRanges={[{ start: 1, end: 3 }]}
        foldUnchanged
        onStage={() => {}}
        onEditDraft={() => {}}
        onRemoveDraft={() => {}}
        onResolve={() => {}}
      />,
      client,
    );
    const embedded = await waitFor(() => {
      const el = view.container.querySelector(".markdown-body .markdown-body");
      expect(el?.textContent).toContain("changed words inside");
      return el as HTMLElement;
    });
    // The host really is marked, so the check below can fail.
    expect(
      view.container.querySelector(".markdown-body > [class*='spec-']"),
    ).not.toBeNull();
    const marked = [...embedded.querySelectorAll("*")].filter((el) =>
      [...el.classList].some((name) => name.startsWith("spec-")),
    );
    expect(marked).toEqual([]);
    expect(embedded.querySelector("[data-loc]")).toBeNull();
  });
});

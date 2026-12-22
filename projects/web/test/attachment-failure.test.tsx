import { useAttachmentViewer } from "@orz/ui-content/attachment";
import { type QueryClient, useQueryClient } from "@tanstack/react-query";
import { fireEvent, waitFor } from "@testing-library/react";
import type { Attachment } from "@todou/shared";
import type { ReactElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { attachmentsQuery } from "../src/api/attachments.ts";
import {
  attachmentItem,
  CardAttachmentViewer,
} from "../src/components/issue/attachment-markdown.tsx";
import { MarkdownView } from "../src/components/shared/markdown-view.tsx";
import { renderWithClient, testQueryClient } from "./render.tsx";

/** The failure branches of the two attachment text surfaces: the card a
 * body embeds (T-376) and the viewer's text pane, both reading the text
 * through todou's cache. attachment-refs-stored.test.tsx always seeds the
 * text query, so the error path is unobservable there. */

vi.mock("@pierre/diffs/react", () => ({
  CodeView: ({ items }: { items: Array<{ file: { contents: string } }> }) => (
    <pre>
      <code>{items.map((item) => item.file.contents).join("\n")}</code>
    </pre>
  ),
  MultiFileDiff: () => null,
}));

const uploader = {
  id: 1,
  login: "user",
  display_name: "User",
  kind: "human" as const,
  avatar_url: null,
  owner: null,
};
const doc: Attachment = {
  id: 1,
  filename: "notes.txt",
  content_type: "text/plain",
  size: 26,
  url: "/api/projects/a/attachments/1/download/notes.txt",
  uploader,
  created_at: "2026-01-01T00:00:00.000Z",
  aliases: [],
};

const client = testQueryClient;

function mount(ui: ReactElement, queries: QueryClient) {
  queries.setQueryData(attachmentsQuery("a", 7).queryKey, [doc]);
  return renderWithClient(
    <CardAttachmentViewer slug="a" issueNumber={7}>
      {ui}
    </CardAttachmentViewer>,
    queries,
  );
}

/** Opens the page's viewer on `doc`, as a click on its link would. */
function OpenDoc() {
  const viewer = useAttachmentViewer();
  const queryClient = useQueryClient();
  return (
    <button
      type="button"
      onClick={() => viewer?.show(attachmentItem(doc, queryClient))}
    >
      open
    </button>
  );
}

/** One fetch stub shared by both suites: the first GET 500s, later ones
 * return `text`. Each test owns its `failed` flag so Retry's second call
 * succeeds. `gets` counts requests so the refetch itself is observable. */
const textFetch = (text: string) => {
  const gets: string[] = [];
  let failed = true;
  vi.stubGlobal("fetch", async (input: unknown) => {
    gets.push(String(input));
    if (failed) {
      // No error body: attachmentTextQuery never reads one — it throws
      // `download failed (HTTP …)` off the status itself.
      return new Response(null, { status: 500 });
    }
    return Response.json(text);
  });
  return {
    gets,
    succeed() {
      failed = false;
    },
  };
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("the embedded document when its text fails to load (T-376)", () => {
  it("retries the text query alone and renders the document", async () => {
    const { gets, succeed } = textFetch("hello from notes.txt\n");
    const view = mount(
      <MarkdownView source={null} slug="a" issueNumber={7}>
        {`![notes.txt](${doc.url})`}
      </MarkdownView>,
      client(),
    );

    expect(await view.findByText(/download failed \(HTTP 500\)/)).toBeTruthy();
    expect(view.container.textContent).not.toContain("hello from notes.txt");
    succeed();
    fireEvent.click(view.getByRole("button", { name: "Retry" }));
    await waitFor(() =>
      expect(view.container.textContent).toContain("hello from notes.txt"),
    );
    expect(gets.filter((u) => u.includes("/raw/")).length).toBe(2);
  });
});

describe("the attachment viewer's text pane when loading fails (T-376)", () => {
  it("retries and shows the document", async () => {
    const { gets, succeed } = textFetch("viewer text\n");
    const view = mount(<OpenDoc />, client());
    fireEvent.click(view.getByRole("button", { name: "open" }));

    expect(await view.findByText(/download failed \(HTTP 500\)/)).toBeTruthy();
    succeed();
    fireEvent.click(view.getByRole("button", { name: "Retry" }));
    await waitFor(() =>
      expect(document.body.textContent).toContain("viewer text"),
    );
    expect(gets.filter((u) => u.includes("/raw/")).length).toBe(2);
  });
});

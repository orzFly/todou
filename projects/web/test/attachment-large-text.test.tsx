import {
  TEXT_PREVIEW_HARD_MAX_BYTES,
  TEXT_PREVIEW_MAX_BYTES,
} from "@orz/ui-content";
import { useAttachmentViewer } from "@orz/ui-content/attachment";
import { useQueryClient } from "@tanstack/react-query";
import { fireEvent, screen, waitFor } from "@testing-library/react";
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

/** Text attachments past the preview size (T-582): asked for, then plain. */

vi.mock("@pierre/diffs/react", () => ({
  CodeView: ({
    items,
  }: {
    items: Array<{ file: { contents: string; lang?: string } }>;
  }) => (
    <pre data-lang={items[0]?.file.lang ?? ""}>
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

const file = (id: number, filename: string, type: string, size: number) =>
  ({
    id,
    filename,
    content_type: type,
    size,
    url: `/api/projects/a/attachments/${id}/download/${filename}`,
    uploader,
    created_at: "2026-01-01T00:00:00.000Z",
    aliases: [],
  }) satisfies Attachment;

const ASK = TEXT_PREVIEW_MAX_BYTES + 1;
const REFUSE = TEXT_PREVIEW_HARD_MAX_BYTES + 1;

/** Text reads (`/raw`, T-934) answer with text and a list refetch with
 * `attachments`;
 * anything else is out of scope and 404s. Returns the downloads requested. */
function stubText(attachments: Attachment[] = [], pad = 0) {
  const gets: string[] = [];
  vi.stubGlobal("fetch", async (input: unknown) => {
    const url = String(input);
    if (url.endsWith("/attachments")) return Response.json(attachments);
    if (!url.includes("/raw/")) return new Response(null, { status: 404 });
    gets.push(url);
    return Response.json(`text of ${url.split("/").pop()}\n${"x".repeat(pad)}`);
  });
  return gets;
}

function mount(ui: ReactElement, attachments: Attachment[] = []) {
  const queries = testQueryClient();
  queries.setQueryData(attachmentsQuery("a", 7).queryKey, attachments);
  return renderWithClient(
    <CardAttachmentViewer slug="a" issueNumber={7}>
      {ui}
    </CardAttachmentViewer>,
    queries,
  );
}

/** Opens the card's viewer on `items[index]`, as a click on a list row does. */
function Viewer({ items, index = 0 }: { items: Attachment[]; index?: number }) {
  const viewer = useAttachmentViewer();
  const queryClient = useQueryClient();
  return (
    <button
      type="button"
      onClick={() =>
        viewer?.open(
          items.map((a) => attachmentItem(a, queryClient)),
          index,
        )
      }
    >
      open
    </button>
  );
}

function viewer(items: Attachment[]) {
  const view = mount(<Viewer items={items} />, items);
  fireEvent.click(screen.getByRole("button", { name: "open" }));
  return view;
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("the attachment viewer past the preview size", () => {
  it("fetches nothing until asked, then shows plain text", async () => {
    // Plain is decided by the text that arrives, not the size the list
    // declared, so the text really is that size.
    const gets = stubText([], ASK);
    viewer([file(1, "app.txt", "text/plain", ASK)]);
    const ask = await screen.findByRole("button", { name: "Preview anyway" });
    expect(gets).toEqual([]);
    fireEvent.click(ask);
    await waitFor(() =>
      expect(document.body.textContent).toContain("text of app.txt"),
    );
    await waitFor(() =>
      expect(
        document.querySelector("pre[data-lang]")?.getAttribute("data-lang"),
      ).toBe("text"),
    );
  });

  it("says why past the hard limit, and offers nothing to load", async () => {
    const gets = stubText();
    viewer([file(1, "app.txt", "text/plain", REFUSE)]);
    expect(
      await screen.findByText("This file is too large to preview."),
    ).toBeTruthy();
    expect(screen.getByText("Previews stop at 10 MB.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Preview anyway" })).toBeNull();
    // The way out stays in the footer.
    expect(screen.getByRole("link", { name: "Download" })).toBeTruthy();
    expect(gets).toEqual([]);
  });

  it("loads a patch past the preview size without asking", async () => {
    stubText();
    viewer([file(1, "big.patch", "text/x-patch", ASK)]);
    expect(screen.queryByRole("button", { name: "Preview anyway" })).toBeNull();
    await waitFor(() =>
      expect(document.body.textContent).toContain("text of big.patch"),
    );
  });

  it("asks again for the next file when paging on", async () => {
    stubText();
    viewer([
      file(1, "a.txt", "text/plain", ASK),
      file(2, "b.txt", "text/plain", ASK),
    ]);
    fireEvent.click(
      await screen.findByRole("button", { name: "Preview anyway" }),
    );
    await waitFor(() =>
      expect(
        screen.queryByRole("button", { name: "Preview anyway" }),
      ).toBeNull(),
    );
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "ArrowRight" });
    expect(
      await screen.findByRole("button", { name: "Preview anyway" }),
    ).toBeTruthy();
  });
});

describe("the embedded document past the preview size", () => {
  const embed = (id: number, name: string) => (
    <MarkdownView source={null} slug="a" issueNumber={7}>
      {`![${name}](/api/projects/a/attachments/${id}/download/${name})`}
    </MarkdownView>
  );

  it("waits to be asked, then shows plain text", async () => {
    const log = file(1, "app.txt", "text/plain", ASK);
    const gets = stubText([log]);
    mount(embed(1, "app.txt"), [log]);
    fireEvent.click(
      await screen.findByRole("button", { name: "Preview anyway" }),
    );
    await waitFor(() =>
      expect(document.body.textContent).toContain("text of app.txt"),
    );
    expect(gets).toHaveLength(1);
  });

  it("stays a card with a reason past the hard limit", async () => {
    const log = file(1, "app.txt", "text/plain", REFUSE);
    const gets = stubText([log]);
    mount(embed(1, "app.txt"), [log]);
    expect(
      await screen.findByText("This file is too large to preview."),
    ).toBeTruthy();
    expect(gets).toEqual([]);
  });

  it("does not call a file that is not text too large", async () => {
    const pdf = file(1, "notes.txt", "application/pdf", REFUSE);
    stubText([pdf]);
    mount(embed(1, "notes.txt"), [pdf]);
    await waitFor(() =>
      expect(document.querySelector(".orz-markdown-paragraph")).not.toBeNull(),
    );
    expect(screen.queryByText("This file is too large to preview.")).toBeNull();
    expect(screen.queryByRole("button", { name: "Preview anyway" })).toBeNull();
  });
});

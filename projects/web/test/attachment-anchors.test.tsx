import type { QueryClient } from "@tanstack/react-query";
import { waitFor } from "@testing-library/react";
import type { Attachment } from "@todou/shared";
import type { ReactElement } from "react";
import { describe, expect, it } from "vitest";
import { attachmentsQuery } from "../src/api/attachments.ts";
import {
  AttachmentEventLink,
  AttachmentList,
} from "../src/components/issue/attachment-list.tsx";
import { CardAttachmentViewer } from "../src/components/issue/attachment-markdown.tsx";
import { MarkdownView } from "../src/components/shared/markdown-view.tsx";
import { openAttachmentCard } from "./attachment-card.ts";
import { renderWithProviders, testQueryClient } from "./render.tsx";

/**
 * Where the three attachment anchors point (T-201): viewable types at /view
 * so a middle-click shows the file, everything else at /download. The list
 * and the markdown link take /view from the page's viewer, so they are drawn
 * inside one, as on the card's page.
 */

const uploader = {
  id: 1,
  login: "bot-one",
  display_name: "bot-one",
  kind: "machine" as const,
  avatar_url: null,
  owner: null,
};

const attachment = (
  id: number,
  filename: string,
  content_type: string,
): Attachment => ({
  id,
  filename,
  content_type,
  size: 512,
  url: `/api/projects/demo/attachments/${id}/download/${filename}`,
  uploader,
  created_at: "2026-09-01T00:00:00Z",
  aliases: [],
});

const ITEMS = [
  attachment(1, "demo.html", "text/html"),
  attachment(2, "archive.zip", "application/zip"),
];

function seeded(): QueryClient {
  const client = testQueryClient();
  client.setQueryData(attachmentsQuery("demo", 7).queryKey, ITEMS);
  return client;
}

const hrefs = (container: HTMLElement) =>
  [...container.querySelectorAll("a")].map((a) => a.getAttribute("href"));

const onPage = (ui: ReactElement, client?: QueryClient) =>
  renderWithProviders(
    <CardAttachmentViewer slug="demo" issueNumber={7}>
      {ui}
    </CardAttachmentViewer>,
    client,
  );

describe("attachment list rows", () => {
  it("points a viewable row at /view and keeps a download action beside it", async () => {
    const view = onPage(
      <AttachmentList slug="demo" issueNumber={7} />,
      seeded(),
    );
    await openAttachmentCard(view.container);
    const row = await waitFor(() => {
      const el = view.container.querySelector("li");
      expect(el).not.toBeNull();
      return el as HTMLLIElement;
    });
    expect(hrefs(row)).toEqual([
      "/api/projects/demo/attachments/1/view/demo.html",
      "/api/projects/demo/attachments/1/download/demo.html",
    ]);
  });

  it("leaves a non-viewable row on /download", async () => {
    const view = onPage(
      <AttachmentList slug="demo" issueNumber={7} />,
      seeded(),
    );
    await openAttachmentCard(view.container);
    const row = await waitFor(() => {
      const rows = view.container.querySelectorAll("li");
      expect(rows).toHaveLength(2);
      return rows[1] as HTMLLIElement;
    });
    expect(hrefs(row)).toEqual([
      "/api/projects/demo/attachments/2/download/archive.zip",
      "/api/projects/demo/attachments/2/download/archive.zip",
    ]);
  });
});

describe("timeline attached-event link", () => {
  it("resolves the type from the attachments query and points at /view", async () => {
    const view = renderWithProviders(
      <AttachmentEventLink
        slug="demo"
        issueNumber={7}
        attachmentId={1}
        filename="demo.html"
      />,
      seeded(),
    );
    await waitFor(() => {
      expect(hrefs(view.container)).toEqual([
        "/api/projects/demo/attachments/1/view/demo.html",
      ]);
    });
  });

  it("falls back to the download URL for an unresolvable id", async () => {
    // Nothing seeded: the query 404s offline, so the event payload is all
    // there is — and it says nothing about the content type.
    const view = renderWithProviders(
      <AttachmentEventLink
        slug="demo"
        issueNumber={7}
        attachmentId={9}
        filename="gone.html"
      />,
    );
    await waitFor(() => {
      expect(hrefs(view.container)).toEqual([
        "/api/projects/demo/attachments/9/download/gone.html",
      ]);
    });
  });

  it("types the icon from the filename when the query cannot (T-401)", async () => {
    const view = renderWithProviders(
      <AttachmentEventLink
        slug="demo"
        issueNumber={7}
        attachmentId={9}
        filename="bundle.zip"
      />,
    );
    await waitFor(() => {
      const icon = view.container.querySelector("a svg");
      expect(icon).not.toBeNull();
      // Whole-token, not substring: `lucide-file-archive` contains
      // `lucide-file`, so the fallback icon would satisfy a looser test.
      expect(icon?.classList.contains("lucide-file-archive")).toBe(true);
    });
    expect(hrefs(view.container)).toEqual([
      "/api/projects/demo/attachments/9/download/bundle.zip",
    ]);
  });
});

describe("markdown rich link", () => {
  const LITERAL =
    "see [demo.html](/api/projects/demo/attachments/1/download/demo.html)";

  it("upgrades a /download literal in old comment bodies to /view", async () => {
    const view = onPage(
      <MarkdownView source={null} slug="demo" issueNumber={7}>
        {LITERAL}
      </MarkdownView>,
      seeded(),
    );
    await waitFor(() => {
      expect(hrefs(view.container)).toEqual([
        "/api/projects/demo/attachments/1/view/demo.html",
        // The download at its end (T-1214).
        "/api/projects/demo/attachments/1/download/demo.html",
      ]);
    });
  });

  it("keeps the markdown literal while the type is unknown", async () => {
    const view = onPage(
      <MarkdownView source={null} slug="demo" issueNumber={7}>
        {LITERAL}
      </MarkdownView>,
    );
    await waitFor(() => {
      expect(hrefs(view.container)).toEqual([
        "/api/projects/demo/attachments/1/download/demo.html",
        "/api/projects/demo/attachments/1/download/demo.html",
      ]);
    });
  });
});

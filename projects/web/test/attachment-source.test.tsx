import type { ContentSource } from "@orz/ui-content";
import { QueryClientProvider, useQuery } from "@tanstack/react-query";
import { renderHook, waitFor } from "@testing-library/react";
import type { Attachment } from "@todou/shared";
import type { ReactNode } from "react";
import { describe, expect, it } from "vitest";
import {
  attachmentsQuery,
  deletedAttachmentsQuery,
} from "../src/api/attachments.ts";
import { projectsQuery } from "../src/api/queries.ts";
import {
  resolveAttachmentHref,
  useAttachmentResolver,
} from "../src/components/issue/attachment-markdown.tsx";
import { testQueryClient } from "./render.tsx";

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
  aliases: Attachment["aliases"] = [],
): Attachment => ({
  id,
  filename,
  content_type,
  size: 12,
  url: `/api/projects/b/attachments/${id}/download/${filename}`,
  uploader,
  created_at: "2026-09-01T00:00:00Z",
  aliases,
});

const PROJECTS = [
  { id: 1, slug: "a" },
  { id: 2, slug: "b" },
  { id: 3, slug: "c" },
];

describe("resolveAttachmentHref", () => {
  const known = {
    slug: "b",
    projects: PROJECTS,
    movedFrom: new Set(["a/88"]),
  };

  it("calls this project's address a file, named by its last segment", () => {
    const href = "/api/projects/b/attachments/3/download/note.txt";
    expect(resolveAttachmentHref(href, known)).toEqual({
      kind: "file",
      name: "note.txt",
      url: href,
      downloadUrl: href,
      rawUrl: "/api/projects/b/attachments/3/raw/note.txt",
    });
  });

  it("calls this project's address a file in the id spelling", () => {
    const href = "/api/projects/2/attachments/3/download/note.txt";
    expect(resolveAttachmentHref(href, known)?.kind).toBe("file");
  });

  it("calls the address a file answered on before it moved here a file", () => {
    for (const href of [
      "/api/projects/a/attachments/88/download/pic.png",
      "/api/projects/1/attachments/88/download/pic.png",
    ]) {
      // Embedded from /view by its name until the card's list types it (T-937).
      expect(resolveAttachmentHref(href, known)?.url).toBe(
        href.replace("/download/", "/view/"),
      );
    }
  });

  it("leaves another project's address alone", () => {
    for (const href of [
      "/api/projects/c/attachments/99/download/other.txt",
      "/api/projects/3/attachments/99/download/other.txt",
      // A project the reader's directory does not hold.
      "/api/projects/9/attachments/99/download/other.txt",
    ]) {
      expect(resolveAttachmentHref(href, known)).toBeNull();
    }
  });

  it("leaves an address that is no attachment's alone", () => {
    expect(resolveAttachmentHref("/projects/b/issues/3", known)).toBeNull();
    expect(
      resolveAttachmentHref("https://example.com/a.png", known),
    ).toBeNull();
  });

  it("lays another project's address out as a file until the card's list says otherwise", () => {
    const href = "/api/projects/c/attachments/99/download/other.md";
    expect(
      resolveAttachmentHref(href, { slug: "b", projects: PROJECTS }),
    ).not.toBeNull();
    expect(
      resolveAttachmentHref("/api/projects/3/attachments/99/download/x.md", {
        slug: "b",
        movedFrom: new Set(),
      }),
    ).not.toBeNull();
  });
});

describe("useAttachmentResolver's useSource", () => {
  function lookup(
    href: string,
    seed: {
      attachments?: Attachment[];
      deleted?: { id: number; filename: string }[];
    },
  ) {
    const client = testQueryClient();
    client.setQueryData(projectsQuery.queryKey, PROJECTS as never);
    if (seed.attachments !== undefined) {
      client.setQueryData(attachmentsQuery("b", 7).queryKey, seed.attachments);
    }
    if (seed.deleted !== undefined) {
      client.setQueryData(
        deletedAttachmentsQuery("b", 7).queryKey,
        seed.deleted.map((d) => ({
          ...d,
          deleted_by: uploader,
          deleted_at: "2026-09-02T00:00:00Z",
        })),
      );
    }
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );
    const { result } = renderHook(
      () => {
        const resolver = useAttachmentResolver("b", 7, `[x](${href})`);
        const resolved = resolver?.resolve(href) as ContentSource;
        return { resolved, looked: resolver?.useSource?.(href, resolved) };
      },
      { wrapper },
    );
    return result.current;
  }

  it("is undefined while the card's list is still loading", () => {
    const { looked } = lookup(
      "/api/projects/b/attachments/3/download/note.txt",
      {},
    );
    expect(looked).toBeUndefined();
  });

  it("is the file as the card has it once found, keyed by its id", () => {
    const { looked } = lookup(
      "/api/projects/b/attachments/3/download/note.txt",
      { attachments: [attachment(3, "notes.txt", "text/plain")] },
    );
    expect(looked).toMatchObject({
      kind: "file",
      key: 3,
      name: "notes.txt",
      mime: "text/plain",
      size: 12,
      url: "/api/projects/b/attachments/3/download/note.txt",
    });
    expect(looked).not.toHaveProperty("deleted");
  });

  it("points a moved file at its canonical address", () => {
    const { looked } = lookup(
      "/api/projects/a/attachments/88/download/pic.png",
      {
        attachments: [
          attachment(4, "pic.png", "image/png", [{ project: "a", id: 88 }]),
        ],
      },
    );
    // An image is embedded from /view, saved from /download (T-937).
    expect(looked).toMatchObject({
      key: 4,
      url: "/api/projects/b/attachments/4/view/pic.png",
      downloadUrl: "/api/projects/b/attachments/4/download/pic.png",
    });
  });

  it("marks a file deleted from this card deleted, keyed by its id", () => {
    const { looked } = lookup(
      "/api/projects/b/attachments/5/download/gone.png",
      { attachments: [], deleted: [{ id: 5, filename: "gone.png" }] },
    );
    expect(looked).toMatchObject({
      kind: "file",
      key: 5,
      name: "gone.png",
      deleted: true,
    });
  });

  it("is the address as written for this project's file on another card", () => {
    const { resolved, looked } = lookup(
      "/api/projects/b/attachments/404/download/ghost.md",
      { attachments: [], deleted: [] },
    );
    expect(looked).toBe(resolved);
  });
});

describe("useAttachmentResolver's identity", () => {
  function watch(text: string) {
    const client = testQueryClient();
    client.setQueryData(projectsQuery.queryKey, PROJECTS as never);
    const wrapper = ({ children }: { children: ReactNode }) => (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );
    const view = renderHook(
      () => ({
        resolver: useAttachmentResolver("b", 7, text),
        // What the hook saw of the list in the same render, so a resolver
        // that held is known to have held through the list's arrival.
        listed: useQuery(attachmentsQuery("b", 7)).data !== undefined,
      }),
      { wrapper },
    );
    const arrive = (attachments: Attachment[]) =>
      waitFor(() => {
        client.setQueryData(attachmentsQuery("b", 7).queryKey, attachments);
        expect(view.result.current.listed).toBe(true);
      });
    return { view, arrive };
  }

  it("holds while the card's list arrives, for a text of this project's files", async () => {
    const { view, arrive } = watch(
      "![](/api/projects/b/attachments/3/download/a.png) and ![](/api/projects/2/attachments/4/download/b.md)",
    );
    const before = view.result.current.resolver;
    await arrive([attachment(3, "a.png", "image/png")]);
    // A new resolver rebuilds the plugins, and their wrappers remount every
    // paragraph and image in the document.
    expect(view.result.current.resolver).toBe(before);
  });

  it("stops calling another project's address a file once nothing here moved from it", async () => {
    const href = "/api/projects/c/attachments/99/download/other.md";
    const { view, arrive } = watch(`![](${href})`);
    expect(view.result.current.resolver?.resolve(href)).not.toBeNull();
    await arrive([attachment(3, "a.png", "image/png")]);
    expect(view.result.current.resolver?.resolve(href)).toBeNull();
  });
});

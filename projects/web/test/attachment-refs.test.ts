import type { Attachment } from "@todou/shared";
import { describe, expect, it } from "vitest";
import {
  type AttachmentAddress,
  attachmentAnchorHref,
  attachmentAnswersTo,
  attachmentHref,
  attachmentImageMarker,
  opensInBrowserTab,
  parseAttachmentHref,
  rawHref,
  viewHrefFromDownload,
} from "@/lib/attachment-refs.ts";

const slugProject = (slug: string) => ({ kind: "slug", slug }) as const;

describe("parseAttachmentHref", () => {
  it("parses the bare download URL", () => {
    expect(
      parseAttachmentHref("/api/projects/demo/attachments/12/download"),
    ).toEqual({ project: slugProject("demo"), id: 12, name: null });
  });

  it("parses the named form and decodes the name", () => {
    expect(
      parseAttachmentHref(
        "/api/projects/demo/attachments/12/download/shot%20%281%29.png",
      ),
    ).toEqual({ project: slugProject("demo"), id: 12, name: "shot (1).png" });
  });

  it("parses the /view twin, so a URL copied out of the UI renders rich", () => {
    expect(
      parseAttachmentHref("/api/projects/demo/attachments/12/view"),
    ).toEqual({ project: slugProject("demo"), id: 12, name: null });
    expect(
      parseAttachmentHref(
        "/api/projects/demo/attachments/12/view/shot%20%281%29.png",
      ),
    ).toEqual({ project: slugProject("demo"), id: 12, name: "shot (1).png" });
  });

  it("rejects other URLs", () => {
    expect(parseAttachmentHref(undefined)).toBeNull();
    expect(parseAttachmentHref("https://example.com/x.png")).toBeNull();
    expect(parseAttachmentHref("/api/projects/demo/issues/12")).toBeNull();
    expect(
      parseAttachmentHref("/api/projects/demo/attachments/12/download/a/b"),
    ).toBeNull();
    expect(
      parseAttachmentHref("/api/projects/demo/attachments/12/download?x=1"),
    ).toBeNull();
  });
});

/**
 * The stored spelling (T-266): everything the resolve pass writes, and every
 * body it has already rewritten, names the project by id. Reading it back as
 * a slug named "72" is what left all of it unenhanced (T-290).
 */
describe("parseAttachmentHref on id-anchored hrefs", () => {
  it("reads the project segment as an id", () => {
    expect(
      parseAttachmentHref("/api/projects/72/attachments/1970/download/x.txt"),
    ).toEqual({ project: { kind: "id", id: 72 }, id: 1970, name: "x.txt" });
  });

  it("reads the /view twin the same way", () => {
    expect(
      parseAttachmentHref("/api/projects/72/attachments/1970/view/x.txt"),
    ).toEqual({ project: { kind: "id", id: 72 }, id: 1970, name: "x.txt" });
  });

  it("stops calling a digit run an id once it no longer fits a number", () => {
    // The lower bound of "digits mean an id": a slug of only digits is
    // refused at the schema, but a run too long to be an exact number is
    // not an id either, and must stay a spelling that resolves to nothing.
    expect(
      parseAttachmentHref(
        "/api/projects/1234567890123456/attachments/3/download/x.txt",
      ),
    ).toEqual({
      project: slugProject("1234567890123456"),
      id: 3,
      name: "x.txt",
    });
  });

  it("has no name when the segment is empty", () => {
    // `name` feeds isTextEmbedName, which must not be handed "".
    expect(
      parseAttachmentHref("/api/projects/72/attachments/1970/download/"),
    ).toEqual({ project: { kind: "id", id: 72 }, id: 1970, name: null });
  });
});

describe("attachmentHref", () => {
  it("round-trips through parse", () => {
    const href = attachmentHref("demo", 7, "shot (1).png");
    expect(href).toBe(
      "/api/projects/demo/attachments/7/download/shot%20%281%29.png",
    );
    expect(parseAttachmentHref(href)).toEqual({
      project: slugProject("demo"),
      id: 7,
      name: "shot (1).png",
    });
  });
});

describe("attachmentAnchorHref (T-201)", () => {
  const url = "/api/projects/demo/attachments/12/download/f";

  it("points viewable types at /view", () => {
    expect(attachmentAnchorHref({ url, content_type: "text/html" })).toBe(
      "/api/projects/demo/attachments/12/view/f",
    );
    expect(attachmentAnchorHref({ url, content_type: "application/pdf" })).toBe(
      "/api/projects/demo/attachments/12/view/f",
    );
  });

  it("leaves everything else on the download URL", () => {
    expect(
      attachmentAnchorHref({ url, content_type: "application/octet-stream" }),
    ).toBe(url);
    // An unresolved markdown reference knows no type yet; it upgrades once
    // the attachments query fills one in.
    expect(attachmentAnchorHref({ url })).toBe(url);
  });
});

describe("attachmentAnswersTo (T-242)", () => {
  const uploader = {
    id: 1,
    login: "bot",
    display_name: "bot",
    kind: "machine" as const,
    avatar_url: null,
    owner: null,
  };
  const make = (id: number, aliases: Attachment["aliases"]): Attachment => ({
    id,
    filename: "note.txt",
    content_type: "text/plain",
    size: 5,
    url: `/api/projects/b/attachments/${id}/download/note.txt`,
    uploader,
    created_at: "2026-09-01T00:00:00Z",
    aliases,
  });
  // This function is past the point where a project is named by id: landing
  // one takes the reader's directory and therefore a hook, so the id-anchored
  // half of the path is covered in attachment-refs-stored.test.tsx instead.
  const address = (href: string): AttachmentAddress => {
    const parsed = parseAttachmentHref(href);
    if (parsed === null) throw new Error(`unparseable: ${href}`);
    if (parsed.project.kind !== "slug") {
      throw new Error(`not landed: ${href}`);
    }
    return { slug: parsed.project.slug, id: parsed.id, name: parsed.name };
  };

  it("matches the attachment's own address", () => {
    const found = make(7, []);
    expect(
      attachmentAnswersTo(
        found,
        address("/api/projects/b/attachments/7/download/note.txt"),
        "b",
      ),
    ).toBe(true);
  });

  it("matches an address the attachment kept from elsewhere", () => {
    const found = make(7, [{ project: "a", id: 88 }]);
    expect(
      attachmentAnswersTo(
        found,
        address("/api/projects/a/attachments/88/download/note.txt"),
        "b",
      ),
    ).toBe(true);
  });

  it("does not let a foreign id collide with a live local one", () => {
    // The trap this rule exists for: `a/88` and a real `b/88` are different
    // files, and matching on the id alone would show the wrong one.
    const live = make(88, []);
    expect(
      attachmentAnswersTo(
        live,
        address("/api/projects/a/attachments/88/download/note.txt"),
        "b",
      ),
    ).toBe(false);
  });

  it("matches the /view twin and the named forms alike", () => {
    const found = make(7, [{ project: "a", id: 88 }]);
    for (const href of [
      "/api/projects/a/attachments/88/view",
      "/api/projects/a/attachments/88/view/whatever.txt",
      "/api/projects/a/attachments/88/download",
      "/api/projects/b/attachments/7/view",
    ]) {
      expect(attachmentAnswersTo(found, address(href), "b")).toBe(true);
    }
  });
});

describe("attachmentImageMarker", () => {
  it("escapes markdown-hostile characters in the alt text", () => {
    expect(
      attachmentImageMarker(
        "a[b].png",
        "/api/projects/d/attachments/1/download/a%5Bb%5D.png",
      ),
    ).toBe(
      "![a\\[b\\].png](/api/projects/d/attachments/1/download/a%5Bb%5D.png)",
    );
  });
});

describe("opensInBrowserTab (T-201)", () => {
  const typed = (content_type: string) => ({ content_type });

  it("accepts the types a tab renders inline", () => {
    for (const type of [
      "image/png",
      "image/svg+xml",
      "text/html",
      "text/plain",
      "text/markdown",
      "application/xhtml+xml",
      "application/json",
      "application/xml",
      "application/pdf",
    ]) {
      expect(opensInBrowserTab(typed(type))).toBe(true);
    }
  });

  it("keeps generic and unmeasured types on /download", () => {
    expect(opensInBrowserTab(typed("application/octet-stream"))).toBe(false);
    expect(opensInBrowserTab(typed(""))).toBe(false);
    expect(opensInBrowserTab({})).toBe(false);
    expect(opensInBrowserTab(typed("application/zip"))).toBe(false);
    // Text-shaped for the in-app preview, but never measured against /view.
    expect(opensInBrowserTab(typed("application/yaml"))).toBe(false);
  });

  it("ignores the filename", () => {
    // /view answers nosniff, so an extension cannot talk the browser into
    // rendering an octet-stream, however readable the viewer finds it.
    const code = {
      filename: "main.rs",
      content_type: "application/octet-stream",
    };
    expect(opensInBrowserTab(code)).toBe(false);
  });
});

describe("viewHrefFromDownload (T-58)", () => {
  it("maps download URLs onto the inline-view route", () => {
    expect(
      viewHrefFromDownload("/api/projects/p/attachments/7/download/a.html"),
    ).toBe("/api/projects/p/attachments/7/view/a.html");
    expect(viewHrefFromDownload("/api/projects/p/attachments/7/download")).toBe(
      "/api/projects/p/attachments/7/view",
    );
    // Only the path segment swaps, never a filename that contains the word.
    expect(
      viewHrefFromDownload(
        "/api/projects/p/attachments/7/download/download.html",
      ),
    ).toBe("/api/projects/p/attachments/7/view/download.html");
  });

  it("leaves a project whose slug is the word alone (T-939)", () => {
    const base = "/api/projects/download/attachments/7";
    expect(viewHrefFromDownload(`${base}/download/a.png`)).toBe(
      `${base}/view/a.png`,
    );
    expect(viewHrefFromDownload(`${base}/download`)).toBe(`${base}/view`);
    expect(viewHrefFromDownload(`${base}/download/download.html`)).toBe(
      `${base}/view/download.html`,
    );
  });
});

describe("rawHref (T-934)", () => {
  it("maps download and view URLs onto the route scripts read", () => {
    const base = "/api/projects/p/attachments/7";
    expect(rawHref(`${base}/download/a.txt`)).toBe(`${base}/raw/a.txt`);
    expect(rawHref(`${base}/download`)).toBe(`${base}/raw`);
    expect(rawHref(`${base}/view/a.txt`)).toBe(`${base}/raw/a.txt`);
    expect(rawHref(`${base}/view`)).toBe(`${base}/raw`);
    // Only the path segment swaps, never a filename that contains the word.
    expect(rawHref(`${base}/view/download.txt`)).toBe(
      `${base}/raw/download.txt`,
    );
    // Nor a project whose slug is the word.
    expect(rawHref("/api/projects/view/attachments/7/view")).toBe(
      "/api/projects/view/attachments/7/raw",
    );
  });
});

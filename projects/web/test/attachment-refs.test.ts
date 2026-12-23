import type { Attachment } from "@todou/shared";
import { describe, expect, it } from "vitest";
import {
  type AttachmentAddress,
  attachmentAddresses,
  attachmentAnchorHref,
  attachmentAnswersTo,
  attachmentHref,
  attachmentImageMarker,
  opensInBrowserTab,
  parseAttachmentHref,
  plainAttachmentHref,
  variantHref,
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

  it("puts the project in one path segment (T-1046)", () => {
    expect(attachmentHref("a/b?c", 7, "f")).toBe(
      "/api/projects/a%2Fb%3Fc/attachments/7/download/f",
    );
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

describe("opensInBrowserTab (T-937)", () => {
  it("opens audio and video in a tab", () => {
    expect(opensInBrowserTab({ content_type: "video/mp4" })).toBe(true);
    expect(opensInBrowserTab({ content_type: "audio/mpeg" })).toBe(true);
  });

  it("reads the stored type as the server does: its base, in any case", () => {
    expect(opensInBrowserTab({ content_type: "IMAGE/PNG" })).toBe(true);
    expect(
      opensInBrowserTab({ content_type: "application/json; charset=utf-8" }),
    ).toBe(true);
  });

  it("goes by the name where the type is unknown", () => {
    for (const name of [
      "a.png",
      "b.svg",
      "c.txt",
      "d.json",
      "e.pdf",
      "g.mp4",
      "h.mp3",
    ]) {
      expect(opensInBrowserTab({ name }), name).toBe(true);
    }
    expect(opensInBrowserTab({ name: "f.zip" })).toBe(false);
    expect(opensInBrowserTab({ name: "" })).toBe(false);
  });

  it("lets a stored type outrank the name", () => {
    expect(
      opensInBrowserTab({
        content_type: "application/octet-stream",
        name: "a.png",
      }),
    ).toBe(false);
  });
});

describe("variantHref (T-937)", () => {
  const slug = "/api/projects/p/attachments/7";
  const id = "/api/projects/12/attachments/7";

  it("swaps the use segment, from and to each of the three", () => {
    for (const base of [slug, id]) {
      for (const from of ["download", "view", "raw"]) {
        for (const to of ["download", "view", "raw"] as const) {
          expect(variantHref(`${base}/${from}/a.png`, to)).toBe(
            `${base}/${to}/a.png`,
          );
          expect(variantHref(`${base}/${from}`, to)).toBe(`${base}/${to}`);
        }
      }
    }
  });

  it("swaps only the use segment, never a name or project that is the word", () => {
    expect(variantHref(`${slug}/download/download.html`, "view")).toBe(
      `${slug}/view/download.html`,
    );
    expect(variantHref(`${slug}/view/download.txt`, "raw")).toBe(
      `${slug}/raw/download.txt`,
    );
    // T-939: a project whose slug is the word.
    const named = "/api/projects/download/attachments/7";
    expect(variantHref(`${named}/download/a.png`, "view")).toBe(
      `${named}/view/a.png`,
    );
    expect(variantHref("/api/projects/view/attachments/7/view", "raw")).toBe(
      "/api/projects/view/attachments/7/raw",
    );
  });

  it("leaves anything that is not an attachment address alone", () => {
    for (const href of [
      "/projects/a/issues/3",
      "https://example.com/a.png",
      "https://example.com/api/projects/p/attachments/7/download/a.png",
    ]) {
      expect(variantHref(href, "view")).toBe(href);
    }
  });
});

describe("attachmentAddresses (T-937)", () => {
  const at = (variant: string, name: string) =>
    `/api/projects/p/attachments/7/${variant}/${name}`;

  const embedOf = (name: string, mime?: string) =>
    attachmentAddresses(at("download", name), { name, mime }).url;

  it("embeds images other than SVG, and audio and video, from /view", () => {
    for (const [name, mime] of [
      ["a.png", "image/png"],
      ["a.png", "IMAGE/PNG"],
      ["clip.mp4", "video/mp4"],
      ["take.mp3", "audio/mpeg"],
      ["clip.webm", "video/webm; codecs=vp8"],
    ]) {
      expect(embedOf(name, mime), mime).toBe(at("view", name));
    }
  });

  it("embeds everything else from /download", () => {
    for (const [name, mime] of [
      ["d.svg", "image/svg+xml"],
      ["e.pdf", "application/pdf"],
      ["n.txt", "text/plain"],
      ["x.zip", "application/zip"],
      ["a.png", "application/octet-stream"],
      ["clip.mp4", "application/octet-stream"],
    ]) {
      expect(embedOf(name, mime), `${name} ${mime}`).toBe(at("download", name));
    }
  });

  it("goes by the name where the type is unknown", () => {
    for (const name of ["a.png", "clip.mp4", "take.mp3"]) {
      expect(embedOf(name), name).toBe(at("view", name));
    }
    for (const name of ["a.svg", "a.txt"]) {
      expect(embedOf(name), name).toBe(at("download", name));
    }
    expect(
      attachmentAddresses("/api/projects/p/attachments/7/view", {
        name: "attachment",
      }).url,
    ).toBe("/api/projects/p/attachments/7/download");
  });

  it("downloads from /download and reads from /raw, whatever the type", () => {
    for (const [name, mime] of [
      ["a.png", "image/png"],
      ["d.svg", "image/svg+xml"],
      ["clip.mp4", undefined],
      ["x.zip", "application/zip"],
      ["m.eml", "message/rfc822"],
    ] as const) {
      for (const written of ["download", "view"]) {
        const addresses = attachmentAddresses(at(written, name), {
          name,
          mime,
        });
        expect(addresses.downloadUrl).toBe(at("download", name));
        expect(addresses.rawUrl).toBe(at("raw", name));
      }
    }
  });
});

describe("plainAttachmentHref (T-937)", () => {
  const at = (variant: string, name: string) =>
    `/api/projects/p/attachments/7/${variant}/${name}`;

  it("embeds and links by the name in the address", () => {
    expect(plainAttachmentHref(at("download", "a.png"), "embed")).toBe(
      at("view", "a.png"),
    );
    expect(plainAttachmentHref(at("download", "a.png"), "link")).toBe(
      at("view", "a.png"),
    );
    expect(plainAttachmentHref(at("view", "b.svg"), "embed")).toBe(
      at("download", "b.svg"),
    );
    expect(plainAttachmentHref(at("view", "b.svg"), "link")).toBe(
      at("view", "b.svg"),
    );
    expect(plainAttachmentHref(at("download", "clip.webm"), "embed")).toBe(
      at("view", "clip.webm"),
    );
    expect(plainAttachmentHref(at("download", "clip.webm"), "link")).toBe(
      at("view", "clip.webm"),
    );
    expect(plainAttachmentHref(at("view", "c.zip"), "embed")).toBe(
      at("download", "c.zip"),
    );
    expect(plainAttachmentHref(at("view", "c.zip"), "link")).toBe(
      at("download", "c.zip"),
    );
    expect(plainAttachmentHref(at("download", "n.txt"), "link")).toBe(
      at("view", "n.txt"),
    );
  });

  it("leaves anything that is not an attachment address alone", () => {
    for (const href of ["/projects/a/issues/3", "https://example.com/a.png"]) {
      expect(plainAttachmentHref(href, "embed")).toBe(href);
      expect(plainAttachmentHref(href, "link")).toBe(href);
    }
  });
});

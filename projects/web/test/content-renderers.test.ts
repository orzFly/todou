import {
  type ContentSource,
  type Placement,
  TEXT_PREVIEW_HARD_MAX_BYTES,
} from "@orz/ui-content";
import {
  type FileSource,
  htmlContent,
  useCanPreview,
} from "@orz/ui-content/attachment";
import { renderHook } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import {
  CONTENT_RENDERERS,
  deploymentHtmlContent,
} from "../src/lib/content-renderers.ts";
import { stagedFiles } from "../src/lib/staged-preview.ts";
import { AppContent } from "./render.tsx";

/**
 * The renderers that draw `source`, outermost first: the first that accepts
 * it, and, when that is the card that frames an embedded text file, the one
 * the card hands its body to through `Next` — the first after it that accepts.
 */
function drawnBy(source: ContentSource, placement: Placement): string[] {
  const at = CONTENT_RENDERERS.findIndex((r) => r.accepts(source, placement));
  if (at < 0) return [];
  const first = CONTENT_RENDERERS[at];
  if (first?.name !== "attachment-card") return [first?.name ?? ""];
  const body = CONTENT_RENDERERS.slice(at + 1).find((r) =>
    r.accepts(source, placement),
  );
  return [first.name, ...(body === undefined ? [] : [body.name])];
}

const fence = (lang: string): ContentSource => ({
  kind: "inline",
  text: "12:00:01 \u001b[31mERROR\u001b[0m boom",
  lang,
});

const file = (name: string, mime?: string, size = 2048): FileSource => ({
  kind: "file",
  name,
  mime,
  size,
  url: `/api/projects/demo/attachments/7/download/${name}`,
});

/** Whether a click on `source` opens the viewer, under the app's renderers. */
function previews(source: FileSource): boolean {
  return renderHook(() => useCanPreview(source), { wrapper: AppContent }).result
    .current;
}

describe("CONTENT_RENDERERS", () => {
  it.each(["log", "ansi"])(
    "draws a fence tagged %s in a body as a code block",
    (lang) => {
      expect(drawnBy(fence(lang), "document")).toEqual(["code"]);
    },
  );

  it("draws a mermaid fence as a diagram, and any other as code", () => {
    expect(drawnBy(fence("mermaid"), "document")).toEqual(["mermaid"]);
    expect(drawnBy(fence("ts"), "document")).toEqual(["code"]);
  });

  it.each(["diff", "patch"])("draws a fence tagged %s as a patch", (lang) => {
    expect(drawnBy(fence(lang), "document")).toEqual(["patch"]);
  });

  it("draws a .log file in the viewer as a log", () => {
    expect(drawnBy(file("build.log", "text/plain"), "viewer")).toEqual(["log"]);
  });

  it("frames a .log file embedded in a body, the card's body a log", () => {
    expect(drawnBy(file("build.log", "text/plain"), "document")).toEqual([
      "attachment-card",
      "log",
    ]);
  });

  it("draws a PDF served as one in the viewer", () => {
    expect(drawnBy(file("spec.pdf", "application/pdf"), "viewer")).toEqual([
      "pdf",
    ]);
  });

  it("leaves a .pdf stored under a generic type to anything but the PDF frame", () => {
    expect(
      drawnBy(file("spec.pdf", "application/octet-stream"), "viewer"),
    ).not.toContain("pdf");
  });

  it("draws a .json file in the viewer as a tree", () => {
    expect(drawnBy(file("data.json", "application/json"), "viewer")).toEqual([
      "json",
    ]);
  });

  it("frames a .json file embedded in a body, the card's body the JSON renderer (UI-348)", () => {
    expect(drawnBy(file("data.json", "application/json"), "document")).toEqual([
      "attachment-card",
      "json",
    ]);
  });

  it.each<Placement>(["viewer", "document"])(
    "leaves a .zip in the %s to the download link",
    (placement) => {
      expect(drawnBy(file("bundle.zip", "application/zip"), placement)).toEqual(
        [],
      );
    },
  );

  it("draws a text file with one renderer, markdown and patches ahead of code", () => {
    expect(drawnBy(file("notes", "text/markdown"), "viewer")).toEqual([
      "markdown",
    ]);
    expect(drawnBy(file("fix.patch", ""), "viewer")).toEqual(["patch"]);
    expect(drawnBy(file("notes.txt", "text/plain"), "viewer")).toEqual([
      "code",
    ]);
  });

  it("draws an HTML file in the viewer as the frame did before T-873", () => {
    const page = file("page.html", "text/html");
    const plain = htmlContent();
    expect(drawnBy(page, "viewer")).toEqual([plain.name]);
    const ours = deploymentHtmlContent();
    for (const [source, placement] of [
      [page, "viewer"],
      [page, "document"],
      [file("page.htm", "application/octet-stream"), "viewer"],
      [file("data.json", "application/json"), "viewer"],
      [fence("html"), "document"],
    ] as const) {
      expect(ours?.accepts(source, placement)).toBe(
        plain.accepts(source, placement),
      );
    }
    expect(ours?.display).toBe(plain.display);
  });

  it.each<Placement>(["viewer", "document"])(
    "draws an svg in the %s as an image",
    (placement) => {
      expect(drawnBy(file("logo.svg", "image/svg+xml"), placement)).toEqual([
        "image",
      ]);
    },
  );
});

describe("HTML served as a page (T-843)", () => {
  it("frames a page served as HTML, in the viewer and in a body's card", () => {
    const page = file("page.html", "text/html");
    expect(drawnBy(page, "viewer")).toEqual(["html"]);
    expect(drawnBy(page, "document")).toEqual(["attachment-card", "html"]);
  });

  it("reads the stored type without its parameters or case", () => {
    expect(
      drawnBy(file("page.html", "TEXT/HTML; charset=utf-8"), "document"),
    ).toEqual(["attachment-card", "html"]);
  });

  it("frames XHTML served as such", () => {
    expect(
      drawnBy(file("page.xhtml", "application/xhtml+xml"), "viewer"),
    ).toEqual(["html"]);
  });

  it("leaves a .html stored under a generic type to its source", () => {
    const old = file("page.html", "application/octet-stream");
    expect(drawnBy(old, "viewer")).not.toContain("html");
    expect(drawnBy(old, "document")).toEqual(["attachment-card", "code"]);
  });

  it("frames a page whose type todou cannot look up, by its name", () => {
    expect(drawnBy(file("page.html"), "viewer")).toEqual(["html"]);
  });

  // `@orz/ui-mail` gives each part an object URL, and the tray each file.
  const at = (url: string, name = "page.html", mime = "text/html") => ({
    ...file(name, mime),
    url,
  });

  it("frames no HTML part of a mail, its source shown or not (T-1062)", () => {
    for (const mime of ["text/html", "application/xhtml+xml", undefined]) {
      const part = { ...at("blob:http://localhost/part"), mime };
      const drawing = CONTENT_RENDERERS.filter((r) =>
        r.accepts(part, "viewer"),
      ).map((r) => r.name);
      expect(drawing).toEqual(["mail-part", "code"]);
    }
  });

  it("draws any other part of a mail as it draws a file (T-1062)", () => {
    const url = "blob:http://localhost/part";
    expect(drawnBy(at(url, "a.svg", "image/svg+xml"), "viewer")).toEqual([
      "image",
    ]);
    expect(drawnBy(at(url, "a.xml", "text/xml"), "viewer")).toEqual(["code"]);
    expect(
      drawnBy(at(url, "a.html", "application/octet-stream"), "viewer"),
    ).toEqual(["code"]);
  });

  it("frames a PDF part of a mail whatever type it was sent as (T-1109)", () => {
    const part = at(
      "blob:http://localhost/part",
      "a.pdf",
      "application/octet-stream",
    );
    expect(drawnBy(part, "viewer")).toEqual(["pdf"]);
    expect(
      drawnBy(file("a.pdf", "application/octet-stream"), "viewer"),
    ).toEqual([]);
  });

  it("frames an HTML file not sent yet, which has an object URL too (T-1062)", () => {
    const url = "blob:http://localhost/staged";
    stagedFiles.set(url, new File([""], "page.html"));
    try {
      expect(drawnBy(at(url), "viewer")).toEqual(["html"]);
    } finally {
      stagedFiles.delete(url);
    }
  });

  it("frames an .eml file embedded in a body as a mail card", () => {
    const mail = file("mail.eml", "message/rfc822");
    expect(drawnBy(mail, "document")).toEqual(["attachment-card", "eml"]);
    expect(drawnBy(mail, "viewer")).toEqual(["eml"]);
  });
});

describe("what a click on a file opens", () => {
  it("opens images and text files in the viewer, and leaves a zip to its link", () => {
    expect(previews(file("shot.png", "image/png"))).toBe(true);
    expect(previews(file("logo.svg", "image/svg+xml"))).toBe(true);
    expect(previews(file("notes.txt", "text/plain", 512))).toBe(true);
    expect(previews(file("archive.zip", "application/octet-stream"))).toBe(
      false,
    );
  });

  it("opens a text file past the hard limit too, for the viewer to say why (T-582)", () => {
    expect(
      previews(file("huge.log", "text/plain", TEXT_PREVIEW_HARD_MAX_BYTES + 1)),
    ).toBe(true);
  });

  it("leaves a text file of unknown size to its link", () => {
    const sizeless = { ...file("notes.txt", "text/plain"), size: undefined };
    expect(previews(sizeless)).toBe(false);
  });
});

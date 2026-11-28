import type { ContentSource, Placement } from "@orz/ui-content";
import { describe, expect, it } from "vitest";
import { CONTENT_RENDERERS } from "../src/lib/content-renderers.ts";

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

const file = (name: string, mime?: string): ContentSource => ({
  kind: "file",
  name,
  mime,
  size: 2048,
  url: `/api/projects/demo/attachments/7/download/${name}`,
});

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

  it("frames a .json file embedded in a body, the card's body code", () => {
    expect(drawnBy(file("data.json", "application/json"), "document")).toEqual([
      "attachment-card",
      "code",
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
});

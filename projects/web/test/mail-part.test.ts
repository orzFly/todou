import { describe, expect, it } from "vitest";
import {
  isMailPart,
  mailOf,
  mailPartHref,
  readMailPart,
} from "../src/lib/mail-part.ts";
import { stagedFiles } from "../src/lib/staged-preview.ts";

const PART = "blob:http://localhost:3000/part";

it("tells a part of a mail by its object URL from a file not sent yet", () => {
  stagedFiles.set("blob:http://localhost:3000/staged", new File([""], "a"));
  expect(isMailPart(PART)).toBe(true);
  expect(isMailPart("blob:http://localhost:3000/staged")).toBe(false);
  expect(isMailPart("/api/projects/a/attachments/1/view/a.html")).toBe(false);
  expect(isMailPart(undefined)).toBe(false);
  stagedFiles.clear();
});

describe("mailOf", () => {
  const bytes = (...parts: (string | number[])[]) =>
    new Blob(
      parts.map((part) =>
        typeof part === "string"
          ? new TextEncoder().encode(part)
          : new Uint8Array(part),
      ),
    );

  it.each([
    ["utf-8, which no page here is told of", bytes("<p>é"), "<p>é"],
    [
      "what the page says",
      bytes("<meta charset=gbk><p>", [0xd6, 0xd0]),
      "<meta charset=gbk><p>中",
    ],
    ["the web's default otherwise", bytes("<p>", [0xe9]), "<p>é"],
  ])(
    "puts a page in a mail of its own, read as %s",
    async (_as, file, html) => {
      const [head, ...body] = (await mailOf(file)).split("\r\n\r\n");
      expect(head).toBe(
        "MIME-Version: 1.0\r\nContent-Type: text/html; charset=utf-8",
      );
      expect(body.join("\r\n\r\n")).toBe(html);
    },
  );
});

it("names a part in the address of its tab, and reads it back", () => {
  const part = {
    kind: "file" as const,
    name: "a & b #1+2.xhtml",
    mime: "application/xhtml+xml",
    url: "blob:http://localhost:3000/drawn",
    rawUrl: PART,
  };
  const { pathname, hash } = new URL(mailPartHref(part), "http://localhost");
  expect(pathname).toBe("/mail-part");
  expect(readMailPart(hash)).toEqual({
    name: part.name,
    mime: part.mime,
    url: PART,
  });
  expect(readMailPart("#name=a&type=text/html&url=/api/me")).toBeNull();
});

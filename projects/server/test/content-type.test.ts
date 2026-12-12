import { describe, expect, it } from "vitest";
import {
  isFrameOnly,
  servedContentType,
  usercontentType,
} from "../src/http/content-type.ts";

type Row = [stored: string, download: string, view: string];

const OCTET = "application/octet-stream";
const PLAIN = "text/plain; charset=utf-8";

/** The table decides both columns; the invariant below holds over all of it. */
const ROWS: Row[] = [
  // The card's headline requirement: a `script` or `style` destination
  // ignores content-disposition, so these must never come back as js/css.
  ["text/javascript", PLAIN, PLAIN],
  ["application/javascript", PLAIN, PLAIN],
  ["text/css", PLAIN, PLAIN],

  // Rendered only under /view's CSP sandbox; a download is never a document.
  ["text/html", PLAIN, "text/html"],
  ["application/xhtml+xml", PLAIN, "application/xhtml+xml"],
  ["application/json", PLAIN, "application/json"],
  ["application/xml", PLAIN, "application/xml"],
  // Named above "every other text/*", which is what decides this row.
  ["text/xml", PLAIN, "text/xml"],

  // Served as its own source on both routes.
  ["text/markdown", PLAIN, PLAIN],
  ["text/x-python", PLAIN, PLAIN],
  ["application/yaml", PLAIN, PLAIN],
  ["application/x-yaml", PLAIN, PLAIN],
  ["application/toml", PLAIN, PLAIN],
  ["application/ld+json", PLAIN, PLAIN],
  ["application/sql", PLAIN, PLAIN],
  ["application/x-sh", PLAIN, PLAIN],

  // Untouched: an image, a video or a PDF renders from the bytes, and nosniff
  // gates only script and style destinations.
  ["image/png", "image/png", "image/png"],
  ["image/svg+xml", "image/svg+xml", "image/svg+xml"],
  ["image/webp", "image/webp", "image/webp"],
  ["image/gif", "image/gif", "image/gif"],
  ["video/mp4", "video/mp4", "video/mp4"],
  ["audio/mpeg", "audio/mpeg", "audio/mpeg"],
  ["application/pdf", "application/pdf", "application/pdf"],

  // The pre-T-27 CLI rows stored every image this way, and they still render
  // off the bytes.
  ["application/octet-stream", OCTET, OCTET],
  ["application/zip", OCTET, OCTET],
  ["application/x-tar", OCTET, OCTET],
  ["application/vnd.ms-excel", OCTET, OCTET],
];

describe("servedContentType", () => {
  it.each(ROWS)("%s serves as %s / %s", (stored, download, view) => {
    expect(servedContentType(stored, "download")).toBe(download);
    expect(servedContentType(stored, "view")).toBe(view);
  });

  it("normalises case and surrounding whitespace", () => {
    expect(servedContentType("  IMAGE/PNG  ", "view")).toBe("image/png");
    expect(servedContentType("Text/HTML", "download")).toBe(
      "text/plain; charset=utf-8",
    );
  });

  describe("charset", () => {
    it("keeps a declared charset, lowercased", () => {
      expect(servedContentType("text/plain;charset=gbk", "download")).toBe(
        "text/plain; charset=gbk",
      );
      expect(servedContentType("TEXT/PLAIN; Charset=UTF-8", "view")).toBe(
        "text/plain; charset=utf-8",
      );
    });

    it("keeps a declared charset on any text type, on either route", () => {
      expect(servedContentType("text/html; charset=gbk", "view")).toBe(
        "text/html; charset=gbk",
      );
      expect(servedContentType("text/html; charset=gbk", "download")).toBe(
        "text/plain; charset=gbk",
      );
    });

    it("does not invent a charset for a text type that is not plain", () => {
      // `utf-8` is the fallback for text/plain only; an HTML document says
      // what it is in its own bytes, and this header does not contradict it.
      expect(servedContentType("text/html", "view")).toBe("text/html");
      expect(servedContentType("text/xml", "view")).toBe("text/xml");
    });

    it("drops a charset declared beside a non-text type", () => {
      // The card turned on this boundary: charset belongs to text and nothing
      // else, so neither a kept image nor a binary downgrade carries one.
      expect(servedContentType("image/png; charset=utf-8", "download")).toBe(
        "image/png",
      );
      expect(servedContentType("image/png; charset=utf-8", "view")).toBe(
        "image/png",
      );
      expect(
        servedContentType("application/pdf; charset=utf-8", "download"),
      ).toBe("application/pdf");
      expect(
        servedContentType("application/zip; charset=utf-8", "download"),
      ).toBe("application/octet-stream");
      expect(servedContentType("application/zip; charset=utf-8", "view")).toBe(
        "application/octet-stream",
      );
    });

    it("drops a charset that does not look like one", () => {
      expect(servedContentType('text/plain; charset="../x"', "download")).toBe(
        PLAIN,
      );
      expect(servedContentType("text/plain; charset=", "download")).toBe(PLAIN);
      expect(
        servedContentType("text/plain; charset=../x\r\nX-Evil: 1", "download"),
      ).toBe(PLAIN);
    });

    it("drops every other parameter", () => {
      expect(
        servedContentType(
          "text/plain; boundary=x; charset=latin-1",
          "download",
        ),
      ).toBe("text/plain; charset=latin-1");
      expect(servedContentType("text/plain; boundary=x", "download")).toBe(
        PLAIN,
      );
    });

    it("appends utf-8 only where nothing usable came in", () => {
      expect(servedContentType("text/markdown", "download")).toBe(PLAIN);
      // Nothing is appended to a type that carries no text to decode.
      expect(servedContentType("application/pdf", "download")).toBe(
        "application/pdf",
      );
      expect(servedContentType("application/octet-stream", "download")).toBe(
        OCTET,
      );
    });
  });

  describe("isFrameOnly (T-652)", () => {
    const FRAME_ONLY = [
      "text/html",
      "application/xhtml+xml",
      "application/xml",
      "text/xml",
      "image/svg+xml",
    ];

    it.each(FRAME_ONLY)("%s is frame-only, with or without a charset", (t) => {
      expect(isFrameOnly(t)).toBe(true);
      expect(isFrameOnly(`${t}; charset=utf-8`)).toBe(true);
    });

    it.each([PLAIN, "image/png", "application/pdf", "application/json", OCTET])(
      "%s is not",
      (t) => {
        expect(isFrameOnly(t)).toBe(false);
      },
    );

    it("judges what /view serves, not how the upload spelled it", () => {
      expect(
        isFrameOnly(servedContentType("TEXT/HTML; Charset=UTF-8", "view")),
      ).toBe(true);
    });

    // The shell page sends a tab that reached it for audio or video on to
    // the file's /view (T-949). Were these frame-only, that /view would send
    // the tab back to the shell page, and the two would bounce forever.
    it.each(["audio/wav", "audio/mpeg", "video/webm", "video/mp4"])(
      "%s is not, as /view serves it",
      (stored) => {
        expect(isFrameOnly(servedContentType(stored, "view"))).toBe(false);
      },
    );
  });

  describe("hostile input", () => {
    // Each of these used to reach Headers.set verbatim, where a CRLF throws
    // and a code point above U+00FF throws, 500ing the attachment for ever.
    const HOSTILE: string[] = [
      "text/plain\r\nX-Evil: 1",
      "text/plain中",
      "x".repeat(20000),
      "",
      "   ",
      "text",
      "/plain",
      "text/",
      "text plain",
      "text/pl ain",
      "text/plain/x",
      "*/*",
      "中",
    ];

    it.each(HOSTILE)("%j falls back to octet-stream", (stored) => {
      expect(servedContentType(stored, "download")).toBe(OCTET);
      expect(servedContentType(stored, "view")).toBe(OCTET);
    });
  });

  // The invariant, not a special case: whatever the route answers with has to
  // be a legal header value, so no stored row can make the response throw.
  it("produces a legal header value for every row and variant", () => {
    const stored = [
      ...ROWS.map((row) => row[0]),
      "text/plain\r\nX-Evil: 1",
      "text/plain中",
      "x".repeat(20000),
      "",
      "text",
      "text/plain; charset=中",
    ];
    for (const value of stored) {
      for (const variant of ["download", "view"] as const) {
        const result = servedContentType(value, variant);
        expect(() => new Headers().set("content-type", result)).not.toThrow();
      }
    }
  });
});

/** T-873 design 4.9: the user content site serves files as what they are. */
describe("usercontentType", () => {
  it.each([
    ["text/html", "page.html", "text/html"],
    ["application/javascript; charset=UTF-8", "a.js", "application/javascript"],
    [
      "text/javascript; charset=utf-8",
      "a.js",
      "text/javascript; charset=utf-8",
    ],
    ["text/css", "a.css", "text/css"],
    ["image/svg+xml", "a.svg", "image/svg+xml"],
    ["text/plain", "notes.txt", PLAIN],
    // The stored type wins over the name whenever it says something.
    ["image/png", "misnamed.js", "image/png"],
  ])("serves a stored %s as itself (%s → %s)", (stored, name, served) => {
    expect(usercontentType(stored, name)).toBe(served);
  });

  it.each([
    ["app.js", "text/javascript"],
    ["app.mjs", "text/javascript"],
    ["style.css", "text/css"],
    ["index.html", "text/html"],
    ["INDEX.HTM", "text/html"],
    ["a.svg", "image/svg+xml"],
    ["m.wasm", "application/wasm"],
    ["f.woff2", "font/woff2"],
    ["a.png", "image/png"],
    ["notes.txt", PLAIN],
    ["x.bin", OCTET],
    ["no-extension", OCTET],
  ])("infers a generic upload's type from its name: %s → %s", (name, type) => {
    for (const stored of [OCTET, "", "   ", "text", "*/*"]) {
      expect(usercontentType(stored, name)).toBe(type);
    }
  });

  it("never echoes a hostile stored value into the header", () => {
    for (const stored of [
      "text/plain\r\nX-Evil: 1",
      "text/plain中",
      "x".repeat(20000),
      "text/plain; charset=中",
      "text/plain; charset=../x\r\nX-Evil: 1",
    ]) {
      for (const name of ["a.js", "a.txt", "a.bin"]) {
        const result = usercontentType(stored, name);
        expect(result).not.toMatch(/[\r\n]|[^\x20-\x7e]/);
        expect(() => new Headers().set("content-type", result)).not.toThrow();
      }
    }
  });

  it("leaves servedContentType's answers for the same inputs alone", () => {
    expect(servedContentType("text/html", "view")).toBe("text/html");
    expect(servedContentType("text/html", "download")).toBe(PLAIN);
    expect(servedContentType("text/javascript", "view")).toBe(PLAIN);
    expect(servedContentType("text/css", "download")).toBe(PLAIN);
    expect(servedContentType(OCTET, "view")).toBe(OCTET);
  });
});

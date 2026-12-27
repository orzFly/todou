import { cls } from "@orz/ui-mail/names";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  isMailPart,
  keepMailPartsInTodou,
  mailOf,
  mailPartHref,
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

describe("keepMailPartsInTodou", () => {
  let stop: () => void;
  let saved: { href: string; name: string }[];
  /** What the viewer inside `@orz/ui-mail` does with a plain click. */
  let opens: boolean;

  beforeEach(() => {
    document.body.innerHTML = `
      <article class="${cls("orz-mail-message")}">
        <a id="row" href="${PART}"><span>a &amp; b.html</span> 1 KB</a>
        <a id="save" href="${PART}" download="a &amp; b.html"></a>
        <a id="other" href="https://example.com/"></a>
      </article>
      <a id="outside" href="blob:http://localhost:3000/text">a fence</a>`;
    opens = true;
    document.body.addEventListener("click", onClick);
    saved = [];
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (
      this: HTMLAnchorElement,
    ) {
      saved.push({ href: this.href, name: this.download });
    });
    stop = keepMailPartsInTodou();
  });
  afterEach(() => {
    stop();
    document.body.removeEventListener("click", onClick);
    document.body.innerHTML = "";
    vi.restoreAllMocks();
  });
  function onClick(event: MouseEvent) {
    const plain = !event.ctrlKey && !event.altKey && !event.shiftKey;
    if (opens && plain && (event.target as Element).closest("#row")) {
      event.preventDefault();
    }
  }

  const href = (id: string) =>
    document.getElementById(id)?.getAttribute("href");
  /** Whether the browser goes on to follow the link. */
  const send = (id: string, type: string, init: MouseEventInit = {}) => {
    const link = document.getElementById(id) as HTMLElement;
    return (link.firstElementChild ?? link).dispatchEvent(
      new MouseEvent(type, { bubbles: true, cancelable: true, ...init }),
    );
  };
  const OURS = mailPartHref("a & b.html", PART);
  const SAVED = [{ href: PART, name: "a & b.html" }];

  it.each([
    ["Ctrl held", "click", { ctrlKey: true }],
    ["Shift held", "click", { shiftKey: true }],
    ["the middle button", "auxclick", { button: 1 }],
  ])(
    "opens a part in a tab of todou's, clicked with %s",
    (_how, type, init) => {
      expect(send("row", type, init)).toBe(true);
      expect(href("row")).toBe(OURS);
      expect(saved).toEqual([]);
    },
  );

  it("gives the link that address before a menu, a drag or a key reads it", () => {
    send("row", "pointerdown", { button: 2 });
    expect(href("row")).toBe(OURS);
    document.getElementById("row")?.setAttribute("href", PART);
    send("row", "keydown");
    expect(href("row")).toBe(OURS);
  });

  it("leaves a plain click to the viewer", () => {
    send("row", "pointerdown");
    expect(send("row", "click")).toBe(false);
    expect(saved).toEqual([]);
  });

  it("saves a part that the viewer does not open", () => {
    opens = false;
    send("row", "pointerdown");
    expect(send("row", "click")).toBe(false);
    expect(saved).toEqual(SAVED);
  });

  it("saves a part clicked with Alt held, as the browser would", () => {
    send("row", "pointerdown", { altKey: true });
    expect(send("row", "click", { altKey: true })).toBe(false);
    expect(saved).toEqual(SAVED);
  });

  it.each([
    ["Ctrl held", "click", { ctrlKey: true }],
    ["the middle button", "auxclick", { button: 1 }],
  ])(
    "saves the file from its Download, pressed with %s",
    (_how, type, init) => {
      send("save", "pointerdown", init);
      expect(send("save", type, init)).toBe(false);
      expect(saved).toEqual(SAVED);
      expect(href("save")).toBe(PART);
    },
  );

  it("leaves a plain press on Download to the browser", () => {
    expect(send("save", "click")).toBe(true);
    expect(saved).toEqual([]);
  });

  it("leaves every other link alone", () => {
    for (const [id, was] of [
      ["other", "https://example.com/"],
      ["outside", "blob:http://localhost:3000/text"],
    ] as const) {
      send(id, "pointerdown");
      expect(send(id, "click", { ctrlKey: true })).toBe(true);
      expect(href(id)).toBe(was);
    }
    expect(saved).toEqual([]);
  });
});

import { describe, expect, it } from "vitest";
import {
  canonicalAddress,
  isPublicAddress,
} from "../src/services/external-image/address.ts";
import { mentionsIn } from "../src/services/external-image/mentions.ts";
import { imageAddresses } from "../src/services/external-image/scan.ts";
import { imageTypeOf } from "../src/services/external-image/sniff.ts";

/** What the image proxy (T-1021) reads in a text, an address and a file. */

describe("imageAddresses", () => {
  it.each([
    ["![a](https://e.example/a.png)", "https://e.example/a.png"],
    ["![](http://e.example/a.png)", "http://e.example/a.png"],
    ["![a](https://e.example/a?x=1&amp;y=2)", "https://e.example/a?x=1&y=2"],
    ["![a](https://e.example/a_\\(1\\).png)", "https://e.example/a_(1).png"],
    ["![a](https://e.example/a_(1).png)", "https://e.example/a_(1).png"],
    ["![a](<https://e.example/a b.png>)", "https://e.example/a%20b.png"],
    ['![a](https://e.example/a.png "title")', "https://e.example/a.png"],
    ["![图](https://e.example/图.png)", "https://e.example/%E5%9B%BE.png"],
    [
      "[![b](https://e.example/badge.svg)](https://e.example/ci)",
      "https://e.example/badge.svg",
    ],
    ["![a [b] c](HTTPS://E.example/x.png)", "https://e.example/x.png"],
    [
      'flowchart LR\n  A@{ img: "https://e.example/i.png", label: "L" }',
      "https://e.example/i.png",
    ],
  ])("finds the image in %s", (text, address) => {
    expect(imageAddresses(text)).toEqual([address]);
  });

  it.each([
    "[link](https://e.example/a.png)",
    "https://e.example/a.png",
    "![r][r]\n\n[r]: https://e.example/r.png",
    "![a](//e.example/p.png)",
    "![a](/api/projects/2/attachments/1/download/a.png)",
    "![a](data:image/png;base64,AAAA)",
    "![a](https://user:secret@e.example/a.png)",
    `![a](https://e.example/${"a".repeat(2100)}.png)`,
    "![a](https://e.example/never-closed.png",
    "\\![a] (https://e.example/a.png)",
  ])("takes nothing from %s", (text) => {
    expect(imageAddresses(text)).toEqual([]);
  });

  it("gives each address once, and a hundred at most", () => {
    expect(imageAddresses("![a](https://e.example/a) ".repeat(3))).toEqual([
      "https://e.example/a",
    ]);
    const many = Array.from(
      { length: 150 },
      (_, i) => `![a](https://e.example/${i})`,
    );
    expect(imageAddresses(many.join("\n"))).toHaveLength(100);
  });

  const MB = 1 << 20;
  const fill = (piece: string, size = MB) =>
    piece.repeat(Math.ceil(size / piece.length)).slice(0, size);
  it.each([
    ["![", fill("![")],
    ["![a](", fill("![a](")],
    ["](http://", `![${fill("](http://")}`],
    [
      "[ and then ](http://",
      `![${fill("[", MB / 2)}${fill("](http://", MB / 2)}`,
    ],
    [
      "![](http:// followed by no end",
      `${fill("![](http://", MB / 2)}${fill("a", MB / 2)}`,
    ],
    ["backslashes", `![${fill("\\")}](http://e.example/)`],
    ["backslashes in an address", `![](http://${fill("\\")}`],
    [
      "prose and then ](http://",
      `![${fill("a", MB / 2)}${fill("](http://", MB / 2)}`,
    ],
    ["img:http:// with no end", fill("img:http://")],
    ["img: and spaces", `img:${fill(" ")}http://e.example/`],
  ])("reads a megabyte of %s without stalling", (_, text) => {
    imageAddresses(text.slice(0, 1000));
    const from = performance.now();
    imageAddresses(text);
    expect(performance.now() - from).toBeLessThan(100);
  });
});

describe("mentionsIn", () => {
  it.each([
    ["![a](https://e.example/a.png)", "https://e.example/a.png"],
    ["![a](https://e.example/a?x=1&amp;y=2)", "https://e.example/a?x=1&y=2"],
    ["![a](https://e.example/a?x=1&#38;y=2)", "https://e.example/a?x=1&y=2"],
    ["![a](https://e.example/a\\_b.png)", "https://e.example/a_b.png"],
    ["![a](https://e.example/图.png)", "https://e.example/%E5%9B%BE.png"],
    [
      "![a](https://e.example/%e5%9b%be.png)",
      "https://e.example/%e5%9b%be.png",
    ],
    ["![a](<https://e.example/a b.png>)", "https://e.example/a%20b.png"],
    ['![a](https://e.example/a_(1).png "t")', "https://e.example/a_(1).png"],
    ["![a](HTTPS://E.Example:443/A.png)", "https://e.example/A.png"],
    ["![a](https://例子.example/a.png)", "https://xn--fsqu00a.example/a.png"],
    ["![r][r]\n\n[r]: https://e.example/r.png", "https://e.example/r.png"],
    ["![r][r]\n\n[r]:https://e.example/r.png", "https://e.example/r.png"],
    ["![a](//e.example/p.png)", "https://e.example/p.png"],
    ['A@{ img: "https://e.example/a&amp;b" }', "https://e.example/a&amp;b"],
    ["A@{ img: 'https://e.example/a.png' }", "https://e.example/a.png"],
  ])("finds the address in %s", (text, href) => {
    expect(new URL(href).href).toBe(href);
    expect(mentionsIn(text)(href)).toBe(true);
  });

  it.each([
    ["![a](https://e.example/a.png?x=1)", "https://e.example/a.png"],
    ["![a](https://e.example/a.png)", "https://e.example/a"],
    ["![a](https://e.example/a_(1).png)", "https://e.example/a_(1"],
    ["![a](<https://e.example/a b.png>)", "https://e.example/a"],
    ["![a](https://e.example/a%20b.png)", "https://e.example/a"],
    ["![a](https://x.e.example/a.png)", "https://e.example/a.png"],
    ["![a](https://a.example/?u=https://e.example/a)", "https://e.example/a"],
    ["![a](http://e.example/a.png)", "https://e.example/a.png"],
    ["", "https://e.example/a.png"],
    ["![a](<https://e.example/a.png", "https://e.example/a.png"],
    ["ftp://e.example/a.png", "https://e.example/a.png"],
  ])("does not find in %s the address %s", (text, href) => {
    expect(mentionsIn(text)(href)).toBe(false);
  });

  it.each([
    "//A ",
    "//É ",
    "<//a",
    "&#38;",
    "\\",
    "https://e.example/aaaa",
    "(https://e.example/a",
    "https://e.example/a ",
  ])("answers for a hundred addresses in a megabyte of %s", (piece) => {
    const text = piece.repeat(Math.ceil((1 << 20) / piece.length));
    const from = performance.now();
    const mentions = mentionsIn(text);
    for (let i = 0; i < 100; i++)
      mentions(`https://e.example/a${"a".repeat(i)}`);
    expect(performance.now() - from).toBeLessThan(2000);
  });
});

describe("isPublicAddress", () => {
  // example.com's: no address reserved for documentation is a public one.
  it.each([
    "93.184.216.34",
    "2606:2800:220:1:248:1893:25c8:1946",
    "::ffff:93.184.216.34",
  ])("takes %s", (address) => {
    expect(isPublicAddress(address)).toBe(true);
  });

  it.each([
    "0.0.0.0",
    "10.0.0.1",
    "100.64.0.1",
    "127.0.0.1",
    "169.254.169.254",
    "172.16.0.1",
    "192.0.0.8",
    "192.168.1.1",
    "198.18.0.1",
    "203.0.113.5",
    "224.0.0.1",
    "255.255.255.255",
    "::",
    "::1",
    "::10.0.0.1",
    "::ffff:10.0.0.1",
    "::ffff:a00:1",
    "64:ff9b::a00:1",
    "2002:a00:1::",
    "2001::1",
    "2001:db8::1",
    "fc00::1",
    "fe80::1",
    "fe80::1%eth0",
    "fec0::1",
    "ff02::1",
    "4000::1",
    "not an address",
  ])("refuses %s", (address) => {
    expect(isPublicAddress(address)).toBe(false);
  });

  it("spells one address one way", () => {
    expect(canonicalAddress("2606:4700:0::1111")).toBe(
      canonicalAddress("2606:4700::1111"),
    );
    expect(canonicalAddress("::ffff:10.0.0.1")).toBe("10.0.0.1");
    expect(canonicalAddress("fe80::1%eth0")).toBe(canonicalAddress("fe80::1"));
  });
});

describe("imageTypeOf", () => {
  const latin = (text: string) => Buffer.from(text, "latin1");
  it.each<[string | null, Buffer]>([
    ["image/png", latin("\x89PNG\r\n\x1a\n....")],
    ["image/jpeg", latin("\xff\xd8\xff\xe0....")],
    ["image/gif", latin("GIF89a....")],
    ["image/gif", latin("GIF87a....")],
    ["image/webp", latin("RIFF\0\0\0\0WEBPVP8 ")],
    ["image/avif", latin("\0\0\0\x1cftypavif\0\0\0\0avifmif1miaf")],
    ["image/avif", latin("\0\0\0\x1cftypmif1\0\0\0\0mif1avifmiaf")],
    [null, latin("\0\0\0\x18ftypheic\0\0\0\0mif1heic")],
    [null, latin("\0\0\0\x14ftypmif1avifmif1")],
    ["image/svg+xml", latin('<svg xmlns="http://www.w3.org/2000/svg"/>')],
    [
      "image/svg+xml",
      Buffer.from(
        '\ufeff<?xml version="1.0"?>\n<!-- <html> -->\n' +
          '<!DOCTYPE svg [ <!ENTITY a "b"> ]>\n<svg>',
      ),
    ],
    [
      "image/svg+xml",
      latin('<!DOCTYPE svg PUBLIC "x" "y.dtd">\n<svg width="1">[1]>'),
    ],
    [null, latin("<!doctype html><svg></svg><p>")],
    [null, latin("<html><svg></svg></html>")],
    [null, latin("<svgx>")],
    [null, latin("<!-- never closed <svg>")],
    [null, latin("just text")],
    [null, Buffer.alloc(0)],
  ])("reads %s", (type, bytes) => {
    expect(imageTypeOf(bytes)).toBe(type);
  });
});

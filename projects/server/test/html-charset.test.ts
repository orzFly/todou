import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { makeTestApp, type TestApp } from "./helpers.ts";

/**
 * What a page of HTML is said to be encoded in (T-1246), on `/view` and on the
 * user content site: UTF-8 where it is and does not say so, and nothing where
 * the page names an encoding itself or is in another.
 */

const TODOU = "https://todou.example.com";
const UC = "https://usercontent.example.com";

const bytes = (...parts: (string | number[])[]) =>
  new Uint8Array(
    parts.flatMap((part) =>
      typeof part === "string" ? [...new TextEncoder().encode(part)] : part,
    ),
  );
const UTF8 = [0xe4, 0xb8, 0xad];
const GBK = [0xd6, 0xd0];
const SHIFT_JIS = [0x93, 0xfa, 0x96, 0x7b];

const HTML = "text/html";
const SAID = "text/html; charset=utf-8";
/** Ends inside the character, where the look at a long page stops. */
const LONG = bytes(" ".repeat(256 * 1024 - 1), UTF8, "<p>");

const PAGES: [what: string, page: Uint8Array<ArrayBuffer>, served: string][] = [
  ["UTF-8 that does not say so", bytes("<p>", UTF8), SAID],
  ["plain ASCII", bytes("<p>words"), SAID],
  ["UTF-8 cut short by the look at it", LONG, SAID],
  ["UTF-8 that names itself", bytes("<meta charset=utf-8>", UTF8), HTML],
  ["UTF-8 with a mark", bytes([0xef, 0xbb, 0xbf], UTF8), HTML],
  ["UTF-16 with a mark", bytes([0xff, 0xfe, 0x2d, 0x4e]), HTML],
  ["GBK that names itself", bytes("<meta charset=gbk>", GBK), HTML],
  ["ASCII that names another", bytes("<meta charset=gbk><p>"), HTML],
  ["GBK that does not say so", bytes("<p>", GBK), HTML],
  ["Shift_JIS that does not say so", bytes("<p>", SHIFT_JIS), HTML],
  ["an empty file", bytes(), HTML],
];

describe("the encoding of an HTML attachment (T-1246)", () => {
  let plain: TestApp;
  let split: TestApp;
  const cookies = new Map<TestApp, string>();

  beforeAll(async () => {
    [plain, split] = await Promise.all([
      makeTestApp("shared", { publicOrigin: TODOU }),
      makeTestApp("shared", { publicOrigin: TODOU, usercontentOrigin: UC }),
    ]);
    for (const t of [plain, split]) {
      const cookie = await t.login();
      cookies.set(t, cookie);
      const headers = { cookie, "content-type": "application/json" };
      for (const [path, body] of [
        ["/api/projects", { slug: "pages", name: "Pages" }],
        ["/api/projects/pages/issues", { title: "with pages" }],
      ] as const) {
        const res = await t.app.request(path, {
          method: "POST",
          headers,
          body: JSON.stringify(body),
        });
        expect(res.status).toBe(201);
      }
    }
  });

  afterAll(async () => {
    await Promise.all([plain?.cleanup(), split?.cleanup()]);
  });

  async function viewed(
    t: TestApp,
    page: Uint8Array<ArrayBuffer>,
    type = HTML,
    headers: Record<string, string> = {},
  ): Promise<Response> {
    const cookie = cookies.get(t) as string;
    const form = new FormData();
    form.set("file", new File([page], "page.html", { type }));
    form.set("issue_number", "1");
    const sent = await t.app.request("/api/projects/pages/attachments", {
      method: "POST",
      headers: { cookie },
      body: form,
    });
    expect(sent.status).toBe(201);
    const { url } = (await sent.json()) as { url: string };
    return t.app.request(url.replace("/download/", "/view/"), {
      headers: { cookie, "sec-fetch-dest": "iframe", ...headers },
    });
  }

  it.each(PAGES)("/view, %s", async (_what, page, served) => {
    const res = await viewed(plain, page);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe(served);
    // The file as it was sent, to the byte.
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(page);
  });

  it.each(PAGES)("the user content site, %s", async (_what, page, served) => {
    const handed = await viewed(split, page);
    expect(handed.status).toBe(302);
    const ticket = new URL(handed.headers.get("location") as string);
    const redeemed = await split.app.request(ticket.href, {
      headers: { "sec-fetch-dest": "iframe", "sec-fetch-site": "cross-site" },
    });
    const res = await split.app.request(
      `https://${ticket.host}${redeemed.headers.get("location")}`,
      {
        headers: {
          "sec-fetch-dest": "iframe",
          "sec-fetch-site": "same-origin",
          cookie:
            (redeemed.headers.get("set-cookie") ?? "").split(";")[0] ?? "",
        },
      },
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe(served);
  });

  it("is the uploader's word where the upload came with one", async () => {
    const res = await viewed(
      plain,
      bytes("<p>", UTF8),
      "text/html;charset=gbk",
    );
    expect(res.headers.get("content-type")).toBe("text/html; charset=gbk");
  });

  it("is said of a part as of the whole", async () => {
    const res = await viewed(plain, bytes("<p>", UTF8, UTF8), HTML, {
      range: "bytes=6-8",
    });
    expect(res.status).toBe(206);
    expect(res.headers.get("content-type")).toBe(SAID);
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(bytes(UTF8));
  });
});

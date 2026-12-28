import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { deflateSync } from "node:zlib";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { systemSettings } from "../src/db/system-schema.ts";
import { brandShell } from "../src/http/branded-shell.ts";
import { enumerateBlobKeys } from "../src/services/storage-admin.ts";
import { addUserWithToken, makeTestApp, type TestApp } from "./helpers.ts";
import { testTmpDir } from "./setup.ts";

// biome-ignore lint/suspicious/noExplicitAny: test-side response poking
const json = (res: Response): Promise<any> => res.json() as Promise<any>;

/** A PNG of one grey, `width` by `height`; `shade` tells two apart. */
function png(width: number, height = width, shade = 0): Buffer<ArrayBuffer> {
  const chunk = (type: string, data: Buffer) => {
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    // Nothing here checks the sum, so four zero bytes stand in for it.
    return Buffer.concat([length, Buffer.from(type), data, Buffer.alloc(4)]);
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(width, 0);
  head.writeUInt32BE(height, 4);
  head[8] = 8;
  const rows = Buffer.alloc((width + 1) * height, shade);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", head),
    chunk("IDAT", deflateSync(rows)),
    chunk("IEND", Buffer.alloc(0)),
  ]);
}

const LOGO = png(256);
const TOUCH = png(180);

const SHELL = [
  '<!doctype html><html><head><meta charset="UTF-8">',
  "<title>todou</title>",
  '<!-- brand-name --><meta name="application-name" content="todou"><meta name="apple-mobile-web-app-title" content="todou"><!-- /brand-name -->',
  '<!-- brand-icons --><link rel="icon" href="/todou.svg"><!-- /brand-icons -->',
  '</head><body><div id="root"></div><!-- opening --><div class="opening"><!-- opening-runner -->a potato<!-- /opening-runner --></div><!-- /opening --></body></html>',
].join("");
/** What a phone or a browser is told the page is called, in their order. */
const homeScreen = (html: string) =>
  [
    ...html.matchAll(
      /<meta name="(application-name|apple-mobile-web-app-title)" content="([^"]*)"/g,
    ),
  ].map(([, key, name]) => [key, name]);
const opening = (html: string) =>
  /<div id="root"><\/div>([\s\S]*)<\/body>/.exec(html)?.[1];

function form(
  parts: Record<string, Uint8Array<ArrayBuffer> | string>,
  type = "image/png",
): FormData {
  const body = new FormData();
  for (const [name, content] of Object.entries(parts)) {
    body.set(name, new File([content], `${name}.png`, { type }));
  }
  return body;
}

describe("branding", () => {
  let t: TestApp;
  let cookie: string;

  beforeAll(async () => {
    const dir = testTmpDir("todou-dist-");
    writeFileSync(join(dir, "index.html"), SHELL);
    t = await makeTestApp("shared", { staticDir: dir });
    cookie = await t.login();
  });
  afterAll(() => t.cleanup());

  beforeEach(async () => {
    for (const logo of ["light", "dark", "mono"]) {
      await t.app.request(`/api/admin/branding/${logo}`, {
        method: "DELETE",
        headers: { cookie },
      });
    }
    await t.ctx.router.system().delete(systemSettings);
  });

  const read = async () =>
    json(await t.app.request("/api/admin/branding", { headers: { cookie } }));
  const patch = (
    input: unknown,
    headers: Record<string, string> = { cookie },
  ) =>
    t.app.request("/api/admin/branding", {
      method: "PATCH",
      headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify(input),
    });
  const put = (
    logo: string,
    body = form({ image: LOGO, touch: TOUCH }),
    headers: Record<string, string> = { cookie },
  ) =>
    t.app.request(`/api/admin/branding/${logo}`, {
      method: "PUT",
      headers,
      body,
    });
  const page = async (path = "/") => (await t.app.request(path)).text();
  const blobs = async () =>
    (await enumerateBlobKeys(t.ctx.router)).filter((k) =>
      k.key.startsWith("branding/"),
    );
  const onDisk = (key: string) =>
    existsSync(join(t.ctx.config.storage.path as string, key));

  it("is todou's own while nobody has set any", async () => {
    expect(await read()).toEqual({
      name: null,
      luna: "light-on-white",
      opening: "potato",
      light: null,
      dark: null,
      mono: null,
    });
    expect(await page()).toBe(SHELL);
    for (const image of ["light", "dark", "mono", "touch"]) {
      const res = await t.app.request(`/api/branding/${image}`);
      expect(res.status, image).toBe(404);
    }
  });

  it("is an instance admin's to read and to change", async () => {
    const { headers } = await addUserWithToken(t.ctx, "newcomer");
    const answers = await Promise.all([
      t.app.request("/api/admin/branding", { headers }),
      patch({ name: "Riverside" }, headers),
      put("light", undefined, headers),
      t.app.request("/api/admin/branding/light", { method: "DELETE", headers }),
    ]);
    expect(answers.map((res) => res.status)).toEqual([403, 403, 403, 403]);
    expect((await read()).name).toBeNull();
  });

  it("opens with the potato until an admin says otherwise", async () => {
    await patch({ name: "Riverside" });
    expect(opening(await page())).toBe(opening(SHELL));

    // On an instance with nothing else of its own, too.
    await patch({ name: null, opening: "none" });
    expect(opening(await page())).toBe("");
    await patch({ opening: "potato" });
    expect(await page()).toBe(SHELL);
  });

  it("opens with the logo, each ground's own or the only one there is", async () => {
    await patch({ opening: "logo" });
    // None yet: a page that opens with nothing to see was not asked for.
    expect(opening(await page())).toBe(opening(SHELL));

    const shown = async () => {
      const html = opening(await page()) ?? "";
      expect(html).not.toContain("a potato");
      expect(html).toMatch(/^<!-- opening --><div class="opening"><i style=/);
      return [
        ...html.matchAll(/--(light|dark):url\(&quot;([^&]*)&quot;\)/g),
      ].map(([, ground, address]) => [ground, address]);
    };
    await put("dark");
    const { dark } = await read();
    expect(await shown()).toEqual([
      ["light", dark],
      ["dark", dark],
    ]);
    await put("light");
    const { light } = await read();
    expect(await shown()).toEqual([
      ["light", light],
      ["dark", dark],
    ]);
  });

  it("keeps the name and the choice for Luna Desk, each by itself", async () => {
    expect(await json(await patch({ name: "  河边农场 " }))).toMatchObject({
      name: "河边农场",
      luna: "light-on-white",
    });
    expect(await json(await patch({ luna: "mono" }))).toMatchObject({
      name: "河边农场",
      luna: "mono",
    });
    expect(await json(await patch({ name: null }))).toMatchObject({
      name: null,
      luna: "mono",
    });
  });

  it.each([
    ["nothing", ""],
    ["blanks", "   "],
    ["two lines", "River\nside"],
    ["a line separator", "River\u2028side"],
    ["41 characters", "x".repeat(41)],
  ])("refuses a name of %s", async (_what, name) => {
    expect((await patch({ name })).status).toBe(422);
    expect((await read()).name).toBeNull();
  });

  it("takes a name of 40 characters", async () => {
    expect((await patch({ name: "x".repeat(40) })).status).toBe(200);
  });

  it("serves a logo to anybody, for good while its address is the current one", async () => {
    const brand = await json(await put("light"));
    expect(brand.light).toMatch(/^\/api\/branding\/light\?v=[0-9a-f]{8}$/);
    const res = await t.app.request(brand.light);
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("image/png");
    expect(res.headers.get("cache-control")).toBe(
      "public, max-age=31536000, immutable",
    );
    expect(res.headers.get("cross-origin-resource-policy")).toBe("same-origin");
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(Buffer.from(await res.arrayBuffer()).equals(LOGO)).toBe(true);
  });

  it("gives a new picture a new address, and drops the old one", async () => {
    const before = await json(await put("light"));
    const old = await blobs();
    expect(old.map((k) => k.origin)).toEqual([
      "branding:light",
      "branding:light",
    ]);
    const second = png(256, 256, 7);
    const after = await json(
      await put("light", form({ image: second, touch: TOUCH })),
    );
    expect(after.light).not.toBe(before.light);
    expect(old.map((k) => onDisk(k.key))).toEqual([false, false]);
    expect((await blobs()).map((k) => onDisk(k.key))).toEqual([true, true]);
    // A page still open asks for the address it knew, and may not keep that.
    const stale = await t.app.request(before.light);
    expect(Buffer.from(await stale.arrayBuffer()).equals(second)).toBe(true);
    expect(stale.headers.get("cache-control")).toBe("no-cache");
  });

  it("takes a removed logo off the disk", async () => {
    await put("light");
    const old = await blobs();
    const res = await t.app.request("/api/admin/branding/light", {
      method: "DELETE",
      headers: { cookie },
    });
    expect((await json(res)).light).toBeNull();
    expect(old.map((k) => onDisk(k.key))).toEqual([false, false]);
    expect((await t.app.request("/api/branding/light")).status).toBe(404);
  });

  // What the type says is the uploader's to write; what this server hands out
  // under its own address is not.
  it.each([
    ["an SVG", '<svg xmlns="http://www.w3.org/2000/svg"><script/></svg>'],
    ["a page", "<!doctype html><script>1</script>"],
    ["a JPEG", Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0])],
  ])("refuses %s that calls itself a PNG", async (_what, content) => {
    const bad = await put("light", form({ image: content, touch: TOUCH }));
    expect(bad.status).toBe(415);
    const worse = await put("light", form({ image: LOGO, touch: content }));
    expect(worse.status).toBe(415);
    expect(await blobs()).toEqual([]);
  });

  it("refuses a picture of another size", async () => {
    for (const image of [png(255), png(256, 128), png(512)]) {
      const res = await put("light", form({ image, touch: TOUCH }));
      expect(res.status).toBe(422);
    }
    const res = await put("light", form({ image: LOGO, touch: LOGO }));
    expect(res.status).toBe(422);
  });

  it("refuses more than 1 MB", async () => {
    const image = Buffer.concat([LOGO, Buffer.alloc(1024 * 1024)]);
    expect((await put("light", form({ image, touch: TOUCH }))).status).toBe(
      413,
    );
    const flood = Buffer.concat([LOGO, Buffer.alloc(3 * 1024 * 1024)]);
    expect((await put("light", form({ image: flood }))).status).toBe(413);
  });

  it("wants the home screen's picture with a light or a dark logo only", async () => {
    expect((await put("light", form({ image: LOGO }))).status).toBe(422);
    expect((await put("dark", form({ image: LOGO }))).status).toBe(422);
    expect((await put("mono", form({ image: LOGO }))).status).toBe(200);
    expect((await put("other")).status).toBe(422);
  });

  it("puts the light logo on a home screen, and the dark one failing that", async () => {
    const dark = png(180, 180, 9);
    const touch = async () =>
      Buffer.from(
        await (await t.app.request("/api/branding/touch")).arrayBuffer(),
      );
    await put("dark", form({ image: LOGO, touch: dark }));
    expect((await touch()).equals(dark)).toBe(true);
    await put("light");
    expect((await touch()).equals(TOUCH)).toBe(true);
  });

  describe("the page", () => {
    it("carries the name and the logos on every address it answers", async () => {
      await patch({ name: "Riverside" });
      const { light } = await json(await put("light"));
      const version = light.split("=")[1];
      for (const path of ["/", "/index.html", "/projects/demo/issues/1"]) {
        const res = await t.app.request(path);
        const html = await res.text();
        expect(res.headers.get("content-type"), path).toContain("text/html");
        expect(res.headers.get("cache-control"), path).toBe("no-cache");
        expect(html, path).toContain("<title>Riverside</title>");
        expect(html, path).not.toContain("todou.svg");
        expect(html, path).toContain(
          `<link rel="icon" type="image/png" href="${light}">`,
        );
        expect(html, path).toContain(
          `<link rel="apple-touch-icon" href="/api/branding/touch?v=${version}">`,
        );
        // One of each: a phone that finds two takes whichever it likes.
        expect(homeScreen(html), path).toEqual([
          ["application-name", "Riverside"],
          ["apple-mobile-web-app-title", "Riverside"],
        ]);
      }
    });

    it("is called todou on a home screen where no name is set", async () => {
      const todou = [
        ["application-name", "todou"],
        ["apple-mobile-web-app-title", "todou"],
      ];
      expect(homeScreen(await page())).toEqual(todou);
      // A page the server writes for its logo.
      await put("light");
      const html = await page();
      expect(html).not.toContain("todou.svg");
      expect(homeScreen(html)).toEqual(todou);
      await patch({ name: "Riverside" });
      await patch({ name: null });
      expect(homeScreen(await page())).toEqual(todou);
    });

    it("finds in the web client's own page what it replaces", async () => {
      const index = readFileSync(
        new URL("../../web/index.html", import.meta.url),
        "utf8",
      );
      const named = { ...(await read()), name: "Riverside" };
      expect(homeScreen(index).map(([, name]) => name)).toEqual([
        "todou",
        "todou",
      ]);
      expect(homeScreen(brandShell(index, named, null))).toEqual([
        ["application-name", "Riverside"],
        ["apple-mobile-web-app-title", "Riverside"],
      ]);
    });

    it("tells the web client the rest, as it is under /api/admin", async () => {
      await patch({ name: `A & B "<'$&`, luna: "mono" });
      await put("mono", form({ image: LOGO }));
      const content = /<meta name="branding" content="([^"]*)">/.exec(
        await page(),
      )?.[1];
      const text = (content ?? "")
        .replaceAll("&lt;", "<")
        .replaceAll("&gt;", ">")
        .replaceAll("&quot;", '"')
        .replaceAll("&#39;", "'")
        .replaceAll("&amp;", "&");
      expect(JSON.parse(text)).toEqual(await read());
    });

    it("gives the tab one icon for a light system and one for a dark", async () => {
      const { dark } = await json(await put("dark"));
      expect(await page()).toContain(
        `<link rel="icon" type="image/png" href="${dark}">`,
      );
      const { light } = await json(await put("light"));
      const html = await page();
      const icons = [...html.matchAll(/<link rel="icon"[^>]*>/g)].map(String);
      // The light one last: Firefox reads no `media`, and takes the last.
      expect(icons).toEqual([
        `<link rel="icon" type="image/png" href="${dark}" media="(prefers-color-scheme: dark)">`,
        `<link rel="icon" type="image/png" href="${light}" media="(prefers-color-scheme: light)">`,
      ]);
    });

    it("keeps todou's icons beside a name alone", async () => {
      await patch({ name: "Riverside" });
      const html = await page();
      expect(html).toContain('<link rel="icon" href="/todou.svg">');
      expect(html).not.toContain("apple-touch-icon");
    });

    it("lets no name out of its place", async () => {
      await patch({ name: `"></title><script>alert(1)` });
      const html = await page();
      expect(html).not.toContain("<script>");
      expect(html.match(/<title>/g)).toHaveLength(1);
      expect(html.match(/<\/title>/g)).toHaveLength(1);
    });

    it("comes up as built when the settings cannot be read", async () => {
      await patch({ name: "Riverside" });
      await t.ctx.router
        .system()
        .update(systemSettings)
        .set({ value: 7 })
        .where(eq(systemSettings.key, "branding_name"));
      expect(await page()).toBe(SHELL);
    });
  });
});

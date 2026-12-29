import { createHash } from "node:crypto";
import {
  FRAME_RELOAD,
  NETWORK_PARAM,
  NETWORK_PASS_COOKIE,
} from "@todou/shared";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { attachments, pendingUploads } from "../src/db/project-schema.ts";
import { projects } from "../src/db/system-schema.ts";
import { sanitizeFilename } from "../src/services/attachment-names.ts";
import { type FakeS3, startFakeS3 } from "./fake-s3.ts";
import { addUserWithToken, makeTestApp, type TestApp } from "./helpers.ts";
import { JPEG, jpegTurned, PNG, SVG } from "./image-fixtures.ts";

// biome-ignore lint/suspicious/noExplicitAny: test-side response poking
const json = (res: Response): Promise<any> => res.json() as Promise<any>;

/** What keeps an HTML, XML or SVG page off the network (T-1021), word for word. */
const FENCED =
  "sandbox allow-scripts allow-forms allow-downloads; default-src data: blob:; " +
  "script-src 'unsafe-inline' 'unsafe-eval' data: blob:; " +
  "style-src 'unsafe-inline' data: blob:; " +
  "form-action 'none'; base-uri 'none'; object-src 'none'; " +
  "frame-ancestors 'self'";
/** The same page once the reader opened its network. */
const OPENED =
  "sandbox allow-scripts allow-forms allow-downloads; frame-ancestors 'self'";

/**
 * Runs `body` 1000 s into the 8-hour window holding the real now, so a
 * session minted beforehand is still good and a redirect's max-age is 27800.
 */
async function inAlignedWindow(body: () => Promise<void>): Promise<void> {
  const start = Math.floor(Date.now() / 1000 / 28_800) * 28_800;
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime((start + 1000) * 1000);
  try {
    await body();
  } finally {
    vi.useRealTimers();
  }
}

describe("sanitizeFilename", () => {
  it("strips path separators, control chars, and traversal", () => {
    expect(sanitizeFilename("../..\\evil\nname.txt")).not.toMatch(
      /[/\\\n.]{2}/,
    );
    expect(sanitizeFilename("")).toBe("attachment");
    expect(sanitizeFilename("normal-name.png")).toBe("normal-name.png");
  });
});

describe("attachments (fs backend)", () => {
  let t: TestApp;
  let cookie: string;
  const slug = "attach";
  const headers = () => ({ "content-type": "application/json", cookie });

  beforeAll(async () => {
    t = await makeTestApp("dedicated", { maxUploadMb: 0.001 });
    cookie = await t.login();
    await t.app.request("/api/projects", {
      method: "POST",
      headers: headers(),
      body: JSON.stringify({ slug, name: "Attach" }),
    });
    await t.app.request(`/api/projects/${slug}/issues`, {
      method: "POST",
      headers: headers(),
      body: JSON.stringify({ title: "with files" }),
    });
  });

  afterAll(async () => {
    await t.cleanup();
  });

  function upload(
    name: string,
    content: string | Uint8Array<ArrayBuffer>,
    extra?: Record<string, string>,
    type = "text/plain",
  ) {
    const form = new FormData();
    form.set("file", new File([content], name, { type }));
    form.set("issue_number", "1");
    return t.app.request(`/api/projects/${slug}/attachments`, {
      method: "POST",
      headers: extra ?? { cookie },
      body: form,
    });
  }

  it("uploads and downloads a file round-trip", async () => {
    const res = await upload("notes.txt", "potato bytes");
    expect(res.status).toBe(201);
    const attachment = await json(res);
    expect(attachment.filename).toBe("notes.txt");
    expect(attachment.url).toMatch(
      new RegExp(`/projects/${slug}/attachments/\\d+/download/notes\\.txt$`),
    );

    const download = await t.app.request(attachment.url, {
      headers: { cookie },
    });
    expect(download.status).toBe(200);
    expect(await download.text()).toBe("potato bytes");
    expect(download.headers.get("content-type")).toContain("text/plain");
    expect(download.headers.get("content-disposition")).toContain("notes.txt");
  });

  it("downloads via the bare URL and via any cosmetic name", async () => {
    const res = await upload("real-name.txt", "same bytes");
    const attachment = await json(res);
    const bare = attachment.url.replace(/\/download\/.*$/, "/download");

    for (const url of [bare, `${bare}/anything_else.bin`]) {
      const download = await t.app.request(url, { headers: { cookie } });
      expect(download.status).toBe(200);
      expect(await download.text()).toBe("same bytes");
      // Save-as name comes from the stored filename, not the URL segment.
      expect(download.headers.get("content-disposition")).toContain(
        "real-name.txt",
      );
    }
  });

  it("streams /raw exactly as it streams the download (T-934)", async () => {
    const attachment = await json(
      await upload("script-read.txt", "bytes for a script"),
    );
    const download = await t.app.request(attachment.url, {
      headers: { cookie },
    });
    expect(download.status).toBe(200);
    await download.body?.cancel();
    for (const url of [
      attachment.url.replace("/download/", "/raw/"),
      attachment.url.replace(/\/download\/.*$/, "/raw"),
    ]) {
      const raw = await t.app.request(url, { headers: { cookie } });
      expect(raw.status, url).toBe(200);
      expect(await raw.text()).toBe("bytes for a script");
      for (const name of [
        "content-type",
        "content-disposition",
        "etag",
        "cache-control",
      ]) {
        expect(raw.headers.get(name), name).toBe(download.headers.get(name));
      }
    }
  });

  it("serves the view route inline with a CSP sandbox (T-58)", async () => {
    const res = await upload(
      "demo.html",
      "<script>alert(1)</script>",
      undefined,
      "text/html",
    );
    const attachment = await json(res);
    const viewUrl = attachment.url.replace("/download/", "/view/");

    for (const url of [viewUrl, viewUrl.replace(/\/view\/.*$/, "/view")]) {
      const view = await t.app.request(url, { headers: { cookie } });
      expect(view.status).toBe(200);
      expect(await view.text()).toBe("<script>alert(1)</script>");
      expect(view.headers.get("content-disposition")).toContain("inline");
      expect(view.headers.get("content-disposition")).toContain("demo.html");
      // The document must never run with the API's origin: opaque origin
      // even when the URL is opened as a top-level tab.
      expect(view.headers.get("content-security-policy")).toBe(FENCED);
      expect(view.headers.get("content-type")).toBe("text/html; charset=utf-8");
      expect(view.headers.get("x-content-type-options")).toBe("nosniff");
    }

    // The download twin stays a plain attachment with no sandbox headers,
    // and answers text/plain: a `script` destination ignores
    // content-disposition, so an HTML file must not come back as one here.
    const download = await t.app.request(attachment.url, {
      headers: { cookie },
    });
    expect(download.headers.get("content-disposition")).toContain("attachment");
    expect(download.headers.get("content-security-policy")).toBe(
      "frame-ancestors 'none'",
    );
    expect(download.headers.get("content-type")).toBe(
      "text/plain; charset=utf-8",
    );
    expect(download.headers.get("x-content-type-options")).toBe("nosniff");
  });

  // A tab plays these in the browser's own media document, which the sandbox
  // left with a player that never loads (T-937). What replaces it lets that
  // document load its own media and nothing else.
  it.each([
    ["clip.webm", "video/webm"],
    ["tone.wav", "audio/wav"],
  ])(
    "serves %s (%s) on the view route with no CSP sandbox",
    async (name, type) => {
      const attachment = await json(
        await upload(name, "media bytes", undefined, type),
      );
      const view = await t.app.request(
        attachment.url.replace("/download/", "/view/"),
        { headers: { cookie } },
      );
      expect(view.status).toBe(200);
      expect(view.headers.get("content-type")).toBe(type);
      expect(view.headers.get("content-disposition")).toContain("inline");
      expect(view.headers.get("content-security-policy")).toBe(
        "default-src 'none'; media-src 'self'; frame-ancestors 'self'",
      );
      expect(view.headers.get("x-frame-options")).toBe("SAMEORIGIN");
      expect(view.headers.get("x-content-type-options")).toBe("nosniff");
      expect(view.headers.get("cross-origin-resource-policy")).toBe(
        "same-origin",
      );
    },
  );

  it.each([
    ["a.png", "image/png"],
    ["doc.pdf", "application/pdf"],
    ["n.txt", "text/plain"],
  ])(
    "keeps the CSP sandbox on the view route for %s (%s)",
    async (name, type) => {
      const attachment = await json(
        await upload(name, "bytes", undefined, type),
      );
      const view = await t.app.request(
        attachment.url.replace("/download/", "/view/"),
        { headers: { cookie } },
      );
      expect(view.status).toBe(200);
      expect(view.headers.get("content-security-policy")).toBe(
        "sandbox allow-scripts; frame-ancestors 'self'",
      );
    },
  );

  // The card's headline requirement: /download must never serve a script or
  // stylesheet header, whichever type the uploader declared.
  it.each([
    ["main.js", "text/javascript"],
    ["main.js", "application/javascript"],
    ["theme.css", "text/css"],
  ])("never serves %s (%s) as script or style", async (name, type) => {
    const attachment = await json(
      await upload(name, "body{}", undefined, type),
    );
    const urls = [
      attachment.url,
      attachment.url.replace("/download/", "/view/"),
    ];
    for (const url of urls) {
      const res = await t.app.request(url, { headers: { cookie } });
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toBe("text/plain; charset=utf-8");
      expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    }
  });

  // The "图片不坏" regression guard: nosniff gates only script and style
  // destinations, so an image still renders from the bytes.
  it("keeps a png an image on both routes, byte for byte", async () => {
    const bytes = new Uint8Array([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0xff, 0xd8, 0x00,
    ]);
    const attachment = await json(
      await upload("shot.png", bytes, undefined, "image/png"),
    );

    for (const url of [
      attachment.url,
      attachment.url.replace("/download/", "/view/"),
    ]) {
      const res = await t.app.request(url, { headers: { cookie } });
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toBe("image/png");
      expect(res.headers.get("x-content-type-options")).toBe("nosniff");
      expect(new Uint8Array(await res.arrayBuffer())).toEqual(bytes);
    }
  });

  it("leaves a pre-T-27 octet-stream row as octet-stream", async () => {
    const attachment = await json(
      await upload("old.bin", "bytes", undefined, "application/octet-stream"),
    );
    const res = await t.app.request(attachment.url, { headers: { cookie } });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("application/octet-stream");
  });

  it("binds every blob response to this origin (CORP)", async () => {
    const attachment = await json(await upload("corp.txt", "x"));
    for (const url of [
      attachment.url,
      attachment.url.replace("/download/", "/view/"),
    ]) {
      const res = await t.app.request(url, { headers: { cookie } });
      expect(res.headers.get("cross-origin-resource-policy")).toBe(
        "same-origin",
      );
    }
  });

  // The download twin of this guard already exists; /view had no such test,
  // so nothing would have caught a regression that started trusting the URL
  // segment. Firefox takes the save-as name from content-disposition, so a
  // link written with a misleading segment must not choose what lands on disk.
  it("names the stored file on /view despite a lying URL segment", async () => {
    const attachment = await json(await upload("honest.txt", "text"));
    const view = await t.app.request(
      `${attachment.url.replace(/\/download\/.*$/, "/view")}/not-the-real-name.bin`,
      { headers: { cookie } },
    );
    expect(view.status).toBe(200);
    expect(view.headers.get("content-disposition")).toBe(
      'inline; filename="honest.txt"',
    );
  });

  // Every one of these used to 500: a code point above 0xFF cannot go into a
  // header value, and the TypeError fell through to the generic handler.
  it.each([
    [
      "e2e-验收留证.txt",
      "e2e-____.txt",
      "e2e-%E9%AA%8C%E6%94%B6%E7%95%99%E8%AF%81.txt",
    ],
    [
      "検証レポート.txt",
      "______.txt",
      "%E6%A4%9C%E8%A8%BC%E3%83%AC%E3%83%9D%E3%83%BC%E3%83%88.txt",
    ],
    [
      "검수 증빙.txt",
      "__ __.txt",
      "%EA%B2%80%EC%88%98%20%EC%A6%9D%EB%B9%99.txt",
    ],
  ])("downloads a non-ASCII name: %s (T-147)", async (name, ascii, encoded) => {
    const res = await upload(name, "unicode bytes");
    expect(res.status).toBe(201);
    const attachment = await json(res);
    // Storage keeps the name as given; only the header gets encoded.
    expect(attachment.filename).toBe(name);

    const download = await t.app.request(attachment.url, {
      headers: { cookie },
    });
    expect(download.status).toBe(200);
    expect(await download.text()).toBe("unicode bytes");
    expect(download.headers.get("content-disposition")).toBe(
      `attachment; filename="${ascii}"; filename*=UTF-8''${encoded}`,
    );

    const view = await t.app.request(
      attachment.url.replace("/download/", "/view/"),
      { headers: { cookie } },
    );
    expect(view.status).toBe(200);
    expect(view.headers.get("content-disposition")).toBe(
      `inline; filename="${ascii}"; filename*=UTF-8''${encoded}`,
    );
    expect(view.headers.get("content-security-policy")).toBe(
      "sandbox allow-scripts; frame-ancestors 'self'",
    );
  });

  it("requires membership on the view route like download", async () => {
    const res = await upload("secret.html", "<p>hi</p>");
    const attachment = await json(res);
    const viewUrl = attachment.url.replace("/download/", "/view/");
    const outsider = await addUserWithToken(t.ctx, "outsider-58");
    const denied = await t.app.request(viewUrl, {
      headers: outsider.headers,
    });
    expect(denied.status).toBe(404);
  });

  it("adds an attachment_added timeline event", async () => {
    await upload("evidence.txt", "x");
    const timeline = await json(
      await t.app.request(`/api/projects/${slug}/issues/1/timeline?limit=50`, {
        headers: { cookie },
      }),
    );
    expect(
      timeline.items.some(
        (i: { type: string; event_type?: string }) =>
          i.type === "event" && i.event_type === "attachment_added",
      ),
    ).toBe(true);
  });

  it("lists an issue's attachments", async () => {
    const res = await upload("listed.txt", "hello");
    expect(res.status).toBe(201);
    const listRes = await t.app.request(
      `/api/projects/${slug}/attachments?issue_number=1`,
      { headers: { cookie } },
    );
    expect(listRes.status).toBe(200);
    const list = await json(listRes);
    expect(Array.isArray(list)).toBe(true);
    const listed = list.find(
      (a: { filename: string }) => a.filename === "listed.txt",
    );
    expect(listed).toBeDefined();
    expect(listed.url).toContain(`/projects/${slug}/attachments/`);
    expect(listed.uploader.login).toBeDefined();

    const missing = await t.app.request(
      `/api/projects/${slug}/attachments?issue_number=999`,
      { headers: { cookie } },
    );
    expect(missing.status).toBe(404);
  });

  describe("image sizes (T-1022)", () => {
    /** The upload's answer, the list's entry and the file read on its own. */
    async function everywhere(uploaded: { id: number; filename: string }) {
      const list = await json(
        await t.app.request(
          `/api/projects/${slug}/attachments?issue_number=1`,
          { headers: { cookie } },
        ),
      );
      const detail = await json(
        await t.app.request(
          `/api/projects/${slug}/attachments/${uploaded.id}`,
          {
            headers: { cookie },
          },
        ),
      );
      return [
        uploaded,
        list.find((a: { id: number }) => a.id === uploaded.id),
        detail,
      ];
    }

    async function measuredOf(id: number): Promise<boolean | undefined> {
      const [project] = await t.ctx.router
        .system()
        .select()
        .from(projects)
        .where(eq(projects.slug, slug));
      const db = await t.ctx.router.forProject({
        id: project?.id as number,
        slug,
      });
      const [row] = await db
        .select({ measured: attachments.measured })
        .from(attachments)
        .where(eq(attachments.id, id));
      return row?.measured;
    }

    it("says how large an image is wherever it describes the file", async () => {
      const png = await json(
        await upload("sized.png", PNG, undefined, "image/png"),
      );
      for (const answer of await everywhere(png)) {
        expect(answer.dimensions).toEqual({ width: 40, height: 24 });
      }
      expect(await measuredOf(png.id)).toBe(true);
    });

    it("goes by the extension when the upload named no type", async () => {
      const png = await json(
        await upload("untyped.png", PNG, undefined, "application/octet-stream"),
      );
      expect(png.dimensions).toEqual({ width: 40, height: 24 });
    });

    it("gives a photo taken sideways the size it is shown at", async () => {
      const turned = await json(
        await upload("turned.jpg", jpegTurned(6), undefined, "image/jpeg"),
      );
      expect(turned.dimensions).toEqual({ width: 24, height: 40 });
    });

    it.each([
      ["a text file", "sized.txt", "potato", "text/plain"],
      ["an svg", "sized.svg", SVG, "image/svg+xml"],
      [
        "an image it cannot read",
        "broken.jpg",
        JPEG.slice(0, 30),
        "image/jpeg",
      ],
    ])("leaves the key out for %s", async (_what, name, bytes, type) => {
      const file = await json(await upload(name, bytes, undefined, type));
      for (const answer of await everywhere(file)) {
        expect(answer.filename).toBe(name);
        expect(answer).not.toHaveProperty("dimensions");
      }
      expect(await measuredOf(file.id)).toBe(true);
    });
  });

  it("rejects uploads above the configured limit", async () => {
    // Limit is 0.001 MB ≈ 1048 bytes.
    const res = await upload("big.txt", "x".repeat(5000));
    expect(res.status).toBe(422);
  });

  it("sanitizes hostile filenames in storage and headers", async () => {
    const res = await upload('..\\weird\n"name".txt', "content");
    expect(res.status).toBe(201);
    const attachment = await json(res);
    expect(attachment.filename).not.toContain("..");
    expect(attachment.filename).not.toContain("\n");
  });

  it("blocks non-members from downloading", async () => {
    const res = await upload("secret.txt", "top secret");
    const attachment = await json(res);
    const mallory = await addUserWithToken(t.ctx, "mallory");
    const download = await t.app.request(attachment.url, {
      headers: mallory.headers,
    });
    expect(download.status).toBe(404);
  });

  it("blocks readers from uploading", async () => {
    const reader = await addUserWithToken(t.ctx, "attach-reader");
    await t.app.request(`/api/projects/${slug}/members/${reader.user.id}`, {
      method: "PUT",
      headers: headers(),
      body: JSON.stringify({ role: "reader" }),
    });
    const res = await upload("nope.txt", "x", reader.headers);
    expect(res.status).toBe(403);
  });

  describe("byte ranges (T-806)", () => {
    // 597 bytes, the size the card measured with; no two neighbours repeat,
    // so a slice taken from the wrong offset cannot match by accident.
    const content = Array.from({ length: 597 }, (_, i) =>
      String.fromCharCode(97 + (i % 26)),
    ).join("");
    let download = "";
    let addresses: string[] = [];

    beforeAll(async () => {
      download = (await json(await upload("ranged.txt", content))).url;
      const bare = download.replace(/\/download\/.*$/, "");
      addresses = [
        download,
        `${bare}/download`,
        download.replace("/download/", "/view/"),
        `${bare}/view`,
      ];
    });

    const get = (url: string, extra: Record<string, string> = {}) =>
      t.app.request(url, { headers: { cookie, ...extra } });

    it("answers one range with 206 on all four addresses", async () => {
      for (const url of addresses) {
        const whole = await get(url);
        await whole.body?.cancel();
        const res = await get(url, { range: "bytes=0-9" });
        expect(res.status).toBe(206);
        expect(res.headers.get("content-range")).toBe("bytes 0-9/597");
        expect(res.headers.get("content-length")).toBe("10");
        expect(res.headers.get("accept-ranges")).toBe("bytes");
        expect(await res.text()).toBe(content.slice(0, 10));
        for (const name of [
          "content-type",
          "content-disposition",
          "x-content-type-options",
          "cross-origin-resource-policy",
          "content-security-policy",
        ]) {
          expect(res.headers.get(name), `${url} ${name}`).toBe(
            whole.headers.get(name),
          );
        }
      }
    });

    it.each<[string, number, number]>([
      ["bytes=590-", 590, 596],
      ["bytes=-7", 590, 596],
      ["bytes=590-9999", 590, 596],
      ["bytes=0-0", 0, 0],
      ["BYTES=0-1", 0, 1],
    ])("serves %s as bytes %i-%i", async (range, start, end) => {
      const res = await get(download, { range });
      expect(res.status).toBe(206);
      expect(res.headers.get("content-range")).toBe(
        `bytes ${start}-${end}/597`,
      );
      expect(await res.text()).toBe(content.slice(start, end + 1));
    });

    it("sends the whole file with Accept-Ranges when no range is asked", async () => {
      const res = await get(download);
      expect(res.status).toBe(200);
      expect(res.headers.get("accept-ranges")).toBe("bytes");
      expect(res.headers.get("content-range")).toBeNull();
      expect(await res.text()).toBe(content);
    });

    it.each(["bytes=597-", "bytes=-0"])(
      "refuses %s with 416 and the size",
      async (range) => {
        const res = await get(download, { range });
        expect(res.status).toBe(416);
        expect(res.headers.get("content-range")).toBe("bytes */597");
        expect((await json(res)).error.code).toBe("range_not_satisfiable");
      },
    );

    it.each(["bytes=0-1,5-6", "bytes=5-2", "bytes=a-b", "bytes=", "items=0-1"])(
      "serves the whole file for %s",
      async (range) => {
        const res = await get(download, { range });
        expect(res.status).toBe(200);
        expect(res.headers.get("content-range")).toBeNull();
        expect(await res.text()).toBe(content);
      },
    );

    // Only the file's own ETag lets a range through; see the T-933 block.
    it("serves the whole file when If-Range names another tag", async () => {
      const res = await get(download, {
        range: "bytes=0-9",
        "if-range": '"some-etag"',
      });
      expect(res.status).toBe(200);
      expect(await res.text()).toBe(content);
    });

    it("answers HEAD with 200 and Accept-Ranges, whatever the range", async () => {
      const res = await t.app.request(download, {
        method: "HEAD",
        headers: { cookie, range: "bytes=0-9" },
      });
      expect(res.status).toBe(200);
      expect(res.headers.get("accept-ranges")).toBe("bytes");
      expect(res.headers.get("content-range")).toBeNull();
    });

    it("serves an empty file whole", async () => {
      const empty = await json(await upload("empty.txt", ""));
      const res = await get(empty.url, { range: "bytes=0-9" });
      expect(res.status).toBe(200);
      expect(await res.text()).toBe("");
    });

    it("declares 206, 304 and 416 on the six streaming addresses", async () => {
      const doc = await json(await t.app.request("/api/openapi.json"));
      for (const tail of [
        "download",
        "download/{name}",
        "view",
        "view/{name}",
        "raw",
        "raw/{name}",
      ]) {
        const path = `/api/projects/{slug}/attachments/{id}/${tail}`;
        expect(Object.keys(doc.paths[path]?.get.responses ?? {}), path).toEqual(
          expect.arrayContaining(["206", "304", "416"]),
        );
      }
      for (const tail of ["raw", "raw/{name}"]) {
        const path = `/api/projects/{slug}/attachments/{id}/${tail}`;
        expect(Object.keys(doc.paths[path]?.get.responses ?? {}), path).toEqual(
          expect.arrayContaining(["200", "302"]),
        );
      }
    });
  });

  describe("browser caching (T-933)", () => {
    const ETAG = /^"[A-Za-z0-9_-]{43}"$/;
    const KEEP = "private, max-age=28800";
    let file = "";
    let bare = "";
    let etag = "";

    const get = (url: string, extra: Record<string, string> = {}) =>
      t.app.request(url, { headers: { cookie, ...extra } });

    /** The ETag a plain GET of `url` answers with, the body discarded. */
    const etagOf = async (url: string, extra: Record<string, string> = {}) => {
      const res = await get(url, extra);
      await res.body?.cancel();
      return res.headers.get("etag") ?? "";
    };

    beforeAll(async () => {
      file = (await json(await upload("cached.txt", "cache me"))).url;
      bare = file.replace(/\/download\/.*$/, "");
      etag = await etagOf(file);
    });

    it("lets a browser keep a download for eight hours, under a validator", async () => {
      const res = await get(file);
      expect(res.status).toBe(200);
      expect(await res.text()).toBe("cache me");
      expect(res.headers.get("cache-control")).toBe(KEEP);
      expect(res.headers.get("etag")).toMatch(ETAG);
      // The name segment is cosmetic: every spelling is the same response.
      for (const url of [`${bare}/download`, `${bare}/download/other.bin`]) {
        expect(await etagOf(url), url).toBe(etag);
      }
      const view = await get(`${bare}/view/cached.txt`);
      await view.body?.cancel();
      expect(view.headers.get("cache-control")).toBe(KEEP);
      expect(view.headers.get("etag")).toMatch(ETAG);
      expect(view.headers.get("etag")).not.toBe(etag);
      const head = await t.app.request(file, {
        method: "HEAD",
        headers: { cookie },
      });
      expect(head.headers.get("etag")).toBe(etag);
      expect(head.headers.get("cache-control")).toBe(KEEP);
    });

    it("answers a matching If-None-Match with 304 and leaves the file unread", async () => {
      const read = vi.spyOn(t.ctx.storage, "getStream");
      try {
        for (const condition of [etag, `W/${etag}`, `"other", ${etag}`, "*"]) {
          const res = await get(file, { "if-none-match": condition });
          expect(res.status, condition).toBe(304);
          expect(await res.text()).toBe("");
          expect(res.headers.get("etag")).toBe(etag);
          expect(res.headers.get("cache-control")).toBe(KEEP);
        }
        expect(read).not.toHaveBeenCalled();
      } finally {
        read.mockRestore();
      }
      const other = await get(file, { "if-none-match": '"other"' });
      expect(other.status).toBe(200);
      expect(await other.text()).toBe("cache me");
    });

    it("answers 304 on /view as well", async () => {
      const view = `${bare}/view/cached.txt`;
      const tag = await etagOf(view);
      expect(tag).toMatch(ETAG);
      const res = await get(view, { "if-none-match": tag });
      expect(res.status).toBe(304);
    });

    // A browser replaces the headers it kept with the ones a 304 carries
    // (T-948). A 304 without the file's own policy was given the security
    // headers' default instead, and the kept copy lost its sandbox — or the
    // right to be framed by todou — at its first revalidation.
    it.each([
      ["a sandboxed /view", "kept.txt", "text/plain", "view"],
      ["a media /view", "kept.webm", "video/webm", "view"],
      ["a /download", "kept-download.txt", "text/plain", "download"],
    ] as const)(
      "repeats on %s's 304 the headers its 200 carried",
      async (_, name, type, route) => {
        const { url } = await json(
          await upload(name, "keep me", undefined, type),
        );
        const address = url.replace("/download/", `/${route}/`);
        const first = await get(address);
        await first.body?.cancel();
        expect(first.status).toBe(200);
        const again = await get(address, {
          "if-none-match": first.headers.get("etag") ?? "",
        });
        expect(again.status).toBe(304);
        expect(again.headers.get("content-security-policy")).toBe(
          first.headers.get("content-security-policy"),
        );
        for (const [header, value] of again.headers) {
          expect(value, header).toBe(first.headers.get(header));
        }
      },
    );

    it("answers 304 before looking at a Range", async () => {
      const res = await get(file, {
        "if-none-match": etag,
        range: "bytes=0-4",
      });
      expect(res.status).toBe(304);
    });

    it("honours a Range when If-Range names the current ETag", async () => {
      const res = await get(file, { range: "bytes=0-4", "if-range": etag });
      expect(res.status).toBe(206);
      expect(res.headers.get("content-range")).toBe("bytes 0-4/8");
      expect(await res.text()).toBe("cache");
    });

    it.each<[string, () => string]>([
      ["a weak tag", () => `W/${etag}`],
      ["another tag", () => '"some-etag"'],
      ["a date", () => new Date().toUTCString()],
    ])("serves the whole file when If-Range is %s", async (_, condition) => {
      const res = await get(file, {
        range: "bytes=0-4",
        "if-range": condition(),
      });
      expect(res.status).toBe(200);
      expect(await res.text()).toBe("cache me");
    });

    it("checks access before it answers 304", async () => {
      const outsider = await addUserWithToken(t.ctx, "cache-outsider");
      const refused = await t.app.request(file, {
        headers: { ...outsider.headers, "if-none-match": etag },
      });
      expect(refused.status).toBe(404);

      const doomed = await json(await upload("doomed.txt", "soon gone"));
      const tag = await etagOf(doomed.url);
      expect(tag).toMatch(ETAG);
      const deleted = await t.app.request(
        `/api/projects/${slug}/attachments/${doomed.id}`,
        { method: "DELETE", headers: { cookie } },
      );
      expect(deleted.status).toBe(204);
      const gone = await get(doomed.url, { "if-none-match": tag });
      expect(gone.status).toBe(404);
    });

    // 1030 bytes: past the compressor's 1024-byte floor, under this suite's
    // 0.001 MB upload cap.
    it("weakens a compressed copy's ETag and still matches it", async () => {
      const big = (
        await json(await upload("big.txt", "abcdefghij".repeat(103)))
      ).url;
      const strong = await etagOf(big);
      expect(strong).toMatch(ETAG);
      const gzip = { "accept-encoding": "gzip" };
      const zipped = await get(big, gzip);
      await zipped.body?.cancel();
      expect(zipped.headers.get("content-encoding")).toBe("gzip");
      expect(zipped.headers.get("etag")).toBe(`W/${strong}`);
      const again = await get(big, { ...gzip, "if-none-match": `W/${strong}` });
      expect(again.status).toBe(304);
    });
  });
});

describe("filenames are unique within one card (T-269)", () => {
  let t: TestApp;
  let cookie: string;
  let projectId: number;
  const slug = "attach-unique";
  const headers = () => ({ "content-type": "application/json", cookie });

  beforeAll(async () => {
    t = await makeTestApp("dedicated");
    cookie = await t.login();
    projectId = (
      await json(
        await t.app.request("/api/projects", {
          method: "POST",
          headers: headers(),
          body: JSON.stringify({ slug, name: "Unique" }),
        }),
      )
    ).id;
    for (const title of ["first card", "second card"]) {
      await t.app.request(`/api/projects/${slug}/issues`, {
        method: "POST",
        headers: headers(),
        body: JSON.stringify({ title }),
      });
    }
  });

  afterAll(async () => {
    await t.cleanup();
  });

  const put = async (issueNumber: number, name: string) => {
    const form = new FormData();
    form.set("file", new File(["bytes"], name, { type: "text/plain" }));
    form.set("issue_number", String(issueNumber));
    const res = await t.app.request(`/api/projects/${slug}/attachments`, {
      method: "POST",
      headers: { cookie },
      body: form,
    });
    expect(res.status).toBe(201);
    return json(res);
  };

  it("appends the new attachment's own id to a taken name", async () => {
    const first = await put(1, "foo.png");
    expect(first.filename).toBe("foo.png");
    const second = await put(1, "foo.png");
    expect(second.filename).toBe(`foo-${second.id}.png`);
    const third = await put(1, "foo.png");
    expect(third.filename).toBe(`foo-${third.id}.png`);
    expect(third.url).toContain(`/download/foo-${third.id}.png`);
  });

  it("hands the list back by upload time, whatever order the rows sit in (T-369)", async () => {
    // Three collisions (each rewritten by an `update` right after its insert)
    // and one clean name, then the newest row is backdated behind all of them.
    //
    // The backdating is what gives this case teeth. Nothing in the product
    // moves a `created_at` — so on a list this small every storage engine we
    // run on happens to return the rows in insertion order anyway, and an
    // assertion that only says "ascending" holds with the `orderBy` deleted.
    // A row whose time disagrees with its position is the one arrangement
    // where the ordering key has to be read for the answer to come out right.
    const files = [
      await put(1, "ord.png"),
      await put(1, "ord.png"),
      await put(1, "ord.png"),
      await put(1, "zzz.png"),
    ];
    const newest = files[3] as { id: number };
    const db = await t.ctx.router.forProject({
      id: projectId,
      slug,
      database_url: "",
    });
    await db
      .update(attachments)
      .set({ createdAt: new Date("2020-01-01T00:00:00Z") })
      .where(eq(attachments.id, newest.id));

    const list: { id: number; created_at: string }[] = await json(
      await t.app.request(`/api/projects/${slug}/attachments?issue_number=1`, {
        headers: { cookie },
      }),
    );
    expect(list[0]?.id).toBe(newest.id);
    const times = list.map((one) => Date.parse(one.created_at));
    expect(times).toEqual([...times].sort((a, b) => a - b));
    const rest = list.slice(1).map((one) => one.id);
    expect(rest).toEqual([...rest].sort((a, b) => a - b));
    expect(rest).toContain(files[0]?.id);
  });

  it("folds case when deciding, and keeps it when storing", async () => {
    const clashing = await put(1, "FOO.PNG");
    expect(clashing.filename).toBe(`FOO-${clashing.id}.PNG`);
  });

  it("walks past an id-suffixed name someone really uploaded", async () => {
    const first = await put(1, "bar.png");
    // The next two inserts take the next two ids, so a file named after the
    // one after that is waiting when the third upload asks for it.
    const decoy = await put(1, `bar-${first.id + 2}.png`);
    expect(decoy.id).toBe(first.id + 1);
    expect(decoy.filename).toBe(`bar-${first.id + 2}.png`);

    const third = await put(1, "bar.png");
    expect(third.id).toBe(first.id + 2);
    expect(third.filename).toBe(`bar-${first.id + 2}-2.png`);
  });

  it("puts the suffix at the end of a name with no extension", async () => {
    const first = await put(1, "README");
    expect(first.filename).toBe("README");
    const second = await put(1, "README");
    expect(second.filename).toBe(`README-${second.id}`);
  });

  it("scopes uniqueness to the card, not the project", async () => {
    const elsewhere = await put(2, "foo.png");
    expect(elsewhere.filename).toBe("foo.png");
  });

  it("does not know what image.png means", async () => {
    // The clipboard default is renamed in the browser, at paste time; the
    // server sees an ordinary name and treats it as one.
    const first = await put(2, "image.png");
    expect(first.filename).toBe("image.png");
    const second = await put(2, "image.png");
    expect(second.filename).toBe(`image-${second.id}.png`);
  });

  it("encodes the final name into the url segment", async () => {
    const parens = await put(2, "shot (1).png");
    expect(parens.filename).toBe("shot (1).png");
    expect(parens.url).toContain("/download/shot%20%281%29.png");

    const clashing = await put(2, "shot (1).png");
    expect(clashing.filename).toBe(`shot (1)-${clashing.id}.png`);
    expect(clashing.url).toContain(
      `/download/shot%20%281%29-${clashing.id}.png`,
    );
  });

  it("lists every name on the card exactly once", async () => {
    const list = await json(
      await t.app.request(`/api/projects/${slug}/attachments?issue_number=1`, {
        headers: { cookie },
      }),
    );
    const folded = list.map((one: { filename: string }) =>
      one.filename.toLowerCase(),
    );
    expect(folded.length).toBeGreaterThan(1);
    expect(new Set(folded).size).toBe(folded.length);
  });

  it("records the stored name on the timeline event, not the asked-for one", async () => {
    const clashing = await put(1, "foo.png");
    const timeline = await json(
      await t.app.request(`/api/projects/${slug}/issues/1/timeline?limit=100`, {
        headers: { cookie },
      }),
    );
    const entry = timeline.items.find(
      (one: {
        event_type?: string;
        payload?: { attachment?: { id: number; filename: string } };
      }) =>
        one.event_type === "attachment_added" &&
        one.payload?.attachment?.id === clashing.id,
    );
    expect(entry?.payload?.attachment?.filename).toBe(clashing.filename);
  });

  it("puts the suffix before a compound extension", async () => {
    const first = await put(2, "rn178-bench.tar.gz");
    expect(first.filename).toBe("rn178-bench.tar.gz");
    const second = await put(2, "rn178-bench.tar.gz");
    expect(second.filename).toBe(`rn178-bench-${second.id}.tar.gz`);
    expect(second.url).toContain(`/download/rn178-bench-${second.id}.tar.gz`);
  });
});

describe("direct uploads (fs backend)", () => {
  let t: TestApp;
  let cookie: string;
  const slug = "attach-fs-direct";

  beforeAll(async () => {
    t = await makeTestApp("shared");
    cookie = await t.login();
    const headers = { "content-type": "application/json", cookie };
    await t.app.request("/api/projects", {
      method: "POST",
      headers,
      body: JSON.stringify({ slug, name: "FS Direct" }),
    });
    await t.app.request(`/api/projects/${slug}/issues`, {
      method: "POST",
      headers,
      body: JSON.stringify({ title: "no direct here" }),
    });
  });

  afterAll(async () => {
    await t.cleanup();
  });

  it("advertises unavailability with the dedicated 409 code", async () => {
    const res = await t.app.request(
      `/api/projects/${slug}/attachments/direct-uploads`,
      {
        method: "POST",
        headers: { "content-type": "application/json", cookie },
        body: JSON.stringify({
          issue_number: 1,
          filename: "f.txt",
          content_type: "text/plain",
          size: 10,
        }),
      },
    );
    expect(res.status).toBe(409);
    expect((await json(res)).error.code).toBe("direct_upload_unavailable");

    const complete = await t.app.request(
      `/api/projects/${slug}/attachments/direct-uploads/1/complete`,
      { method: "POST", headers: { cookie } },
    );
    expect(complete.status).toBe(409);
    expect((await json(complete)).error.code).toBe("direct_upload_unavailable");
  });

  // The size gate answers before the backend gate: a 409 would send the
  // client into the multipart fallback with a file no path will accept.
  it("rejects an oversize declaration instead of advertising fallback", async () => {
    const res = await t.app.request(
      `/api/projects/${slug}/attachments/direct-uploads`,
      {
        method: "POST",
        headers: { "content-type": "application/json", cookie },
        body: JSON.stringify({
          issue_number: 1,
          filename: "huge.bin",
          content_type: "application/octet-stream",
          size: 21 * 1024 * 1024,
        }),
      },
    );
    expect(res.status).toBe(422);
    expect((await json(res)).error.code).toBe("validation_failed");
  });
});

describe("attachments (s3 backend)", () => {
  let fake: FakeS3;
  let t: TestApp;
  let cookie: string;
  const slug = "attach-s3";
  const headers = () => ({ "content-type": "application/json", cookie });

  beforeAll(async () => {
    fake = await startFakeS3();
    t = await makeTestApp("dedicated", { s3: { endpoint: fake.url } });
    cookie = await t.login();
    await t.app.request("/api/projects", {
      method: "POST",
      headers: headers(),
      body: JSON.stringify({ slug, name: "Attach S3" }),
    });
    await t.app.request(`/api/projects/${slug}/issues`, {
      method: "POST",
      headers: headers(),
      body: JSON.stringify({ title: "s3 files" }),
    });
  });

  afterAll(async () => {
    await t.cleanup();
    await fake.close();
  });

  function multipartUpload(
    name: string,
    content: string | Uint8Array<ArrayBuffer>,
    type = "text/plain",
  ) {
    const form = new FormData();
    form.set("file", new File([content], name, { type }));
    form.set("issue_number", "1");
    return t.app.request(`/api/projects/${slug}/attachments`, {
      method: "POST",
      headers: { cookie },
      body: form,
    });
  }

  function requestDirect(body: Record<string, unknown>) {
    return t.app.request(`/api/projects/${slug}/attachments/direct-uploads`, {
      method: "POST",
      headers: headers(),
      body: JSON.stringify({ issue_number: 1, ...body }),
    });
  }

  function complete(uploadId: number, extra?: Record<string, string>) {
    return t.app.request(
      `/api/projects/${slug}/attachments/direct-uploads/${uploadId}/complete`,
      { method: "POST", headers: extra ?? { cookie } },
    );
  }

  /** The object key inside the fake bucket, from a presigned URL. */
  function keyOf(ticketUrl: string): string {
    return new URL(ticketUrl).pathname.replace(`/${fake.bucket}/`, "");
  }

  it("proxies multipart uploads into the bucket", async () => {
    const res = await multipartUpload("proxied.txt", "via server");
    expect(res.status).toBe(201);
    const attachment = await json(res);
    const stored = [...fake.objects.values()].some(
      (b) => b.toString() === "via server",
    );
    expect(stored).toBe(true);
    expect(attachment.url).toContain("/download/");
  });

  it("302s downloads to a presigned URL that actually works", async () => {
    const attachment = await json(
      await multipartUpload("redirected.txt", "presigned bytes"),
    );
    // 1000 s into the 8-hour window holding the real now, so the session
    // minted above is still good.
    const start = Math.floor(Date.now() / 1000 / 28_800) * 28_800;
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime((start + 1000) * 1000);
    try {
      for (const url of [
        attachment.url,
        attachment.url.replace(/\/download\/.*$/, "/download"),
      ]) {
        const res = await t.app.request(url, { headers: { cookie } });
        expect(res.status).toBe(302);
        expect(res.headers.get("cache-control")).toBe("private, max-age=27800");
        expect(res.headers.get("cross-origin-resource-policy")).toBe(
          "same-origin",
        );
        const location = res.headers.get("location") as string;
        const parsed = new URL(location);
        expect(parsed.searchParams.get("X-Amz-Signature")).toBeTruthy();
        expect(
          parsed.searchParams.get("response-content-disposition"),
        ).toContain("redirected.txt");
        expect(parsed.searchParams.get("response-content-type")).toBe(
          "text/plain; charset=utf-8",
        );
        // A browser caches the redirect by its own URL and the bytes by the
        // target's; asking again in the window must land on the same target.
        const again = await t.app.request(url, { headers: { cookie } });
        expect(again.headers.get("location")).toBe(location);
        // The fake verifies SigV4 for real — a 200 proves the redirect target.
        const followed = await fetch(location);
        expect(followed.status).toBe(200);
        expect(followed.headers.get("cache-control")).toBe(
          "private, max-age=28800, immutable",
        );
        expect(await followed.text()).toBe("presigned bytes");
      }
    } finally {
      vi.useRealTimers();
    }
  });

  // The presign is the only place the type policy can be enforced on this
  // backend — the store's own headers are the stored ones plus the few
  // response-* overrides S3 replays, so a script type here would come back
  // from the store as one.
  it("presigns a js attachment as text/plain, and the store replays it", async () => {
    const attachment = await json(
      await multipartUpload("evil.js", "alert(1)", "text/javascript"),
    );
    const res = await t.app.request(attachment.url, { headers: { cookie } });
    expect(res.status).toBe(302);
    const location = res.headers.get("location") as string;
    expect(new URL(location).searchParams.get("response-content-type")).toBe(
      "text/plain; charset=utf-8",
    );

    const followed = await fetch(location);
    expect(followed.status).toBe(200);
    expect(followed.headers.get("content-type")).toBe(
      "text/plain; charset=utf-8",
    );
    expect(await followed.text()).toBe("alert(1)");
  });

  it("presigns a png as an image and serves its bytes", async () => {
    const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a]);
    const attachment = await json(
      await multipartUpload("shot.png", bytes, "image/png"),
    );
    const res = await t.app.request(attachment.url, { headers: { cookie } });
    expect(res.status).toBe(302);
    const location = res.headers.get("location") as string;
    expect(new URL(location).searchParams.get("response-content-type")).toBe(
      "image/png",
    );

    const followed = await fetch(location);
    expect(followed.status).toBe(200);
    expect(followed.headers.get("content-type")).toBe("image/png");
    expect(new Uint8Array(await followed.arrayBuffer())).toEqual(bytes);
  });

  // The direct-upload ticket is the one path that can store a hostile type:
  // DirectUploadRequest.content_type is an unvalidated z.string(), while the
  // multipart route's File normalises an illegal type to "". Today this row
  // 500s on the fs backend and puts a raw CRLF into a presign parameter here.
  it("normalises a CRLF content_type declared on the ticket", async () => {
    const body = "hostile type";
    const ticket = await json(
      await requestDirect({
        filename: "hostile.txt",
        content_type: "text/plain\r\nX-Evil: 1",
        size: body.length,
      }),
    );
    const put = await fetch(ticket.url, { method: "PUT", body });
    expect(put.status).toBe(200);

    const attachment = await json(await complete(ticket.upload_id));
    const res = await t.app.request(attachment.url, { headers: { cookie } });
    expect(res.status).toBe(302);
    const location = res.headers.get("location") as string;
    expect(new URL(location).searchParams.get("response-content-type")).toBe(
      "application/octet-stream",
    );

    const followed = await fetch(location);
    expect(followed.status).toBe(200);
    expect(followed.headers.get("content-type")).toBe(
      "application/octet-stream",
    );
    expect(await followed.text()).toBe(body);
  });

  // The store decodes this parameter and replays it as the response header,
  // so a raw UTF-8 name here would land in a header on the far side (T-147).
  it("presigns a non-ASCII name as RFC 6266 parameters (T-147)", async () => {
    const attachment = await json(
      await multipartUpload("e2e-验收留证.txt", "presigned unicode"),
    );
    const res = await t.app.request(attachment.url, { headers: { cookie } });
    expect(res.status).toBe(302);
    const location = res.headers.get("location") as string;
    const expected =
      'attachment; filename="e2e-____.txt"; ' +
      "filename*=UTF-8''e2e-%E9%AA%8C%E6%94%B6%E7%95%99%E8%AF%81.txt";
    expect(
      new URL(location).searchParams.get("response-content-disposition"),
    ).toBe(expected);

    const followed = await fetch(location);
    expect(followed.status).toBe(200);
    expect(followed.headers.get("content-disposition")).toBe(expected);
    expect(await followed.text()).toBe("presigned unicode");
  });

  // HTML: any other type's /view goes to the store (T-934).
  it("keeps the view route server-streamed with the CSP sandbox", async () => {
    const attachment = await json(
      await multipartUpload("page.html", "<b>inline</b>", "text/html"),
    );
    const view = await t.app.request(
      attachment.url.replace("/download/", "/view/"),
      { headers: { cookie } },
    );
    expect(view.status).toBe(200);
    expect(await view.text()).toBe("<b>inline</b>");
    expect(view.headers.get("content-security-policy")).toBe(FENCED);
  });

  it("serves a range of the view route from a ranged GetObject (T-806)", async () => {
    // HTML, which the server still streams: any other type's /view is a
    // redirect, and the store answers the range itself (T-934).
    const attachment = await json(
      await multipartUpload("ranged.html", "0123456789abcdef", "text/html"),
    );
    const view = await t.app.request(
      attachment.url.replace("/download/", "/view/"),
      { headers: { cookie, range: "bytes=0-9" } },
    );
    expect(view.status).toBe(206);
    expect(view.headers.get("content-range")).toBe("bytes 0-9/16");
    expect(view.headers.get("content-length")).toBe("10");
    expect(view.headers.get("accept-ranges")).toBe("bytes");
    expect(await view.text()).toBe("0123456789");
    expect(fake.requests.at(-1)).toMatchObject({
      method: "GET",
      range: "bytes=0-9",
    });
  });

  // T-933 asked this of /view; since T-934 the server streams /raw here and
  // sends /view to the store.
  it("lets a browser keep a streamed /raw for the window (T-933)", async () => {
    const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a]);
    const attachment = await json(
      await multipartUpload("kept.png", bytes, "image/png"),
    );
    const raw = attachment.url.replace("/download/", "/raw/");
    const first = await t.app.request(raw, { headers: { cookie } });
    expect(first.status).toBe(200);
    expect(new Uint8Array(await first.arrayBuffer())).toEqual(bytes);
    expect(first.headers.get("cache-control")).toBe("private, max-age=28800");
    const etag = first.headers.get("etag") ?? "";
    expect(etag).toMatch(/^"[A-Za-z0-9_-]{43}"$/);

    const asked = fake.requests.length;
    const again = await t.app.request(raw, {
      headers: { cookie, "if-none-match": etag },
    });
    expect(again.status).toBe(304);
    expect(fake.requests.length).toBe(asked);
  });

  describe("/view and /raw (T-934)", () => {
    const named = (url: string, variant: string) =>
      url.replace("/download/", `/${variant}/`);
    const bare = (url: string, variant: string) =>
      url.replace(/\/download\/.*$/, `/${variant}`);

    it("302s an image's /view to a presigned URL that serves it inline", async () => {
      const bytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a]);
      const attachment = await json(
        await multipartUpload("inline.png", bytes, "image/png"),
      );
      await inAlignedWindow(async () => {
        const download = await t.app.request(attachment.url, {
          headers: { cookie },
        });
        expect(download.status).toBe(302);
        for (const url of [
          named(attachment.url, "view"),
          bare(attachment.url, "view"),
        ]) {
          const res = await t.app.request(url, { headers: { cookie } });
          expect(res.status, url).toBe(302);
          expect(res.headers.get("cache-control")).toBe(
            "private, max-age=27800",
          );
          expect(res.headers.get("cross-origin-resource-policy")).toBe(
            "same-origin",
          );
          const location = res.headers.get("location") as string;
          const params = new URL(location).searchParams;
          expect(params.get("X-Amz-Signature")).toBeTruthy();
          expect(params.get("response-content-disposition")).toBe(
            'inline; filename="inline.png"',
          );
          expect(params.get("response-content-type")).toBe("image/png");
          expect(location).not.toBe(download.headers.get("location"));
          const again = await t.app.request(url, { headers: { cookie } });
          expect(again.headers.get("location")).toBe(location);

          const followed = await fetch(location);
          expect(followed.status).toBe(200);
          expect(followed.headers.get("content-disposition")).toBe(
            'inline; filename="inline.png"',
          );
          expect(followed.headers.get("cache-control")).toBe(
            "private, max-age=28800, immutable",
          );
          expect(new Uint8Array(await followed.arrayBuffer())).toEqual(bytes);
        }
      });
    });

    it.each([
      ["paper.pdf", "application/pdf", "application/pdf"],
      ["notes.txt", "text/plain", "text/plain; charset=utf-8"],
      ["data.json", "application/json", "application/json"],
    ])(
      "302s the /view of %s (%s) to a link typed %s",
      async (name, type, served) => {
        const attachment = await json(
          await multipartUpload(name, "content", type),
        );
        const res = await t.app.request(named(attachment.url, "view"), {
          headers: { cookie },
        });
        expect(res.status).toBe(302);
        const location = new URL(res.headers.get("location") as string);
        expect(location.searchParams.get("response-content-type")).toBe(served);
      },
    );

    it("leaves a range of /view to the store", async () => {
      const attachment = await json(
        await multipartUpload(
          "ranged.png",
          new Uint8Array([1, 2, 3, 4, 5, 6]),
          "image/png",
        ),
      );
      const asked = fake.requests.length;
      const res = await t.app.request(named(attachment.url, "view"), {
        headers: { cookie, range: "bytes=0-3" },
      });
      expect(res.status).toBe(302);
      expect(fake.requests.length).toBe(asked);
    });

    it("keeps HTML on /view to a frame or todou's shell page", async () => {
      const attachment = await json(
        await multipartUpload("framed.html", "<b>framed</b>", "text/html"),
      );
      const view = named(attachment.url, "view");
      const framed = await t.app.request(view, {
        headers: { cookie, "sec-fetch-dest": "iframe" },
      });
      expect(framed.status).toBe(200);
      expect(framed.headers.get("location")).toBeNull();
      expect(await framed.text()).toBe("<b>framed</b>");
      expect(framed.headers.get("content-security-policy")).toBe(FENCED);
      const opened = await t.app.request(view, {
        headers: { cookie, "sec-fetch-dest": "document" },
      });
      expect(opened.status).toBe(302);
      expect(opened.headers.get("location")).toBe(
        `/projects/${slug}/attachments/${attachment.id}`,
      );
    });

    it("answers a /view nobody may read with 404, never a redirect", async () => {
      const attachment = await json(
        await multipartUpload(
          "private.png",
          new Uint8Array([1, 2, 3]),
          "image/png",
        ),
      );
      const view = named(attachment.url, "view");
      const outsider = await addUserWithToken(t.ctx, "outsider-934");
      const denied = await t.app.request(view, { headers: outsider.headers });
      expect(denied.status).toBe(404);
      expect(denied.headers.get("location")).toBeNull();

      const deleted = await t.app.request(
        `/api/projects/${slug}/attachments/${attachment.id}`,
        { method: "DELETE", headers: { cookie } },
      );
      expect(deleted.status).toBe(204);
      const gone = await t.app.request(view, { headers: { cookie } });
      expect(gone.status).toBe(404);
      expect(gone.headers.get("location")).toBeNull();
    });

    it("streams /raw from the server under a download's headers", async () => {
      const attachment = await json(
        await multipartUpload("read.txt", "read by a script"),
      );
      for (const url of [
        named(attachment.url, "raw"),
        bare(attachment.url, "raw"),
      ]) {
        const gets = fake.requests.length;
        const res = await t.app.request(url, { headers: { cookie } });
        expect(res.status, url).toBe(200);
        expect(await res.text()).toBe("read by a script");
        expect(fake.requests.length).toBe(gets + 1);
        expect(res.headers.get("content-type")).toBe(
          "text/plain; charset=utf-8",
        );
        expect(res.headers.get("content-disposition")).toMatch(/^attachment;/);
        expect(res.headers.get("x-content-type-options")).toBe("nosniff");
        expect(res.headers.get("cache-control")).toBe("private, max-age=28800");
        const etag = res.headers.get("etag") ?? "";
        expect(etag).toMatch(/^"[A-Za-z0-9_-]{43}"$/);

        const asked = fake.requests.length;
        const again = await t.app.request(url, {
          headers: { cookie, "if-none-match": etag },
        });
        expect(again.status).toBe(304);
        expect(fake.requests.length).toBe(asked);

        const part = await t.app.request(url, {
          headers: { cookie, range: "bytes=0-3" },
        });
        expect(part.status).toBe(206);
        expect(await part.text()).toBe("read");
      }
    });
  });

  it("completes the direct-upload handshake end to end", async () => {
    const body = "direct upload payload";
    const res = await requestDirect({
      filename: "direct.txt",
      content_type: "text/plain",
      size: body.length,
    });
    expect(res.status).toBe(201);
    const ticket = await json(res);
    expect(ticket.upload_id).toBeGreaterThan(0);
    expect(ticket.expires_at).toBeTruthy();

    const put = await fetch(ticket.url, { method: "PUT", body });
    expect(put.status).toBe(200);

    const done = await complete(ticket.upload_id);
    expect(done.status).toBe(201);
    const attachment = await json(done);
    expect(attachment.filename).toBe("direct.txt");
    expect(attachment.size).toBe(body.length);
    expect(attachment.url).toContain("/download/direct.txt");

    const list = await json(
      await t.app.request(`/api/projects/${slug}/attachments?issue_number=1`, {
        headers: { cookie },
      }),
    );
    expect(
      list.some((a: { filename: string }) => a.filename === "direct.txt"),
    ).toBe(true);

    const timeline = await json(
      await t.app.request(`/api/projects/${slug}/issues/1/timeline?limit=50`, {
        headers: { cookie },
      }),
    );
    expect(
      timeline.items.some(
        (i: { type: string; event_type?: string }) =>
          i.type === "event" && i.event_type === "attachment_added",
      ),
    ).toBe(true);
  });

  describe("image sizes (T-1022)", () => {
    async function rowOf(id: number) {
      const [project] = await t.ctx.router
        .system()
        .select()
        .from(projects)
        .where(eq(projects.slug, slug));
      const db = await t.ctx.router.forProject({
        id: project?.id as number,
        slug,
      });
      const [row] = await db
        .select()
        .from(attachments)
        .where(eq(attachments.id, id));
      return row;
    }

    async function putDirect(filename: string, type: string, body: Uint8Array) {
      const ticket = await json(
        await requestDirect({
          filename,
          content_type: type,
          size: body.byteLength,
        }),
      );
      const put = await fetch(ticket.url, {
        method: "PUT",
        body: new Uint8Array(body),
      });
      expect(put.status).toBe(200);
      return ticket.upload_id as number;
    }

    it("measures a direct upload from the start of the stored object", async () => {
      const large = new Uint8Array(400_000);
      large.set(PNG);
      const uploadId = await putDirect("direct.png", "image/png", large);
      fake.requests.length = 0;
      const done = await complete(uploadId);
      expect(done.status).toBe(201);
      const attachment = await json(done);
      expect(attachment.dimensions).toEqual({ width: 40, height: 24 });
      const gets = fake.requests.filter((r) => r.method === "GET");
      expect(gets).toEqual([
        {
          method: "GET",
          key: (await rowOf(attachment.id))?.storageKey,
          range: "bytes=0-262143",
        },
      ]);
    });

    it("does not read a direct upload that is no image", async () => {
      const uploadId = await putDirect("direct.bin", "application/zip", PNG);
      fake.requests.length = 0;
      const attachment = await json(await complete(uploadId));
      expect(attachment).not.toHaveProperty("dimensions");
      expect(fake.requests.some((r) => r.method === "GET")).toBe(false);
      expect((await rowOf(attachment.id))?.measured).toBe(true);
    });

    it("keeps an upload whose size could not be read, for the backfill", async () => {
      const uploadId = await putDirect("unread.png", "image/png", PNG);
      const getStream = vi
        .spyOn(t.ctx.storage, "getStream")
        .mockRejectedValue(new Error("store is away"));
      const logged = vi.spyOn(console, "error").mockImplementation(() => {});
      try {
        const done = await complete(uploadId);
        expect(done.status).toBe(201);
        const attachment = await json(done);
        expect(attachment.filename).toBe("unread.png");
        expect(attachment).not.toHaveProperty("dimensions");
        expect(getStream).toHaveBeenCalledOnce();
        expect(await rowOf(attachment.id)).toMatchObject({
          width: null,
          height: null,
          measured: false,
        });
      } finally {
        getStream.mockRestore();
        logged.mockRestore();
      }
    });
  });

  // The ticket's filename is a declaration; the name is settled at complete,
  // by the same rule the multipart path uses (T-269).
  it("renames a clashing name on the direct path too", async () => {
    const first = await json(await multipartUpload("shared.txt", "first"));
    expect(first.filename).toBe("shared.txt");

    const body = "second";
    const ticket = await json(
      await requestDirect({
        filename: "shared.txt",
        content_type: "text/plain",
        size: body.length,
      }),
    );
    const put = await fetch(ticket.url, { method: "PUT", body });
    expect(put.status).toBe(200);

    const attachment = await json(await complete(ticket.upload_id));
    expect(attachment.filename).toBe(`shared-${attachment.id}.txt`);
    expect(attachment.url).toContain(`/download/shared-${attachment.id}.txt`);

    // A replayed complete converges on the row, name included.
    const replay = await json(await complete(ticket.upload_id));
    expect(replay.filename).toBe(attachment.filename);
  });

  it("pins a client-supplied sha256 into the upload", async () => {
    const body = "hash pinned body";
    const digest = createHash("sha256").update(body).digest("base64");
    const ticket = await json(
      await requestDirect({
        filename: "pinned.txt",
        content_type: "text/plain",
        size: body.length,
        sha256: digest,
      }),
    );
    expect(ticket.headers["x-amz-checksum-sha256"]).toBe(digest);

    const tampered = await fetch(ticket.url, {
      method: "PUT",
      headers: ticket.headers,
      body: "hash PINNED body",
    });
    expect(tampered.status).toBe(400);

    const ok = await fetch(ticket.url, {
      method: "PUT",
      headers: ticket.headers,
      body,
    });
    expect(ok.status).toBe(200);
    expect((await complete(ticket.upload_id)).status).toBe(201);
  });

  it("rejects completion when the object never arrived", async () => {
    const ticket = await json(
      await requestDirect({
        filename: "ghost.txt",
        content_type: "text/plain",
        size: 5,
      }),
    );
    const res = await complete(ticket.upload_id);
    expect(res.status).toBe(409);
    const body = await json(res);
    expect(body.error.code).toBe("direct_upload_incomplete");
    expect(body.error.details.reason).toBe("missing");
  });

  it("rejects completion on size mismatch", async () => {
    const ticket = await json(
      await requestDirect({
        filename: "shrunk.txt",
        content_type: "text/plain",
        size: 100,
      }),
    );
    // Simulate an out-of-band write the signature layer would normally stop.
    fake.objects.set(keyOf(ticket.url), Buffer.from("tiny"));
    const res = await complete(ticket.upload_id);
    expect(res.status).toBe(409);
    expect((await json(res)).error.details.reason).toBe("size_mismatch");
  });

  it("replays completion idempotently", async () => {
    const body = "replayed";
    const ticket = await json(
      await requestDirect({
        filename: "replay.txt",
        content_type: "text/plain",
        size: body.length,
      }),
    );
    await fetch(ticket.url, { method: "PUT", body });
    const first = await json(await complete(ticket.upload_id));
    const again = await complete(ticket.upload_id);
    expect(again.status).toBe(201);
    expect((await json(again)).id).toBe(first.id);
  });

  it("only the requesting uploader may complete", async () => {
    const other = await addUserWithToken(t.ctx, "other-writer");
    await t.app.request(`/api/projects/${slug}/members/${other.user.id}`, {
      method: "PUT",
      headers: headers(),
      body: JSON.stringify({ role: "writer" }),
    });
    const body = "not yours";
    const ticket = await json(
      await requestDirect({
        filename: "mine.txt",
        content_type: "text/plain",
        size: body.length,
      }),
    );
    await fetch(ticket.url, { method: "PUT", body });
    // The same answer as an id nobody used: the ticket was the uploader's.
    const res = await complete(ticket.upload_id, other.headers);
    expect(res.status).toBe(404);
    expect(await res.text()).toBe(
      await (await complete(999_999, other.headers)).text(),
    );
    expect((await complete(ticket.upload_id)).status).toBe(201);
  });

  it("404s an unknown upload id", async () => {
    expect((await complete(999_999)).status).toBe(404);
  });

  it("carries a draft ticket through to a draft attachment (T-568)", async () => {
    const body = "drafted directly";
    const ticket = await json(
      await requestDirect({
        filename: "direct-draft.txt",
        content_type: "text/plain",
        size: body.length,
        draft: true,
      }),
    );
    await fetch(ticket.url, { method: "PUT", body });
    const done = await complete(ticket.upload_id);
    expect(done.status).toBe(201);
    const attachment = await json(done);

    const list = await json(
      await t.app.request(`/api/projects/${slug}/attachments?issue_number=1`, {
        headers: { cookie },
      }),
    );
    expect(list.map((a: { id: number }) => a.id)).not.toContain(attachment.id);
  });

  it("carries a draft ticket without a card to the card that links it", async () => {
    const body = "drafted before the card";
    const ticket = await json(
      await requestDirect({
        issue_number: undefined,
        filename: "before-card.txt",
        content_type: "text/plain",
        size: body.length,
        draft: true,
      }),
    );
    await fetch(ticket.url, { method: "PUT", body });
    const done = await complete(ticket.upload_id);
    expect(done.status).toBe(201);
    const attachment = await json(done);

    const issue = await json(
      await t.app.request(`/api/projects/${slug}/issues`, {
        method: "POST",
        headers: headers(),
        body: JSON.stringify({
          title: "born with a file",
          body: `[before-card.txt](${attachment.url})`,
        }),
      }),
    );
    const list = await json(
      await t.app.request(
        `/api/projects/${slug}/attachments?issue_number=${issue.number}`,
        { headers: { cookie } },
      ),
    );
    expect(list.map((a: { id: number }) => a.id)).toEqual([attachment.id]);
  });

  it("refuses a ticket without a card unless it is a draft", async () => {
    const res = await requestDirect({
      issue_number: undefined,
      filename: "no-card.txt",
      content_type: "text/plain",
      size: 4,
    });
    expect(res.status).toBe(422);
  });

  it("drops a project's uncompleted tickets without a card with the project", async () => {
    const gone = "attach-s3-gone";
    await t.app.request("/api/projects", {
      method: "POST",
      headers: headers(),
      body: JSON.stringify({ slug: gone, name: "Gone" }),
    });
    const project = (
      await t.ctx.router
        .system()
        .select()
        .from(projects)
        .where(eq(projects.slug, gone))
    )[0];
    if (!project) throw new Error("project row missing");
    const ticket = await t.app.request(
      `/api/projects/${gone}/attachments/direct-uploads`,
      {
        method: "POST",
        headers: headers(),
        body: JSON.stringify({
          filename: "never-sent.txt",
          content_type: "text/plain",
          size: 4,
          draft: true,
        }),
      },
    );
    expect(ticket.status).toBe(201);

    const deleted = await t.app.request(`/api/projects/${gone}`, {
      method: "DELETE",
      headers: headers(),
    });
    expect(deleted.status).toBe(204);
    const db = await t.ctx.router.forProject({
      id: project.id,
      slug: gone,
      database_url: project.databaseUrl,
    });
    const left = await db
      .select()
      .from(pendingUploads)
      .where(eq(pendingUploads.projectId, project.id));
    expect(left).toEqual([]);
  });

  it("deletes the object from the bucket with the attachment (T-567)", async () => {
    const attachment = await json(await multipartUpload("doomed.txt", "bye"));
    const key = [...fake.objects.entries()].find(
      ([, b]) => b.toString() === "bye",
    )?.[0];
    expect(key).toBeDefined();
    const res = await t.app.request(
      `/api/projects/${slug}/attachments/${attachment.id}`,
      { method: "DELETE", headers: { cookie } },
    );
    expect(res.status).toBe(204);
    expect(fake.objects.has(key as string)).toBe(false);
  });

  // The reaper deletes an uncompleted upload's object a day past expiry; a
  // complete arriving that late could otherwise register an attachment whose
  // bytes are being deleted under it (T-569).
  it("refuses to complete a ticket long past its expiry", async () => {
    const body = "too late";
    const ticket = await json(
      await requestDirect({
        filename: "late.txt",
        content_type: "text/plain",
        size: body.length,
      }),
    );
    await fetch(ticket.url, { method: "PUT", body });
    const project = (
      await t.ctx.router
        .system()
        .select()
        .from(projects)
        .where(eq(projects.slug, slug))
    )[0];
    if (!project) throw new Error("project row missing");
    const db = await t.ctx.router.forProject({
      id: project.id,
      slug,
      database_url: project.databaseUrl,
    });
    await db
      .update(pendingUploads)
      .set({ expiresAt: new Date(Date.now() - 2 * 3600 * 1000) })
      .where(eq(pendingUploads.id, ticket.upload_id));

    const res = await complete(ticket.upload_id);
    expect(res.status).toBe(409);
    expect((await json(res)).error.details).toEqual({ reason: "expired" });
  });

  async function downloadText(url: string): Promise<string> {
    const res = await t.app.request(url, { headers: { cookie } });
    expect(res.status).toBe(302);
    return (await fetch(res.headers.get("location") as string)).text();
  }

  // The ticket outlives the complete by most of an hour, and without a
  // sha256 it pins only the length (T-653).
  it("keeps a completed attachment's bytes when its ticket is replayed", async () => {
    const body = "approved content";
    const ticket = await json(
      await requestDirect({
        filename: "approved.txt",
        content_type: "text/plain",
        size: body.length,
      }),
    );
    expect((await fetch(ticket.url, { method: "PUT", body })).status).toBe(200);
    const attachment = await json(await complete(ticket.upload_id));
    expect(await downloadText(attachment.url)).toBe(body);

    const swapped = "SWAPPED content!";
    expect(swapped.length).toBe(body.length);
    await fetch(ticket.url, { method: "PUT", body: swapped });

    expect(await downloadText(attachment.url)).toBe(body);
    // A replayed complete still answers with the same file, unchanged.
    const again = await json(await complete(ticket.upload_id));
    expect(again.id).toBe(attachment.id);
    expect(await downloadText(attachment.url)).toBe(body);
  });

  it("does not leave the uploaded object behind once complete copied it", async () => {
    const body = "copied away";
    const ticket = await json(
      await requestDirect({
        filename: "copied.txt",
        content_type: "text/plain",
        size: body.length,
      }),
    );
    await fetch(ticket.url, { method: "PUT", body });
    const attachment = await json(await complete(ticket.upload_id));
    expect(fake.objects.has(keyOf(ticket.url))).toBe(false);
    expect(
      [...fake.objects.values()].filter((b) => b.toString() === body),
    ).toHaveLength(1);
    expect(await downloadText(attachment.url)).toBe(body);
  });

  it("settles two concurrent completes on one attachment and one object", async () => {
    const body = "raced complete";
    const ticket = await json(
      await requestDirect({
        filename: "raced.txt",
        content_type: "text/plain",
        size: body.length,
      }),
    );
    await fetch(ticket.url, { method: "PUT", body });
    const [a, b] = await Promise.all([
      complete(ticket.upload_id),
      complete(ticket.upload_id),
    ]);
    expect(a.status).toBe(201);
    expect(b.status).toBe(201);
    const [first, second] = [await json(a), await json(b)];
    expect(second.id).toBe(first.id);
    expect(
      [...fake.objects.values()].filter((x) => x.toString() === body),
    ).toHaveLength(1);
    expect(await downloadText(first.url)).toBe(body);
  });

  it("enforces the size cap at request time", async () => {
    const res = await requestDirect({
      filename: "huge.bin",
      content_type: "application/octet-stream",
      size: 21 * 1024 * 1024,
    });
    expect(res.status).toBe(422);
  });
});

describe("attachments (s3 backend, presign alignment off)", () => {
  let fake: FakeS3;
  let t: TestApp;
  let cookie: string;
  const slug = "attach-s3-unaligned";

  beforeAll(async () => {
    fake = await startFakeS3();
    t = await makeTestApp("dedicated", {
      s3: { endpoint: fake.url, presignAlignSeconds: 0 },
    });
    cookie = await t.login();
    const headers = { "content-type": "application/json", cookie };
    await t.app.request("/api/projects", {
      method: "POST",
      headers,
      body: JSON.stringify({ slug, name: "Attach S3 unaligned" }),
    });
    await t.app.request(`/api/projects/${slug}/issues`, {
      method: "POST",
      headers,
      body: JSON.stringify({ title: "s3 files" }),
    });
  });

  afterAll(async () => {
    await t.cleanup();
    await fake.close();
  });

  // Signed at the current second, the target changes every second: a cached
  // redirect would only ever point at a link nobody hands out any more.
  it("keeps the redirect out of every cache", async () => {
    const form = new FormData();
    form.set(
      "file",
      new File(["unaligned"], "now.txt", { type: "text/plain" }),
    );
    form.set("issue_number", "1");
    const attachment = await json(
      await t.app.request(`/api/projects/${slug}/attachments`, {
        method: "POST",
        headers: { cookie },
        body: form,
      }),
    );
    const res = await t.app.request(attachment.url, { headers: { cookie } });
    expect(res.status).toBe(302);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const followed = await fetch(res.headers.get("location") as string);
    expect(followed.status).toBe(200);
    expect(followed.headers.get("cache-control")).toBeNull();
    expect(await followed.text()).toBe("unaligned");
  });

  it("keeps a /view redirect out of every cache too (T-934)", async () => {
    const form = new FormData();
    form.set(
      "file",
      new File([new Uint8Array([1, 2, 3])], "now.png", { type: "image/png" }),
    );
    form.set("issue_number", "1");
    const attachment = await json(
      await t.app.request(`/api/projects/${slug}/attachments`, {
        method: "POST",
        headers: { cookie },
        body: form,
      }),
    );
    const res = await t.app.request(
      attachment.url.replace("/download/", "/view/"),
      { headers: { cookie } },
    );
    expect(res.status).toBe(302);
    expect(res.headers.get("cache-control")).toBe("no-store");
  });

  // With no window to keep a file for, a streamed file is stored but asked
  // about every time: access is checked on each use, the bytes travel once.
  // T-933 asked this of /view, which since T-934 goes to the store here.
  it("has the browser ask before it reuses a streamed /raw (T-933)", async () => {
    const form = new FormData();
    form.set("file", new File(["asked"], "asked.txt", { type: "text/plain" }));
    form.set("issue_number", "1");
    const attachment = await json(
      await t.app.request(`/api/projects/${slug}/attachments`, {
        method: "POST",
        headers: { cookie },
        body: form,
      }),
    );
    const raw = attachment.url.replace("/download/", "/raw/");
    const first = await t.app.request(raw, { headers: { cookie } });
    expect(first.status).toBe(200);
    expect(await first.text()).toBe("asked");
    expect(first.headers.get("cache-control")).toBe("private, no-cache");
    const etag = first.headers.get("etag") ?? "";
    expect(etag).toMatch(/^"[A-Za-z0-9_-]{43}"$/);
    const again = await t.app.request(raw, {
      headers: { cookie, "if-none-match": etag },
    });
    expect(again.status).toBe(304);
  });
});

describe("attachments (s3 backend, browser_cors on) (T-934)", () => {
  let fake: FakeS3;
  let t: TestApp;
  let cookie: string;
  const slug = "attach-s3-cors";

  beforeAll(async () => {
    fake = await startFakeS3();
    t = await makeTestApp("dedicated", {
      s3: { endpoint: fake.url, browserCors: true },
    });
    cookie = await t.login();
    const headers = { "content-type": "application/json", cookie };
    await t.app.request("/api/projects", {
      method: "POST",
      headers,
      body: JSON.stringify({ slug, name: "Attach S3 CORS" }),
    });
    await t.app.request(`/api/projects/${slug}/issues`, {
      method: "POST",
      headers,
      body: JSON.stringify({ title: "s3 files" }),
    });
  });

  afterAll(async () => {
    await t.cleanup();
    await fake.close();
  });

  // A link of its own: an <img> or a download keeps the store's answer to a
  // request without Origin, and a store that sends no `Vary: Origin` would
  // have that copy, CORS headers missing, handed to a script's read.
  it("302s /raw to a link no image, download or tab asks for", async () => {
    const form = new FormData();
    form.set(
      "file",
      new File(["read from the store"], "cors.txt", { type: "text/plain" }),
    );
    form.set("issue_number", "1");
    const attachment = await json(
      await t.app.request(`/api/projects/${slug}/attachments`, {
        method: "POST",
        headers: { cookie },
        body: form,
      }),
    );
    await inAlignedWindow(async () => {
      const raw = await t.app.request(
        attachment.url.replace("/download/", "/raw/"),
        { headers: { cookie } },
      );
      expect(raw.status).toBe(302);
      expect(raw.headers.get("cache-control")).toBe("private, max-age=27800");
      expect(raw.headers.get("cross-origin-resource-policy")).toBe(
        "same-origin",
      );
      const location = raw.headers.get("location") as string;
      const params = new URL(location).searchParams;
      expect(params.get("response-content-disposition")).toBeNull();
      expect(params.get("response-content-type")).toBe(
        "text/plain; charset=utf-8",
      );

      const download = await t.app.request(attachment.url, {
        headers: { cookie },
      });
      const view = await t.app.request(
        attachment.url.replace("/download/", "/view/"),
        { headers: { cookie } },
      );
      expect(download.status).toBe(302);
      expect(view.status).toBe(302);
      expect(download.headers.get("location")).not.toBe(location);
      expect(view.headers.get("location")).not.toBe(location);

      const followed = await fetch(location);
      expect(followed.status).toBe(200);
      expect(await followed.text()).toBe("read from the store");
    });
  });
});

/**
 * T-652: a file a browser draws as a page of its own is handed over only to a
 * frame or a script. A link — all an attacker can send — opens a document,
 * and a document gets todou's shell page instead, which frames the file under
 * a bar of todou's own.
 */
describe("frame-only types on /view (T-652)", () => {
  let t: TestApp;
  let cookie: string;
  let projectId = 0;
  const slug = "frames";
  const other = "frames-b";
  const renamed = "frames-renamed";

  const FRAME_ONLY: Array<[name: string, type: string, body: string]> = [
    ["page.html", "text/html", "<form><input name=password></form>"],
    [
      "page.xhtml",
      "application/xhtml+xml",
      '<html xmlns="http://www.w3.org/1999/xhtml"><form/></html>',
    ],
    ["data.xml", "application/xml", "<root><a/></root>"],
    ["feed.xml", "text/xml", "<feed/>"],
    [
      "logo.svg",
      "image/svg+xml",
      '<svg xmlns="http://www.w3.org/2000/svg"><script>1</script></svg>',
    ],
  ];
  const [HTML_NAME, HTML_TYPE, HTML_BODY] = FRAME_ONLY[0] as [
    string,
    string,
    string,
  ];

  const jsonType = { "content-type": "application/json" };
  const fromPeer = (remoteAddress: string) => ({
    incoming: { socket: { remoteAddress } },
  });

  /** The headers of one: its session cookie has a name of its own there. */
  async function signedInOverHttps(): Promise<Record<string, string>> {
    const https = { "x-forwarded-proto": "https" };
    const res = await t.app.request(
      "/api/auth/login",
      { method: "POST", headers: https },
      fromPeer("127.0.0.1"),
    );
    const cookie = res.headers.get("set-cookie")?.split(";")[0] ?? "";
    return { ...https, cookie };
  }

  async function upload(
    project: string,
    name: string,
    type: string,
    body: string,
    issue = 1,
  ): Promise<{ id: number; url: string }> {
    const form = new FormData();
    form.set("file", new File([body], name, { type }));
    form.set("issue_number", String(issue));
    const res = await t.app.request(`/api/projects/${project}/attachments`, {
      method: "POST",
      headers: { cookie },
      body: form,
    });
    expect(res.status).toBe(201);
    return json(res);
  }

  const viewOf = (url: string) => url.replace(/\/download\/.*$/, "/view");
  const view = (
    url: string,
    dest: string | null,
    init: { method?: string; headers?: Record<string, string> } = {},
    env?: unknown,
  ) =>
    t.app.request(
      url,
      {
        method: init.method ?? "GET",
        headers: {
          cookie,
          ...(dest === null ? {} : { "sec-fetch-dest": dest }),
          ...init.headers,
        },
      },
      env,
    );

  const expectGuarded = (res: Response) => {
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.headers.get("vary") ?? "").toMatch(/(^|,)\s*Sec-Fetch-Dest/i);
    // No validator either: nothing may be revalidated into a 304 (T-933).
    expect(res.headers.get("etag")).toBeNull();
  };

  beforeAll(async () => {
    t = await makeTestApp("shared");
    cookie = await t.login();
    for (const s of [slug, other, renamed]) {
      const res = await t.app.request("/api/projects", {
        method: "POST",
        headers: { cookie, ...jsonType },
        body: JSON.stringify({ slug: s, name: s }),
      });
      expect(res.status).toBe(201);
      if (s === slug) projectId = (await json(res)).id;
      await t.app.request(`/api/projects/${s}/issues`, {
        method: "POST",
        headers: { cookie, ...jsonType },
        body: JSON.stringify({ title: "with files" }),
      });
    }
  });

  afterAll(async () => {
    await t.cleanup();
  });

  it.each(FRAME_ONLY)(
    "hands %s (%s) to a frame or a fetch, byte for byte",
    async (name, type, body) => {
      const file = await upload(slug, name, type, body);
      for (const dest of ["iframe", "frame", "empty"]) {
        const res = await view(`${viewOf(file.url)}/${name}`, dest);
        expect(res.status).toBe(200);
        expect(await res.text()).toBe(body);
        expect(res.headers.get("content-security-policy")).toBe(FENCED);
        expectGuarded(res);
      }
    },
  );

  describe("a page's network (T-1021)", () => {
    const asked = async (
      url: string,
      headers: Record<string, string>,
      env?: unknown,
    ) => {
      const res = await view(url, "iframe", { headers }, env);
      expect(res.status).toBe(200);
      expect(res.headers.get("referrer-policy")).toBe("no-referrer");
      return {
        policy: res.headers.get("content-security-policy"),
        allowlist: res.headers.get("connection-allowlist"),
        prefetch: res.headers.get("x-dns-prefetch-control"),
      };
    };
    // The page's own address, which it reloads itself from (T-1082).
    const closed = (file: { url: string }) => ({
      policy: FENCED,
      allowlist: `("http://localhost${viewOf(file.url)}*")`,
      prefetch: "off",
    });
    const open = { policy: OPENED, allowlist: null, prefetch: null };

    it.each(FRAME_ONLY)("is closed for %s (%s)", async (name, type, body) => {
      const file = await upload(slug, name, type, body);
      expect(await asked(viewOf(file.url), {})).toEqual(closed(file));
    });

    const PASS = "0123456789abcdef".repeat(2);
    const left = (name: string, over = cookie) => ({
      cookie: `${over}; ${name}=1`,
    });
    const BARE = NETWORK_PASS_COOKIE + PASS;
    const HOST = `__Host-${BARE}`;
    /** What the page around the frame is asked to do instead (T-1082). */
    const expectHandedOver = async (
      url: string,
      headers: Record<string, string>,
      env?: unknown,
    ) => {
      const res = await view(url, "iframe", { headers }, env);
      expect(res.status).toBe(200);
      expect(await res.text()).toContain(FRAME_RELOAD);
      expect(res.headers.get("content-security-policy")).toContain(
        "default-src 'none'",
      );
      expect(res.headers.get("set-cookie")).toBeNull();
    };

    it("opens for a pass that todou's page left, and spends it (T-1086)", async () => {
      const file = await upload(slug, HTML_NAME, HTML_TYPE, HTML_BODY);
      for (const url of [viewOf(file.url), `${viewOf(file.url)}/a.html`]) {
        const to = `${url}?${NETWORK_PARAM}=${PASS}`;
        for (const [name, clears] of [
          [BARE, `${BARE}=; Max-Age=0; Path=/`],
          [HOST, `${HOST}=; Max-Age=0; Path=/; Secure`],
        ] as const) {
          expect(await asked(to, left(name))).toEqual(open);
          const res = await view(to, "iframe", { headers: left(name) });
          expect(await res.text()).toBe(HTML_BODY);
          expect(res.headers.get("set-cookie")).toBe(clears);
        }
        // Without the cookie, as the browser asks once it is cleared.
        await expectHandedOver(to, {});
      }
    });

    it("opens for nothing a page can say of itself (T-1086)", async () => {
      const file = await upload(slug, HTML_NAME, HTML_TYPE, HTML_BODY);
      const url = viewOf(file.url);
      const others = [
        PASS.replace("0", "1"),
        PASS.toUpperCase(),
        "on",
        "1",
        "",
      ];
      for (const site of ["same-origin", "same-site", "cross-site", "none"]) {
        const from = { "sec-fetch-site": site };
        await expectHandedOver(`${url}?${NETWORK_PARAM}=${PASS}`, from);
        for (const value of others) {
          await expectHandedOver(`${url}?${NETWORK_PARAM}=${value}`, {
            ...left(BARE),
            ...from,
          });
        }
        // What opened a page before there were passes.
        expect(await asked(`${url}?external=1`, from), site).toEqual(
          closed(file),
        );
      }
    });

    it("gives a script the file as it is without a pass (T-1086)", async () => {
      const file = await upload(slug, HTML_NAME, HTML_TYPE, HTML_BODY);
      const res = await view(
        `${viewOf(file.url)}?${NETWORK_PARAM}=${PASS}`,
        "empty",
      );
      expect(await res.text()).toBe(HTML_BODY);
      expect(res.headers.get("content-security-policy")).toBe(FENCED);
    });

    it("takes over https only a pass no other host can leave (T-1086)", async () => {
      const file = await upload(slug, HTML_NAME, HTML_TYPE, HTML_BODY);
      const url = `${viewOf(file.url)}?${NETWORK_PARAM}=${PASS}`;
      const { cookie: over, ...https } = await signedInOverHttps();
      const from = fromPeer("127.0.0.1");
      await expectHandedOver(url, { ...https, ...left(BARE, over) }, from);
      expect(await asked(url, { ...https, ...left(HOST, over) }, from)).toEqual(
        open,
      );
    });

    it("carries a pass to where the file moved, and nothing else", async () => {
      const created = await t.app.request(`/api/projects/${slug}/issues`, {
        method: "POST",
        headers: { cookie, ...jsonType },
        body: JSON.stringify({ title: "moves with a page" }),
      });
      const number = (await json(created)).number as number;
      const file = await upload(slug, HTML_NAME, HTML_TYPE, HTML_BODY, number);
      const moved = await t.app.request(
        `/api/projects/${slug}/issues/${number}/move`,
        {
          method: "POST",
          headers: { cookie, ...jsonType },
          body: JSON.stringify({ to_project: other }),
        },
      );
      expect(moved.status).toBe(200);
      const locationOf = async (search: string) =>
        (await view(`${viewOf(file.url)}${search}`, "iframe")).headers.get(
          "location",
        );
      const plain = await locationOf("");
      expect(plain).toMatch(/\/view$/);
      const pass = `?${NETWORK_PARAM}=${PASS}`;
      expect(await locationOf(`${pass}&a=b`)).toBe(plain + pass);
      expect(await locationOf(`?${NETWORK_PARAM}=a%26b`)).toBe(
        `${plain}?${NETWORK_PARAM}=a%26b`,
      );
      expect(await locationOf("?external=1&a=b")).toBe(plain);
    });
  });

  it("never answers a frame's conditional request with 304 (T-933)", async () => {
    const file = await upload(slug, HTML_NAME, HTML_TYPE, HTML_BODY);
    const res = await view(`${viewOf(file.url)}/${HTML_NAME}`, "iframe", {
      headers: { "if-none-match": "*" },
    });
    expect(res.status).toBe(200);
    expect(await res.text()).toBe(HTML_BODY);
    expectGuarded(res);
  });

  it.each(FRAME_ONLY)(
    "sends a document asking for %s (%s) to the shell page",
    async (name, type, body) => {
      const file = await upload(slug, name, type, body);
      for (const dest of ["document", "object", "embed"]) {
        const res = await view(`${viewOf(file.url)}/${name}`, dest);
        expect(res.status).toBe(302);
        expect(res.headers.get("location")).toBe(
          `/projects/${slug}/attachments/${file.id}`,
        );
        expectGuarded(res);
        expect(await res.text()).not.toContain(body);
      }
    },
  );

  // An `<embed type="application/pdf">` runs whatever is answered as HTML, so
  // the type and the policy of the answer are all that holds one of these.
  it.each([
    ["application/pdf", "application/pdf"],
    ["application/pdf; charset=utf-7", "application/pdf"],
    ["application/octet-stream", "application/octet-stream"],
    ["", "application/octet-stream"],
  ])(
    "answers an <embed> of a page sent as %j by %s, and held to it (T-1244)",
    async (type, served) => {
      const { url } = await upload(slug, "paper.pdf", type, HTML_BODY);
      const res = await view(`${viewOf(url)}/paper.pdf`, "embed");
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toBe(served);
      expect(res.headers.get("x-content-type-options")).toBe("nosniff");
      expect(res.headers.get("content-security-policy")).toBe(
        "sandbox allow-scripts; frame-ancestors 'self'",
      );
    },
  );

  it("treats a missing header as top-level over HTTPS only", async () => {
    const file = await upload(slug, HTML_NAME, HTML_TYPE, HTML_BODY);
    const url = viewOf(file.url);
    const https = { "x-forwarded-proto": "https" };

    const tls = await view(
      url,
      null,
      { headers: await signedInOverHttps() },
      fromPeer("127.0.0.1"),
    );
    expect(tls.status).toBe(302);
    expectGuarded(tls);

    // Plain HTTP: no browser sends Fetch Metadata here, so a frame and a tab
    // look the same, and the frame has to keep working.
    const plain = await view(url, null, {}, fromPeer("127.0.0.1"));
    expect(plain.status).toBe(200);
    expect(await plain.text()).toBe(HTML_BODY);

    // Only a trusted proxy may say the request came in over HTTPS.
    const forged = await view(
      url,
      null,
      { headers: https },
      fromPeer("10.9.9.9"),
    );
    expect(forged.status).toBe(200);
    expect(await forged.text()).toBe(HTML_BODY);
  });

  it("answers the bare /view, a named /view and HEAD alike", async () => {
    const file = await upload(slug, HTML_NAME, HTML_TYPE, HTML_BODY);
    const shell = `/projects/${slug}/attachments/${file.id}`;
    for (const url of [viewOf(file.url), `${viewOf(file.url)}/any.name`]) {
      for (const method of ["GET", "HEAD"]) {
        const res = await view(url, "document", { method });
        expect(res.status).toBe(302);
        expect(res.headers.get("location")).toBe(shell);
      }
      const framed = await view(url, "iframe");
      expect(framed.status).toBe(200);
      expect(await framed.text()).toBe(HTML_BODY);
    }
  });

  it.each([
    ["shot.png", "image/png"],
    ["paper.pdf", "application/pdf"],
    ["data.json", "application/json"],
    ["notes.txt", "text/plain"],
  ])("leaves %s (%s) opening top-level as before", async (name, type) => {
    const file = await upload(slug, name, type, "bytes");
    const res = await view(viewOf(file.url), "document");
    expect(res.status).toBe(200);
    expect(await res.text()).toBe("bytes");
    // Kept like any streamed file (T-933), not held back like a frame's.
    expect(res.headers.get("cache-control")).toBe("private, max-age=28800");
    expect(res.headers.get("vary") ?? "").not.toMatch(/Sec-Fetch-Dest/i);
  });

  it("answers a non-member 404, never the redirect", async () => {
    const file = await upload(slug, HTML_NAME, HTML_TYPE, HTML_BODY);
    const outsider = await addUserWithToken(t.ctx, "frames-outsider");
    const res = await t.app.request(viewOf(file.url), {
      headers: { ...outsider.headers, "sec-fetch-dest": "document" },
    });
    expect(res.status).toBe(404);
    expect(res.headers.get("location")).toBeNull();
  });

  it("follows a move first, then answers at the new address", async () => {
    const created = await t.app.request(`/api/projects/${slug}/issues`, {
      method: "POST",
      headers: { cookie, ...jsonType },
      body: JSON.stringify({ title: "moves away" }),
    });
    const number = (await json(created)).number as number;
    const file = await upload(slug, HTML_NAME, HTML_TYPE, HTML_BODY, number);
    const moved = await t.app.request(
      `/api/projects/${slug}/issues/${number}/move`,
      {
        method: "POST",
        headers: { cookie, ...jsonType },
        body: JSON.stringify({ to_project: other }),
      },
    );
    expect(moved.status).toBe(200);
    const to = (await json(moved)).moved_to.number as number;
    const [landed] = await json(
      await t.app.request(
        `/api/projects/${other}/attachments?issue_number=${to}`,
        { headers: { cookie } },
      ),
    );

    const old = await view(viewOf(file.url), "document");
    expect(old.status).toBe(301);
    expect(old.headers.get("location")).toBe(
      `/api/projects/${other}/attachments/${landed.id}/view`,
    );
    const now = await view(old.headers.get("location") as string, "document");
    expect(now.status).toBe(302);
    expect(now.headers.get("location")).toBe(
      `/projects/${other}/attachments/${landed.id}`,
    );
  });

  it("names the project's current slug, however it was asked for", async () => {
    const byId = await upload(slug, HTML_NAME, HTML_TYPE, HTML_BODY);
    const res = await view(
      `/api/projects/${projectId}/attachments/${byId.id}/view`,
      "document",
    );
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe(
      `/projects/${slug}/attachments/${byId.id}`,
    );

    const file = await upload(renamed, HTML_NAME, HTML_TYPE, HTML_BODY);
    const patched = await t.app.request(`/api/projects/${renamed}`, {
      method: "PATCH",
      headers: { cookie, ...jsonType },
      body: JSON.stringify({ slug: `${renamed}-now` }),
    });
    expect(patched.status).toBe(200);
    const old = await view(
      `/api/projects/${renamed}/attachments/${file.id}/view`,
      "document",
    );
    expect(old.status).toBe(302);
    expect(old.headers.get("location")).toBe(
      `/projects/${renamed}-now/attachments/${file.id}`,
    );
  });
});

/** What the operator's settings change about a page's network (T-1021). */
describe("a page's network, by deployment (T-1021)", () => {
  async function pageOn(
    overrides: Parameters<typeof makeTestApp>[1],
    auth?: { env: unknown; headers: Record<string, string> },
  ) {
    const t = await makeTestApp("shared", overrides);
    const headers = auth?.headers ?? { cookie: await t.login() };
    const ask = (path: string, init: RequestInit = {}) =>
      t.app.request(
        path,
        { ...init, headers: { ...headers, ...init.headers } },
        auth?.env,
      );
    const jsonType = { "content-type": "application/json" };
    await ask("/api/projects", {
      method: "POST",
      headers: jsonType,
      body: JSON.stringify({ slug: "net", name: "Net" }),
    });
    await ask("/api/projects/net/issues", {
      method: "POST",
      headers: jsonType,
      body: JSON.stringify({ title: "with a page" }),
    });
    const form = new FormData();
    form.set("file", new File(["<p>"], "p.html", { type: "text/html" }));
    form.set("issue_number", "1");
    const uploaded = await ask("/api/projects/net/attachments", {
      method: "POST",
      body: form,
    });
    expect(uploaded.status).toBe(201);
    const url = (await json(uploaded)).url.replace("/download/", "/view/");
    return {
      t,
      address: url.replace(/\/view\/.*/, "/view"),
      view: (search = "", headers: Record<string, string> = {}) =>
        ask(`${url}${search}`, { headers }),
    };
  }

  it("lets a page reach the origins the operator trusts, spelled bare", async () => {
    const { t, address, view } = await pageOn({
      extraToml: [
        "[external_content]",
        'trusted_origins = ["https://fonts.example", "https://*.cdn.example"]',
      ].join("\n"),
    });
    try {
      const res = await view();
      const trusted = "https://fonts.example https://*.cdn.example";
      expect(res.headers.get("content-security-policy")).toBe(
        `sandbox allow-scripts allow-forms allow-downloads; ` +
          `default-src data: blob: ${trusted}; ` +
          `script-src 'unsafe-inline' 'unsafe-eval' data: blob: ${trusted}; ` +
          `style-src 'unsafe-inline' data: blob: ${trusted}; ` +
          "form-action 'none'; base-uri 'none'; object-src 'none'; " +
          "frame-ancestors 'self'",
      );
      expect(res.headers.get("connection-allowlist")).toBe(
        `("http://localhost${address}*" "https://fonts.example" "https://*.cdn.example")`,
      );
    } finally {
      await t.cleanup();
    }
  });

  it("takes a pass on a forward login with no Fetch Metadata to judge by (T-1086)", async () => {
    const { t, view } = await pageOn(
      {
        extraToml: [
          "[auth]",
          'mode = "forward"',
          "[auth.forward]",
          'user_header = "Remote-User"',
        ].join("\n"),
      },
      {
        env: { incoming: { socket: { remoteAddress: "127.0.0.1" } } },
        headers: { "Remote-User": "alice" },
      },
    );
    try {
      const pass = "0123456789abcdef".repeat(2);
      const own = await view(`?${NETWORK_PARAM}=${pass}`);
      expect(own.status).toBe(200);
      expect(await own.text()).toContain(FRAME_RELOAD);
      const res = await view(`?${NETWORK_PARAM}=${pass}`, {
        cookie: `${NETWORK_PASS_COOKIE}${pass}=1`,
      });
      expect(res.headers.get("content-security-policy")).toBe(OPENED);
      expect(res.headers.get("connection-allowlist")).toBeNull();
    } finally {
      await t.cleanup();
    }
  });
});

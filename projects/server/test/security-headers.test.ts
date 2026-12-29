import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { inlineScriptHashes } from "../src/middleware/security-headers.ts";
import { startFakeS3 } from "./fake-s3.ts";
import { type ConfigOverrides, makeTestApp, type TestApp } from "./helpers.ts";
import { testTmpDir } from "./setup.ts";

// biome-ignore lint/suspicious/noExplicitAny: test-side response poking
const json = (res: Response): Promise<any> => res.json() as Promise<any>;

const THEME_GUARD = "document.documentElement.classList.add('dark');";
const INDEX_HTML =
  "<!doctype html><title>todou</title>" +
  `<script>${THEME_GUARD}</script>` +
  '<script type="module" crossorigin src="/assets/app-abc123.js"></script>' +
  '<div id="root"></div>';

const sha256 = (body: string) =>
  `'sha256-${createHash("sha256").update(body).digest("base64")}'`;

function fakeDist(): string {
  const dir = testTmpDir("todou-dist-");
  writeFileSync(join(dir, "index.html"), INDEX_HTML);
  mkdirSync(join(dir, "assets"));
  writeFileSync(join(dir, "assets", "app-abc123.js"), "console.log(1)");
  return dir;
}

/** What a hidden cross-site iframe sends for the page it frames. */
const framed = {
  "sec-fetch-dest": "iframe",
  "sec-fetch-site": "cross-site",
};

function expectUnframeable(res: Response) {
  expect(res.headers.get("x-frame-options")).toBe("DENY");
  expect(res.headers.get("content-security-policy")).toContain(
    "frame-ancestors 'none'",
  );
  expect(res.headers.get("x-content-type-options")).toBe("nosniff");
}

describe("inlineScriptHashes", () => {
  it("hashes inline scripts and skips ones loaded by src", () => {
    expect(inlineScriptHashes(INDEX_HTML)).toEqual([sha256(THEME_GUARD)]);
  });
});

describe("security headers (T-633)", () => {
  let t: TestApp;
  let cookie: string;

  beforeAll(async () => {
    t = await makeTestApp("shared", { staticDir: fakeDist() });
    cookie = await t.login();
  });
  afterAll(() => t.cleanup());

  it("refuses to let another site frame the authorization page", async () => {
    const res = await t.app.request("/cli-auth?code=ABCD-EFGH", {
      headers: framed,
    });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/html");
    expectUnframeable(res);
  });

  it("lets the shell's own inline scripts and bundle run, and nothing else", async () => {
    const csp = (await t.app.request("/")).headers.get(
      "content-security-policy",
    );
    expect(csp).toContain(
      `script-src 'self' 'wasm-unsafe-eval' ${sha256(THEME_GUARD)}`,
    );
    expect(csp).not.toMatch(/script-src[^;]*'unsafe-(inline|eval)'/);
    expect(csp).toContain("base-uri 'self'");
  });

  it("has no link's host looked up before it is followed (T-1021)", async () => {
    const res = await t.app.request("/projects/x/issues/1");
    expect(res.headers.get("x-dns-prefetch-control")).toBe("off");
  });

  it("covers assets, API answers and error answers alike", async () => {
    for (const [path, status, headers] of [
      ["/assets/app-abc123.js", 200, {}],
      ["/api/auth/mode", 200, {}],
      ["/api/me", 401, {}],
      ["/api/no-such-route", 404, { cookie }],
    ] as const) {
      const res = await t.app.request(path, { headers });
      expect(res.status, path).toBe(status);
      expectUnframeable(res);
    }
    const refused = await t.app.request(
      "/api/auth/cli/requests/by-code/AB3DEFGH/deny",
      {
        method: "POST",
        headers: { cookie, "sec-fetch-site": "cross-site" },
      },
    );
    expect(refused.status).toBe(403);
    expectUnframeable(refused);
  });

  it("keeps the attachment view's sandbox, framable by todou's own pages only", async () => {
    const jsonHeaders = { "content-type": "application/json", cookie };
    await t.app.request("/api/projects", {
      method: "POST",
      headers: jsonHeaders,
      body: JSON.stringify({ slug: "frames", name: "Frames" }),
    });
    await t.app.request("/api/projects/frames/issues", {
      method: "POST",
      headers: jsonHeaders,
      body: JSON.stringify({ title: "with a page" }),
    });
    const form = new FormData();
    form.set(
      "file",
      new File(["<b>page</b>"], "page.html", { type: "text/html" }),
    );
    form.set("issue_number", "1");
    const uploaded = await t.app.request("/api/projects/frames/attachments", {
      method: "POST",
      headers: { cookie },
      body: form,
    });
    expect(uploaded.status).toBe(201);
    const { url } = await json(uploaded);

    const view = await t.app.request(url.replace("/download/", "/view/"), {
      headers: { cookie },
    });
    expect(view.status).toBe(200);
    expect(view.headers.get("content-security-policy")).toBe(
      "sandbox allow-scripts allow-forms allow-downloads; default-src data: blob:; " +
        "script-src 'unsafe-inline' 'unsafe-eval' data: blob:; " +
        "style-src 'unsafe-inline' data: blob:; " +
        "form-action 'none'; base-uri 'none'; object-src 'none'; " +
        "frame-ancestors 'self'",
    );
    expect(view.headers.get("x-frame-options")).toBe("SAMEORIGIN");

    const download = await t.app.request(url, { headers: { cookie } });
    expectUnframeable(download);
  });
});

describe("the shell's policy, by deployment (T-1021)", () => {
  /** Word for word, but for the directives a deployment changes. */
  const policy = (part: {
    img: string;
    media: string;
    connect: string;
    frame: string;
    object: string;
  }) =>
    [
      "default-src 'self'",
      `script-src 'self' 'wasm-unsafe-eval' ${sha256(THEME_GUARD)}`,
      "style-src 'self' 'unsafe-inline'",
      "font-src 'self' data:",
      `img-src 'self' data: blob:${part.img}`,
      `media-src 'self' data: blob:${part.media}`,
      `connect-src 'self' data: blob:${part.connect}`,
      `frame-src 'self' blob:${part.frame}`,
      "worker-src 'self'",
      `object-src 'self' blob:${part.object}`,
      "base-uri 'self'",
      "frame-ancestors 'none'",
    ].join("; ");

  const shellOf = async (overrides: ConfigOverrides) => {
    const t = await makeTestApp("shared", {
      staticDir: fakeDist(),
      ...overrides,
    });
    try {
      const res = await t.app.request("/");
      expect(res.status).toBe(200);
      const policy = res.headers.get("content-security-policy") ?? "";
      // An `<embed>` has no sandbox attribute to hold what it shows (T-1244).
      const sources = (name: string) =>
        policy
          .split("; ")
          .find((one) => one.startsWith(`${name} `))
          ?.split(" ")
          .slice(1);
      expect(sources("frame-src")).toEqual(
        expect.arrayContaining(sources("object-src") ?? []),
      );
      return policy;
    } finally {
      await t.cleanup();
    }
  };

  it("holds everything but images to todou on file storage", async () => {
    expect(await shellOf({})).toBe(
      policy({
        img: " http: https:",
        media: "",
        connect: "",
        frame: "",
        object: "",
      }),
    );
  });

  it("adds the bucket on S3", async () => {
    const fake = await startFakeS3();
    try {
      const bucket = " https://store.example/test-bucket/";
      expect(
        await shellOf({
          s3: { endpoint: fake.url, publicEndpoint: "https://store.example" },
        }),
      ).toBe(
        policy({
          img: `${bucket} http: https:`,
          media: bucket,
          connect: bucket,
          frame: bucket,
          object: bucket,
        }),
      );
    } finally {
      await fake.close();
    }
  });

  it("frames the user content site's cards", async () => {
    expect(
      await shellOf({
        publicOrigin: "https://todou.test",
        usercontentOrigin: "https://uc.test",
      }),
    ).toBe(
      policy({
        img: " http: https:",
        media: "",
        connect: "",
        frame: " https://*.uc.test",
        object: "",
      }),
    );
  });

  it("takes outside images from the proxy and trusted origins alone", async () => {
    expect(
      await shellOf({
        publicOrigin: "https://todou.test",
        extraToml: [
          "[external_content]",
          'trusted_origins = ["https://*.cdn.example"]',
          "[external_content.image_proxy]",
          'origin = "https://img.todou.test"',
        ].join("\n"),
      }),
    ).toBe(
      policy({
        img: " https://img.todou.test https://*.cdn.example",
        media: "",
        connect: "",
        frame: "",
        object: "",
      }),
    );
  });
});

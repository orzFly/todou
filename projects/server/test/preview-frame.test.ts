import {
  OPAQUE_SANDBOX,
  PREVIEW_FRAME_PATH,
  PREVIEW_FRAME_READY,
} from "@todou/shared";
import { describe, expect, it, vi } from "vitest";
import { type ConfigOverrides, makeTestApp, type TestApp } from "./helpers.ts";

async function withApp(
  overrides: ConfigOverrides,
  run: (t: TestApp, cookie: string) => Promise<void>,
) {
  const t = await makeTestApp("shared", overrides);
  try {
    await run(t, await t.login());
  } finally {
    await t.cleanup();
  }
}

/** The headers that decide what a framed page may do. */
const POLICY = [
  "content-security-policy",
  "connection-allowlist",
  "referrer-policy",
  "x-dns-prefetch-control",
  "x-frame-options",
  "x-content-type-options",
  "cache-control",
];
const policyOf = (res: Response) =>
  Object.fromEntries(POLICY.map((name) => [name, res.headers.get(name)]));

describe("the frame a file is previewed in before it is sent (T-1080)", () => {
  it.each([
    ["by default", {}],
    [
      "with trusted origins",
      {
        extraToml:
          '[external_content]\ntrusted_origins = ["https://fonts.example"]',
      },
    ],
  ])("holds a page to what holds a sent one, %s", async (_name, overrides) => {
    await withApp(overrides, async (t, cookie) => {
      const headers = { "content-type": "application/json", cookie };
      const made = await t.app.request("/api/projects", {
        method: "POST",
        headers,
        body: JSON.stringify({ slug: "p", name: "P" }),
      });
      expect(made.status).toBe(201);
      const form = new FormData();
      form.set(
        "file",
        new File(["<p>hi</p>"], "a.html", { type: "text/html" }),
      );
      form.set("draft", "true");
      const sent = (await (
        await t.app.request("/api/projects/p/attachments", {
          method: "POST",
          headers: { cookie },
          body: form,
        })
      ).json()) as { id: number };
      const framed = { cookie, "sec-fetch-dest": "iframe" };
      const view = await t.app.request(
        `/api/projects/p/attachments/${sent.id}/view`,
        { headers: framed },
      );
      expect(view.status).toBe(200);

      const res = await t.app.request(PREVIEW_FRAME_PATH, { headers: framed });
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toMatch(/^text\/html\b/);
      // Each may load itself again, and that is all the two differ in.
      const own = (policy: Record<string, string | null>, address: string) => ({
        ...policy,
        "connection-allowlist": policy["connection-allowlist"]?.replace(
          `"http://localhost${address}"`,
          '"itself"',
        ),
      });
      const held = own(policyOf(res), PREVIEW_FRAME_PATH);
      expect(held["connection-allowlist"]).toContain('"itself"');
      expect(held).toEqual(
        own(policyOf(view), `/api/projects/p/attachments/${sent.id}/view*`),
      );
      expect(res.headers.get("content-security-policy")).toContain(
        `sandbox ${OPAQUE_SANDBOX.join(" ")};`,
      );
    });
  });

  it("keeps the origin opaque on a deployment with a user content site", async () => {
    await withApp(
      {
        publicOrigin: "https://todou.example",
        usercontentOrigin: "https://uc.example",
      },
      async (t, cookie) => {
        const res = await t.app.request(PREVIEW_FRAME_PATH, {
          headers: { cookie, "sec-fetch-dest": "iframe" },
        });
        expect(res.status).toBe(200);
        const csp = res.headers.get("content-security-policy");
        expect(csp).toContain(`sandbox ${OPAQUE_SANDBOX.join(" ")};`);
        expect(csp).not.toContain("allow-same-origin");
        expect(csp).toMatch(/frame-ancestors 'self'$/);
      },
    );
  });

  it("asks for a sign-in", async () => {
    await withApp({}, async (t) => {
      const res = await t.app.request(PREVIEW_FRAME_PATH);
      expect(res.status).toBe(401);
    });
  });

  it("takes a file from the page around it, and nothing else from anybody", async () => {
    await withApp({}, async (t, cookie) => {
      const page = await (
        await t.app.request(PREVIEW_FRAME_PATH, { headers: { cookie } })
      ).text();
      const script = /<script>([\s\S]*)<\/script>/.exec(page)?.[1] ?? "";

      const parent = { postMessage: vi.fn() };
      const shown: string[] = [];
      const replaceState = vi.fn();
      let hear = (_event: { source: unknown; data: unknown }) => {};
      new Function(
        ...["parent", "addEventListener", "history", "location", "URL"],
        ...["document", script],
      )(
        parent,
        (type: string, listener: typeof hear) => {
          expect(type).toBe("message");
          hear = listener;
        },
        { replaceState },
        {
          pathname: PREVIEW_FRAME_PATH,
          hash: "#blob:http://localhost/1",
          replace: (to: string) => shown.push(to),
        },
        { createObjectURL: (blob: Blob) => `blob:of ${blob.type}` },
        {
          open: () => {},
          write: (text: string) => shown.push(text),
          close: () => {},
        },
      );
      expect(parent.postMessage.mock.calls).toEqual([
        [PREVIEW_FRAME_READY, "*"],
      ]);

      // The page shown finds nothing of the client's in its own address.
      expect(replaceState.mock.calls).toEqual([[null, "", PREVIEW_FRAME_PATH]]);

      const drawing = {
        file: new File(["<svg/>"], "a.svg", { type: "image/svg+xml" }),
      };
      // A window that opened this one.
      hear({ source: {}, data: { html: "<p>hi</p>" } });
      hear({ source: {}, data: drawing });
      // Opened as a tab, the page is its own parent and hears its own call.
      hear({ source: parent, data: PREVIEW_FRAME_READY });
      hear({ source: parent, data: { file: "https://example.com" } });
      expect(shown).toEqual([]);

      hear({ source: parent, data: { html: "<p>hi</p>" } });
      hear({ source: parent, data: drawing });
      expect(shown).toEqual(["<p>hi</p>", "blob:of image/svg+xml"]);
    });
  });

  it("leaves the page a # of its own when it loads again (T-1082)", async () => {
    await withApp({}, async (t, cookie) => {
      const page = await (
        await t.app.request(PREVIEW_FRAME_PATH, { headers: { cookie } })
      ).text();
      const script = /<script>([\s\S]*)<\/script>/.exec(page)?.[1] ?? "";
      const replaceState = vi.fn();
      const run = (hash: string) =>
        new Function(
          ...["parent", "addEventListener", "history", "location", script],
        )({ postMessage: () => {} }, () => {}, { replaceState }, { hash });
      run("#part-2");
      run("");
      expect(replaceState).not.toHaveBeenCalled();
      run("#blob:http://localhost/1");
      expect(replaceState).toHaveBeenCalledTimes(1);
    });
  });
});

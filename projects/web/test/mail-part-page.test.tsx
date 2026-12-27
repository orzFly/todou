/**
 * happy-dom would otherwise load each frame's address off a server that is
 * not there, and log the refused connection.
 *
 * @vitest-environment-options {"settings":{"disableIframePageLoading":true}}
 */
import { resolveObjectURL } from "node:buffer";
import { cls } from "@orz/ui-mail/names";
import { QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider } from "@tanstack/react-router";
import { render, screen, waitFor } from "@testing-library/react";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { mailPartHref } from "../src/lib/mail-part.ts";
import { router } from "../src/router.tsx";
import { restoreAppRouterPage, teardownAppRouter } from "./app-router.tsx";
import { AppContent, testQueryClient } from "./render.tsx";
import { todouLook } from "./todou-look.ts";

const ME = {
  id: 9,
  login: "user",
  display_name: "User",
  kind: "human",
  avatar_url: null,
  owner: null,
  email: null,
  is_instance_admin: false,
  created_at: "2026-01-01T00:00:00Z",
};

const mounted: Array<() => void> = [];
afterEach(() => {
  for (const unmount of mounted.splice(0)) unmount();
  restoreAppRouterPage();
  vi.unstubAllGlobals();
});
afterAll(teardownAppRouter);

/** The app at `href`, in a browser that answers object URLs. */
function open(href: string) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: RequestInfo | URL) => {
      const address = input instanceof Request ? input.url : String(input);
      if (address.startsWith("blob:")) {
        const file = resolveObjectURL(address);
        if (file === undefined) throw new TypeError("Failed to fetch");
        // Node's own, which no `FileReader` of the page's reads.
        const { type } = file;
        return {
          arrayBuffer: () => file.arrayBuffer(),
          blob: async () => new Blob([await file.arrayBuffer()], { type }),
        };
      }
      const path = new URL(address, "http://localhost").pathname;
      if (path === "/api/me") return Response.json(ME);
      if (path === "/api/version") return Response.json({ version: "test" });
      return Response.json({});
    }),
  );
  void router.navigate({ href, replace: true }).catch(() => undefined);
  const client = testQueryClient();
  const page = render(
    <AppContent>
      <QueryClientProvider client={client}>
        <RouterProvider router={router} />
      </QueryClientProvider>
    </AppContent>,
  );
  mounted.push(() => {
    page.unmount();
    client.clear();
  });
}

const hrefOf = (name: string, mime: string, rawUrl: string) =>
  mailPartHref({ kind: "file", name, mime, rawUrl });

/** The part as `@orz/ui-mail` keeps its bytes, the type beside them. */
const openPart = (name: string, mime: string, text: BlobPart) =>
  open(
    hrefOf(
      name,
      mime,
      URL.createObjectURL(
        new Blob([text], { type: "application/octet-stream" }),
      ),
    ),
  );

const drawnFrom = (selector: string) =>
  waitFor(() => {
    const src = document.querySelector(`main ${selector}`)?.getAttribute("src");
    expect(src).toBeTruthy();
    return src as string;
  });

const HTML =
  '<link rel="preconnect" href="https://pics.example/"><p>hi</p><script>1</script>';

describe("the tab a part of a mail opens in (T-1062)", () => {
  it.each(["text/html", "application/xhtml+xml"])(
    "draws %s as the viewer does: nothing in it runs or loads",
    async (type) => {
      openPart("a & b #1.html", type, HTML);
      const frame = await waitFor(() => {
        const found = document.querySelector("iframe");
        expect(found).not.toBeNull();
        return found as HTMLIFrameElement;
      });
      expect(frame.hasAttribute("src")).toBe(false);
      expect(frame.getAttribute("sandbox")).not.toMatch(/scripts|forms/);
      expect(frame.getAttribute("srcdoc")).toContain("default-src 'none'");
      expect(frame.getAttribute("srcdoc")).not.toContain("pics.example");
      expect(document.title).toBe("a & b #1.html");
      expect(document.querySelector("[data-shell-row]")).toBeNull();
    },
  );

  it("shows no header over a page, which came from nobody (T-1085)", async () => {
    openPart("a.html", "text/html", HTML);
    const header = await waitFor(() => {
      const found = document.querySelector(
        `.${cls("orz-mail-message-header")}`,
      );
      expect(found).not.toBeNull();
      return found as Element;
    });
    expect((await todouLook()).on(header).display).toBe("none");
  });

  it("draws an SVG as an image, which runs nothing", async () => {
    openPart(
      "a.svg",
      "image/svg+xml",
      "<svg xmlns='http://www.w3.org/2000/svg'/>",
    );
    expect(await drawnFrom("img")).toMatch(/^data:image\/svg\+xml[;,]/);
    expect(document.querySelector("iframe, object, embed")).toBeNull();
  });

  it.each([
    ["a.svg", "image/svg+xml"],
    ["a.svg", "application/octet-stream"],
  ])(
    "draws %s, sent as %s, from a picture that holds it as one (T-1116)",
    async (name, mime) => {
      const sent =
        '<svg xmlns="http://www.w3.org/2000/svg" width="4em" height="20" ' +
        'viewBox="0 0 8 4"><image href="https://pics.example/x.png"/>' +
        "<script>1</script></svg>";
      openPart(name, mime, sent);
      const src = await drawnFrom("img");
      const page = decodeURIComponent(src.slice(src.indexOf(",") + 1));
      expect(page).not.toMatch(/pics\.example|<script/);
      const root = new DOMParser().parseFromString(page, "image/svg+xml");
      const { documentElement: svg } = root;
      expect(svg.localName).toBe("svg");
      expect(svg.children).toHaveLength(0);
      expect(svg.getAttribute("width")).toBe("4em");
      expect(svg.getAttribute("height")).toBe("20");
      expect(svg.getAttribute("viewBox")).toBe("0 0 8 4");
      const held = /url\("?data:image\/svg\+xml;base64,([^)"]+)/.exec(
        page,
      )?.[1];
      expect(atob(held ?? "")).toContain("pics.example");
    },
  );

  it("draws an animated SVG as it was sent, so that it moves (T-1131)", async () => {
    const sent =
      '<svg xmlns="http://www.w3.org/2000/svg" width="9" height="9"><rect>' +
      '<animate attributeName="width" to="9" dur="1s"/></rect></svg>';
    openPart("a.svg", "image/svg+xml", sent);
    const [head, body = ""] = (await drawnFrom("img")).split(",");
    expect(head).toBe("data:image/svg+xml;base64");
    expect(atob(body)).toBe(sent);
  });

  // Chromium draws nothing of one that is not in UTF-8.
  it("draws an SVG in another encoding in UTF-8 (T-1131)", async () => {
    const [start, end] = [
      '<svg xmlns="http://www.w3.org/2000/svg"><text>caf',
      "</text></svg>",
    ].map((part) => new TextEncoder().encode(part)) as [Uint8Array, Uint8Array];
    openPart(
      "a.svg",
      "image/svg+xml",
      new Uint8Array([
        ...new TextEncoder().encode('<?xml version="1.0" encoding="latin1"?>'),
        ...start,
        0xe9,
        ...end,
      ]),
    );
    const [, body = ""] = (await drawnFrom("img")).split(",");
    const bytes = Uint8Array.from(atob(body), (c) => c.charCodeAt(0));
    expect(new TextDecoder().decode(bytes)).toBe(
      '<svg xmlns="http://www.w3.org/2000/svg"><text>café</text></svg>',
    );
  });

  // Its address, opened from the browser's menu, is a page of todou's origin.
  it.each([
    ["dot.png", "image/png", "img", "image/png"],
    ["scan.pdf", "application/pdf", "iframe", "application/pdf"],
    ["scan.pdf", "application/octet-stream", "iframe", "application/pdf"],
    ["a.png", "image/x+xml", "img", "application/octet-stream"],
    ["a.png", "image/png;x=text/html", "img", "image/png"],
  ])(
    "draws %s, sent as %s, from an address that runs nothing",
    async (name, mime, element, type) => {
      openPart(name, mime, HTML);
      const file = resolveObjectURL(await drawnFrom(element));
      expect(file?.type).toBe(type);
      expect(await file?.text()).toBe(HTML);
    },
  );

  it("shows any other markup as its text", async () => {
    openPart("a.xml", "text/xml", "<r>some text</r>");
    await waitFor(() =>
      expect(document.querySelector("main")?.textContent).toContain(
        "<r>some text</r>",
      ),
    );
    expect(document.querySelector("iframe")).toBeNull();
  });

  // A browser guesses at the type it does not know, and may guess HTML.
  it("offers what it cannot draw as a file that no browser opens", async () => {
    openPart("a.bin", "x-odd/thing", HTML);
    const link = await screen.findByRole("link", { name: "a.bin" });
    expect(link.getAttribute("download")).toBe("a.bin");
    const file = resolveObjectURL(link.getAttribute("href") ?? "");
    expect(file?.type).toBe("application/octet-stream");
    expect(await file?.text()).toBe(HTML);
    expect(document.querySelector("iframe")).toBeNull();
  });

  it("says so once the mail is closed", async () => {
    open(hrefOf("a.html", "text/html", "blob:nodedata:gone"));
    await screen.findByText("Couldn't load this file");
  });

  it("reads no address that is not an object URL", async () => {
    open(hrefOf("a.html", "text/html", "/api/projects/p/attachments/1/raw"));
    await screen.findByText("Couldn't load this file");
    for (const [input] of vi.mocked(fetch).mock.calls) {
      const address = input instanceof Request ? input.url : String(input);
      expect(address).not.toContain("attachments");
    }
  });

  it("keeps a part as far from the edge as the viewer does (T-1085)", async () => {
    const look = await todouLook({ orz: ["dialog"] });
    const pane = look.of(".orz-dialog-content");
    const page = look.of(".todou-mail-part");
    // orz writes the length, and Tailwind so many quarters of a rem.
    const rem = (value = "") =>
      value.replace(
        /^calc\(var\(--spacing\) \* ([\d.]+)\)$/,
        (_, steps) => `${steps / 4}rem`,
      );
    for (const side of ["padding-top", "padding-left", "padding-right"]) {
      expect(rem(page[side]), side).toMatch(/^[\d.]+rem$/);
      expect(rem(page[side]), side).toBe(rem(pane[side]));
    }
  });
});

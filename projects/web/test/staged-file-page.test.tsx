/**
 * happy-dom would otherwise load each frame's address off a server that is
 * not there, and log the refused connection.
 *
 * @vitest-environment-options {"settings":{"disableIframePageLoading":true}}
 */
import { act, screen, waitFor } from "@testing-library/react";
import { PREVIEW_FRAME_PATH, PREVIEW_FRAME_READY } from "@todou/shared";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { stagedTabHref } from "../src/lib/staged-preview.ts";
import { router } from "../src/router.tsx";
import {
  renderOnTheAppRouter,
  restoreAppRouterPage,
  teardownAppRouter,
} from "./app-router.tsx";
import { browsersOf, pretend } from "./browsers.ts";
import { testQueryClient } from "./render.tsx";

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

/** As the composer keeps it: the type is in the tab's address (T-1130). */
const PAGE = new Blob(["<p>hi</p>"], { type: "application/octet-stream" });

const mounted: Array<() => void> = [];
afterEach(() => {
  for (const unmount of mounted.splice(0)) unmount();
  restoreAppRouterPage();
  vi.unstubAllGlobals();
});
afterAll(teardownAppRouter);

/** The app at `href`, in a browser that still holds `files` by object URL. */
function open(href: string, files: Record<string, Blob>) {
  const fetch = vi.fn(async (input: RequestInfo | URL) => {
    const address = input instanceof Request ? input.url : String(input);
    if (address.startsWith("blob:")) {
      const file = files[address];
      if (file === undefined) throw new TypeError("Failed to fetch");
      return { blob: async () => file };
    }
    const path = new URL(address, "http://localhost").pathname;
    if (path === "/api/me") return Response.json(ME);
    if (path === "/api/version") return Response.json({ version: "test" });
    return Response.json({});
  });
  vi.stubGlobal("fetch", fetch);
  void router.navigate({ href, replace: true }).catch(() => undefined);
  const client = testQueryClient();
  const page = renderOnTheAppRouter(client);
  mounted.push(() => {
    page.unmount();
    client.clear();
  });
  return fetch;
}

const frame = () => document.querySelector("iframe");
const embed = () => document.querySelector("embed");

describe("the tab a file not sent yet opens in (T-1080)", () => {
  it("frames the file, sandboxed, and hands it over when asked", async () => {
    const url = "blob:http://localhost:3000/11111111-aaaa";
    const fetch = open(stagedTabHref("a & b #1.html", "text/html", url), {
      [url]: PAGE,
    });
    await waitFor(() => expect(frame()).not.toBeNull());
    const iframe = frame() as HTMLIFrameElement;
    expect(iframe.getAttribute("src")).toBe(`${PREVIEW_FRAME_PATH}#${url}`);
    expect(iframe.getAttribute("sandbox")).toBe(
      "allow-scripts allow-forms allow-downloads",
    );
    expect(iframe.title).toBe("a & b #1.html");
    await waitFor(() => expect(document.title).toBe("a & b #1.html"));

    const page = { postMessage: vi.fn() };
    Object.defineProperty(iframe, "contentWindow", { value: page });
    act(() => {
      const event = new MessageEvent("message", { data: PREVIEW_FRAME_READY });
      Object.defineProperty(event, "source", { value: page });
      window.dispatchEvent(event);
    });
    await waitFor(() =>
      expect(page.postMessage.mock.calls).toEqual([
        [{ html: "<p>hi</p>" }, "*"],
      ]),
    );

    // Neither the file nor its name goes to the server.
    for (const [input] of fetch.mock.calls) {
      const address = input instanceof Request ? input.url : String(input);
      if (address !== url) expect(address).not.toMatch(/11111111|html/);
    }
    expect(document.querySelector("[data-shell-row]")).toBeNull();
  });

  it("frames a PDF at its own URL, out of the sandbox no PDF viewer loads in (T-1083)", async () => {
    const url = "blob:http://localhost:3000/33333333";
    const file = new Blob(["%PDF-1.7"], { type: "application/pdf" });
    open(stagedTabHref("a.pdf", "application/pdf", url), { [url]: file });
    await waitFor(() => expect(frame()).not.toBeNull());
    expect(frame()?.getAttribute("src")).toBe(url);
    expect(frame()?.hasAttribute("sandbox")).toBe(false);
  });

  it.each(browsersOf(true).map((browser, i) => [browser, i] as const))(
    "embeds a PDF at its own URL on %s, which frames the first page alone (T-1244)",
    async (browser, i) => {
      pretend(browser);
      const url = `blob:http://localhost:3000/6666666${i}`;
      const file = new Blob(["%PDF-1.7"], { type: "application/pdf" });
      open(stagedTabHref("a.pdf", "application/pdf", url), { [url]: file });
      await waitFor(() => expect(embed()).not.toBeNull());
      expect(embed()?.getAttribute("src")).toBe(url);
      expect(embed()?.getAttribute("type")).toBe("application/pdf");
      expect(embed()?.title).toBe("a.pdf");
      expect(frame()).toBeNull();
    },
  );

  it("embeds no file on an iPhone that only its address calls a PDF (T-1244)", async () => {
    pretend("Safari on an iPhone");
    const url = "blob:http://localhost:3000/77777777";
    open(stagedTabHref("a.pdf", "application/pdf", url), { [url]: PAGE });
    await waitFor(() => expect(frame()).not.toBeNull());
    expect(frame()?.getAttribute("src")).toBe(`${PREVIEW_FRAME_PATH}#${url}`);
    expect(frame()?.hasAttribute("sandbox")).toBe(true);
    expect(embed()).toBeNull();
  });

  it.each([
    ["text/html", "blob:http://localhost:3000/44444441"],
    ["image/svg+xml", "blob:http://localhost:3000/44444442"],
    ["text/plain", "blob:http://localhost:3000/44444443"],
    ["", "blob:http://localhost:3000/44444444"],
  ])(
    "keeps the sandbox on a file of %j named like a PDF (T-1083)",
    async (type, url) => {
      open(stagedTabHref("a.pdf", type, url), {
        [url]: new Blob(["x"], { type }),
      });
      await waitFor(() => expect(frame()).not.toBeNull());
      expect(frame()?.getAttribute("src")).toBe(`${PREVIEW_FRAME_PATH}#${url}`);
      expect(frame()?.hasAttribute("sandbox")).toBe(true);
    },
  );

  it("keeps the sandbox on a file only its address calls a PDF (T-1130)", async () => {
    const url = "blob:http://localhost:3000/55555555";
    open(stagedTabHref("a.pdf", "application/pdf", url), { [url]: PAGE });
    await waitFor(() => expect(frame()).not.toBeNull());
    expect(frame()?.getAttribute("src")).toBe(`${PREVIEW_FRAME_PATH}#${url}`);
    expect(frame()?.hasAttribute("sandbox")).toBe(true);
  });

  it("says so once the composer has let go of the file", async () => {
    open(
      stagedTabHref(
        "a.html",
        "text/html",
        "blob:http://localhost:3000/22222222",
      ),
      {},
    );
    await screen.findByText("Couldn't load this file");
    expect(frame()).toBeNull();
  });

  it.each([
    ["no file", "/staged-file"],
    [
      "an address of todou's",
      "/staged-file#name=a.html&url=/api/projects/p/attachments/1/raw",
    ],
    [
      "another host's",
      "/staged-file#name=a.html&url=https%3A%2F%2Fexample.com%2Fa.html",
    ],
  ])("reads nothing for %s", async (_what, href) => {
    const fetch = open(href, {});
    await screen.findByText("Couldn't load this file");
    expect(frame()).toBeNull();
    for (const [input] of fetch.mock.calls) {
      const address = input instanceof Request ? input.url : String(input);
      expect(address).not.toMatch(/attachments|example\.com/);
    }
  });
});

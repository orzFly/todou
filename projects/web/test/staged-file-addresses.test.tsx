import { resolveObjectURL } from "node:buffer";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "../src/api/queries.ts";
import {
  type StagedFiles,
  StagedFileTray,
  useStagedFiles,
} from "../src/components/issue/staged-files.tsx";
import { MarkdownEditor } from "../src/components/shared/markdown-editor.tsx";
import { readStagedTab, stagedFiles } from "../src/lib/staged-preview.ts";
import { cmGetValue } from "./cm.ts";
import { drawingImages } from "./drawing-images.ts";
import { renderWithClient } from "./render.tsx";

beforeEach(() => drawingImages());
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

let staging: StagedFiles;
function Composer() {
  staging = useStagedFiles();
  return (
    <>
      <MarkdownEditor staging={staging.editor} />
      <StagedFileTray staged={staging.staged} onRemove={staging.remove} />
    </>
  );
}

/** A composer with `file` in it, and the viewer open on that where it opens. */
async function compose(file: File) {
  renderWithClient(<Composer />);
  act(() => {
    staging.stage([file]);
  });
  const view = screen.queryByRole("button", { name: `view ${file.name}` });
  if (view === null) return;
  fireEvent.click(view);
  await screen.findByRole("dialog");
}

/** Every address in the page that is the file's own, by what has it. */
const addresses = () =>
  [...document.querySelectorAll("[src],[href]")]
    .map((element) => ({
      element,
      url: element.getAttribute("src") ?? element.getAttribute("href") ?? "",
    }))
    .filter(({ url }) => /^(blob|data):/.test(url));

/** The type and the text a browser opens `url` as. */
async function opened(url: string): Promise<{ type: string; text: string }> {
  if (url.startsWith("blob:")) {
    const file = resolveObjectURL(url);
    return { type: file?.type ?? "gone", text: (await file?.text()) ?? "" };
  }
  const [head = "", body = ""] = url.slice("data:".length).split(/,(.*)/s);
  const [type = "", encoding] = head.split(";");
  return {
    type,
    text: encoding === "base64" ? atob(body) : decodeURIComponent(body),
  };
}

/** Types a browser opens as a picture, a player or a PDF, or saves. */
const INERT =
  /^(?:(?:image|audio|video)\/[\w.-]+|application\/(?:pdf|octet-stream))$/;

const HOST = "https://pics.example";
const SVG = `<svg xmlns="http://www.w3.org/2000/svg" width="4em" height="20" viewBox="0 0 8 4"><image href="${HOST}/x.png"/><script>1</script></svg>`;
const HTML = `<p>hi</p><img src="${HOST}/x.png"><script>1</script>`;

describe("no address of a file not sent yet opens as a page of todou's (T-1130)", () => {
  it.each([
    ["pic.svg", "image/svg+xml", SVG],
    ["pic.svg", "image/svg+xml;charset=utf-8", SVG],
    ["pic.svg", "", SVG],
    ["pic.dat", "image/svg+xml", SVG],
    ["pic.png", "image/png", SVG],
    ["pic.png", "image/x+xml", SVG],
    ["pic.png", "", HTML],
    ["page.html", "text/html", HTML],
    ["page.html", "", HTML],
    ["page.xhtml", "application/xhtml+xml", HTML],
    ["data.xml", "text/xml", HTML],
    ["notes.txt", "text/plain", HTML],
    ["clip.mp4", "", HTML],
    ["clip.mp4", "video/mp4", HTML],
    ["scan.pdf", "application/pdf", HTML],
    ["letter.eml", "message/rfc822", HTML],
  ])("%s, of type %j", async (name, type, text) => {
    await compose(new File([text], name, { type }));
    expect(await screen.findByRole("link", { name: "Download" })).toBeTruthy();
    await waitFor(async () => {
      const found = addresses();
      expect(found).not.toHaveLength(0);
      for (const { element, url } of found) {
        const page = await opened(url);
        const where = `${element.tagName} at ${page.type}`;
        if (page.type === "image/svg+xml") {
          expect(page.text, where).not.toMatch(/<script|pics\.example/);
        } else {
          expect(page.type, where).toMatch(INERT);
        }
      }
    });
  });

  it("draws an SVG everywhere from a picture that holds it as one", async () => {
    await compose(new File([SVG], "pic.svg", { type: "image/svg+xml" }));
    await waitFor(async () => {
      const drawn = addresses().filter(
        ({ element }) => element.tagName === "IMG",
      );
      // The editor's chip, the tray and the viewer.
      expect(drawn).toHaveLength(3);
      for (const { url } of drawn) {
        const { type, text } = await opened(url);
        expect(type).toBe("image/svg+xml");
        const { documentElement: own } = new DOMParser().parseFromString(
          text,
          "image/svg+xml",
        );
        expect(own.localName).toBe("svg");
        expect(own.getAttribute("width")).toBe("4em");
        expect(own.getAttribute("height")).toBe("20");
        expect(own.getAttribute("viewBox")).toBe("0 0 8 4");
        const held = /base64,([^)"]+)/.exec(text)?.[1];
        expect(atob(held ?? "")).toBe(SVG);
      }
    });
  });

  it("leaves an SVG the browser cannot draw a broken picture", async () => {
    drawingImages(false);
    await compose(new File(["<svg"], "pic.svg", { type: "image/svg+xml" }));
    await waitFor(async () => {
      // The tray's, which the open viewer hides from the roles, and its own.
      const drawn = [...document.querySelectorAll('img[alt="pic.svg"]')];
      expect(drawn).toHaveLength(2);
      for (const img of drawn) {
        const { type, text } = await opened(img.getAttribute("src") ?? "");
        expect({ type, text }).toEqual({
          type: "application/octet-stream",
          text: "<svg",
        });
      }
    });
  });

  it("draws an animated SVG as it was picked, so that it moves (T-1131)", async () => {
    const moving =
      '<svg xmlns="http://www.w3.org/2000/svg" width="9" height="9"><rect>' +
      '<animate attributeName="width" to="9" dur="1s"/></rect></svg>';
    await compose(new File([moving], "pic.svg", { type: "image/svg+xml" }));
    await waitFor(async () => {
      const drawn = [...document.querySelectorAll('img[alt="pic.svg"]')];
      expect(drawn).toHaveLength(2);
      for (const img of drawn) {
        const src = img.getAttribute("src") ?? "";
        expect(src).toMatch(/^data:/);
        expect(await opened(src)).toEqual({
          type: "image/svg+xml",
          text: moving,
        });
      }
    });
  });

  it("downloads the file as it was picked", async () => {
    await compose(new File([SVG], "pic.svg", { type: "image/svg+xml" }));
    const link = await screen.findByRole("link", { name: "Download" });
    expect(link.getAttribute("download")).toBe("pic.svg");
    expect((await opened(link.getAttribute("href") ?? "")).text).toBe(SVG);
  });

  it("sends the file as it was picked", async () => {
    const upload = vi
      .spyOn(api, "uploadAttachment")
      .mockRejectedValue(new Error("stop"));
    const file = new File([SVG], "pic.svg", { type: "image/svg+xml" });
    await compose(file);
    await act(async () => {
      const text = cmGetValue(document.body);
      await staging.resolve(text, "p", 1).catch(() => undefined);
    });
    expect(upload.mock.calls[0]?.[2]).toBe(file);
  });

  it("names the file's type for the tab that frames it", async () => {
    await compose(new File([HTML], "page.html", { type: "text/html" }));
    const tab = await screen.findByRole("link", { name: "Open in new tab" });
    const [[url]] = [...stagedFiles] as [[string, File]];
    expect(readStagedTab((tab as HTMLAnchorElement).hash)).toEqual({
      name: "page.html",
      mime: "text/html",
      url,
    });
  });
});

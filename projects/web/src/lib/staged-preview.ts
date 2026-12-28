import {
  declaredHtmlCharset,
  isUtf8Text,
  PREVIEW_FRAME_PATH,
  PREVIEW_FRAME_READY,
  type PreviewedFile,
} from "@todou/shared";
import { useLayoutEffect } from "react";

/**
 * The files the reader picked and has not sent yet, by the object URL the
 * tray made for each: it adds one as it makes the URL and takes it out as it
 * revokes it.
 */
export const stagedFiles = new Map<string, File>();

/**
 * The address a file not sent yet is framed at (T-1080). A document loaded
 * from an object URL runs under the policy of the page that made the URL, and
 * this one's stops inline scripts. The server's empty page brings the policy
 * a sent file has, and `usePreviewFrame` hands it the file. The object URL
 * only tells one frame from another here; what follows `#` is not sent to the
 * server.
 */
export function previewFrameSrc(url: string): string {
  return `${PREVIEW_FRAME_PATH}#${url}`;
}

/**
 * An HTML file's text, in the encoding a browser reads the sent file in: the
 * one the page names, or UTF-8, which the server says of a page that is in it
 * (T-1246), or that of the web.
 */
export async function htmlText(file: Blob): Promise<string> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  const charset =
    declaredHtmlCharset(bytes) ??
    (isUtf8Text(bytes) ? "utf-8" : "windows-1252");
  return new TextDecoder(charset).decode(bytes);
}

/**
 * What the frame is handed, by the type `/view` serves the sent file as
 * (`servedContentType`). Every text but HTML and XML is plain there, where by
 * its own type a browser may save it instead of showing it, and UTF-8, which
 * no browser guesses. Any other encoding is left to the browser's guess.
 */
async function previewed(file: Blob): Promise<PreviewedFile> {
  const type = (file.type.split(";")[0] ?? "").trim().toLowerCase();
  if (type === "text/html") return { html: await htmlText(file) };
  if (!type.startsWith("text/") || type === "text/xml") return { file };
  const plain = isUtf8Text(new Uint8Array(await file.arrayBuffer()))
    ? "text/plain;charset=utf-8"
    : "text/plain";
  return { file: new Blob([file], { type: plain }) };
}

/**
 * Hands `file` to the frame at `previewFrameSrc(url)` each time the page in
 * it asks, which it does again if the reader or the file reloads it.
 */
export function usePreviewFrame(
  url: string | undefined,
  file: Blob | undefined,
): void {
  // Before the frame drawn in the same commit can have loaded.
  useLayoutEffect(() => {
    if (url === undefined || file === undefined) return;
    const src = previewFrameSrc(url);
    const hand = async ({ data, source }: MessageEvent) => {
      if (data !== PREVIEW_FRAME_READY) return;
      const asked = [...document.querySelectorAll("iframe")].find(
        (frame) =>
          frame.contentWindow === source && frame.getAttribute("src") === src,
      );
      if (asked === undefined) return;
      const message = await previewed(file);
      // `*`: the page's origin is opaque, which no address names.
      asked.contentWindow?.postMessage(message, "*");
    };
    window.addEventListener("message", hand);
    return () => window.removeEventListener("message", hand);
  }, [url, file]);
}

/**
 * Where a new tab shows a file not sent yet. All of it stands after the `#`,
 * so that neither the file nor its name reaches the server. The type is there
 * because the file at the object URL is often under another (`inertType`).
 */
export function stagedTabHref(name: string, mime: string, url: string): string {
  return `/staged-file#${new URLSearchParams({ name, type: mime, url })}`;
}

/**
 * What `stagedTabHref` wrote after the `#`, or null for an address it did not
 * write. `readMailPart` reads its own with this.
 */
export function readStagedTab(
  hash: string,
): { name: string; mime: string; url: string } | null {
  const params = new URLSearchParams(hash.replace(/^#/, ""));
  const url = params.get("url");
  // Read with `fetch`, which would take any address.
  if (url === null || !url.startsWith("blob:")) return null;
  return {
    name: params.get("name") ?? "",
    mime: params.get("type") ?? "",
    url,
  };
}

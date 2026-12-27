import type { FileSource } from "@orz/ui-content/attachment";
import {
  htmlText,
  isUtf8,
  readStagedTab,
  stagedFiles,
} from "@/lib/staged-preview.ts";

/**
 * Whether `url` is a part of a mail (T-1062). `@orz/ui-mail` makes an object
 * URL for each but an SVG, and the only others a file has are those of the
 * composer's tray, whose file the reader picked.
 */
export function isMailPart(url: string | undefined): boolean {
  return url?.startsWith("blob:") === true && !stagedFiles.has(url);
}

/** A mail that says nothing but the HTML page in `file`. */
export async function mailOf(file: Blob): Promise<string> {
  const html = await htmlText(
    file,
    (await isUtf8(file)) ? "utf-8" : "windows-1252",
  );
  return [
    "MIME-Version: 1.0",
    "Content-Type: text/html; charset=utf-8",
    "",
    html,
  ].join("\r\n");
}

/**
 * Where a new tab shows a part of a mail, written as `stagedTabHref` is. Its
 * bytes are at `rawUrl`, as a file of no type, so the address names the type.
 */
export function mailPartHref({ name, mime = "", rawUrl = "" }: FileSource) {
  return `/mail-part#${new URLSearchParams({ name, type: mime, url: rawUrl })}`;
}

/** What `mailPartHref` wrote after the `#`, or null for another address. */
export function readMailPart(
  hash: string,
): { name: string; mime: string; url: string } | null {
  const at = readStagedTab(hash);
  if (at === null) return null;
  const params = new URLSearchParams(hash.replace(/^#/, ""));
  return { ...at, mime: params.get("type") ?? "" };
}

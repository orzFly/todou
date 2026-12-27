import { Button } from "@orz/ui/components/button";
import {
  Content,
  isHtmlFile,
  isImageFile,
  isPdfFile,
  isTextFile,
  useContentDisplay,
} from "@orz/ui-content";
import { ContentTextGate, type FileSource } from "@orz/ui-content/attachment";
import { useQuery } from "@tanstack/react-query";
import { useRouterState } from "@tanstack/react-router";
import { DownloadIcon } from "lucide-react";
import type { CSSProperties } from "react";
import { readMailPart } from "@/lib/mail-part.ts";
import { isUtf8 } from "@/lib/staged-preview.ts";
import { FileLoadFailure } from "@/pages/attachment-frame.tsx";

type Named = { name: string; mime: string };

const SVG = "image/svg+xml";

const isSvgFile = ({ name, mime }: Named) =>
  mime === SVG ||
  (!mime.startsWith("image/") &&
    isImageFile({ name, mime }) &&
    /\.svg$/i.test(name));

/**
 * Types a browser draws by itself and never reads as markup, as it does any
 * that ends in `+xml`.
 */
const DRAWN = /^(?:image|audio|video)\/[\w.-]+$/;

/**
 * Where the viewer draws the part from. A browser's menu opens the address of
 * an image or a frame as a page, and the page of an object URL is on todou's
 * origin, so only a type that runs nothing gets one of its own. An SVG has
 * `svgAddress`, and any other type is saved.
 */
async function addressOf(part: Named, file: Blob, raw: string) {
  const as = (type: string) => file.slice(0, file.size, type);
  if (isSvgFile(part)) return svgAddress(as(SVG));
  const type = isPdfFile(part) ? "application/pdf" : part.mime;
  return type === "application/pdf" || DRAWN.test(type)
    ? URL.createObjectURL(as(type))
    : raw;
}

/** What a browser takes an SVG image's own size and shape from. */
const SIZING = [
  "width",
  "height",
  "viewBox",
  "preserveAspectRatio",
  "font-size",
];

/** One clear pixel. */
const BLANK =
  "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7";

/**
 * An SVG of todou's, as large as the sender's and with nothing in it but that
 * one for a background. As a page of its own it runs and loads nothing, since
 * the sender's is still an image there. The second background keeps Firefox's
 * menu from offering to open the first by itself.
 *
 * `@orz/ui-mail` draws a mail's pictures so too, and does not export how
 * (UI-638).
 */
async function svgAddress(file: Blob): Promise<string> {
  const sent = new DOMParser().parseFromString(await file.text(), SVG);
  const own = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  for (const name of SIZING) {
    const value = sent.documentElement.getAttribute(name);
    if (value !== null) own.setAttribute(name, value);
  }
  own.setAttribute(
    "style",
    `background:url(${await dataUrl(file)}) 0 0/100% 100% no-repeat,url(${BLANK})`,
  );
  const page = new XMLSerializer().serializeToString(own);
  return `data:${SVG},${encodeURIComponent(page)}`;
}

function dataUrl(file: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

/** The part whose bytes are at `url`, as the viewer has it from the mail. */
async function readPart({
  name,
  mime,
  url,
}: Named & { url: string }): Promise<FileSource> {
  const file = await (await fetch(url)).blob();
  // One of this tab's own, which outlives the mail.
  const raw = URL.createObjectURL(
    file.slice(0, file.size, "application/octet-stream"),
  );
  return {
    kind: "file",
    name,
    mime,
    size: file.size,
    url: await addressOf({ name, mime }, file, raw),
    rawUrl: raw,
    downloadUrl: raw,
    load: async () =>
      new TextDecoder((await isUtf8(file)) ? "utf-8" : "windows-1252").decode(
        await file.arrayBuffer(),
      ),
  };
}

/**
 * Where a new tab shows a part of a mail open in another tab (T-1062), as the
 * viewer there shows it. An object URL answers every page of the origin that
 * made it, for as long as the mail is open.
 */
export function MailPartPage() {
  const hash = useRouterState({ select: (s) => s.location.hash });
  const at = readMailPart(hash);
  const part = useQuery({
    queryKey: ["mail-part", at],
    queryFn: () => {
      if (at === null) throw new Error("no part in the address");
      return readPart(at);
    },
    retry: false,
    // The part never changes under its URL, and the URL dies before the tab.
    staleTime: Number.POSITIVE_INFINITY,
  });
  if (part.isError) return <FileLoadFailure query={part} />;
  if (part.data === undefined) return null;
  return (
    <main
      className="todou-mail-part flex min-h-0 flex-1 flex-col overflow-auto"
      // The height the viewer's pane gives what it draws.
      style={{ "--orz-attachment-pane-height": "100%" } as CSSProperties}
    >
      <Part file={part.data} />
    </main>
  );
}

function Part({ file }: { file: FileSource }) {
  const drawn = useContentDisplay(file, "viewer") !== null;
  if (!drawn) {
    return (
      <Button asChild variant="outline" className="self-start">
        <a href={file.downloadUrl} download={file.name}>
          <DownloadIcon aria-hidden />
          {file.name}
        </a>
      </Button>
    );
  }
  const content = <Content source={file} placement="viewer" />;
  return isTextFile(file) && !isHtmlFile(file) ? (
    <ContentTextGate file={file} placement="viewer">
      {content}
    </ContentTextGate>
  ) : (
    content
  );
}

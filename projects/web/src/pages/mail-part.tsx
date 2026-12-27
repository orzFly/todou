import { Button } from "@orz/ui/components/button";
import {
  Content,
  isHtmlFile,
  isPdfFile,
  isTextFile,
  useContentDisplay,
} from "@orz/ui-content";
import { ContentTextGate, type FileSource } from "@orz/ui-content/attachment";
import { useQuery } from "@tanstack/react-query";
import { useRouterState } from "@tanstack/react-router";
import { DownloadIcon } from "lucide-react";
import type { CSSProperties } from "react";
import {
  inertType,
  isSvgFile,
  retyped,
  SAVED,
  svgAddress,
} from "@/lib/inert-address.ts";
import { readMailPart } from "@/lib/mail-part.ts";
import { isUtf8 } from "@/lib/staged-preview.ts";
import { FileLoadFailure } from "@/pages/attachment-frame.tsx";

type Named = { name: string; mime: string };

/** Where the viewer draws the part from; one it cannot draw is saved. */
async function addressOf(part: Named, file: Blob, raw: string) {
  if (isSvgFile(part)) return svgAddress(file);
  const type = inertType(isPdfFile(part) ? "application/pdf" : part.mime);
  return type === SAVED ? raw : URL.createObjectURL(retyped(file, type));
}

/** The part whose bytes are at `url`, as the viewer has it from the mail. */
async function readPart({
  name,
  mime,
  url,
}: Named & { url: string }): Promise<FileSource> {
  const file = await (await fetch(url)).blob();
  // One of this tab's own, which outlives the mail.
  const raw = URL.createObjectURL(retyped(file, SAVED));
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

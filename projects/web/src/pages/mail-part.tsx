import { Button } from "@orz/ui/components/button";
import {
  Content,
  isHtmlFile,
  isTextFile,
  useContentDisplay,
} from "@orz/ui-content";
import { ContentTextGate, type FileSource } from "@orz/ui-content/attachment";
import { useQuery } from "@tanstack/react-query";
import { useRouterState } from "@tanstack/react-router";
import { DownloadIcon } from "lucide-react";
import type { CSSProperties } from "react";
import { isUtf8, readStagedTab } from "@/lib/staged-preview.ts";
import { FileLoadFailure } from "@/pages/attachment-frame.tsx";

/** The part at `url`, as the viewer has it from the mail. */
async function readPart(name: string, url: string): Promise<FileSource> {
  const file = await (await fetch(url)).blob();
  return {
    kind: "file",
    name,
    mime: file.type,
    size: file.size,
    url,
    // A browser saves this one however its link is followed.
    downloadUrl: URL.createObjectURL(
      file.slice(0, file.size, "application/octet-stream"),
    ),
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
  const at = readStagedTab(hash);
  const part = useQuery({
    queryKey: ["mail-part", at?.url],
    queryFn: () => {
      if (at === null) throw new Error("no part in the address");
      return readPart(at.name, at.url);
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

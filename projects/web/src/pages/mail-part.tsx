import { Button } from "@orz/ui/components/button";
import {
  Content,
  isHtmlFile,
  isTextFile,
  useContentDisplay,
} from "@orz/ui-content";
import { ContentTextGate, type FileSource } from "@orz/ui-content/attachment";
import { useMailPartFile } from "@orz/ui-mail";
import { useQuery } from "@tanstack/react-query";
import { useRouterState } from "@tanstack/react-router";
import { DownloadIcon } from "lucide-react";
import { type CSSProperties, useMemo } from "react";
import { readMailPart } from "@/lib/mail-part.ts";
import { FileLoadFailure } from "@/pages/attachment-frame.tsx";

/**
 * Where a new tab shows a part of a mail open in another tab (T-1062), as the
 * viewer there shows it. An object URL answers every page of the origin that
 * made it, for as long as the mail is open.
 */
export function MailPartPage() {
  const hash = useRouterState({ select: (s) => s.location.hash });
  const at = readMailPart(hash);
  const content = useQuery({
    queryKey: ["mail-part", at?.url],
    queryFn: async () => {
      if (at === null) throw new Error("no part in the address");
      return (await fetch(at.url)).arrayBuffer();
    },
    retry: false,
    // The part never changes under its URL, and the URL dies before the tab.
    staleTime: Number.POSITIVE_INFINITY,
  });
  // With addresses of this tab's own, which outlive the mail.
  const part = useMailPartFile(
    at === null || content.data === undefined
      ? null
      : { name: at.name, mime: at.mime, content: content.data },
  );
  // As the mail's own list has it: some of what draws a part goes by its bytes
  // alone, and one that nothing draws is a broken picture there too.
  const file = useMemo(
    () => part && { ...part, url: part.url ?? part.downloadUrl },
    [part],
  );
  if (content.isError) return <FileLoadFailure query={content} />;
  if (file === null) return null;
  return (
    <main
      className="todou-mail-part flex min-h-0 flex-1 flex-col overflow-auto"
      // The height the viewer's pane gives what it draws.
      style={{ "--orz-attachment-pane-height": "100%" } as CSSProperties}
    >
      <Part file={file} />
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

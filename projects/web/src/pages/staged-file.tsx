import { useQuery } from "@tanstack/react-query";
import { useRouterState } from "@tanstack/react-router";
import { PdfFrame } from "@/components/shared/pdf-frame.tsx";
import { isPdfType } from "@/lib/attachment-refs.ts";
import { retyped } from "@/lib/inert-address.ts";
import {
  previewFrameSrc,
  readStagedTab,
  usePreviewFrame,
} from "@/lib/staged-preview.ts";
import { frameSandbox } from "@/lib/usercontent.ts";
import { FileLoadFailure } from "@/pages/attachment-frame.tsx";

/**
 * Where a new tab shows a file still in the composer of another tab
 * (T-1080), in the frame the viewer there has. An object URL answers every
 * page of the origin that made it, for as long as the composer keeps the
 * file.
 *
 * A PDF is framed at its object URL, without a sandbox, as the viewer frames
 * it: Chromium's PDF viewer never loads in a sandbox (T-1083). That is
 * decided by the type the object URL answers with and not by the one in the
 * address, so nothing else is ever framed that way.
 */
export function StagedFilePage() {
  const hash = useRouterState({ select: (s) => s.location.hash });
  const staged = readStagedTab(hash);
  const url = staged?.url;
  const mime = staged?.mime ?? "";
  const file = useQuery({
    queryKey: ["staged-file", url, mime],
    queryFn: async () => {
      if (url === undefined) throw new Error("no file in the address");
      const held = await (await fetch(url)).blob();
      return { pdf: isPdfType(held.type), handed: retyped(held, mime) };
    },
    retry: false,
    // The file never changes under its URL, and the URL dies before the tab.
    staleTime: Number.POSITIVE_INFINITY,
  });
  usePreviewFrame(url, file.data?.handed);
  if (file.isError) return <FileLoadFailure query={file} />;
  if (staged === null || file.data === undefined) return null;
  if (file.data.pdf) return <PdfFrame src={staged.url} title={staged.name} />;
  const src = previewFrameSrc(staged.url);
  return (
    <iframe
      src={src}
      sandbox={frameSandbox(src, false)}
      title={staged.name}
      className="todou-attachment-frame block min-h-0 w-full flex-1"
    />
  );
}

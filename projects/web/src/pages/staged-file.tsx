import { useQuery } from "@tanstack/react-query";
import { useRouterState } from "@tanstack/react-router";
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
 */
export function StagedFilePage() {
  const hash = useRouterState({ select: (s) => s.location.hash });
  const staged = readStagedTab(hash);
  const url = staged?.url;
  const file = useQuery({
    queryKey: ["staged-file", url],
    queryFn: async () => {
      if (url === undefined) throw new Error("no file in the address");
      return (await fetch(url)).blob();
    },
    retry: false,
    // The file never changes under its URL, and the URL dies before the tab.
    staleTime: Number.POSITIVE_INFINITY,
  });
  usePreviewFrame(url, file.data);
  if (file.isError) return <FileLoadFailure query={file} />;
  if (staged === null || file.data === undefined) return null;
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

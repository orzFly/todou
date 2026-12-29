import { isTouchWebKit } from "@orz/ui/lib/platform";

/**
 * A PDF in the browser's own viewer, filling the page. In an `<iframe>` iOS
 * draws the first page and no more; in an `<embed>` it draws them all, and
 * scrolls (T-1244).
 *
 * Neither has a sandbox, which Chromium's viewer never loads in, so `src` has
 * to be an address that answers as a PDF whatever is in the file. The `type`
 * here is no guard: an `<embed>` that is answered with HTML runs it.
 */
export function PdfFrame({ src, title }: { src: string; title: string }) {
  const place = "todou-attachment-frame block min-h-0 w-full flex-1";
  return isTouchWebKit() ? (
    <embed type="application/pdf" src={src} title={title} className={place} />
  ) : (
    <iframe src={src} title={title} className={place} />
  );
}

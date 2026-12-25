import { FRAME_RELOAD, type FrameReload } from "@todou/shared";

/**
 * Loads a frame again for the page in it (T-1082). Chromium sends no sign-in
 * where a sandboxed page on todou reloads itself, and what the server answers
 * then hands the asking over to this page.
 *
 * The page in the frame can send this message too, and gets by it what it
 * asked for: its own address again, as this page framed it.
 */
export function reloadFramesWhenAsked(): () => void {
  const reload = ({ data, source }: MessageEvent) => {
    if (data?.type !== FRAME_RELOAD) return;
    const { hash } = data as FrameReload;
    const frame = [...document.querySelectorAll("iframe")].find(
      ({ contentWindow }) => contentWindow === source,
    );
    if (frame?.contentWindow == null || !frame.hasAttribute("src")) return;
    const to = new URL(frame.src);
    if (typeof hash === "string" && hash !== "") to.hash = hash;
    // `replace`: a reload is no step for Back to take.
    frame.contentWindow.location.replace(to.href);
  };
  window.addEventListener("message", reload);
  return () => window.removeEventListener("message", reload);
}

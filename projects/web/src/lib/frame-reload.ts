import {
  FRAME_RELOAD,
  type FrameReload,
  NETWORK_PARAM,
  NETWORK_PASS_COOKIE,
} from "@todou/shared";

/**
 * Loads a frame again for the page in it (T-1082). Chromium sends no sign-in
 * where a sandboxed page on todou reloads itself, and what the server answers
 * then hands the asking over to this page.
 *
 * The page in the frame can send this message too, and gets by it what it
 * asked for: its own address again, as this page framed it. That is also what
 * says whether its network is on (T-1086): the attribute on the frame, which
 * the page in it cannot reach, and not the address it is at.
 */
export function reloadFramesWhenAsked(): () => void {
  const passes = new WeakMap<HTMLIFrameElement, Pass>();
  const reload = ({ data, source }: MessageEvent) => {
    if (data?.type !== FRAME_RELOAD) return;
    const { hash } = data as FrameReload;
    const frame = [...document.querySelectorAll("iframe")].find(
      ({ contentWindow }) => contentWindow === source,
    );
    if (frame?.contentWindow == null || !frame.hasAttribute("src")) return;
    const to = new URL(frame.src);
    if (to.searchParams.has(NETWORK_PARAM)) {
      const pass = leavePass(passes.get(frame));
      if (pass === null) {
        to.searchParams.delete(NETWORK_PARAM);
      } else {
        passes.set(frame, pass);
        to.searchParams.set(NETWORK_PARAM, pass.value);
      }
    }
    if (typeof hash === "string" && hash !== "") to.hash = hash;
    // `replace`: a reload is no step for Back to take.
    frame.contentWindow.location.replace(to.href);
  };
  window.addEventListener("message", reload);
  return () => window.removeEventListener("message", reload);
}

/** `unspent` counts the passes in a row that the server did not take. */
type Pass = { value: string; unspent: number };

/**
 * Leaves the server a pass for one load (`NETWORK_PASS_COOKIE`), or null
 * where it does not take them: a browser that keeps no cookies, or a proxy
 * that drops them. Asking on would go round for good, so the page is then
 * loaded with its network off. The server clears the cookie of a pass it
 * takes; one still there may also be from a load that was cut short.
 */
function leavePass(last: Pass | undefined): Pass | null {
  const unspent =
    last !== undefined && document.cookie.includes(last.value)
      ? last.unspent + 1
      : 0;
  if (unspent > 2) return null;
  const secure = window.location.protocol === "https:";
  // Not `randomUUID`, which a page over plain http does not have.
  const value = Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
  // biome-ignore lint/suspicious/noDocumentCookie: Cookie Store needs https, and answers later than the frame may ask.
  document.cookie = [
    `${secure ? "__Host-" : ""}${NETWORK_PASS_COOKIE}${value}=1`,
    "Path=/",
    "SameSite=Strict",
    "Max-Age=60",
    ...(secure ? ["Secure"] : []),
  ].join("; ");
  return document.cookie.includes(value) ? { value, unspent } : null;
}

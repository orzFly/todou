/**
 * The `sandbox` tokens a page runs under on todou's own address: its origin
 * is opaque, so its scripts have no cookies, no storage and nothing of
 * todou's. One list for the server's CSP and the web's frame attribute, as
 * below.
 *
 * Without `allow-forms` the browser drops a submission before the page's own
 * `submit` handler runs, and the button does nothing at all.
 * `allow-same-origin` would run the page as todou, and is never added here.
 * Popups and top navigation stay closed.
 */
export const OPAQUE_SANDBOX = [
  "allow-scripts",
  "allow-forms",
  "allow-downloads",
] as const;

/**
 * The `sandbox` tokens a file served from the user content site runs under
 * (T-873), one list for the server's CSP and the web's frame attribute: the
 * browser keeps only what both allow, so the two drifting apart would take
 * away whatever one of them forgot.
 *
 * `allow-same-origin` is safe only because that site is not todou's — each
 * card gets an origin of its own there. Popups, top navigation, presentation
 * and pointer lock stay closed.
 */
export const USERCONTENT_SANDBOX = [
  "allow-scripts",
  "allow-same-origin",
  "allow-forms",
  "allow-modals",
  "allow-downloads",
] as const;

/**
 * The page a file is previewed in before it is sent (T-1080). The page is
 * empty and the same for everybody; the web client posts it the file, which
 * never leaves the browser. One address for the server that answers it and
 * the client that frames it.
 */
export const PREVIEW_FRAME_PATH = "/api/preview-frame";

/** What that page posts to the page around it once it can take the file. */
export const PREVIEW_FRAME_READY = "todou:preview-frame";

/** What the client posts that page: an HTML file's text, or any other file. */
export type PreviewedFile = { html: string } | { file: Blob };

/**
 * What the server's stand-in for a framed page posts to the page around it,
 * which then loads the frame again (T-1082).
 */
export const FRAME_RELOAD = "todou:frame-reload";

/** The whole message: `hash` is the `#` the framed page was at. */
export type FrameReload = { type: typeof FRAME_RELOAD; hash: string };

import { FRAME_RELOAD } from "@todou/shared";
import type { Context } from "hono";
import { createMiddleware } from "hono/factory";
import type { AppEnv } from "../auth/middleware.ts";

/**
 * Stands in for a framed page, and has the todou page around it load the
 * frame again.
 *
 * It first moves to an address of its own: the frame is sent back to the one
 * it is at, and with a `#` in it the browser would only scroll. That also
 * drops the parameters, so in a tab, where nobody is around it, it asks for
 * the file as anybody may. Over plain http a tab gets this far.
 */
const PAGE = `<!doctype html>
<title>todou</title>
<script>
const { hash } = location;
history.replaceState(null, "", "?");
if (parent === window) location.reload();
else parent.postMessage({ type: ${JSON.stringify(FRAME_RELOAD)}, hash }, "*");
</script>
`;

/**
 * Whether a framed page made this request itself, by reloading or by going to
 * its own address. Its origin is opaque, so Chromium calls the request
 * cross-site and leaves the reader's `SameSite` cookie out; Firefox sends it.
 * The page around it asks from the same origin, so what it is answered never
 * sends it round in a circle.
 */
export function askedByFramedPage(c: Context<AppEnv>): boolean {
  return (
    c.req.header("sec-fetch-dest") === "iframe" &&
    c.req.header("sec-fetch-site") === "cross-site"
  );
}

/** The 401 of the addresses `frameReload` is on, for the OpenAPI document. */
export const frameReloadResponse = {
  description:
    "Not signed in. Chromium leaves the reader's cookie out where a framed " +
    "page asks for its own address, as by reloading. In place of the error " +
    "such a request gets a page that has the todou page around it load the " +
    "frame again.",
};

/** The stand-in, the same for every address and every caller. */
export function reloadFromAround(c: Context<AppEnv>, status: 200 | 401) {
  return c.html(PAGE, status, {
    "cache-control": "no-store",
    "content-security-policy":
      "sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline'",
  });
}

/**
 * For the addresses a page is framed at on todou (T-1082): one that reloads
 * itself without the reader's cookie gets the stand-in with its 401.
 */
export function frameReload() {
  return createMiddleware<AppEnv>(async (c, next) => {
    await next();
    if (c.res.status !== 401 || !askedByFramedPage(c)) return;
    // Cleared first, or the refusal's own headers would be merged in.
    c.res = undefined;
    c.res = reloadFromAround(c, 401);
  });
}

import { createRoute, OpenAPIHono, z } from "@hono/zod-openapi";
import { PREVIEW_FRAME_PATH, PREVIEW_FRAME_READY } from "@todou/shared";
import type { AppEnv } from "../auth/middleware.ts";
import { frameHeaders, ownAddresses } from "../http/external-content.ts";
import { frameReloadResponse } from "../middleware/frame-reload.ts";

const previewFrameRoute = createRoute({
  method: "get",
  path: "/preview-frame",
  summary: "The empty page a file is previewed in before it is sent",
  description:
    "The same page for every account. The web client frames it and posts it a " +
    "file still in the composer, which it then shows under the headers this " +
    "response carries: those of an HTML attachment on `/view` with its " +
    "network off.",
  responses: {
    200: {
      description: "The page",
      content: { "text/html": { schema: z.string() } },
    },
    401: frameReloadResponse,
  },
});

/**
 * The page that shows a file not sent yet (T-1080), waiting for the web
 * client to post it one (`PreviewedFile`).
 *
 * HTML is written into this document, which keeps its address: a document at
 * an object URL of an opaque origin may not go to any address of its own, a
 * link to `#section` included. Every other type is left to the browser at an
 * object URL. A document loaded from one runs under the policy of the page
 * that made the URL, so it is made here, where that is a sent file's.
 *
 * What the client put after the `#` goes before the file arrives, since a
 * page may read its own address. A `#` of the page's own stays, as it does
 * when a sent file reloads itself.
 *
 * Only the page around it may post. Any site can open this address in a
 * window of its own and post to that, and would have a page of its own shown
 * at todou's address.
 */
const PAGE = `<!doctype html>
<title>todou</title>
<script>
if (location.hash.startsWith("#blob:"))
  history.replaceState(null, "", location.pathname);
addEventListener("message", ({ source, data }) => {
  if (source !== parent) return;
  if (typeof data.html === "string") {
    document.open();
    document.write(data.html);
    document.close();
  } else if (data.file instanceof Blob) {
    location.replace(URL.createObjectURL(data.file));
  }
});
parent.postMessage(${JSON.stringify(PREVIEW_FRAME_READY)}, "*");
</script>
`;

export function previewFrameRoutes() {
  const app = new OpenAPIHono<AppEnv>();
  app.openapi(previewFrameRoute, (c) => {
    const { config } = c.get("appCtx");
    return c.html(PAGE, 200, {
      "cache-control": "no-store",
      ...frameHeaders({
        site: {
          kind: "todou",
          own: ownAddresses(c, config, PREVIEW_FRAME_PATH),
        },
        external: false,
        trusted: config.external_content.trusted_origins,
      }),
    });
  });
  return app;
}

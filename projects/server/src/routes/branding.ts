import { Readable } from "node:stream";
import { createRoute, OpenAPIHono, z } from "@hono/zod-openapi";
import type { AppEnv } from "../auth/middleware.ts";
import { BRAND_IMAGES, openBrandImage } from "../services/branding.ts";

const brandImageRoute = createRoute({
  method: "get",
  path: "/branding/{image}",
  summary:
    "One of the instance's own logos, as a PNG (public; the sign-in page and " +
    "the browser's tab draw it). 404 while no instance admin has set one.",
  request: {
    params: z.object({ image: z.enum(BRAND_IMAGES) }),
    query: z.object({ v: z.string().max(64).optional() }),
  },
  responses: { 200: { description: "Image stream" } },
});

export function brandingRoutes() {
  const app = new OpenAPIHono<AppEnv>();
  app.openapi(brandImageRoute, async (c) => {
    const ctx = c.get("appCtx");
    const { key, current } = await openBrandImage(
      ctx.router.system(),
      c.req.valid("param").image,
      c.req.valid("query").v,
    );
    const { stream, size } = await ctx.storage.getStream(key);
    // Not what was sent with the upload: `setBrandLogo` stores PNG alone.
    c.header("content-type", "image/png");
    c.header("content-length", String(size));
    c.header("content-disposition", "inline");
    c.header("cross-origin-resource-policy", "same-origin");
    c.header(
      "cache-control",
      current ? "public, max-age=31536000, immutable" : "no-cache",
    );
    return c.body(Readable.toWeb(stream) as ReadableStream);
  });
  return app;
}

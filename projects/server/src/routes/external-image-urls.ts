import { createRoute, OpenAPIHono, z } from "@hono/zod-openapi";
import {
  ExternalImageUrls,
  ExternalImageUrlsInput,
  ProjectRef,
} from "@todou/shared";
import type { AppEnv } from "../auth/middleware.ts";
import { RateLimitedError } from "../errors.ts";
import { SlidingWindowLimiter } from "../http/rate-limit.ts";
import { signExternalImages } from "../services/external-image/source.ts";

/** Per account. A page asks once per text, and not at all for most of them. */
export const EXTERNAL_IMAGE_URLS_LIMIT = 60;
export const EXTERNAL_IMAGE_URLS_WINDOW_MS = 60 * 1000;

const signRoute = createRoute({
  method: "post",
  path: "/{slug}/external-image-urls",
  summary: "Addresses on the image proxy for outside images in a text (member)",
  description:
    "For the images `external_images` did not bring along: those in an " +
    "embedded markdown or mermaid file, those written in a way the scan does " +
    "not recognise, and any whose address has expired. An address is signed " +
    "only if one of the texts in `in` holds it, and is null otherwise. The " +
    "image is not fetched here, so whether it can be is not known yet.",
  request: {
    params: z.object({ slug: ProjectRef }),
    body: {
      content: { "application/json": { schema: ExternalImageUrlsInput } },
    },
  },
  responses: {
    200: {
      description: "Signed addresses, keyed as asked",
      content: { "application/json": { schema: ExternalImageUrls } },
    },
    404: {
      description:
        "The image proxy is off (`external_content.image_proxy` in " +
        "`/api/version`), or one of the texts is not the caller's to read",
    },
    429: {
      description: "Too many requests from this account; see `Retry-After`",
    },
  },
});

export function externalImageUrlRoutes() {
  const app = new OpenAPIHono<AppEnv>();
  const limiter = new SlidingWindowLimiter(
    EXTERNAL_IMAGE_URLS_LIMIT,
    EXTERNAL_IMAGE_URLS_WINDOW_MS,
  );
  app.openapi(signRoute, async (c) => {
    const user = c.get("user");
    const wait = limiter.take(String(user.id));
    if (wait > 0) {
      c.header("Retry-After", String(wait));
      throw new RateLimitedError(
        `too many requests for image addresses; try again in ${wait}s`,
        wait,
      );
    }
    const { slug } = c.req.valid("param");
    return c.json(
      await signExternalImages(
        c.get("appCtx"),
        user,
        slug,
        c.req.valid("json"),
      ),
      200,
    );
  });
  return app;
}

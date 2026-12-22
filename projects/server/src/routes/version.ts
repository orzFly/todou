import { createRoute, OpenAPIHono } from "@hono/zod-openapi";
import { VersionInfo } from "@todou/shared";
import { resolveVersion } from "@todou/shared/version";
import type { AppEnv } from "../auth/middleware.ts";

const versionRoute = createRoute({
  method: "get",
  path: "/version",
  summary:
    "The running server's version string, the deployment's public " +
    "address, the user content origin and what cards may load from other " +
    "hosts (public; the web footer compares the version with its own)",
  responses: {
    200: {
      description: "The version the server was built from",
      content: { "application/json": { schema: VersionInfo } },
    },
  },
});

export function versionRoutes() {
  const app = new OpenAPIHono<AppEnv>();
  app.openapi(versionRoute, async (c) => {
    // Left out rather than sent as null when unconfigured, so a client can
    // tell "this deployment has no public address" from "this server is old
    // enough not to know the field" — both being cases to fall back on.
    const http = c.get("appCtx").config.http;
    const publicOrigin = http.public_origin;
    const usercontentOrigin = http.usercontent_origin;
    const external = c.get("appCtx").config.external_content;
    return c.json(
      {
        version: await resolveVersion(),
        ...(publicOrigin === undefined ? {} : { public_origin: publicOrigin }),
        ...(usercontentOrigin === undefined
          ? {}
          : { usercontent_origin: usercontentOrigin }),
        external_content: {
          image_proxy: external.image_proxy.origin !== undefined,
          trusted_origins: external.trusted_origins,
        },
      },
      200,
    );
  });
  return app;
}

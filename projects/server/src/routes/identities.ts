import { createRoute, OpenAPIHono, z } from "@hono/zod-openapi";
import { IdentityList } from "@todou/shared";
import type { AppEnv } from "../auth/middleware.ts";
import { configuredProviderIds } from "../auth/providers.ts";
import { SessionRequiredError } from "../errors.ts";
import { listIdentities, unlinkOwnIdentity } from "../services/identities.ts";

const listRoute = createRoute({
  method: "get",
  path: "/me/identities",
  summary:
    "The sign-ins of my account: one per provider it is linked to, " +
    "including any left under providers this server no longer configures",
  responses: {
    200: {
      description: "My identities, by provider",
      content: { "application/json": { schema: IdentityList } },
    },
  },
});

const unlinkRoute = createRoute({
  method: "delete",
  path: "/me/identities/{provider}",
  summary:
    "Unlink my account from a provider. Needs a browser session (403 " +
    "session_required for a token); refused with 409 last_sign_in when no " +
    "sign-in under a configured provider would remain. Existing sessions " +
    "and tokens are not ended",
  request: { params: z.object({ provider: z.string() }) },
  responses: { 204: { description: "Unlinked" } },
});

export function identityRoutes() {
  const app = new OpenAPIHono<AppEnv>();

  app.openapi(listRoute, async (c) => {
    const db = c.get("appCtx").router.system();
    const rows = await listIdentities(db, c.get("user").id);
    return c.json(
      {
        identities: rows.map((row) => ({
          provider: row.provider,
          subject: row.subject,
          upstream_name: row.upstreamName,
          linked_at: row.createdAt.toISOString(),
        })),
      },
      200,
    );
  });

  app.openapi(unlinkRoute, async (c) => {
    // The auth middleware has already refused every other kind of
    // Authorization header, so this one carried a token.
    if (c.req.header("authorization") !== undefined) {
      throw new SessionRequiredError();
    }
    const ctx = c.get("appCtx");
    await unlinkOwnIdentity(ctx.router.system(), {
      userId: c.get("user").id,
      provider: c.req.valid("param").provider,
      configured: configuredProviderIds(ctx.config),
    });
    return c.body(null, 204);
  });

  return app;
}

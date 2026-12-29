import { createRoute, OpenAPIHono, z } from "@hono/zod-openapi";
import { AuthMode, Me } from "@todou/shared";
import {
  clearLoginCookie,
  readLoginCookie,
  SESSION_COOKIE,
  startSession,
} from "../auth/cookies.ts";
import type { AppEnv } from "../auth/middleware.ts";
import {
  markReauthRequired,
  oidcCallback,
  oidcLinkRedirect,
  oidcLoginChoice,
  oidcLoginRedirect,
  refusedSignIn,
} from "../auth/oidc.ts";
import { findUserByIdentity } from "../auth/provision.ts";
import { destroySession } from "../auth/session.ts";
import {
  type AppContext,
  BUILTIN_SUBJECT,
  SINGLE_PROVIDER,
} from "../bootstrap.ts";
import { DomainError, UnauthorizedError } from "../errors.ts";
import { ownerRefOf, toMe } from "../services/users.ts";

const modeRoute = createRoute({
  method: "get",
  path: "/mode",
  summary:
    "How humans sign in to this deployment (public; the web login page " +
    "branches on it). To a browser whose own oidc sign-in was refused with " +
    "provision_denied, also the subject it was refused for",
  responses: {
    200: {
      description: "The configured auth mode",
      content: { "application/json": { schema: AuthMode } },
    },
  },
});

const loginRoute = createRoute({
  method: "post",
  path: "/login",
  summary:
    "Log in. In single mode no credentials are required — the session is " +
    "created for the built-in user. In oidc mode use GET /auth/login; in " +
    "forward mode the reverse proxy authenticates every request.",
  responses: {
    200: {
      description: "Session created",
      content: { "application/json": { schema: Me } },
    },
  },
});

const providerParams = z.object({ provider: z.string() });

const oidcLoginRoute = createRoute({
  method: "get",
  path: "/login",
  summary:
    "Start an oidc sign-in (oidc mode only): with one provider, the same as " +
    "GET /auth/login/{provider} for it; with several, 302 to the web login " +
    "page, which lists them",
  responses: {
    302: { description: "Redirect to the identity provider or /login" },
  },
});

const oidcProviderLoginRoute = createRoute({
  method: "get",
  path: "/login/{provider}",
  summary:
    "Start the oidc authorization-code flow with one configured provider " +
    "(302 to its IdP). An unknown provider, or one whose IdP cannot be " +
    "reached, redirects to /login instead",
  request: { params: providerParams },
  responses: {
    302: { description: "Redirect to the identity provider or /login" },
  },
});

const oidcCallbackRoute = createRoute({
  method: "get",
  path: "/callback",
  summary:
    "Redirect URI of the provider oidc: exchanges the code, creates the " +
    "session, and returns to the interrupted page. Failures redirect to " +
    "/login?error=…",
  responses: {
    302: { description: "Redirect back into the web app" },
  },
});

const oidcProviderCallbackRoute = createRoute({
  method: "get",
  path: "/callback/{provider}",
  summary:
    "Redirect URI of every other provider, for a sign-in or a link. " +
    "Failures redirect to /login?error=… (sign-in) or " +
    "/settings/sign-in?error=… (link)",
  request: { params: providerParams },
  responses: {
    302: { description: "Redirect back into the web app" },
  },
});

const oidcLinkRoute = createRoute({
  method: "get",
  path: "/link/{provider}",
  summary:
    "Link the signed-in account to an identity at another oidc provider: " +
    "302 to that IdP, which asks for credentials, then back to " +
    "/settings/sign-in. Needs a browser session; a token gets 403 " +
    "session_required",
  request: { params: providerParams },
  responses: {
    302: { description: "Redirect to the identity provider or the web app" },
  },
});

const logoutRoute = createRoute({
  method: "post",
  path: "/logout",
  summary:
    "Destroy the current session (no-op in forward mode — the proxy owns " +
    "the login state). In oidc mode the IdP session is left alone, but the " +
    "next login from this browser asks the IdP to re-authenticate " +
    "(prompt=login)",
  responses: { 204: { description: "Session destroyed" } },
});

function wrongMode(expected: string, actual: string): DomainError {
  return new DomainError(
    400,
    "wrong_auth_mode",
    `this endpoint serves auth.mode "${expected}", but the server runs "${actual}"`,
  );
}

export function authRoutes(ctx: AppContext) {
  const app = new OpenAPIHono<AppEnv>();
  const mode = ctx.config.auth.mode;

  const providers = ctx.config.oidcProviders.map(({ id, label }) => ({
    id,
    label,
  }));
  app.openapi(modeRoute, (c) => {
    if (mode !== "oidc") return c.json({ mode }, 200);
    const refused = refusedSignIn(c, ctx.config);
    if (refused === undefined) return c.json({ mode, providers }, 200);
    // From here on it is about one browser, and no cache's to hand to another.
    c.header("Cache-Control", "private, no-store");
    return c.json({ mode, providers, refused_sign_in: refused }, 200);
  });

  app.openapi(loginRoute, async (c) => {
    if (mode !== "single") throw wrongMode("single", mode);
    const db = ctx.router.system();
    const user = await findUserByIdentity(db, SINGLE_PROVIDER, BUILTIN_SUBJECT);
    if (!user) throw new UnauthorizedError("built-in user missing");

    await startSession(c, ctx.config, db, user.id);
    return c.json(toMe(user, await ownerRefOf(db, user)), 200);
  });

  app.openapi(oidcLoginRoute, async (c) => {
    if (mode !== "oidc") throw wrongMode("oidc", mode);
    return oidcLoginChoice(c, ctx);
  });

  app.openapi(oidcProviderLoginRoute, async (c) => {
    if (mode !== "oidc") throw wrongMode("oidc", mode);
    return oidcLoginRedirect(c, ctx, c.req.valid("param").provider);
  });

  app.openapi(oidcCallbackRoute, async (c) => {
    if (mode !== "oidc") throw wrongMode("oidc", mode);
    return oidcCallback(c, ctx, "oidc");
  });

  app.openapi(oidcProviderCallbackRoute, async (c) => {
    if (mode !== "oidc") throw wrongMode("oidc", mode);
    const id = c.req.valid("param").provider;
    // The provider oidc answers on the bare path only.
    return oidcCallback(c, ctx, id === "oidc" ? null : id);
  });

  app.openapi(oidcLinkRoute, async (c) => {
    if (mode !== "oidc") throw wrongMode("oidc", mode);
    return oidcLinkRedirect(c, ctx, c.req.valid("param").provider);
  });

  app.openapi(logoutRoute, async (c) => {
    if (mode === "forward") return c.body(null, 204);
    const cookie = readLoginCookie(c, ctx.config, SESSION_COOKIE);
    if (cookie) {
      const userId = await destroySession(ctx.router.system(), cookie);
      if (userId !== null) ctx.bus.publishCredentials(userId);
      clearLoginCookie(c, ctx.config, SESSION_COOKIE);
    }
    // Even with no live session here: the IdP's may still be alive.
    if (mode === "oidc") markReauthRequired(c, ctx.config);
    return c.body(null, 204);
  });

  return app;
}

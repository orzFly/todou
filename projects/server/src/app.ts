import { serveStatic } from "@hono/node-server/serve-static";
import { OpenAPIHono } from "@hono/zod-openapi";
import { resolveVersion } from "@todou/shared/version";
import { createMiddleware } from "hono/factory";
import { z } from "zod";
import { type AppEnv, authMiddleware } from "./auth/middleware.ts";
import type { AppContext } from "./bootstrap.ts";
import { registerErrorHandler } from "./error-handler.ts";
import { brandedShell } from "./http/branded-shell.ts";
import { requestHostname } from "./http/proxy.ts";
import { countLoad } from "./load.ts";
import { agentContextMiddleware } from "./middleware/agent-context.ts";
import {
  avatarBodyLimit,
  brandLogoBodyLimit,
  jsonBodyLimit,
  uploadBodyLimit,
} from "./middleware/body-limit.ts";
import { canonicalSlugMiddleware } from "./middleware/canonical-slug.ts";
import { compressMiddleware } from "./middleware/compress.ts";
import { crossOriginGuard } from "./middleware/cross-origin.ts";
import { frameReload } from "./middleware/frame-reload.ts";
import { jsonContentType } from "./middleware/json-content-type.ts";
import { forwardedHeaderTrace } from "./middleware/proxy-trace.ts";
import { securityHeaders } from "./middleware/security-headers.ts";
import { activityRoutes } from "./routes/activity.ts";
import { adminRoutes } from "./routes/admin.ts";
import { agentRoutes } from "./routes/agents.ts";
import { attachmentRoutes } from "./routes/attachments.ts";
import { authRoutes } from "./routes/auth.ts";
import { batchRoutes } from "./routes/batch.ts";
import { blockRoutes } from "./routes/blocks.ts";
import { brandingRoutes } from "./routes/branding.ts";
import {
  cliAuthPublicRoutes,
  cliAuthSessionRoutes,
} from "./routes/cli-auth.ts";
import { cliDistRoutes } from "./routes/cli-dist.ts";
import { externalImageUrlRoutes } from "./routes/external-image-urls.ts";
import { identityRoutes } from "./routes/identities.ts";
import { inboxRoutes } from "./routes/inbox.ts";
import { insightsRoutes } from "./routes/insights.ts";
import { invitePublicRoutes, inviteRoutes } from "./routes/invites.ts";
import { issueWatchRoutes } from "./routes/issue-watch.ts";
import { issueRoutes } from "./routes/issues.ts";
import { labelRoutes } from "./routes/labels.ts";
import { myMacroRoutes, projectMacroRoutes } from "./routes/macros.ts";
import { meRoutes } from "./routes/me.ts";
import { metadataRoutes } from "./routes/metadata.ts";
import { muteRoutes } from "./routes/mutes.ts";
import { serveOpenAPIDocument } from "./routes/openapi-doc.ts";
import { previewFrameRoutes } from "./routes/preview-frame.ts";
import { projectRoutes } from "./routes/projects.ts";
import { referenceRoutes } from "./routes/references.ts";
import { searchRoutes } from "./routes/search.ts";
import { specRoutes } from "./routes/spec.ts";
import { sseRoutes } from "./routes/sse.ts";
import { statusRoutes } from "./routes/statuses.ts";
import { userRoutes } from "./routes/users.ts";
import { versionRoutes } from "./routes/version.ts";
import { watcherRoutes } from "./routes/watchers.ts";
import { imageProxyApp } from "./services/external-image/app.ts";
import { usercontentApp } from "./usercontent/app.ts";
import { usercontentHostOf } from "./usercontent/host.ts";

/**
 * Zod validation failures become uniform 422 error bodies. The message is
 * the prettified error, not a generic "invalid request": strict component
 * schemas (T-19) reject hallucinated extra fields, and the offending path
 * must reach the CLI user verbatim.
 */
// biome-ignore lint/suspicious/noExplicitAny: hook signature is generic
const defaultHook = (result: any, c: any) => {
  if (!result.success) {
    return c.json(
      {
        error: {
          code: "validation_failed",
          message: z.prettifyError(result.error),
          details: result.error.issues,
        },
      },
      422,
    );
  }
};

const IMMUTABLE_CACHE = "public, max-age=31536000, immutable";
const REVALIDATE_CACHE = "no-cache";

const isApiPath = (path: string) => path === "/api" || path.startsWith("/api/");

/**
 * serveStatic finalises its response body before handing control back, so
 * Cache-Control has to be stamped on the way out rather than through its
 * onFound hook — headers set there are dropped.
 */
const cacheControl = (value: string) =>
  createMiddleware<AppEnv>(async (c, next) => {
    await next();
    if (c.res.ok) c.res.headers.set("Cache-Control", value);
  });

/**
 * Serves the built web app next to the API so the two share an origin: the
 * session cookie and the SSE stream then need no CORS or proxy-buffering
 * setup.
 */
function mountWebApp(app: OpenAPIHono<AppEnv>, root: string): void {
  const files = serveStatic({ root });

  // The shell names the instance (T-1203), so the file itself is sent only
  // where no instance admin has named it.
  const plain = serveStatic({ root, path: "index.html" });
  const shell = createMiddleware<AppEnv>(async (c, next) => {
    const html = await brandedShell(c.get("appCtx"), root);
    return html === null ? plain(c, next) : c.html(html);
  });

  // What Vite and its plugins note down about the build, the maps of its class
  // names among it, lies beside the site and is no part of it. The shell is
  // left to the last handler, which every other page's address comes to.
  const site = createMiddleware<AppEnv>((c, next) =>
    c.req.path.startsWith("/.vite/") ||
    c.req.path === "/" ||
    c.req.path === "/index.html"
      ? next()
      : files(c, next),
  );

  // Vite content-hashes everything here, so it can be cached forever. A miss
  // is a stale build reference rather than a client route — 404 it, or the
  // fallthrough below would cache the SPA shell under an asset URL forever.
  app.use("/assets/*", cacheControl(IMMUTABLE_CACHE), files);
  app.all("/assets/*", (c) => c.notFound());

  app.use("*", cacheControl(REVALIDATE_CACHE), site);
  // The web router uses browser history, so an unmatched path is a deep link
  // and must return the shell for the client to resolve. Under /api it is a
  // genuine miss instead, and has to stay machine-readable, not become HTML.
  app.on(["GET", "HEAD"], "*", (c, next) =>
    isApiPath(c.req.path) ? next() : shell(c, next),
  );
}

export function createApp(ctx: AppContext) {
  const app = new OpenAPIHono<AppEnv>({ defaultHook });
  app.use("*", countLoad());
  app.use("*", async (c, next) => {
    c.set("appCtx", ctx);
    await next();
  });
  // Ahead of everything else: on the user content site's hosts not one of
  // todou's routes, headers or static files may answer (T-873), or a card's
  // page could reach `/api/me` on its own origin.
  if (ctx.config.http.usercontent_origin !== undefined) {
    const usercontent = usercontentApp(ctx);
    app.use("*", async (c, next) => {
      if (usercontentHostOf(c, ctx.config) === null) return next();
      return usercontent.fetch(c.req.raw, c.env);
    });
  }
  // The image proxy's host just the same (T-1021): it is no place to log in,
  // and an address on it is a credential of its own.
  const proxyOrigin = ctx.config.external_content.image_proxy.origin;
  if (proxyOrigin !== undefined) {
    const proxy = imageProxyApp(ctx);
    const { hostname } = new URL(proxyOrigin);
    app.use("*", async (c, next) => {
      if (requestHostname(c, ctx.config) !== hostname) return next();
      return proxy.fetch(c.req.raw, c.env);
    });
  }
  app.use("*", forwardedHeaderTrace(ctx));
  app.use("*", securityHeaders(ctx));
  if (ctx.config.http.compression) {
    app.use("*", compressMiddleware());
  }

  // basePath (rather than a prefixed mount) so the generated OpenAPI
  // document carries the /api prefix in its paths.
  const api = new OpenAPIHono<AppEnv>({ defaultHook }).basePath("/api");
  // Both refuse on headers alone, so they go ahead of anything that reads
  // the body — and ahead of /auth, whose login is a state change too (T-620).
  api.use("*", crossOriginGuard(ctx.config));
  api.use(
    "*",
    jsonContentType(() => app),
  );
  // Body limits come before every route — including the unauthenticated
  // /auth ones — so nothing buffers an oversized request (T-70). The scoped
  // upload limits must register ahead of the API-wide JSON limit, which
  // would otherwise cut legitimate uploads off first.
  api.use("/projects/:slug/attachments", uploadBodyLimit(ctx.config));
  api.use("/me/avatar", avatarBodyLimit());
  api.use("/agents/:id/avatar", avatarBodyLimit());
  api.use("/projects/:slug/icon", avatarBodyLimit());
  api.use("/admin/branding/:logo", brandLogoBodyLimit());
  api.use("*", jsonBodyLimit(ctx.config));
  // Order matters: /auth endpoints and the OpenAPI document are registered
  // before the auth guard so they work unauthenticated; everything after
  // the guard requires a session cookie or a bearer PAT. What may stand
  // before it is a closed list: anonymous-surface.guard.test.ts fails on a
  // route that is not in it.
  api.route("/auth", authRoutes(ctx));
  api.route("/auth", cliAuthPublicRoutes(ctx));
  // Public like /auth/mode: the login page, probes and diagnostics read the
  // version without a session (and the repository is public anyway).
  api.route("/", versionRoutes());
  // Public because the sign-in page draws it, and so does the tab it is in.
  api.route("/", brandingRoutes());
  // Public for the same reason: bootstrapping a machine that has no todou
  // credentials yet is exactly what these downloads are for.
  api.route("/", cliDistRoutes(ctx));
  // Public because whoever holds a link may have no account yet, and the page
  // says who sent it and for what before it asks them to sign in (T-674).
  api.route("/", invitePublicRoutes());
  // Before the auth guard on purpose: sub-requests re-enter the app and
  // are authorized individually, and an unauthenticated mixed batch (the
  // login page pairs /auth/mode with /me) must degrade per item — a 401
  // envelope would fail the public halves with it.
  api.route(
    "/",
    batchRoutes(() => app),
  );
  serveOpenAPIDocument(api, "/openapi.json", async () => ({
    openapi: "3.1.0",
    info: {
      title: "todou",
      version: await resolveVersion(),
      description:
        "A to-do system where projects behave like GitHub-Issues-style " +
        "boards and agents are first-class machine users. A human's token " +
        "issued with the agents:act scope may send x-todou-act-as: " +
        "<agent login> to make the request as that agent — one they own, " +
        "or any agent for an instance admin. With agents:create as well, " +
        "an agent that does not exist yet is created on first use, owned " +
        "by the token's holder. Listing, issuing, rescoping and revoking " +
        "tokens, approving CLI logins, and making and revoking a project's " +
        "invite links need a browser session or a " +
        "human's token holding the auth scope; any token can read, " +
        "rotate and revoke itself through /me/token.",
    },
  }));
  // Calendar responses are private even when authentication or canonical
  // project lookup fails before their route handlers can run.
  for (const path of [
    "/projects/:slug/insights/activity",
    "/users/:ref/activity",
  ]) {
    api.use(path, async (c, next) => {
      c.header("Cache-Control", "private, no-store");
      await next();
    });
  }
  // Around the guard, whose refusal they answer.
  api.use("/projects/:slug/attachments/:id/view/*", frameReload());
  api.use("/preview-frame", frameReload());
  api.use("*", authMiddleware(ctx));
  api.use("*", agentContextMiddleware());
  // Both shapes: the bare project endpoints and everything nested under one.
  api.use("/projects/:slug", canonicalSlugMiddleware());
  api.use("/projects/:slug/*", canonicalSlugMiddleware());
  api.route("/auth", cliAuthSessionRoutes());
  api.route("/", activityRoutes());
  api.route("/", meRoutes());
  api.route("/", identityRoutes());
  api.route("/", inboxRoutes());
  api.route("/", inviteRoutes());
  api.route("/", muteRoutes());
  api.route("/", myMacroRoutes());
  api.route("/", userRoutes());
  api.route("/", previewFrameRoutes());
  api.route("/agents", agentRoutes());
  api.route("/admin", adminRoutes());
  api.route("/projects", projectRoutes());
  api.route("/projects", statusRoutes());
  api.route("/projects", referenceRoutes());
  api.route("/projects", labelRoutes());
  api.route("/projects", projectMacroRoutes());
  api.route("/projects", insightsRoutes());
  api.route("/projects", metadataRoutes());
  api.route("/projects", issueRoutes());
  api.route("/projects", blockRoutes());
  api.route("/projects", searchRoutes());
  api.route("/projects", specRoutes());
  api.route("/projects", attachmentRoutes());
  api.route("/projects", externalImageUrlRoutes());
  // Mounted at the root: sseRoutes carries both the user-level /events feed
  // and the per-project /projects/{slug}/events view (T-122).
  api.route("/", sseRoutes());
  // Both /watchers and /projects/{slug}/watchers (T-540).
  api.route("/", watcherRoutes());
  // PUT/DELETE /projects/{slug}/issues/{number}/watch (T-669).
  api.route("/", issueWatchRoutes());

  app.route("/", api);
  if (ctx.config.http.static_dir) {
    mountWebApp(app, ctx.config.http.static_dir);
  }
  registerErrorHandler(app);
  return app;
}

export type App = ReturnType<typeof createApp>;

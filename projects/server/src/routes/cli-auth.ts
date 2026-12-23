import { createRoute, OpenAPIHono, z } from "@hono/zod-openapi";
import {
  CliAuthApproveInput,
  CliAuthApproveResult,
  CliAuthGrantCreated,
  CliAuthGrantCreateInput,
  CliAuthPollInput,
  CliAuthPollResult,
  CliAuthRequestCreated,
  CliAuthRequestCreateInput,
  CliAuthRequestInfo,
} from "@todou/shared";
import { requireAuthScope } from "../auth/capability.ts";
import type { AppEnv } from "../auth/middleware.ts";
import type { AppContext } from "../bootstrap.ts";
import { RateLimitedError } from "../errors.ts";
import { clientAddress } from "../http/proxy.ts";
import { rateLimitKey, SlidingWindowLimiter } from "../http/rate-limit.ts";
import {
  approveCliAuthRequest,
  createCliAuthGrant,
  createCliAuthRequest,
  denyCliAuthRequest,
  pollCliAuthRequest,
  readCliAuthRequestByCode,
} from "../services/cli-auth.ts";

/**
 * Per source address. Unauthenticated creation is otherwise unbounded, and
 * an unlimited supply of fresh codes is what lets a phishing link be
 * re-armed forever (T-638). Ten covers a person retrying a login, and
 * several agents bootstrapped from one machine, within the window.
 */
export const CLI_AUTH_CREATE_LIMIT = 10;
export const CLI_AUTH_CREATE_WINDOW_MS = 10 * 60 * 1000;

const idParam = z.object({ id: z.coerce.number().int().positive() });
// Deliberately loose: the page's URL carries the dashed display form, and
// the service normalizes before looking anything up.
const codeParam = z.object({ code: z.string().min(1).max(32) });
const jsonBody = <T extends z.ZodType>(schema: T) => ({
  content: { "application/json": { schema } },
});

const createRequestRoute = createRoute({
  method: "post",
  path: "/cli/requests",
  summary:
    "Start a browser authorization for a CLI that has no credentials yet " +
    "(public). Returns the one-time code to show the user and the secret " +
    "to poll with.",
  request: { body: jsonBody(CliAuthRequestCreateInput) },
  responses: {
    201: { description: "Request created", ...jsonBody(CliAuthRequestCreated) },
    429: { description: "Too many requests from this address" },
  },
});

const pollRequestRoute = createRoute({
  method: "post",
  path: "/cli/requests/{id}/poll",
  summary:
    "Collect the outcome of a pending authorization, or redeem a grant " +
    "(public; the poll secret is the credential, for a grant together with " +
    "the verifier). The token is minted here and the request consumed, so " +
    "an outcome is collectable exactly once.",
  request: { params: idParam, body: jsonBody(CliAuthPollInput) },
  responses: {
    200: { description: "Current outcome", ...jsonBody(CliAuthPollResult) },
  },
});

const byCodeRoute = createRoute({
  method: "get",
  path: "/cli/requests/by-code/{code}",
  summary:
    "What the authorization page shows for a one-time code, so the user " +
    "can check it against their terminal",
  request: { params: codeParam },
  responses: {
    200: { description: "Pending request", ...jsonBody(CliAuthRequestInfo) },
  },
});

// Addressed by code, never by id: the code is what the approver read off
// the terminal, and the ids are sequential (T-655).
const approveRoute = createRoute({
  method: "post",
  path: "/cli/requests/by-code/{code}/approve",
  middleware: [requireAuthScope],
  summary:
    "Authorize a pending CLI request as myself, an agent I own, or a new " +
    "agent created here",
  request: { params: codeParam, body: jsonBody(CliAuthApproveInput) },
  responses: {
    200: { description: "Approved", ...jsonBody(CliAuthApproveResult) },
  },
});

const denyRoute = createRoute({
  method: "post",
  path: "/cli/requests/by-code/{code}/deny",
  summary:
    "Refuse a pending CLI request, so the waiting terminal fails at once " +
    "instead of timing out",
  request: { params: codeParam },
  responses: { 204: { description: "Denied" } },
});

const createGrantRoute = createRoute({
  method: "post",
  path: "/cli/grants",
  middleware: [requireAuthScope],
  summary:
    "Approve a browser login as myself, an agent I own, or a new agent " +
    "created here. Returns a one-time grant for the page to deliver to the " +
    "waiting CLI, which redeems it by polling; no token is in it.",
  request: { body: jsonBody(CliAuthGrantCreateInput) },
  responses: {
    201: { description: "Grant created", ...jsonBody(CliAuthGrantCreated) },
  },
});

/** Mounted before the auth guard: the caller is a CLI with no token yet. */
export function cliAuthPublicRoutes(ctx: AppContext) {
  const app = new OpenAPIHono<AppEnv>();
  const limiter = new SlidingWindowLimiter(
    CLI_AUTH_CREATE_LIMIT,
    CLI_AUTH_CREATE_WINDOW_MS,
  );

  app.openapi(createRequestRoute, async (c) => {
    const ip = clientAddress(c, ctx.config);
    const wait = ip === null ? 0 : limiter.take(rateLimitKey(ip));
    if (wait > 0) {
      c.header("Retry-After", String(wait));
      throw new RateLimitedError(
        `too many authorization requests from this address; try again in ${wait}s`,
        wait,
      );
    }
    const db = ctx.router.system();
    const requester = { ip, userAgent: c.req.header("user-agent") ?? null };
    return c.json(
      await createCliAuthRequest(db, c.req.valid("json"), requester),
      201,
    );
  });

  app.openapi(pollRequestRoute, async (c) => {
    const { id } = c.req.valid("param");
    return c.json(await pollCliAuthRequest(ctx, id, c.req.valid("json")), 200);
  });

  return app;
}

/** Mounted after the auth guard: these are the browser's half of the flow. */
export function cliAuthSessionRoutes() {
  const app = new OpenAPIHono<AppEnv>();

  app.openapi(byCodeRoute, async (c) => {
    const db = c.get("appCtx").router.system();
    const { code } = c.req.valid("param");
    return c.json(await readCliAuthRequestByCode(db, code), 200);
  });

  app.openapi(approveRoute, async (c) => {
    const { code } = c.req.valid("param");
    const { target } = c.req.valid("json");
    const approved = await approveCliAuthRequest(
      c.get("appCtx"),
      c.get("user"),
      code,
      target,
    );
    return c.json(approved, 200);
  });

  app.openapi(createGrantRoute, async (c) => {
    const ctx = c.get("appCtx");
    const requester = {
      ip: clientAddress(c, ctx.config),
      userAgent: c.req.header("user-agent") ?? null,
    };
    return c.json(
      await createCliAuthGrant(
        ctx,
        c.get("user"),
        c.req.valid("json"),
        requester,
      ),
      201,
    );
  });

  app.openapi(denyRoute, async (c) => {
    const { code } = c.req.valid("param");
    await denyCliAuthRequest(c.get("appCtx").router.system(), code);
    return c.body(null, 204);
  });

  return app;
}

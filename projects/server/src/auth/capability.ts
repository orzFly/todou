import { createMiddleware } from "hono/factory";
import { ForbiddenError, ScopeRequiredError } from "../errors.ts";
import type { AppEnv } from "./middleware.ts";
import type { PresentedToken, UserRow } from "./pat.ts";

/**
 * Whether this request may manage tokens or approve CLI logins (T-640), bind
 * sign-ins and grant instance admin from Administration (T-909), or make and
 * revoke a project's invite links (T-674): a human, through a session or
 * forward identity, or through a token they gave `auth`. An act-as request's
 * user is already the agent, so no scope on the human's token lends it this.
 */
export function hasAuthCapability(
  user: Pick<UserRow, "kind">,
  token: PresentedToken | null,
): boolean {
  return (
    user.kind === "human" && (token === null || token.scopes.includes("auth"))
  );
}

/**
 * Goes on a credential route's `middleware`, which @hono/zod-openapi runs
 * ahead of its parameter and body validators: a caller without the
 * capability gets the 403 whatever else is wrong with the request.
 */
export const requireAuthScope = createMiddleware<AppEnv>(async (c, next) => {
  const user = c.get("user");
  if (user.kind !== "human") {
    throw new ForbiddenError(
      "an agent cannot manage credentials: tokens, CLI logins, sign-ins, invite links or instance admin",
    );
  }
  if (!hasAuthCapability(user, c.get("token"))) {
    throw new ScopeRequiredError("auth");
  }
  await next();
});

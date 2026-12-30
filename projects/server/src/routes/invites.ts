import { createRoute, OpenAPIHono, type z } from "@hono/zod-openapi";
import {
  InviteJoined,
  InviteOpened,
  InvitePreview,
  InviteTokenInput,
} from "@todou/shared";
import type { AppEnv } from "../auth/middleware.ts";
import {
  joinByInvite,
  openInvite,
  previewInvite,
} from "../services/invites.ts";

const jsonBody = <T extends z.ZodType>(schema: T) => ({
  content: { "application/json": { schema } },
});

const previewRoute = createRoute({
  method: "post",
  path: "/invites/preview",
  summary:
    "What an invite link is for (public; the link's token is the " +
    "credential). Uses nothing up. Every link that does not work is the " +
    "same 404 as one that never existed.",
  request: { body: jsonBody(InviteTokenInput) },
  responses: {
    200: { description: "The invite", ...jsonBody(InvitePreview) },
  },
});

const openRoute = createRoute({
  method: "post",
  path: "/invites/open",
  summary:
    "What an invite link is to me: an invite I can accept, or a project I " +
    "am in already, whether or not the link still works. Uses nothing up. " +
    "People only.",
  request: { body: jsonBody(InviteTokenInput) },
  responses: {
    200: { description: "Exactly one of the two", ...jsonBody(InviteOpened) },
  },
});

const joinRoute = createRoute({
  method: "post",
  path: "/invites/join",
  summary:
    "Join a project by an invite link, in the role it gives. 409 where I am " +
    "a member already, whose role this never changes. People only.",
  request: { body: jsonBody(InviteTokenInput) },
  responses: { 200: { description: "Joined", ...jsonBody(InviteJoined) } },
});

export function invitePublicRoutes() {
  const app = new OpenAPIHono<AppEnv>();
  app.openapi(previewRoute, async (c) =>
    c.json(
      await previewInvite(c.get("appCtx"), c.req.valid("json").token),
      200,
    ),
  );
  return app;
}

export function inviteRoutes() {
  const app = new OpenAPIHono<AppEnv>();
  app.openapi(openRoute, async (c) =>
    c.json(
      await openInvite(
        c.get("appCtx"),
        c.get("user"),
        c.req.valid("json").token,
      ),
      200,
    ),
  );
  app.openapi(joinRoute, async (c) =>
    c.json(
      await joinByInvite(
        c.get("appCtx"),
        c.get("user"),
        c.req.valid("json").token,
      ),
      200,
    ),
  );
  return app;
}

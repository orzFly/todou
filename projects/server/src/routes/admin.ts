import { createRoute, OpenAPIHono, z } from "@hono/zod-openapi";
import { ProjectCreationSettings, UserProjectLimit } from "@todou/shared";
import type { AppEnv } from "../auth/middleware.ts";
import type { UserRow } from "../auth/pat.ts";
import type { Db } from "../db/driver.ts";
import { ValidationFailedError } from "../errors.ts";
import { requireInstanceAdmin } from "../services/access.ts";
import {
  readProjectCreationSettings,
  readUserProjectLimit,
  writeProjectCreationSettings,
  writeUserProjectLimit,
} from "../services/project-creation.ts";
import { findUserByRef } from "../services/users.ts";

const jsonBody = <T extends z.ZodType>(schema: T) => ({
  content: { "application/json": { schema } },
});

const userParams = z.object({ ref: z.string().min(1).max(64) });

const getProjectCreationRoute = createRoute({
  method: "get",
  path: "/project-creation",
  summary: "Who may create projects (instance admin)",
  responses: {
    200: { description: "The setting", ...jsonBody(ProjectCreationSettings) },
  },
});

const putProjectCreationRoute = createRoute({
  method: "put",
  path: "/project-creation",
  summary: "Set who may create projects (instance admin)",
  request: { body: jsonBody(ProjectCreationSettings) },
  responses: {
    200: { description: "As stored", ...jsonBody(ProjectCreationSettings) },
  },
});

const getUserProjectLimitRoute = createRoute({
  method: "get",
  path: "/users/{ref}/project-limit",
  summary: "One account's own project limit (instance admin)",
  description:
    "{ref} is an id when all digits, a login otherwise. An agent with an " +
    "owner counts against that owner and has no limit of its own: 422.",
  request: { params: userParams },
  responses: {
    200: { description: "The override", ...jsonBody(UserProjectLimit) },
  },
});

const putUserProjectLimitRoute = createRoute({
  method: "put",
  path: "/users/{ref}/project-limit",
  summary: "Set or clear one account's own project limit (instance admin)",
  description:
    "Replaces the override whole: an object sets it, null removes it so " +
    "the account follows the deployment-wide setting again.",
  request: { params: userParams, body: jsonBody(UserProjectLimit) },
  responses: {
    200: { description: "As stored", ...jsonBody(UserProjectLimit) },
  },
});

/**
 * An account an override can be set on. An agent with an owner is never the
 * account a creation is judged against, so a value stored on it would never
 * be read; refusing it says where the value belongs instead.
 */
async function limitSubject(db: Db, ref: string): Promise<UserRow> {
  const row = await findUserByRef(db, ref);
  if (row.kind === "machine" && row.ownerId !== null) {
    const owner = await findUserByRef(db, String(row.ownerId));
    throw new ValidationFailedError(
      `${row.login} is an agent and counts against its owner ${owner.login}; set the limit on the owner`,
    );
  }
  return row;
}

/** The deployment's own settings (T-660). */
export function adminRoutes() {
  const app = new OpenAPIHono<AppEnv>();

  // Ahead of every route's own validation, so a caller who may not use these
  // routes hears that, rather than what is wrong with the body they sent.
  app.use("*", async (c, next) => {
    requireInstanceAdmin(c.get("user"));
    await next();
  });

  app.openapi(getProjectCreationRoute, async (c) => {
    const db = c.get("appCtx").router.system();
    return c.json(await readProjectCreationSettings(db), 200);
  });

  // Replaces the value whole and never reads the old one, so it is also the
  // way out when a hand edit has left a value nothing can read.
  app.openapi(putProjectCreationRoute, async (c) => {
    const db = c.get("appCtx").router.system();
    return c.json(
      await writeProjectCreationSettings(db, c.req.valid("json")),
      200,
    );
  });

  app.openapi(getUserProjectLimitRoute, async (c) => {
    const db = c.get("appCtx").router.system();
    const row = await limitSubject(db, c.req.valid("param").ref);
    return c.json(await readUserProjectLimit(db, row.id), 200);
  });

  app.openapi(putUserProjectLimitRoute, async (c) => {
    const db = c.get("appCtx").router.system();
    const row = await limitSubject(db, c.req.valid("param").ref);
    return c.json(
      await writeUserProjectLimit(db, row.id, c.req.valid("json")),
      200,
    );
  });

  return app;
}

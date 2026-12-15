import { createRoute, OpenAPIHono, z } from "@hono/zod-openapi";
import {
  Macro,
  MacroOrderInput,
  MyMacroCreateInput,
  MyMacroUpdateInput,
  ProjectMacroCreateInput,
  ProjectMacroUpdateInput,
  ProjectRef,
} from "@todou/shared";
import type { AppEnv } from "../auth/middleware.ts";
import {
  createMyMacro,
  createProjectMacro,
  deleteMyMacro,
  deleteProjectMacro,
  listMyMacros,
  listProjectMacros,
  orderMyMacros,
  orderProjectMacros,
  updateMyMacro,
  updateProjectMacro,
} from "../services/macros.ts";
import { roleTag } from "./role-tag.ts";

const macroId = z.coerce.number().int().positive();
const myParams = z.object({ id: macroId });
const slugParam = z.object({ slug: ProjectRef });
const projectParams = z.object({ slug: ProjectRef, id: macroId });
const jsonBody = <T extends z.ZodType>(schema: T) => ({
  content: { "application/json": { schema } },
});

const LIST_ORDER = "comment macros first, then issue macros, each in its order";

// — a person's own (T-1002) —

const myListRoute = createRoute({
  method: "get",
  path: "/me/macros",
  summary: "My macros",
  responses: {
    200: { description: LIST_ORDER, ...jsonBody(z.array(Macro)) },
  },
});

const myCreateRoute = createRoute({
  method: "post",
  path: "/me/macros",
  summary: "Save a macro of my own, last in its list",
  request: { body: jsonBody(MyMacroCreateInput) },
  responses: { 201: { description: "Created", ...jsonBody(Macro) } },
});

const myOrderRoute = createRoute({
  method: "put",
  path: "/me/macros/order",
  summary: "Reorder my macros of one kind",
  request: { body: jsonBody(MacroOrderInput) },
  responses: {
    200: {
      description: "That kind, in its new order",
      ...jsonBody(z.array(Macro)),
    },
  },
});

const myPatchRoute = createRoute({
  method: "patch",
  path: "/me/macros/{id}",
  summary: "Edit a macro of my own",
  request: { params: myParams, body: jsonBody(MyMacroUpdateInput) },
  responses: { 200: { description: "Updated", ...jsonBody(Macro) } },
});

const myDeleteRoute = createRoute({
  method: "delete",
  path: "/me/macros/{id}",
  summary: "Delete a macro of my own",
  request: { params: myParams },
  responses: { 204: { description: "Deleted" } },
});

export function myMacroRoutes() {
  const app = new OpenAPIHono<AppEnv>();

  app.openapi(myListRoute, async (c) =>
    c.json(await listMyMacros(c.get("appCtx"), c.get("user")), 200),
  );

  app.openapi(myCreateRoute, async (c) =>
    c.json(
      await createMyMacro(c.get("appCtx"), c.get("user"), c.req.valid("json")),
      201,
    ),
  );

  app.openapi(myOrderRoute, async (c) =>
    c.json(
      await orderMyMacros(c.get("appCtx"), c.get("user"), c.req.valid("json")),
      200,
    ),
  );

  app.openapi(myPatchRoute, async (c) =>
    c.json(
      await updateMyMacro(
        c.get("appCtx"),
        c.get("user"),
        c.req.valid("param").id,
        c.req.valid("json"),
      ),
      200,
    ),
  );

  app.openapi(myDeleteRoute, async (c) => {
    await deleteMyMacro(
      c.get("appCtx"),
      c.get("user"),
      c.req.valid("param").id,
    );
    return c.body(null, 204);
  });

  return app;
}

// — a project's shared ones —

const projectListRoute = createRoute({
  method: "get",
  path: "/{slug}/macros",
  summary: `The project's shared macros ${roleTag("macro.list")}`,
  request: { params: slugParam },
  responses: {
    200: { description: LIST_ORDER, ...jsonBody(z.array(Macro)) },
  },
});

const projectCreateRoute = createRoute({
  method: "post",
  path: "/{slug}/macros",
  summary: `Share a macro in the project ${roleTag("macro.manage")}`,
  request: { params: slugParam, body: jsonBody(ProjectMacroCreateInput) },
  responses: { 201: { description: "Created", ...jsonBody(Macro) } },
});

const projectOrderRoute = createRoute({
  method: "put",
  path: "/{slug}/macros/order",
  summary: `Reorder the project's shared macros of one kind ${roleTag("macro.manage")}`,
  request: { params: slugParam, body: jsonBody(MacroOrderInput) },
  responses: {
    200: {
      description: "That kind, in its new order",
      ...jsonBody(z.array(Macro)),
    },
  },
});

const projectPatchRoute = createRoute({
  method: "patch",
  path: "/{slug}/macros/{id}",
  summary: `Edit a shared macro ${roleTag("macro.manage")}`,
  request: { params: projectParams, body: jsonBody(ProjectMacroUpdateInput) },
  responses: { 200: { description: "Updated", ...jsonBody(Macro) } },
});

const projectDeleteRoute = createRoute({
  method: "delete",
  path: "/{slug}/macros/{id}",
  summary: `Delete a shared macro ${roleTag("macro.manage")}`,
  request: { params: projectParams },
  responses: { 204: { description: "Deleted" } },
});

export function projectMacroRoutes() {
  const app = new OpenAPIHono<AppEnv>();

  app.openapi(projectListRoute, async (c) =>
    c.json(
      await listProjectMacros(
        c.get("appCtx"),
        c.get("user"),
        c.req.valid("param").slug,
      ),
      200,
    ),
  );

  app.openapi(projectCreateRoute, async (c) =>
    c.json(
      await createProjectMacro(
        c.get("appCtx"),
        c.get("user"),
        c.req.valid("param").slug,
        c.req.valid("json"),
      ),
      201,
    ),
  );

  app.openapi(projectOrderRoute, async (c) =>
    c.json(
      await orderProjectMacros(
        c.get("appCtx"),
        c.get("user"),
        c.req.valid("param").slug,
        c.req.valid("json"),
      ),
      200,
    ),
  );

  app.openapi(projectPatchRoute, async (c) => {
    const { slug, id } = c.req.valid("param");
    return c.json(
      await updateProjectMacro(
        c.get("appCtx"),
        c.get("user"),
        slug,
        id,
        c.req.valid("json"),
      ),
      200,
    );
  });

  app.openapi(projectDeleteRoute, async (c) => {
    const { slug, id } = c.req.valid("param");
    await deleteProjectMacro(c.get("appCtx"), c.get("user"), slug, id);
    return c.body(null, 204);
  });

  return app;
}

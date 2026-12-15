import { createRoute, OpenAPIHono, z } from "@hono/zod-openapi";
import {
  Label,
  LabelCreateInput,
  LabelUpdateInput,
  LabelUsage,
  ProjectRef,
} from "@todou/shared";
import type { AppEnv } from "../auth/middleware.ts";
import {
  createLabel,
  deleteLabel,
  listLabels,
  listLabelUsage,
  updateLabel,
} from "../services/labels.ts";
import { roleTag } from "./role-tag.ts";

const slugParam = z.object({ slug: ProjectRef });
const labelParams = z.object({
  slug: ProjectRef,
  labelId: z.coerce.number().int().positive(),
});
const jsonBody = <T extends z.ZodType>(schema: T) => ({
  content: { "application/json": { schema } },
});

const listRoute = createRoute({
  method: "get",
  path: "/{slug}/labels",
  summary: "Project labels",
  request: { params: slugParam },
  responses: {
    200: {
      description:
        "Labels: those without a scope first, then scoped ones by scope, then by value",
      ...jsonBody(z.array(Label)),
    },
  },
});

const usageRoute = createRoute({
  method: "get",
  path: "/{slug}/labels/usage",
  summary: "How many issues carry each label, open and in all",
  request: { params: slugParam },
  responses: {
    200: { description: "Label usage", ...jsonBody(z.array(LabelUsage)) },
  },
});

const createRouteDef = createRoute({
  method: "post",
  path: "/{slug}/labels",
  summary: `Create a label ${roleTag("label.create")}`,
  request: { params: slugParam, body: jsonBody(LabelCreateInput) },
  responses: { 201: { description: "Created", ...jsonBody(Label) } },
});

const patchRoute = createRoute({
  method: "patch",
  path: "/{slug}/labels/{labelId}",
  summary: `Update a label ${roleTag("label.update")}`,
  request: { params: labelParams, body: jsonBody(LabelUpdateInput) },
  responses: { 200: { description: "Updated", ...jsonBody(Label) } },
});

const deleteRoute = createRoute({
  method: "delete",
  path: "/{slug}/labels/{labelId}",
  summary: `Delete a label ${roleTag("label.delete")}`,
  request: { params: labelParams },
  responses: { 204: { description: "Deleted" } },
});

export function labelRoutes() {
  const app = new OpenAPIHono<AppEnv>();

  app.openapi(listRoute, async (c) =>
    c.json(
      await listLabels(
        c.get("appCtx"),
        c.get("user"),
        c.req.valid("param").slug,
      ),
      200,
    ),
  );

  app.openapi(usageRoute, async (c) =>
    c.json(
      await listLabelUsage(
        c.get("appCtx"),
        c.get("user"),
        c.req.valid("param").slug,
      ),
      200,
    ),
  );

  app.openapi(createRouteDef, async (c) =>
    c.json(
      await createLabel(
        c.get("appCtx"),
        c.get("user"),
        c.req.valid("param").slug,
        c.req.valid("json"),
      ),
      201,
    ),
  );

  app.openapi(patchRoute, async (c) => {
    const { slug, labelId } = c.req.valid("param");
    return c.json(
      await updateLabel(
        c.get("appCtx"),
        c.get("user"),
        slug,
        labelId,
        c.req.valid("json"),
      ),
      200,
    );
  });

  app.openapi(deleteRoute, async (c) => {
    const { slug, labelId } = c.req.valid("param");
    await deleteLabel(c.get("appCtx"), c.get("user"), slug, labelId);
    return c.body(null, 204);
  });

  return app;
}

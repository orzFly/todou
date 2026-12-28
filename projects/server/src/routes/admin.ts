import { createRoute, OpenAPIHono, z } from "@hono/zod-openapi";
import {
  AdminProject,
  AdminUser,
  AdminUserUpdateInput,
  BRAND_LOGOS,
  Branding,
  BrandingUpdateInput,
  IdentityBindInput,
  InstanceAdminInput,
  ProjectCreationSettings,
  UserProjectLimit,
} from "@todou/shared";
import type { Context } from "hono";
import { requireAuthScope } from "../auth/capability.ts";
import type { AppEnv } from "../auth/middleware.ts";
import type { UserRow } from "../auth/pat.ts";
import type { AppContext } from "../bootstrap.ts";
import { ValidationFailedError } from "../errors.ts";
import { requireInstanceAdmin } from "../services/access.ts";
import { listAdminProjects } from "../services/admin-projects.ts";
import {
  adminUserOf,
  bindAccountIdentity,
  disableAccount,
  enableAccount,
  listAdminUsers,
  resolveAccount,
  setAccountInstanceAdmin,
  unbindAccountIdentity,
} from "../services/admin-users.ts";
import {
  deleteBrandLogo,
  readBranding,
  setBrandLogo,
  updateBranding,
} from "../services/branding.ts";
import { deleteAvatar, setAvatar, updateProfile } from "../services/profile.ts";
import {
  readProjectCreationSettings,
  readUserProjectLimit,
  writeProjectCreationSettings,
  writeUserProjectLimit,
} from "../services/project-creation.ts";

const jsonBody = <T extends z.ZodType>(schema: T) => ({
  content: { "application/json": { schema } },
});

const userParams = z.object({ ref: z.string().min(1).max(64) });
const identityParams = userParams.extend({ provider: z.string().min(1) });

const adminUserResponse = {
  200: { description: "The account, as changed", ...jsonBody(AdminUser) },
};

const avatarBody = {
  content: {
    "multipart/form-data": {
      schema: z.object({
        file: z
          .custom<File>((v: unknown) => v instanceof File, "file required")
          .openapi({ type: "string", format: "binary" }),
      }),
    },
  },
};

const listProjectsRoute = createRoute({
  method: "get",
  path: "/projects",
  summary: "Every project, with its creator and member count (instance admin)",
  responses: {
    200: { description: "By id", ...jsonBody(z.array(AdminProject)) },
  },
});

const listUsersRoute = createRoute({
  method: "get",
  path: "/users",
  summary: "Every account, people and agents, with sign-ins (instance admin)",
  responses: {
    200: { description: "By id", ...jsonBody(z.array(AdminUser)) },
  },
});

const updateUserRoute = createRoute({
  method: "patch",
  path: "/users/{ref}",
  summary: "Edit an account's login or display name (instance admin)",
  request: { params: userParams, body: jsonBody(AdminUserUpdateInput) },
  responses: adminUserResponse,
});

const uploadUserAvatarRoute = createRoute({
  method: "post",
  path: "/users/{ref}/avatar",
  summary: "Upload an account's avatar (instance admin, multipart)",
  request: { params: userParams, body: avatarBody },
  responses: adminUserResponse,
});

const deleteUserAvatarRoute = createRoute({
  method: "delete",
  path: "/users/{ref}/avatar",
  summary: "Remove an account's avatar (instance admin)",
  request: { params: userParams },
  responses: adminUserResponse,
});

const instanceAdminRoute = createRoute({
  method: "put",
  path: "/users/{ref}/instance-admin",
  middleware: [requireAuthScope],
  summary: "Grant or revoke instance admin (instance admin; not your own)",
  request: { params: userParams, body: jsonBody(InstanceAdminInput) },
  responses: adminUserResponse,
});

const disableUserRoute = createRoute({
  method: "post",
  path: "/users/{ref}/disable",
  summary:
    "Deactivate an account: a person is signed out and their agents stop; an agent's tokens are revoked (instance admin)",
  request: { params: userParams },
  responses: adminUserResponse,
});

const enableUserRoute = createRoute({
  method: "post",
  path: "/users/{ref}/enable",
  summary: "Reactivate an account (instance admin)",
  request: { params: userParams },
  responses: adminUserResponse,
});

const bindIdentityRoute = createRoute({
  method: "put",
  path: "/users/{ref}/identities/{provider}",
  middleware: [requireAuthScope],
  summary:
    "Bind or replace an account's sign-in on one provider (instance admin)",
  request: { params: identityParams, body: jsonBody(IdentityBindInput) },
  responses: adminUserResponse,
});

const unbindIdentityRoute = createRoute({
  method: "delete",
  path: "/users/{ref}/identities/{provider}",
  middleware: [requireAuthScope],
  summary: "Remove an account's sign-in on one provider (instance admin)",
  request: { params: identityParams },
  responses: adminUserResponse,
});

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

const brandingResponse = {
  200: { description: "The branding, as it is now", ...jsonBody(Branding) },
};

const logoParams = z.object({ logo: z.enum(BRAND_LOGOS) });

const pngPart = z
  .custom<File>((v: unknown) => v instanceof File, "file required")
  .openapi({ type: "string", format: "binary" });

const getBrandingRoute = createRoute({
  method: "get",
  path: "/branding",
  summary: "The instance's own name and logos (instance admin)",
  responses: brandingResponse,
});

const updateBrandingRoute = createRoute({
  method: "patch",
  path: "/branding",
  summary: "Set the instance's name, or its logo on Luna Desk (instance admin)",
  request: { body: jsonBody(BrandingUpdateInput) },
  responses: brandingResponse,
});

const putBrandLogoRoute = createRoute({
  method: "put",
  path: "/branding/{logo}",
  summary: "Upload one of the instance's logos (instance admin, multipart)",
  description:
    "PNG only: `image` is 256 by 256 and `touch`, for a phone's home screen, " +
    "is 180 by 180. `light` and `dark` take both, `mono` takes `image` alone.",
  request: {
    params: logoParams,
    body: {
      content: {
        "multipart/form-data": {
          schema: z.object({ image: pngPart, touch: pngPart.optional() }),
        },
      },
    },
  },
  responses: brandingResponse,
});

const deleteBrandLogoRoute = createRoute({
  method: "delete",
  path: "/branding/{logo}",
  summary: "Remove one of the instance's logos (instance admin)",
  request: { params: logoParams },
  responses: brandingResponse,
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
async function limitSubject(ctx: AppContext, ref: string): Promise<UserRow> {
  const row = await resolveAccount(ctx, ref);
  if (row.kind === "machine" && row.ownerId !== null) {
    const owner = await resolveAccount(ctx, String(row.ownerId));
    throw new ValidationFailedError(
      `${row.login} is an agent and counts against its owner ${owner.login}; set the limit on the owner`,
    );
  }
  return row;
}

/** The account a `/users/{ref}…` route names. */
function target(c: Context<AppEnv>, ref: string): Promise<UserRow> {
  return resolveAccount(c.get("appCtx"), ref);
}

/** The deployment's own settings (T-660), and its accounts (T-909). */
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

  app.openapi(getBrandingRoute, async (c) => {
    return c.json(await readBranding(c.get("appCtx").router.system()), 200);
  });

  app.openapi(updateBrandingRoute, async (c) => {
    const db = c.get("appCtx").router.system();
    return c.json(await updateBranding(db, c.req.valid("json")), 200);
  });

  app.openapi(putBrandLogoRoute, async (c) => {
    const { image, touch } = c.req.valid("form");
    return c.json(
      await setBrandLogo(c.get("appCtx"), c.req.valid("param").logo, {
        image,
        touch,
      }),
      200,
    );
  });

  app.openapi(deleteBrandLogoRoute, async (c) => {
    return c.json(
      await deleteBrandLogo(c.get("appCtx"), c.req.valid("param").logo),
      200,
    );
  });

  app.openapi(getUserProjectLimitRoute, async (c) => {
    const ctx = c.get("appCtx");
    const row = await limitSubject(ctx, c.req.valid("param").ref);
    return c.json(await readUserProjectLimit(ctx.router.system(), row.id), 200);
  });

  app.openapi(putUserProjectLimitRoute, async (c) => {
    const ctx = c.get("appCtx");
    const row = await limitSubject(ctx, c.req.valid("param").ref);
    return c.json(
      await writeUserProjectLimit(
        ctx.router.system(),
        row.id,
        c.req.valid("json"),
      ),
      200,
    );
  });

  app.openapi(listProjectsRoute, async (c) => {
    return c.json(await listAdminProjects(c.get("appCtx")), 200);
  });

  app.openapi(listUsersRoute, async (c) => {
    return c.json(await listAdminUsers(c.get("appCtx")), 200);
  });

  app.openapi(updateUserRoute, async (c) => {
    const ctx = c.get("appCtx");
    const row = await target(c, c.req.valid("param").ref);
    const updated = await updateProfile(ctx, row, c.req.valid("json"));
    return c.json(await adminUserOf(ctx, updated), 200);
  });

  app.openapi(uploadUserAvatarRoute, async (c) => {
    const ctx = c.get("appCtx");
    const row = await target(c, c.req.valid("param").ref);
    const form = c.req.valid("form");
    if (!(form.file instanceof File)) {
      throw new ValidationFailedError("file part is required");
    }
    return c.json(
      await adminUserOf(ctx, await setAvatar(ctx, row, form.file)),
      200,
    );
  });

  app.openapi(deleteUserAvatarRoute, async (c) => {
    const ctx = c.get("appCtx");
    const row = await target(c, c.req.valid("param").ref);
    return c.json(await adminUserOf(ctx, await deleteAvatar(ctx, row)), 200);
  });

  app.openapi(instanceAdminRoute, async (c) => {
    const row = await target(c, c.req.valid("param").ref);
    return c.json(
      await setAccountInstanceAdmin(
        c.get("appCtx"),
        c.get("user"),
        row,
        c.req.valid("json").instance_admin,
      ),
      200,
    );
  });

  app.openapi(disableUserRoute, async (c) => {
    const row = await target(c, c.req.valid("param").ref);
    return c.json(
      await disableAccount(c.get("appCtx"), c.get("user"), row),
      200,
    );
  });

  app.openapi(enableUserRoute, async (c) => {
    const row = await target(c, c.req.valid("param").ref);
    return c.json(
      await enableAccount(c.get("appCtx"), c.get("user"), row),
      200,
    );
  });

  app.openapi(bindIdentityRoute, async (c) => {
    const { ref, provider } = c.req.valid("param");
    const row = await target(c, ref);
    return c.json(
      await bindAccountIdentity(
        c.get("appCtx"),
        row,
        provider,
        c.req.valid("json").subject,
      ),
      200,
    );
  });

  app.openapi(unbindIdentityRoute, async (c) => {
    const { ref, provider } = c.req.valid("param");
    const row = await target(c, ref);
    return c.json(
      await unbindAccountIdentity(
        c.get("appCtx"),
        c.get("user"),
        row,
        provider,
      ),
      200,
    );
  });

  return app;
}

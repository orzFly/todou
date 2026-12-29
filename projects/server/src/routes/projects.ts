import { Readable } from "node:stream";
import { createRoute, OpenAPIHono, z } from "@hono/zod-openapi";
import {
  AccessDenial,
  Invite,
  InviteCreated,
  InviteCreateInput,
  Member,
  MemberAddInput,
  MemberSetInput,
  Project,
  ProjectCreateInput,
  ProjectRef,
  ProjectUpdateInput,
} from "@todou/shared";
import { requireAuthScope } from "../auth/capability.ts";
import type { AppEnv } from "../auth/middleware.ts";
import { ValidationFailedError } from "../errors.ts";
import { requireCapability } from "../services/access.ts";
import {
  listDenials,
  removeDenial,
  setDenial,
} from "../services/access-denials.ts";
import {
  createInvite,
  listInvites,
  revokeInvite,
} from "../services/invites.ts";
import {
  addMemberByLogin,
  listMembers,
  removeMember,
  setMember,
} from "../services/members.ts";
import {
  deleteProjectIcon,
  openProjectIcon,
  setProjectIcon,
} from "../services/project-icon.ts";
import {
  createProject,
  deleteProject,
  formerSlugsOf,
  listProjects,
  projectMetaSettingsOf,
  toProject,
  updateProject,
} from "../services/projects.ts";
import { roleTag } from "./role-tag.ts";

const slugParam = z.object({ slug: ProjectRef });
const memberParams = z.object({
  slug: ProjectRef,
  userId: z.coerce.number().int().positive(),
});

const jsonBody = <T extends z.ZodType>(schema: T) => ({
  content: { "application/json": { schema } },
});

const inviteParams = z.object({
  slug: ProjectRef,
  id: z.coerce.number().int().positive(),
});

/** Same shape as `POST /me/avatar`'s body. */
const iconBody = {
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

const uploadIconRoute = createRoute({
  method: "post",
  path: "/{slug}/icon",
  summary: "Upload this project's icon (png/jpeg/webp/gif, multipart; admin)",
  request: { params: slugParam, body: iconBody },
  responses: {
    200: { description: "Updated project", ...jsonBody(Project) },
  },
});

const deleteIconRoute = createRoute({
  method: "delete",
  path: "/{slug}/icon",
  summary: "Remove this project's icon and go back to the fallback (admin)",
  request: { params: slugParam },
  responses: {
    200: { description: "Updated project", ...jsonBody(Project) },
  },
});

const getIconRoute = createRoute({
  method: "get",
  path: "/{slug}/icon",
  summary: "This project's icon image (anyone who can read the project)",
  request: { params: slugParam },
  responses: { 200: { description: "Image stream" } },
});

const listRoute = createRoute({
  method: "get",
  path: "/",
  summary: "Projects visible to me",
  responses: {
    200: { description: "Projects", ...jsonBody(z.array(Project)) },
  },
});

const createRouteDef = createRoute({
  method: "post",
  path: "/",
  summary: "Create a project (creator becomes admin)",
  description:
    "Refused with 403 before the slug is looked at when this deployment " +
    "lets only instance admins create projects " +
    "(`project_creation_restricted`), or when the caller — an agent's " +
    "owner, for an agent — already has as many projects as their limit " +
    "allows (`project_limit_reached`, details `{ limit, used }`). " +
    "GET /me/project-creation answers the same question in advance.",
  request: { body: jsonBody(ProjectCreateInput) },
  responses: { 201: { description: "Created", ...jsonBody(Project) } },
});

const getRoute = createRoute({
  method: "get",
  path: "/{slug}",
  summary: "Project details",
  request: { params: slugParam },
  responses: { 200: { description: "Project", ...jsonBody(Project) } },
});

const patchRoute = createRoute({
  method: "patch",
  path: "/{slug}",
  summary: `Update project ${roleTag("project.update")}`,
  request: { params: slugParam, body: jsonBody(ProjectUpdateInput) },
  responses: { 200: { description: "Updated", ...jsonBody(Project) } },
});

const deleteRoute = createRoute({
  method: "delete",
  path: "/{slug}",
  summary: `Delete project ${roleTag("project.delete")}`,
  request: { params: slugParam },
  responses: { 204: { description: "Deleted" } },
});

const listMembersRoute = createRoute({
  method: "get",
  path: "/{slug}/members",
  summary: "List members",
  request: { params: slugParam },
  responses: {
    200: { description: "Members", ...jsonBody(z.array(Member)) },
  },
});

const addMemberRoute = createRoute({
  method: "post",
  path: "/{slug}/members",
  summary: `Add a member by their exact login ${roleTag("member.set")}`,
  request: { params: slugParam, body: jsonBody(MemberAddInput) },
  responses: { 201: { description: "Member added", ...jsonBody(Member) } },
});

const setMemberRoute = createRoute({
  method: "put",
  path: "/{slug}/members/{userId}",
  summary: `Change a member's role, never your own, or add an account you can already see ${roleTag("member.set")}`,
  request: { params: memberParams, body: jsonBody(MemberSetInput) },
  responses: { 204: { description: "Member set" } },
});

const removeMemberRoute = createRoute({
  method: "delete",
  path: "/{slug}/members/{userId}",
  summary: `Remove a member, never yourself ${roleTag("member.remove")}`,
  request: { params: memberParams },
  responses: { 204: { description: "Member removed" } },
});

const listInvitesRoute = createRoute({
  method: "get",
  path: "/{slug}/invites",
  summary: `Invite links that still work, newest first ${roleTag("invite.list")}`,
  request: { params: slugParam },
  responses: {
    200: { description: "Invites", ...jsonBody(z.array(Invite)) },
  },
});

const createInviteRoute = createRoute({
  method: "post",
  path: "/{slug}/invites",
  middleware: [requireAuthScope],
  summary: `Make an invite link; its token is in this answer and in no other ${roleTag("invite.manage")}`,
  description:
    "The link is `/invite/{token}` on the web client. It brings whoever " +
    "signs in and presses Join into the project, in a role below admin, for " +
    "as long as the person who made it is an admin here. 400 " +
    "`wrong_auth_mode` in single mode, which has nobody to invite.",
  request: { params: slugParam, body: jsonBody(InviteCreateInput) },
  responses: {
    201: { description: "Invite made", ...jsonBody(InviteCreated) },
  },
});

const revokeInviteRoute = createRoute({
  method: "delete",
  path: "/{slug}/invites/{id}",
  middleware: [requireAuthScope],
  summary: `Revoke an invite link, whoever made it ${roleTag("invite.manage")}`,
  request: { params: inviteParams },
  responses: { 204: { description: "Invite revoked" } },
});

const listDenialsRoute = createRoute({
  method: "get",
  path: "/{slug}/access-denials",
  summary: `Agents told to stop asking for access here ${roleTag(
    "access_denial.list",
  )}`,
  request: { params: slugParam },
  responses: {
    200: { description: "Denials", ...jsonBody(z.array(AccessDenial)) },
  },
});

const setDenialRoute = createRoute({
  method: "put",
  path: "/{slug}/access-denials/{userId}",
  summary:
    "Stop offering this agent a link asking for access here; grants and " +
    `revokes nothing ${roleTag("access_denial.set")}`,
  description:
    "The agent must have asked about this project through " +
    "`GET /me/access-hint`, or have an owner who is a member here. Any " +
    "other id is the same 404 as one that does not exist; 422 only for a " +
    "member who is a person.",
  request: { params: memberParams },
  responses: { 204: { description: "Denial recorded" } },
});

const removeDenialRoute = createRoute({
  method: "delete",
  path: "/{slug}/access-denials/{userId}",
  summary: `Let this agent ask for access here again ${roleTag(
    "access_denial.remove",
  )}`,
  request: { params: memberParams },
  responses: { 204: { description: "Denial removed" } },
});

export function projectRoutes() {
  const app = new OpenAPIHono<AppEnv>();

  app.openapi(listRoute, async (c) => {
    return c.json(await listProjects(c.get("appCtx"), c.get("user")), 200);
  });

  app.openapi(createRouteDef, async (c) => {
    const project = await createProject(
      c.get("appCtx"),
      c.get("user"),
      c.req.valid("json"),
    );
    return c.json(project, 201);
  });

  app.openapi(getRoute, async (c) => {
    const ctx = c.get("appCtx");
    const { project, role } = await requireCapability(
      ctx,
      c.get("user"),
      c.req.valid("param").slug,
      "project.read",
    );
    return c.json(
      {
        ...toProject(project, role),
        former_slugs: await formerSlugsOf(ctx.router.system(), project),
        ...(await projectMetaSettingsOf(ctx, project)),
      },
      200,
    );
  });

  app.openapi(patchRoute, async (c) => {
    const project = await updateProject(
      c.get("appCtx"),
      c.get("user"),
      c.req.valid("param").slug,
      c.req.valid("json"),
    );
    return c.json(project, 200);
  });

  app.openapi(deleteRoute, async (c) => {
    await deleteProject(
      c.get("appCtx"),
      c.get("user"),
      c.req.valid("param").slug,
    );
    return c.body(null, 204);
  });

  app.openapi(listMembersRoute, async (c) => {
    return c.json(
      await listMembers(
        c.get("appCtx"),
        c.get("user"),
        c.req.valid("param").slug,
      ),
      200,
    );
  });

  app.openapi(addMemberRoute, async (c) => {
    const member = await addMemberByLogin(
      c.get("appCtx"),
      c.get("user"),
      c.req.valid("param").slug,
      c.req.valid("json"),
    );
    return c.json(member, 201);
  });

  app.openapi(setMemberRoute, async (c) => {
    const { slug, userId } = c.req.valid("param");
    await setMember(
      c.get("appCtx"),
      c.get("user"),
      slug,
      userId,
      c.req.valid("json").role,
    );
    return c.body(null, 204);
  });

  app.openapi(removeMemberRoute, async (c) => {
    const { slug, userId } = c.req.valid("param");
    await removeMember(c.get("appCtx"), c.get("user"), slug, userId);
    return c.body(null, 204);
  });

  app.openapi(listInvitesRoute, async (c) => {
    return c.json(
      await listInvites(
        c.get("appCtx"),
        c.get("user"),
        c.req.valid("param").slug,
      ),
      200,
    );
  });

  app.openapi(createInviteRoute, async (c) => {
    const invite = await createInvite(
      c.get("appCtx"),
      c.get("user"),
      c.req.valid("param").slug,
      c.req.valid("json"),
    );
    return c.json(invite, 201);
  });

  app.openapi(revokeInviteRoute, async (c) => {
    const { slug, id } = c.req.valid("param");
    await revokeInvite(c.get("appCtx"), c.get("user"), slug, id);
    return c.body(null, 204);
  });

  app.openapi(listDenialsRoute, async (c) => {
    return c.json(
      await listDenials(
        c.get("appCtx"),
        c.get("user"),
        c.req.valid("param").slug,
      ),
      200,
    );
  });

  app.openapi(setDenialRoute, async (c) => {
    const { slug, userId } = c.req.valid("param");
    await setDenial(c.get("appCtx"), c.get("user"), slug, userId);
    return c.body(null, 204);
  });

  app.openapi(removeDenialRoute, async (c) => {
    const { slug, userId } = c.req.valid("param");
    await removeDenial(c.get("appCtx"), c.get("user"), slug, userId);
    return c.body(null, 204);
  });

  app.openapi(uploadIconRoute, async (c) => {
    const ctx = c.get("appCtx");
    const { project, role } = await requireCapability(
      ctx,
      c.get("user"),
      c.req.valid("param").slug,
      "project.update",
    );
    const { file } = c.req.valid("form");
    if (!(file instanceof File)) {
      throw new ValidationFailedError("file part is required");
    }
    return c.json(
      toProject(await setProjectIcon(ctx, project, file), role),
      200,
    );
  });

  app.openapi(deleteIconRoute, async (c) => {
    const ctx = c.get("appCtx");
    const { project, role } = await requireCapability(
      ctx,
      c.get("user"),
      c.req.valid("param").slug,
      "project.update",
    );
    return c.json(toProject(await deleteProjectIcon(ctx, project), role), 200);
  });

  app.openapi(getIconRoute, async (c) => {
    const ctx = c.get("appCtx");
    // Same gate as GET /projects/{slug}: whoever can see the project's name
    // can see its icon, and nobody else learns it exists.
    const { project } = await requireCapability(
      ctx,
      c.get("user"),
      c.req.valid("param").slug,
      "project.read",
    );
    const icon = await openProjectIcon(ctx, project.id);
    const { stream, size } = await ctx.storage.getStream(icon.key);

    c.header("content-type", icon.contentType);
    c.header("content-length", String(size));
    c.header("content-disposition", "inline");
    c.header("x-content-type-options", "nosniff");
    // As on the avatar route: embedded cross-site this loads nothing. The
    // type is an allowlist result from setProjectIcon, not normalised here.
    c.header("cross-origin-resource-policy", "same-origin");
    // The URL carries a per-upload version, so a new image is a new URL
    // rather than a stale cache entry.
    c.header("cache-control", "private, max-age=31536000, immutable");
    return c.body(Readable.toWeb(stream) as ReadableStream);
  });

  return app;
}

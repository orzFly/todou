import { createRoute, OpenAPIHono, z } from "@hono/zod-openapi";
import {
  ACT_AS_HEADER,
  AccessHint,
  AgentMemberships,
  BulkReadInput,
  BulkReadResult,
  BulkReadUndoInput,
  IssueReadInput,
  IssuesReadInput,
  Me,
  MePrefs,
  MePrefsPatch,
  MeUpdateInput,
  MyProjectCreation,
  ORIGIN_HEADER,
  ProjectRef,
  ReferenceDirectory,
  ResolvedRef,
  TokenCreated,
  TokenCreateInput,
  TokenListItem,
  TokenListQuery,
  TokenUpdateInput,
} from "@todou/shared";
import type { Context } from "hono";
import { requireAuthScope } from "../auth/capability.ts";
import type { AppEnv } from "../auth/middleware.ts";
import type { PresentedToken } from "../auth/pat.ts";
import {
  ForbiddenError,
  NoTokenError,
  ValidationFailedError,
} from "../errors.ts";
import { accessHint } from "../services/access-denials.ts";
import { listAgentMemberships } from "../services/agents.ts";
import {
  notifyIssueRead,
  notifyPrefsChanged,
  notifyReadsSwept,
  originOf,
} from "../services/me-events.ts";
import { readPrefs, updatePrefs } from "../services/prefs.ts";
import { deleteAvatar, setAvatar, updateProfile } from "../services/profile.ts";
import { evaluateProjectCreation } from "../services/project-creation.ts";
import {
  bulkMarkRead,
  markIssueRead,
  markIssuesRead,
  undoBulkMarkRead,
} from "../services/reads.ts";
import { referenceDirectory } from "../services/reference-directory.ts";
import { resolveRefLocator } from "../services/reference-resolve.ts";
import {
  assertMayIssueOwnToken,
  getToken,
  issueToken,
  listHeldTokens,
  revokeToken,
  rotateToken,
  updateTokenScopes,
} from "../services/tokens.ts";
import { markMatchingRead } from "../services/unread-groups.ts";
import { ownerRefOf, toMe } from "../services/users.ts";

const meRoute = createRoute({
  method: "get",
  path: "/me",
  summary: "Current identity (works for humans and machine users)",
  responses: {
    200: {
      description: "Current user",
      content: { "application/json": { schema: Me } },
    },
  },
});

const myProjectCreationRoute = createRoute({
  method: "get",
  path: "/me/project-creation",
  summary: "Whether I may create a project now, and why not",
  description:
    "The judgement POST /projects makes, without creating anything. An " +
    "agent is answered for its owner, whose limit it shares.",
  responses: {
    200: {
      description: "The answer",
      content: { "application/json": { schema: MyProjectCreation } },
    },
  },
});

const patchMeRoute = createRoute({
  method: "patch",
  path: "/me",
  summary:
    "Edit my profile. Machine users may change their display name but not " +
    "their login — that stays with the owner (PATCH /agents/{id}).",
  request: {
    body: { content: { "application/json": { schema: MeUpdateInput } } },
  },
  responses: {
    200: {
      description: "Updated profile",
      content: { "application/json": { schema: Me } },
    },
  },
});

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

const uploadMyAvatarRoute = createRoute({
  method: "post",
  path: "/me/avatar",
  summary: "Upload my avatar (png/jpeg/webp/gif, multipart)",
  request: { body: avatarBody },
  responses: {
    200: {
      description: "Updated profile",
      content: { "application/json": { schema: Me } },
    },
  },
});

const deleteMyAvatarRoute = createRoute({
  method: "delete",
  path: "/me/avatar",
  summary: "Remove my avatar and go back to the initials fallback",
  responses: {
    200: {
      description: "Updated profile",
      content: { "application/json": { schema: Me } },
    },
  },
});

const listTokensRoute = createRoute({
  method: "get",
  path: "/me/tokens",
  middleware: [requireAuthScope],
  summary:
    "List active personal access tokens — mine, my agents', or both " +
    "(holder=me|agents|all, default me)",
  request: { query: TokenListQuery },
  responses: {
    200: {
      description: "Tokens (prefix only — plaintext is never stored)",
      content: { "application/json": { schema: z.array(TokenListItem) } },
    },
  },
});

const createTokenRoute = createRoute({
  method: "post",
  path: "/me/tokens",
  middleware: [requireAuthScope],
  summary:
    "Issue a personal access token for myself (humans only; the " +
    "agents:act scope lets it carry x-todou-act-as)",
  request: {
    body: {
      content: { "application/json": { schema: TokenCreateInput } },
    },
  },
  responses: {
    201: {
      description: "Token created — plaintext returned exactly once",
      content: { "application/json": { schema: TokenCreated } },
    },
  },
});

const getPrefsRoute = createRoute({
  method: "get",
  path: "/me/prefs",
  summary: "My preferences (defaults when never written)",
  responses: {
    200: {
      description: "Preferences",
      content: { "application/json": { schema: MePrefs } },
    },
  },
});

const patchPrefsRoute = createRoute({
  method: "patch",
  path: "/me/prefs",
  summary: "Shallow-merge a partial update into my preferences",
  request: {
    body: { content: { "application/json": { schema: MePrefsPatch } } },
  },
  responses: {
    200: {
      description: "Updated preferences",
      content: { "application/json": { schema: MePrefs } },
    },
  },
});

// Lives here rather than routes/issues.ts because read positions are the
// caller's private per-user state, like everything else under /me — the
// issue in the path is just what the position points at. (This file mounts
// at the API root, so the full /projects path works from here.)
const markIssueReadRoute = createRoute({
  method: "put",
  path: "/projects/{slug}/issues/{number}/read",
  summary:
    "Advance my last-seen position on an issue (never regresses; " +
    "feeds the unread markers in list responses)",
  request: {
    params: z.object({
      slug: ProjectRef,
      number: z.coerce.number().int().positive(),
    }),
    body: { content: { "application/json": { schema: IssueReadInput } } },
  },
  responses: { 204: { description: "Position advanced" } },
});

const markIssuesReadRoute = createRoute({
  method: "put",
  path: "/projects/{slug}/issues/read",
  summary:
    "Advance my last-seen position on several issues to now (T-775; never " +
    "regresses). Numbers naming no live issue are skipped, not refused",
  request: {
    params: z.object({ slug: ProjectRef }),
    body: { content: { "application/json": { schema: IssuesReadInput } } },
  },
  responses: { 204: { description: "Positions advanced" } },
});

const bulkReadRoute = createRoute({
  method: "put",
  path: "/me/read",
  summary:
    "Mark everything read across a scope of projects (never regresses). " +
    "Omit `projects` for every project I can read — the inbox's " +
    '"Mark all read" and a project\'s own are this one call at two scopes. ' +
    "`matching` narrows it to some of one project's cards.",
  request: {
    body: { content: { "application/json": { schema: BulkReadInput } } },
  },
  responses: {
    200: {
      description:
        'Positions advanced; pass "undo" to POST /me/read/undo to put them back',
      content: { "application/json": { schema: BulkReadResult } },
    },
  },
});

const bulkReadUndoRoute = createRoute({
  method: "post",
  path: "/me/read/undo",
  summary:
    "Put back the read positions a PUT /me/read moved, where nothing has " +
    "moved them since",
  request: {
    body: { content: { "application/json": { schema: BulkReadUndoInput } } },
  },
  responses: {
    204: {
      description: "Positions restored where they still stood at the sweep",
    },
  },
});

const referenceDirectoryRoute = createRoute({
  method: "get",
  path: "/me/reference-directory",
  summary:
    "Prefix directory for resolving bare PREFIX-N references, trimmed to " +
    "the projects I can read",
  responses: {
    200: {
      description:
        "Who holds which prefix now, plus the prefixes held by more than " +
        "one project",
      content: { "application/json": { schema: ReferenceDirectory } },
    },
  },
});

const resolveRefRoute = createRoute({
  method: "get",
  path: "/me/refs/resolve",
  summary:
    "Resolve a bare PREFIX-N to the address it spells and the address the " +
    "card lives at now. 404 whenever that card is not mine to read, which " +
    "is what the same token resolving in prose already tells me.",
  request: { query: z.object({ ref: z.string().min(1).max(128) }) },
  responses: {
    200: {
      description: "The address to ask for, and where the card is now",
      content: { "application/json": { schema: ResolvedRef } },
    },
  },
});

const accessHintRoute = createRoute({
  method: "get",
  path: "/me/access-hint",
  summary:
    "Whether to offer me a link asking for access to `target`, and the " +
    "login and id to write into it. Always 200: it answers about my own " +
    "denial record, never about whether `target` names a project.",
  description:
    "Asked by an agent about a project that exists, this also records that " +
    "it asked, which is what lets that project's members deny it.",
  request: { query: z.object({ target: z.string().min(1).max(128) }) },
  responses: {
    200: {
      description: "The same shape whatever the target turns out to be",
      content: { "application/json": { schema: AccessHint } },
    },
  },
});

// Under /me rather than /agents/memberships: agentRoutes() already owns
// `/{id}`, so a sibling static segment would only avoid a 400 from
// `z.coerce.number()` by relying on Hono matching static before parameter.
const agentMembershipsRoute = createRoute({
  method: "get",
  path: "/me/agent-memberships",
  summary:
    "Project memberships of every agent I own, plus the projects I " +
    "administer (the set that decides which of them I may change)",
  responses: {
    200: {
      description: "Memberships, and the projects I administer",
      content: { "application/json": { schema: AgentMemberships } },
    },
  },
});

const revokeTokenRoute = createRoute({
  method: "delete",
  path: "/me/tokens/{id}",
  middleware: [requireAuthScope],
  summary: "Revoke one of my tokens",
  request: {
    params: z.object({ id: z.coerce.number().int().positive() }),
  },
  responses: { 204: { description: "Token revoked" } },
});

const updateTokenRoute = createRoute({
  method: "patch",
  path: "/me/tokens/{id}",
  middleware: [requireAuthScope],
  summary: "Replace the scopes of one of my tokens",
  request: {
    params: z.object({ id: z.coerce.number().int().positive() }),
    body: { content: { "application/json": { schema: TokenUpdateInput } } },
  },
  responses: {
    200: {
      description: "The token with its new scopes",
      content: { "application/json": { schema: TokenListItem } },
    },
  },
});

const currentTokenRoute = createRoute({
  method: "get",
  path: "/me/token",
  summary:
    "The token this request was sent with (a token only, without " +
    "x-todou-act-as; no scope needed)",
  responses: {
    200: {
      description: "The token",
      content: { "application/json": { schema: TokenListItem } },
    },
  },
});

const rotateCurrentTokenRoute = createRoute({
  method: "post",
  path: "/me/token/rotate",
  summary:
    "Replace the secret of the token this request was sent with; its id, " +
    "name, scopes and expiry stay, and the old secret stops working at once",
  responses: {
    200: {
      description: "The new secret — plaintext returned exactly once",
      content: { "application/json": { schema: TokenCreated } },
    },
  },
});

const revokeCurrentTokenRoute = createRoute({
  method: "delete",
  path: "/me/token",
  summary: "Revoke the token this request was sent with",
  responses: { 204: { description: "Token revoked" } },
});

/**
 * The token behind a request to one of the /me/token routes. Act-as is
 * refused rather than read as the holder's token: the request is the
 * agent's, the token is the human's, and an agent never manages a human's
 * credentials.
 */
function presentedToken(c: Context<AppEnv>): PresentedToken {
  if (c.get("bearer") !== null) {
    throw new NoTokenError(
      `${ACT_AS_HEADER} makes this request the agent's, and the token is not; send it without the header`,
    );
  }
  const token = c.get("token");
  if (token === null) {
    throw new NoTokenError("this request was not authenticated with a token");
  }
  return token;
}

export function meRoutes() {
  const app = new OpenAPIHono<AppEnv>();

  app.openapi(meRoute, async (c) => {
    const user = c.get("user");
    const db = c.get("appCtx").router.system();
    return c.json(toMe(user, await ownerRefOf(db, user)), 200);
  });

  app.openapi(myProjectCreationRoute, async (c) => {
    const db = c.get("appCtx").router.system();
    return c.json(
      await evaluateProjectCreation(db, c.get("user"), { lock: false }),
      200,
    );
  });

  app.openapi(patchMeRoute, async (c) => {
    const ctx = c.get("appCtx");
    const user = c.get("user");
    const input = c.req.valid("json");
    if (
      user.kind === "machine" &&
      input.login !== undefined &&
      input.login !== user.login
    ) {
      throw new ForbiddenError("an agent's login is managed by its owner");
    }
    const row = await updateProfile(ctx, user, input);
    return c.json(toMe(row, await ownerRefOf(ctx.router.system(), row)), 200);
  });

  app.openapi(uploadMyAvatarRoute, async (c) => {
    const ctx = c.get("appCtx");
    const form = c.req.valid("form");
    if (!(form.file instanceof File)) {
      throw new ValidationFailedError("file part is required");
    }
    const row = await setAvatar(ctx, c.get("user"), form.file);
    return c.json(toMe(row, await ownerRefOf(ctx.router.system(), row)), 200);
  });

  app.openapi(deleteMyAvatarRoute, async (c) => {
    const ctx = c.get("appCtx");
    const row = await deleteAvatar(ctx, c.get("user"));
    return c.json(toMe(row, await ownerRefOf(ctx.router.system(), row)), 200);
  });

  app.openapi(listTokensRoute, async (c) => {
    const db = c.get("appCtx").router.system();
    const { holder } = c.req.valid("query");
    return c.json(await listHeldTokens(db, c.get("user").id, holder), 200);
  });

  app.openapi(createTokenRoute, async (c) => {
    const db = c.get("appCtx").router.system();
    const input = c.req.valid("json");
    const user = c.get("user");
    assertMayIssueOwnToken(user);
    return c.json(await issueToken(db, user.id, input), 201);
  });

  app.openapi(getPrefsRoute, async (c) => {
    const db = c.get("appCtx").router.system();
    return c.json(await readPrefs(db, c.get("user").id), 200);
  });

  app.openapi(patchPrefsRoute, async (c) => {
    const ctx = c.get("appCtx");
    const user = c.get("user");
    const prefs = await updatePrefs(
      ctx.router.system(),
      user.id,
      c.req.valid("json"),
    );
    notifyPrefsChanged(ctx, user, originOf(c.req.header(ORIGIN_HEADER)));
    return c.json(prefs, 200);
  });

  // The three writes below notify after their own await, never before: the
  // bus contract is that a subscriber woken by an event reads committed data.
  app.openapi(markIssueReadRoute, async (c) => {
    const ctx = c.get("appCtx");
    const user = c.get("user");
    const { slug, number } = c.req.valid("param");
    await markIssueRead(ctx, user, slug, number, c.req.valid("json"));
    await notifyIssueRead(
      ctx,
      user,
      slug,
      number,
      originOf(c.req.header(ORIGIN_HEADER)),
    );
    return c.body(null, 204);
  });

  app.openapi(markIssuesReadRoute, async (c) => {
    const ctx = c.get("appCtx");
    const user = c.get("user");
    const { slug } = c.req.valid("param");
    await markIssuesRead(ctx, user, slug, c.req.valid("json"));
    // Several cards is a sweep as far as the caller's other tabs are
    // concerned: they refetch the project's reads, as for Mark all read.
    notifyReadsSwept(ctx, user, [slug], originOf(c.req.header(ORIGIN_HEADER)));
    return c.body(null, 204);
  });

  app.openapi(bulkReadRoute, async (c) => {
    const ctx = c.get("appCtx");
    const user = c.get("user");
    const input = c.req.valid("json");
    const { projects: [slug] = [], matching, up_to } = input;
    const undo =
      matching !== undefined && slug !== undefined
        ? await markMatchingRead(ctx, user, slug, matching, up_to)
        : await bulkMarkRead(ctx, user, input);
    notifyReadsSwept(
      ctx,
      user,
      input.projects,
      originOf(c.req.header(ORIGIN_HEADER)),
    );
    return c.json({ undo }, 200);
  });

  app.openapi(bulkReadUndoRoute, async (c) => {
    const ctx = c.get("appCtx");
    const user = c.get("user");
    const projects = await undoBulkMarkRead(ctx, user, c.req.valid("json"));
    if (projects.length > 0) {
      notifyReadsSwept(
        ctx,
        user,
        projects,
        originOf(c.req.header(ORIGIN_HEADER)),
      );
    }
    return c.body(null, 204);
  });

  app.openapi(referenceDirectoryRoute, async (c) => {
    const ctx = c.get("appCtx");
    return c.json(await referenceDirectory(ctx, c.get("user")), 200);
  });

  app.openapi(resolveRefRoute, async (c) => {
    const ctx = c.get("appCtx");
    const { ref } = c.req.valid("query");
    return c.json(await resolveRefLocator(ctx, c.get("user"), ref), 200);
  });

  app.openapi(accessHintRoute, async (c) => {
    const ctx = c.get("appCtx");
    const { target } = c.req.valid("query");
    return c.json(await accessHint(ctx, c.get("user"), target), 200);
  });

  app.openapi(agentMembershipsRoute, async (c) => {
    const ctx = c.get("appCtx");
    return c.json(await listAgentMemberships(ctx, c.get("user")), 200);
  });

  app.openapi(revokeTokenRoute, async (c) => {
    const ctx = c.get("appCtx");
    const { id } = c.req.valid("param");
    await revokeToken(ctx.router.system(), c.get("user").id, id);
    ctx.bus.publishCredentials(c.get("user").id);
    return c.body(null, 204);
  });

  // A stream acting as an agent rechecks agents:act on this signal, so
  // dropping it ends the stream instead of letting it outlive the grant.
  app.openapi(updateTokenRoute, async (c) => {
    const ctx = c.get("appCtx");
    const user = c.get("user");
    const { id } = c.req.valid("param");
    const { scopes } = c.req.valid("json");
    const updated = await updateTokenScopes(
      ctx.router.system(),
      user.id,
      id,
      scopes,
    );
    ctx.bus.publishCredentials(user.id);
    return c.json(updated, 200);
  });

  app.openapi(currentTokenRoute, async (c) => {
    const { id } = presentedToken(c);
    return c.json(await getToken(c.get("appCtx").router.system(), id), 200);
  });

  app.openapi(rotateCurrentTokenRoute, async (c) => {
    const ctx = c.get("appCtx");
    const rotated = await rotateToken(ctx.router.system(), presentedToken(c));
    ctx.bus.publishCredentials(c.get("user").id);
    return c.json(rotated, 200);
  });

  app.openapi(revokeCurrentTokenRoute, async (c) => {
    const ctx = c.get("appCtx");
    const { id } = presentedToken(c);
    await revokeToken(ctx.router.system(), c.get("user").id, id);
    ctx.bus.publishCredentials(c.get("user").id);
    return c.body(null, 204);
  });

  return app;
}

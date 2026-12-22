import { createRoute, OpenAPIHono } from "@hono/zod-openapi";
import {
  cardScoped,
  ProjectRef,
  ProjectWatchers,
  type Watcher,
  WatchersOverview,
} from "@todou/shared";
import { z } from "zod";
import type { AppEnv } from "../auth/middleware.ts";
import type { AppContext } from "../bootstrap.ts";
import type { WatcherView } from "../events/watchers.ts";
import {
  accessibleProjectRows,
  requireCapability,
} from "../services/access.ts";
import { cardVisibility } from "../services/card-visibility.ts";
import { getProjectUserRefs } from "../services/users.ts";

const overviewRoute = createRoute({
  method: "get",
  path: "/watchers",
  summary:
    "Live agent watchers (T-540): the project-level watchers — `project` " +
    "and `all_projects` scope — of every project the caller can read, keyed " +
    "by slug. Projects without any are absent.",
  responses: {
    200: {
      description: "Project-level watchers per project",
      content: { "application/json": { schema: WatchersOverview } },
    },
  },
});

const projectRoute = createRoute({
  method: "get",
  path: "/projects/{slug}/watchers",
  summary:
    "Live agent watchers of one project (T-540): `project` holds the " +
    "project-level watchers, `issues` the card-level ones keyed by card " +
    "number. Neither includes the other.",
  request: { params: z.object({ slug: ProjectRef }) },
  responses: {
    200: {
      description: "Project-level and card-level watchers",
      content: { "application/json": { schema: ProjectWatchers } },
    },
  },
});

/**
 * Accounts and their owners read once per response, however many watchers
 * share them, and read now rather than when the watch connected (T-571).
 */
async function toWatchers(
  ctx: AppContext,
  lists: { projectId: number; views: WatcherView[] }[],
): Promise<(projectId: number, views: WatcherView[]) => Watcher[]> {
  const refs = await getProjectUserRefs(
    ctx.router.system(),
    lists.flatMap(({ projectId, views }) =>
      views.map((view) => ({ projectId, userId: view.userId })),
    ),
  );
  return (projectId, views) =>
    views.map((view) => ({
      user: refs(projectId, view.userId),
      agent_context: view.agentContext,
      kind: view.kind,
      scope: view.scope,
      since: view.since.toISOString(),
      ...(view.expiresAt === undefined
        ? {}
        : { expires_at: view.expiresAt.toISOString() }),
    }));
}

export function watcherRoutes() {
  const app = new OpenAPIHono<AppEnv>();

  app.openapi(overviewRoute, async (c) => {
    const ctx = c.get("appCtx");
    const rows = await accessibleProjectRows(ctx, c.get("user"));
    const found: { slug: string; projectId: number; views: WatcherView[] }[] =
      [];
    for (const row of rows) {
      const views = ctx.watchers.projectWatchers(row.id);
      if (views.length > 0) {
        found.push({ slug: row.slug, projectId: row.id, views });
      }
    }
    const convert = await toWatchers(ctx, found);
    const projects: Record<string, Watcher[]> = {};
    for (const { slug, projectId, views } of found) {
      projects[slug] = convert(projectId, views);
    }
    return c.json({ projects }, 200);
  });

  app.openapi(projectRoute, async (c) => {
    const ctx = c.get("appCtx");
    const user = c.get("user");
    const { project, role } = await requireCapability(
      ctx,
      user,
      c.req.valid("param").slug,
      "project.read",
    );
    // A card-scoped reader (T-788) sees who watches its own cards, and
    // nothing about who is around the rest of the project.
    const visible = await cardVisibility(ctx, user, role, project);
    const level = cardScoped(role)
      ? []
      : ctx.watchers.projectWatchers(project.id);
    const cards = new Map(
      [...ctx.watchers.issueWatchers(project.id)].filter(([number]) =>
        visible(number),
      ),
    );
    const convert = await toWatchers(
      ctx,
      [level, ...cards.values()].map((views) => ({
        projectId: project.id,
        views,
      })),
    );
    const issues: Record<string, Watcher[]> = {};
    for (const [number, list] of cards) {
      issues[String(number)] = convert(project.id, list);
    }
    return c.json({ project: convert(project.id, level), issues }, 200);
  });

  return app;
}

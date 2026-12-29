import {
  setTimeout as delay,
  setImmediate as nextTurn,
} from "node:timers/promises";
import { asc, eq, sql } from "drizzle-orm";
import type { AppContext } from "../../bootstrap.ts";
import type { Db } from "../../db/driver.ts";
import {
  activityEvidence,
  issueHistories,
  issues,
  projectMeta,
} from "../../db/project-schema.ts";
import { projects } from "../../db/system-schema.ts";
import { type ProjectRow, routeInfoOf } from "../access.ts";
import { type Settled, settleCards } from "./settle.ts";
import { INSIGHTS_VERSION } from "./version.ts";

/** One transaction's worth, which on PGlite everybody waits for: some 30 ms. */
const CARDS_AT_A_TIME = 10;

/** How long a card somebody is writing to is left before it is tried again. */
const BUSY_WAIT_MS = 100;

const CHECK_EVERY_MS = 24 * 60 * 60 * 1000;

/** After each batch a check rests for this many times as long as it took. */
const CHECK_REST = 9;

type State = {
  /** Projects this process has seen filled in; they stay so. */
  filled: Set<number>;
  filling: Map<number, Promise<void>>;
};
const states = new WeakMap<AppContext, State>();

function stateOf(ctx: AppContext): State {
  let state = states.get(ctx);
  if (state === undefined) {
    state = { filled: new Set(), filling: new Map() };
    states.set(ctx, state);
  }
  return state;
}

/** Wait, unless the server is being stopped. */
async function rest(ms: number, signal: AbortSignal): Promise<void> {
  try {
    await delay(ms, undefined, { signal, ref: false });
  } catch (cause) {
    if (!signal.aborted) throw cause;
  }
}

/** Every card of a project, a batch at a time, the busy ones last. */
async function overCards(
  ctx: AppContext,
  project: ProjectRow,
  pause: (tookMs: number) => Promise<void>,
): Promise<Settled> {
  const { signal } = ctx.shutdown;
  const total: Settled = {
    corrected: [],
    busy: [],
    malformed: new Map(),
    unfinishedMoves: 0,
  };
  // The handle is asked for anew each time rather than held: a check takes
  // minutes, and a project may be deleted meanwhile.
  const db = () => ctx.router.forProject(routeInfoOf(project));
  const rows = await (await db())
    .select({ id: issues.id })
    .from(issues)
    .where(eq(issues.projectId, project.id))
    .orderBy(asc(issues.id));
  let left = rows.map((row) => row.id);
  while (left.length > 0) {
    const busy: number[] = [];
    for (let at = 0; at < left.length; at += CARDS_AT_A_TIME) {
      signal.throwIfAborted();
      const began = performance.now();
      const settled = await settleCards(
        ctx,
        await db(),
        project.id,
        left.slice(at, at + CARDS_AT_A_TIME),
      );
      total.corrected.push(...settled.corrected);
      busy.push(...settled.busy);
      total.unfinishedMoves += settled.unfinishedMoves;
      for (const [type, count] of settled.malformed) {
        total.malformed.set(type, (total.malformed.get(type) ?? 0) + count);
      }
      await pause(performance.now() - began);
    }
    left = busy;
    if (left.length > 0) await rest(BUSY_WAIT_MS, signal);
  }
  return total;
}

async function versionOf(db: Db, projectId: number): Promise<number | null> {
  const [meta] = await db
    .select({ version: projectMeta.insightsVersion })
    .from(projectMeta)
    .where(eq(projectMeta.projectId, projectId));
  return meta?.version ?? null;
}

async function fill(ctx: AppContext, project: ProjectRow): Promise<void> {
  const began = performance.now();
  const { corrected } = await overCards(ctx, project, async () => {
    await nextTurn();
  });
  const db = await ctx.router.forProject(routeInfoOf(project));
  // Last, so that a fill cut short is taken up by the next one, for which what
  // is there already is nothing to do.
  await db
    .update(projectMeta)
    .set({ insightsVersion: INSIGHTS_VERSION })
    .where(eq(projectMeta.projectId, project.id));
  // PGlite never does it by itself, and would go on planning for empty tables
  // (T-1172).
  await db.execute(sql`analyze ${activityEvidence}`);
  await db.execute(sql`analyze ${issueHistories}`);
  if (corrected.length > 0) {
    const seconds = ((performance.now() - began) / 1000).toFixed(1);
    console.log(
      `insights: filled in ${corrected.length} card(s) of project ${project.slug} in ${seconds} s`,
    );
  }
}

/** Whether this process knows a project's insights can be read. */
export function isFilled(ctx: AppContext, project: { id: number }): boolean {
  return stateOf(ctx).filled.has(project.id);
}

/**
 * Return once the project's insights can be read. After an upgrade that is once
 * its old cards have been filled in, which this then does itself, one fill to a
 * project however many ask.
 */
export async function ensureFilled(
  ctx: AppContext,
  project: ProjectRow,
): Promise<void> {
  const { filled, filling } = stateOf(ctx);
  if (filled.has(project.id)) return;
  let run = filling.get(project.id);
  if (run === undefined) {
    run = (async () => {
      const db = await ctx.router.forProject(routeInfoOf(project));
      const version = await versionOf(db, project.id);
      // Without the row it is being created, and then has nothing to fill in, or
      // deleted.
      if (version !== null && version !== INSIGHTS_VERSION) {
        await fill(ctx, project);
      }
      filled.add(project.id);
    })().finally(() => filling.delete(project.id));
    filling.set(project.id, run);
  }
  await run;
}

/** Compare a project with its history, set it right, and say what was wrong. */
export async function checkProject(
  ctx: AppContext,
  project: ProjectRow,
): Promise<Settled> {
  const settled = await overCards(ctx, project, (tookMs) =>
    rest(tookMs * CHECK_REST, ctx.shutdown.signal),
  );
  if (settled.corrected.length > 0) {
    console.error(
      `insights: corrected ${settled.corrected.length} card(s) of project ${project.slug} that did not match their history`,
    );
  }
  if (settled.malformed.size > 0) {
    // Kinds and counts, never the payload.
    console.warn("activity calendar: malformed event payloads", {
      project_id: project.id,
      events: [...settled.malformed]
        .map(([type, count]) => ({ type, count }))
        .sort((a, b) => (a.type < b.type ? -1 : 1)),
    });
  }
  if (settled.unfinishedMoves > 0) {
    console.warn("activity calendar: unavailable legacy revision boundaries", {
      project_id: project.id,
      count: settled.unfinishedMoves,
    });
  }
  return settled;
}

async function forEachProject(
  ctx: AppContext,
  what: string,
  run: (ctx: AppContext, project: ProjectRow) => Promise<unknown>,
): Promise<void> {
  const system = ctx.router.system();
  const all = await system
    .select({ id: projects.id })
    .from(projects)
    .orderBy(asc(projects.id));
  for (const { id } of all) {
    if (ctx.shutdown.signal.aborted) return;
    const find = () =>
      system.select().from(projects).where(eq(projects.id, id));
    // Asked for one at a time: it may have been deleted since, and opening a
    // deleted project's database would create it again.
    const [project] = await find();
    if (project === undefined) continue;
    try {
      await run(ctx, project);
    } catch (cause) {
      if (ctx.shutdown.signal.aborted) return;
      if ((await find()).length === 0) continue;
      console.error(`insights: ${what} project ${project.slug} failed`, cause);
    }
  }
}

/**
 * What `serve` runs beside the requests: fill in what an earlier version left
 * without its rows, then check everything against its history, and again every
 * day. It ends with the batch in hand when the server is stopped.
 */
export async function runInsightsUpkeep(ctx: AppContext): Promise<void> {
  const { signal } = ctx.shutdown;
  while (!signal.aborted) {
    try {
      await forEachProject(ctx, "filling in", ensureFilled);
      await forEachProject(ctx, "checking", checkProject);
    } catch (cause) {
      if (!signal.aborted) console.error("insights: upkeep failed", cause);
    }
    await rest(CHECK_EVERY_MS, signal);
  }
}

import { AsyncLocalStorage } from "node:async_hooks";
import { createMiddleware } from "hono/factory";
import { matchedRoutes } from "hono/route";
import type { AppEnv } from "./auth/middleware.ts";

/**
 * What the server has been busy with, by kind of request (T-1174).
 *
 * All of it shares one thread with PGlite, so one heavy kind of request, or
 * very many of a light one, slows everybody down, and from the outside they
 * look the same. A line in the log every hour, and when the server stops, tells
 * them apart. It names routes by their pattern, so nothing in it says who
 * asked, for which project or card, or what was in it.
 */
type Kind = { requests: number; databaseMs: number };

const kinds = new Map<string, Kind>();
const current = new AsyncLocalStorage<Kind>();

const INTERVAL_MS = 60 * 60 * 1000;
/** What a server that stops has counted for less than this is not written. */
const SHORTEST_MS = 60 * 1000;
/** Kinds named in a line. */
const NAMED = 8;

function kindOf(name: string): Kind {
  let kind = kinds.get(name);
  if (kind === undefined) {
    kind = { requests: 0, databaseMs: 0 };
    kinds.set(name, kind);
  }
  return kind;
}

/**
 * The pattern of the handler a request is for, out of everything registered
 * that it matches: middleware are on wildcards, before it and after it.
 */
function routeOf(paths: string[]): string {
  const exact = paths.filter((path) => !path.includes("*")).at(-1);
  return exact ?? paths.reduce((a, b) => (b.length > a.length ? b : a), "*");
}

/** A request within a batch comes through here as itself. */
export function countLoad() {
  return createMiddleware<AppEnv>((c, next) => {
    const route = routeOf(matchedRoutes(c).map(({ path }) => path));
    const kind = kindOf(`${c.req.method} ${route}`);
    kind.requests++;
    return current.run(kind, next);
  });
}

/**
 * Time this thread has spent in the database, for whichever request is being
 * answered. An event stream goes on being one for as long as it is open.
 */
export function spentInDatabase(ms: number): void {
  const kind = current.getStore();
  if (kind !== undefined) kind.databaseMs += ms;
}

const duration = (ms: number) =>
  ms < 60_000
    ? `${(ms / 1000).toFixed(1)} s`
    : `${(ms / 60_000).toFixed(1)} min`;

/** The line for what has been counted since the last; null for nothing. */
export function takeLoadLine(busy: {
  active: number;
  idle: number;
}): string | null {
  const counted = [...kinds].filter(
    ([, kind]) => kind.requests > 0 || kind.databaseMs > 0,
  );
  const line =
    counted.length === 0
      ? null
      : [
          `load: last ${duration(busy.active + busy.idle)}, main thread ` +
            `${Math.round((100 * busy.active) / (busy.active + busy.idle))}% busy`,
          ...counted
            .sort(
              ([, a], [, b]) =>
                b.databaseMs - a.databaseMs || b.requests - a.requests,
            )
            .slice(0, NAMED)
            .map(
              ([name, { requests, databaseMs }]) =>
                `${name} ${requests} requests ${duration(databaseMs)}`,
            ),
        ].join(" | ");
  // Emptied rather than dropped: a stream that is open holds on to its own.
  for (const kind of kinds.values()) {
    kind.requests = 0;
    kind.databaseMs = 0;
  }
  return line;
}

/**
 * Returns a stop function, as `startHousekeeping` does. It writes what has been
 * counted since the last line: a server deployed more than once an hour would
 * otherwise never write one.
 */
export function startLoadLog(intervalMs: number = INTERVAL_MS): () => void {
  let since = performance.eventLoopUtilization();
  const write = (shortestMs: number) => {
    const now = performance.eventLoopUtilization();
    const busy = performance.eventLoopUtilization(now, since);
    if (busy.active + busy.idle < shortestMs) return;
    since = now;
    const line = takeLoadLine(busy);
    if (line !== null) console.log(line);
  };
  const timer = setInterval(() => write(0), intervalMs);
  timer.unref();
  return () => {
    clearInterval(timer);
    write(SHORTEST_MS);
  };
}

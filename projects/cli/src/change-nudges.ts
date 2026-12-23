import {
  AGENT_CONTEXT_HEADER,
  type AgentContext,
  type ChangeStream,
  type ConnectionWatcherKind,
  type TodouClient,
  TodouError,
} from "@todou/shared";
import type { Clock } from "./clock.ts";
import { isTransientError } from "./watch-loop.ts";

/**
 * A stream that has said nothing for three heartbeats (the server pings
 * every 30s) is not idle, it is dead: a proxy can hold the client side of
 * a connection open long after the upstream went away. Same bound, same
 * reason, as the web client's STALL_TIMEOUT_MS.
 */
const STALL_MS = 90_000;
const RECONNECT_BASE_MS = 1_000;
const RECONNECT_MAX_MS = 30_000;

/**
 * The lease a declared connection asks for (T-992): once the machine running
 * the watch is gone, its listing outlives it by this plus the server's 15 s
 * linger. The stall bound again, because that is how long this side already
 * gives a silent server before giving up on the connection.
 */
const WATCH_LEASE_TTL_SEC = 90;
/** The server's heartbeat pace: three chances to renew inside one lease. */
const WATCH_LEASE_RENEW_MS = 30_000;

type HeldLease = { id: string; renewAt: number };

export type ChangeNudges = {
  /**
   * Waits up to `maxMs`, returning as soon as the feed says something in
   * the watch set changed. Falls back to `intervalSec` pacing whenever the
   * feed is not carrying us, so a caller is never blind for longer than a
   * poll would have been.
   */
  wait: (maxMs: number) => Promise<void>;
  /** When the feed last carried anything, heartbeats included. */
  lastAlive: () => number;
  close: () => void;
};

/**
 * The SSE half of `todou watch` (T-123): a subscription to the user-level
 * change feed (T-122), reduced to the single bit the watch loop needs —
 * "there may be something to pull".
 *
 * The pointer is deliberately all it is. Events carry no timeline data and
 * arrive with no delivery guarantee, so the loop keeps draining `/activity`
 * from its cursor exactly as it did while polling; the cursor stays the
 * durable primitive and the feed only decides *when* to drain. A dropped
 * event costs latency, never an entry. That also means the self-filter
 * (T-121) is untouched by any of this: what counts as "not mine" is still
 * decided by the drain's query, which the feed cannot reach.
 *
 * Opening is best-effort. A server with no such endpoint — anything that
 * fails in a way REST would call permanent — is abandoned on the spot and
 * the watch polls exactly as before, without a word to the user.
 */
export async function openChangeNudges(opts: {
  client: TodouClient;
  /** Slugs whose events count; null = every project the token can read. */
  projects: Set<string> | null;
  /**
   * Narrows the feed to one card, for the watches that drain one card
   * (T-208). An event carrying no issue number — a project-level action —
   * still wakes the caller: one drain that finds nothing is cheaper than a
   * missed wake-up, and only events that name a *different* card are known
   * to be irrelevant.
   */
  issue?: number;
  /** Poll cadence to fall back on while the feed is down. */
  intervalSec: number;
  clock: Clock;
  /** Test seam for reconnect jitter. */
  random?: () => number;
  /**
   * List this connection as a live watcher of what it follows (T-540).
   * Absent for `--invisible`: the feed is the same, nobody sees it.
   */
  declare?: { kind: ConnectionWatcherKind };
  /**
   * The agent context to open each stream with, asked afresh on every
   * (re)connect so a rotated harness session is reported as the new one.
   */
  context?: () => Promise<AgentContext | null>;
}): Promise<ChangeNudges> {
  const { client, projects, clock } = opts;
  const random = opts.random ?? Math.random;
  let declare = opts.declare;
  /** The session the open stream reported; compared on every wait. */
  let openedSession: string | undefined;

  const declaration = (): Record<string, string> => {
    if (declare === undefined) return {};
    const scopes =
      projects === null
        ? ["all"]
        : [...projects].map((slug) =>
            opts.issue === undefined
              ? `project:${slug}`
              : `issue:${slug}/${opts.issue}`,
          );
    if (scopes.length === 0) return {};
    return {
      watch: scopes.join(","),
      watch_kind: declare.kind,
      watch_ttl: String(WATCH_LEASE_TTL_SEC),
    };
  };

  let stream: ChangeStream | null = null;
  /**
   * The lease a stream's `hello` announced, kept beside that stream: it
   * holds only while that stream is still the open one (T-992).
   */
  let leased: {
    stream: ChangeStream;
    announced: { lease: HeldLease | null };
  } | null = null;
  const currentLease = () =>
    leased !== null && leased.stream === stream ? leased.announced.lease : null;
  let latched = false;
  let wake: (() => void) | null = null;
  /**
   * Cuts a sleep short without ending the wait. The server answers with
   * headers before it writes `hello`, so a lease can be announced while
   * `wait` already sleeps towards a deadline past its first renewal.
   */
  let rearm: (() => void) | null = null;
  let lastAlive = clock.now();
  let failures = 0;
  /** Instant before which re-opening is pointless; see backOff. */
  let retryAt = 0;
  /** This server has no feed to give us: poll, and stop asking. */
  let abandoned = false;
  let disposed = false;

  const backOff = () => {
    failures += 1;
    const cap = Math.min(
      RECONNECT_MAX_MS,
      RECONNECT_BASE_MS * 2 ** (failures - 1),
    );
    retryAt = clock.now() + cap / 2 + random() * (cap / 2);
  };

  const onAlive = () => {
    lastAlive = clock.now();
    // Bytes on the wire are the only proof the feed works, so the backoff
    // resets here rather than on a connect that might drop right after.
    failures = 0;
  };

  const nudge = () => {
    latched = true;
    wake?.();
  };

  const tryConnect = async (): Promise<void> => {
    const context = (await opts.context?.()) ?? null;
    // Per attempt, not per stream: `hello` can arrive before
    // `openChangeStream` has handed the stream over.
    const announced: { lease: HeldLease | null } = { lease: null };
    try {
      const opened = await client.openChangeStream({
        query: declaration(),
        headers:
          context === null
            ? undefined
            : { [AGENT_CONTEXT_HEADER]: JSON.stringify(context) },
        onAlive,
        onHello: (hello) => {
          announced.lease =
            hello.lease === undefined
              ? null
              : {
                  id: hello.lease.id,
                  renewAt: clock.now() + WATCH_LEASE_RENEW_MS,
                };
          rearm?.();
        },
        onEvent: (event) => {
          if (projects !== null && !projects.has(event.project)) return;
          if (
            opts.issue !== undefined &&
            event.issue_number !== undefined &&
            event.issue_number !== opts.issue
          ) {
            return;
          }
          nudge();
        },
      });
      if (disposed) {
        opened.close();
        return;
      }
      stream = opened;
      leased = { stream: opened, announced };
      openedSession = context?.session_id;
      lastAlive = clock.now();
      void opened.closed.then(() => {
        if (stream !== opened) return; // already replaced or closed by us
        stream = null;
        backOff();
        // Whatever the drop swallowed is behind the cursor, not lost, so
        // the recovery is simply to pull once before waiting again.
        nudge();
      });
    } catch (error) {
      // A server that cannot parse the declaration costs us the listing,
      // never the watch: a 400 would otherwise read as permanent below.
      if (
        declare !== undefined &&
        error instanceof TodouError &&
        error.status === 400 &&
        error.code === "invalid_watch"
      ) {
        declare = undefined;
        return tryConnect();
      }
      // Permanent by REST's own yardstick (404 on a server predating
      // T-122, 401/403, a 2xx that is not a stream) — retrying it would
      // only burn requests for the rest of a twelve-hour watch.
      if (!isTransientError(error)) abandoned = true;
      else backOff();
    }
  };

  /**
   * Renews the open stream's lease. `gone` when the server no longer knows
   * the connection: the stream is then closed like a stalled one, so the
   * next wait reopens it at once.
   */
  const renew = async (lease: HeldLease): Promise<"asked" | "gone"> => {
    const owner = stream;
    try {
      await client.renewWatchLease(lease.id);
    } catch (error) {
      if (error instanceof TodouError && error.status === 404) {
        if (owner !== null && stream === owner) {
          stream = null;
          owner.close();
          retryAt = 0;
        }
        return "gone";
      }
      // Anything else may be a blip, so the stream stays: should the
      // renewals keep failing, the server closes it once the lease runs
      // out, and that drop is handled like any other.
    }
    lease.renewAt = clock.now() + WATCH_LEASE_RENEW_MS;
    return "asked";
  };

  await tryConnect();

  return {
    wait: async (maxMs: number): Promise<void> => {
      // Consuming the latch here can never drop an event: it means no more
      // than "drain now", and every caller drains the instant this
      // returns — including for an event that lands mid-drain, which the
      // drain's own request will already have covered.
      if (latched) {
        latched = false;
        return;
      }
      // The harness moved to a new session under us: reopen now, so the
      // old session's listing lingers out and the new one appears (T-540).
      if (stream !== null && opts.context !== undefined) {
        const session = (await opts.context())?.session_id;
        // Asked again after the read: the stream may have dropped meanwhile.
        if (stream !== null && session !== openedSession) {
          const old = stream;
          stream = null;
          old.close();
          retryAt = 0;
        }
      }
      if (
        stream === null &&
        !abandoned &&
        !disposed &&
        clock.now() >= retryAt
      ) {
        await tryConnect();
        if (latched) {
          latched = false;
          return;
        }
      }
      // While the feed is down this is plain polling. While it is up a
      // timed drain still happens, because a stream can die without
      // saying so — just a rare one: whichever of the stall bound and
      // --interval asks the server less often. Someone who asked to poll
      // every five minutes wanted the server left alone, and gaining a
      // push transport is no reason to start knocking more.
      const idleMs =
        stream === null
          ? opts.intervalSec * 1000
          : Math.max(opts.intervalSec * 1000, STALL_MS);
      const deadline = clock.now() + Math.min(maxMs, idleMs);
      // Renewing inside the sleep, never on a timer of its own, keeps this
      // returning exactly when it did before leases (T-992): a renewal is
      // never a reason to drain.
      for (;;) {
        const due = currentLease();
        if (
          due !== null &&
          clock.now() >= due.renewAt &&
          (await renew(due)) === "gone"
        ) {
          latched = false;
          return;
        }
        const now = clock.now();
        // An event that came while no sleep was set up — a renewal out, or
        // the moment after a sleep ended — had nothing to wake.
        if (latched || disposed || now >= deadline) break;
        const lease = currentLease();
        const until =
          lease === null ? deadline : Math.min(deadline, lease.renewAt);
        const abort = new AbortController();
        const outcome = await Promise.race([
          new Promise<"woken" | "rearmed">((resolve) => {
            wake = () => resolve("woken");
            rearm = () => resolve("rearmed");
          }),
          clock.sleep(until - now, abort.signal).then(() => "slept" as const),
        ]);
        wake = null;
        rearm = null;
        abort.abort();
        if (outcome === "woken") break;
      }
      latched = false;
      if (stream !== null && clock.now() - lastAlive >= STALL_MS) {
        stream.close();
        stream = null;
        retryAt = 0; // a stall is not a failure to back off from
      }
    },
    lastAlive: () => lastAlive,
    close: () => {
      disposed = true;
      stream?.close();
      stream = null;
      wake?.();
    },
  };
}

import { createRoute, OpenAPIHono, z } from "@hono/zod-openapi";
import {
  type ChangeEntity,
  type ChangeEvent,
  type ConnectionWatcherKind,
  ConnectionWatcherKind as ConnectionWatcherKindSchema,
  type CrossChangeEvent,
  cardScoped,
  type InboxRowState,
  type MeEvent,
  MetadataNamespaceSelector,
  ProjectRef,
  SSE_CHANGE_EVENT,
  SSE_HELLO_EVENT,
  SSE_ME_EVENT,
  SSE_PING_EVENT,
  type StreamHello,
  WatchLease,
} from "@todou/shared";
import { and, eq } from "drizzle-orm";
import type { Context } from "hono";
import { streamSSE } from "hono/streaming";
import type { AppEnv } from "../auth/middleware.ts";
import type { UserRow } from "../auth/pat.ts";
import type { AppContext } from "../bootstrap.ts";
import { issues as issueTable } from "../db/project-schema.ts";
import { DomainError, NotFoundError } from "../errors.ts";
import type { PublishedChange } from "../events/bus.ts";
import {
  recheckStreamCredential,
  type StreamCredential,
  streamCredentialOf,
} from "../events/stream-credential.ts";
import type { WatcherHandle, WatcherScopes } from "../events/watchers.ts";
import {
  type AccessibleProjectRow,
  accessibleProjectRows,
  findProjectsByRefs,
  type ProjectRow,
  requireCapability,
  routeInfoOf,
} from "../services/access.ts";
import { cardReadable } from "../services/card-visibility.ts";
import {
  type VisibleProjects,
  visibleProjects,
} from "../services/cross-references.ts";
import { inboxRowState } from "../services/inbox.ts";
import { readPrefs } from "../services/prefs.ts";

const HEARTBEAT_MS = 30_000;

/**
 * Backlog at which a connection is cut off rather than queued further
 * (T-625). The bus publishes synchronously and the drain loop awaits every
 * write, so a client that stops reading leaves the backlog to grow with
 * every write it is shown — without a bound, until the process runs out of
 * memory. A reading client's backlog is one request's burst, a few dozen at
 * most; the reconnect that follows a cut-off refetches what it missed.
 */
export const STREAM_QUEUE_MAX = 1024;

/**
 * How long one frame may take to leave before the connection is cut off
 * (T-625). A write only waits once the socket's buffers are full, meaning
 * the peer has megabytes unread or is gone; the heartbeat goes through the
 * same deadline, which is what finds a peer that vanished without a RST.
 */
const WRITE_DEADLINE_MS = 120_000;

/**
 * Backlog above which one connection stops judging its events (T-273). The
 * judgement costs a handful of queries and is awaited inside the drain loop,
 * so a burst would delay every other invalidation on the connection —
 * invalidations that cost nothing today. Past the mark the field is simply
 * omitted, which is the same fail-open the client already handles.
 */
export const INBOX_JUDGE_QUEUE_MAX = 32;

/** Entities whose changes can move an issue into or out of an inbox. */
const INBOX_ENTITIES = new Set<ChangeEntity>([
  "issue",
  "comment",
  "timeline",
  "spec",
]);

/**
 * One stream implementation, two scopes: the user-level feed follows every
 * project the caller can read, the legacy per-project feed is the same
 * machinery pinned to a single project (T-122).
 */
type Scope = { kind: "all" } | { kind: "project"; row: AccessibleProjectRow };

/**
 * What a card-scoped reader (T-788) hears of its project beyond its own
 * cards: the project shell it can read anyway. Everything else without a
 * card number to check — a project-wide watcher list, someone else's
 * membership — is somebody else's business.
 */
const CARD_SCOPED_SHELL = new Set<ChangeEntity>(["project", "label", "status"]);

const inboxParam = z
  .literal("1")
  .optional()
  .openapi({
    param: { name: "inbox", in: "query" },
    description:
      "Opt in to per-receiver inbox signals (T-275). Change events then " +
      "carry `inbox_row`, the deciding fields of the event issue's row in " +
      "the subscriber's inbox after the change (`null` when it holds no " +
      "row, key absent when the server declined to work it out), and the " +
      "connection additionally receives `me` events for the subscriber's " +
      "own read positions and preferences. Without it the server computes " +
      "nothing and sends neither, so subscribers that only use events as a " +
      "nudge pay nothing.",
  });

/**
 * Which metadata namespaces this connection wants (T-282). Absent means it
 * wants none, and then the server neither computes nor sends anything —
 * which is why `todou watch` is never woken by a metadata write.
 */
const metadataParam = MetadataNamespaceSelector.optional().openapi({
  param: { name: "metadata", in: "query" },
  description:
    "Opt in to `metadata` change events (T-282): a comma-separated list of " +
    "namespaces, or `*` for all of them. Such an event carries the whole " +
    "entry — namespace, key, value, and who wrote it when — which is safe " +
    "here precisely because metadata read permission is project visibility " +
    "and nothing finer, the same filter this feed already applies. Without " +
    "the parameter no metadata event is delivered at all.",
});

const presenceParam = z
  .literal("1")
  .optional()
  .openapi({
    param: { name: "presence", in: "query" },
    description:
      "Opt in to `watchers` change events (T-540): the live agent watchers " +
      "of a project or card changed. Without it none is delivered, so a " +
      "watch is never woken by another agent arriving or leaving.",
  });

const watchParam = z
  .string()
  .optional()
  .openapi({
    param: { name: "watch", in: "query" },
    description:
      "Declare what this connection watches (T-540), so it is listed as a " +
      "live watcher: comma-separated `project:<ref>`, `issue:<ref>/<number>`, " +
      "or `all` alone; at most 50 entries. Only a request carrying " +
      "`x-todou-agent-context` is listed. Entries naming projects the " +
      "caller cannot read are dropped. Malformed → 400 `invalid_watch`.",
  });

const watchKindParam = z
  .string()
  .optional()
  .openapi({
    param: { name: "watch_kind", in: "query" },
    description:
      "`watch` (default), `spec_wait` or `question_wait`; ignored without " +
      "`watch`. Anything else → 400 `invalid_watch`.",
  });

const watchTtlParam = z
  .string()
  .optional()
  .openapi({
    param: { name: "watch_ttl", in: "query" },
    description:
      "Lease this connection's watcher listing (T-992): whole seconds from " +
      "10 to 3600; ignored without `watch`. The `hello` frame then carries " +
      "`lease`, and the lease must be renewed with `PUT /events/leases/{id}` " +
      "before its `expires_at`, every third of the ttl or so. A connection " +
      "whose lease runs out is closed by the server, and its watcher leaves " +
      "the list once the 15 s linger passes. Without it a watcher stays " +
      "listed until its connection closes, which a client that vanished " +
      "without closing it can leave for many minutes. Not a whole number in " +
      "range → 400 `invalid_watch`.",
  });

const WATCH_MAX_ENTRIES = 50;

/**
 * The floor keeps renewals from turning into a flood; the ceiling is a
 * mark's (T-669).
 */
const WATCH_TTL_MIN_SECONDS = 10;
const WATCH_TTL_MAX_SECONDS = 3600;

class InvalidWatchError extends DomainError {
  constructor(message: string) {
    super(400, "invalid_watch", message);
  }
}

export type WatchDeclaration =
  | { all: true }
  | { all: false; projects: string[]; issues: Array<[string, number]> };

/** The `watch` query parameter, checked for shape only; refs resolve later. */
export function parseWatchParam(raw: string): WatchDeclaration {
  const entries = raw.split(",");
  if (entries.length > WATCH_MAX_ENTRIES) {
    throw new InvalidWatchError(
      `watch takes at most ${WATCH_MAX_ENTRIES} entries`,
    );
  }
  if (entries.includes("all")) {
    if (entries.length > 1) {
      throw new InvalidWatchError("watch=all cannot be combined");
    }
    return { all: true };
  }
  const projects: string[] = [];
  const issues: Array<[string, number]> = [];
  for (const entry of entries) {
    const project = /^project:(.+)$/.exec(entry);
    const issue = /^issue:(.+)\/([1-9]\d{0,14})$/.exec(entry);
    if (
      project?.[1] !== undefined &&
      ProjectRef.safeParse(project[1]).success
    ) {
      projects.push(project[1]);
    } else if (
      issue?.[1] !== undefined &&
      ProjectRef.safeParse(issue[1]).success
    ) {
      issues.push([issue[1], Number(issue[2])]);
    } else {
      throw new InvalidWatchError(
        `malformed watch entry: ${entry || "(empty)"}`,
      );
    }
  }
  return { all: false, projects, issues };
}

/**
 * The `watch_ttl` query parameter (T-992). Out of range is refused rather
 * than clamped: a client renewing on the ttl it asked for, while the server
 * holds it to another, would renew at the wrong pace.
 */
export function parseWatchTtl(raw: string): number {
  const seconds = /^[1-9][0-9]*$/.test(raw) ? Number(raw) : Number.NaN;
  if (!(seconds >= WATCH_TTL_MIN_SECONDS && seconds <= WATCH_TTL_MAX_SECONDS)) {
    throw new InvalidWatchError(
      `watch_ttl takes whole seconds from ${WATCH_TTL_MIN_SECONDS} to ` +
        `${WATCH_TTL_MAX_SECONDS}, got "${raw}"`,
    );
  }
  return seconds;
}

function parseWatchKind(raw: string | undefined): ConnectionWatcherKind {
  if (raw === undefined) return "watch";
  const parsed = ConnectionWatcherKindSchema.safeParse(raw);
  if (!parsed.success) {
    throw new InvalidWatchError(`unknown watch_kind: ${raw}`);
  }
  return parsed.data;
}

const userEventsRoute = createRoute({
  method: "get",
  path: "/events",
  summary:
    "SSE change feed across every project the caller can read (T-122). " +
    "Events carry pointers plus their origin ({entity, id, action, " +
    "issue_number?, project}); clients refetch via REST. An issue event " +
    "additionally carries `list_row` (T-279): `{kind:'activity'}` when only " +
    "`updated_at` or a badge moved, `{kind:'fields', status_id, label_ids?, " +
    "assignee_ids?}` for where the row now sits (an omitted set did not " +
    "change), `{kind:'gone'}` when it left every readable list. The key is " +
    "absent where the write path gave no answer, and a client must then " +
    "refetch the lists unconditionally. The subscription follows membership " +
    "changes live: being added to a project starts its events mid-stream, " +
    "being removed silences them. The stream closes once its credential " +
    "would no longer authenticate a request (revoked, expired, logged out, " +
    "account disabled), checked on every heartbeat.",
  request: {
    query: z.object({
      inbox: inboxParam,
      metadata: metadataParam,
      presence: presenceParam,
      watch: watchParam,
      watch_kind: watchKindParam,
      watch_ttl: watchTtlParam,
    }),
  },
  responses: { 200: { description: "text/event-stream" } },
});

const renewWatchLeaseRoute = createRoute({
  method: "put",
  path: "/events/leases/{id}",
  summary:
    "Renew the lease of a change-feed connection opened with `watch_ttl` " +
    "(T-992): its `expires_at` moves to now + its `ttl_seconds`. " +
    "Authenticate as the account that opened the stream, acting as the same " +
    "agent if it sent `x-todou-act-as`. 404 when this account holds no open " +
    "connection with that lease: it ran out and was closed, the connection " +
    "dropped, the server restarted, or the id is not this account's. Reopen " +
    "the stream then.",
  request: { params: z.object({ id: z.string().min(1).max(100) }) },
  responses: {
    200: {
      description: "The lease as it now stands",
      content: { "application/json": { schema: WatchLease } },
    },
  },
});

const projectEventsRoute = createRoute({
  method: "get",
  path: "/projects/{slug}/events",
  summary:
    "SSE change feed for one project — a filtered view of /events. Events " +
    "carry pointers ({entity, id, action, issue_number?, project}) plus " +
    "`list_row` on an issue event (T-279, see /events); clients refetch via " +
    "REST. The stream closes when the caller loses access to the project " +
    "or its credential stops authenticating (see /events).",
  request: {
    params: z.object({ slug: ProjectRef }),
    query: z.object({
      inbox: inboxParam,
      metadata: metadataParam,
      presence: presenceParam,
    }),
  },
  responses: { 200: { description: "text/event-stream" } },
});

function streamChanges(
  c: Context<AppEnv>,
  ctx: AppContext,
  /** Replaced by every credential re-check, so a demotion takes effect too. */
  initialUser: UserRow,
  credential: StreamCredential,
  scope: Scope,
  wantInbox: boolean,
  /** Undefined = this connection asked for no metadata at all. */
  wantMetadata: MetadataNamespaceSelector | undefined,
  wantPresence: boolean,
  /** What the connection declared it watches; null = not listed (T-540). */
  declared: {
    what: WatchDeclaration;
    kind: ConnectionWatcherKind;
    /** Set when the connection must renew a lease to stay open (T-992). */
    ttlSeconds?: number;
  } | null,
) {
  let user = initialUser;
  const heartbeatMs = ctx.testHooks?.sse?.heartbeatMs ?? HEARTBEAT_MS;
  const writeDeadlineMs =
    ctx.testHooks?.sse?.writeDeadlineMs ?? WRITE_DEADLINE_MS;
  return streamSSE(c, async (stream) => {
    // The visible set decides delivery per event; each row carries the slug
    // stamped into the payload and the route to that project's database.
    // Loaded before subscribing so no event is ever checked against an
    // uninitialized set.
    const visible = new Map<number, AccessibleProjectRow>();
    if (scope.kind === "project") {
      visible.set(scope.row.id, scope.row);
    } else {
      for (const row of await accessibleProjectRows(ctx, user, {
        cardScoped: "filter",
      })) {
        visible.set(row.id, row);
      }
    }

    // Who opened each card a card-scoped project's events name. An author
    // never changes and a number is never reused, so an answer stays good
    // for the life of the connection; a card moved in arrives on a number
    // of its own.
    const authors = new Map<string, number>();
    const ownCard = async (projectId: number, number: number) => {
      const key = `${projectId}:${number}`;
      let author = authors.get(key);
      if (author === undefined) {
        const row = visible.get(projectId);
        if (row === undefined) return false;
        const db = await ctx.router.forProject(routeInfoOf(row));
        const found = await db
          .select({ authorId: issueTable.authorId })
          .from(issueTable)
          .where(
            and(
              eq(issueTable.projectId, projectId),
              eq(issueTable.number, number),
            ),
          );
        // Not cached when missing: nothing says the row cannot appear later.
        if (found[0] === undefined) return false;
        author = found[0].authorId;
        authors.set(key, author);
      }
      return author === user.id;
    };
    /** Whether a card-scoped project's event is about something of the caller's. */
    const inCardScope = async (
      row: AccessibleProjectRow,
      event: ChangeEvent,
    ): Promise<boolean> => {
      if (!row.cardScoped) return true;
      if (event.issue_number !== undefined) {
        return ownCard(row.id, event.issue_number);
      }
      if (event.entity === "member") return event.id === user.id;
      return CARD_SCOPED_SHELL.has(event.entity);
    };

    /**
     * Whether the card a change was written on, when it is another one, is
     * the caller's to read (T-1058): a change that is not shown on the
     * timeline it names is not announced either.
     */
    const sourceReadable = async (event: PublishedChange): Promise<boolean> => {
      const from = event.written_on;
      if (from === undefined) return true;
      const row = visible.get(from.project_id);
      if (row !== undefined) {
        return !row.cardScoped || ownCard(from.project_id, from.number);
      }
      if (scope.kind === "all") return false;
      // `visible` holds a pinned stream's one project, and no event tells
      // that stream of a membership anywhere else, so it is asked each time.
      return cardReadable(ctx, user, {
        projectId: from.project_id,
        number: from.number,
      });
    };

    // Cross-reference visibility for the inbox judgement — the whole
    // readable set, which is wider than `visible` on a pinned stream.
    // Invalidated rather than recomputed, so a connection that never judges
    // anything never pays for it.
    let crossRefVisible: VisibleProjects | null = null;

    /**
     * Can this event change which projects the connection follows? Only a
     * change to the caller's own membership, or a project appearing. An
     * update to a project cannot — visibility is membership — and only
     * matters to a connection already following it (T-625).
     */
    const reshapesVisible = (event: ChangeEvent): boolean =>
      (event.entity === "member" && event.id === user.id) ||
      (event.entity === "project" && event.action === "created");

    // Flipped instead of breaking out directly so the revocation paths deep
    // in the drain loop share the loop's single exit (and its cleanup).
    let closed = false;

    /**
     * Ends the connection from this side even while a write is stuck on a
     * peer that stopped reading: aborting fails the pending write, and
     * destroying the socket is the only thing that releases it — the node
     * adapter otherwise waits for a `drain` that never comes. `outgoing`
     * is absent under `app.request`, where the abort alone is enough.
     */
    const sever = () => {
      closed = true;
      stream.abort();
      (
        c.env as { outgoing?: { destroy(): void } } | undefined
      )?.outgoing?.destroy();
    };

    const write = async (message: { event: string; data: string }) => {
      let deadline: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([
        stream.writeSSE(message),
        new Promise<void>((resolve) => {
          deadline = setTimeout(() => {
            sever();
            resolve();
          }, writeDeadlineMs);
        }),
      ]);
      clearTimeout(deadline);
    };

    /**
     * Does this connection want to hear about that namespace? A membership
     * test on a set held in memory — deliberately not routed through
     * `judge()`, whose queue length measures events waiting on database
     * work, which this is not.
     */
    const wantsMetadata = (event: ChangeEvent): boolean => {
      if (wantMetadata === undefined) return false;
      if (wantMetadata === "*") return true;
      const namespace = event.metadata?.namespace;
      return namespace !== undefined && wantMetadata.includes(namespace);
    };

    const queue: Array<{ projectId: number; event: PublishedChange }> = [];
    // Kept out of `queue` on purpose: INBOX_JUDGE_QUEUE_MAX measures how
    // many events are waiting to be judged, and a `me` event triggers no
    // judgement. Mixing the two would make that threshold read high for
    // work that never happens.
    const meQueue: MeEvent[] = [];
    let wake: (() => void) | null = null;
    /** Whether one more frame fits; cuts the connection off when not. */
    const admit = (): boolean => {
      if (queue.length + meQueue.length < STREAM_QUEUE_MAX) return true;
      queue.length = 0;
      meQueue.length = 0;
      sever();
      return false;
    };
    // Events queued or being handled that can move `visible`. While any is,
    // `visible` may be about to grow, so nothing is filtered against it yet.
    let reshaping = 0;
    const unsubscribe = ctx.bus.subscribe((projectId, event) => {
      if (closed) return;
      const reshapes = reshapesVisible(event);
      // Filtered here rather than only in the drain loop (T-625): an event
      // this connection will never send must not take memory while it waits,
      // or every write on the instance would count against its backlog.
      if (!reshapes && reshaping === 0 && !visible.has(projectId)) return;
      if (event.entity === "metadata" && !wantsMetadata(event)) return;
      if (event.entity === "watchers" && !wantPresence) return;
      if (!admit()) return;
      if (reshapes) reshaping++;
      queue.push({ projectId, event });
      wake?.();
    });
    // Only an opt-in connection registers: `?inbox=1` now means "send me
    // the inbox signals computed for me", of which this is one.
    const unsubscribeMe = wantInbox
      ? ctx.bus.subscribeMe(user.id, (event) => {
          if (closed || !admit()) return;
          meQueue.push(event);
          wake?.();
        })
      : null;
    // Set by a credential signal and by every heartbeat; honoured before the
    // next frame goes out, so nothing is written past a revocation the
    // stream has already heard about.
    let recheckDue = false;
    const onCredentials = () => {
      recheckDue = true;
      wake?.();
    };
    const unsubscribeCredentials = ctx.bus.subscribeCredentials(
      user.id,
      onCredentials,
    );
    // Acting as an agent (T-693), the token is the holder's: revoking it, or
    // disabling the holder, signals the holder's id rather than the agent's.
    const holder = c.get("bearer");
    const unsubscribeHolderCredentials =
      holder === null
        ? null
        : ctx.bus.subscribeCredentials(holder.id, onCredentials);
    // Process shutdown must end the stream from the server side: SSE
    // responses never finish on their own, and every one of them would
    // otherwise hold `server.close()` open until it is severed (T-56).
    const shutdown = ctx.shutdown.signal;
    const onShutdown = () => wake?.();
    shutdown.addEventListener("abort", onShutdown);
    stream.onAbort(() => wake?.());

    /**
     * Which row does the event's issue occupy in this receiver's inbox now,
     * or `null` for none? `undefined` means the server declined to work it
     * out, which the client reads as "refetch anyway" — so every way out of
     * here other than a row or a `null` is safe, only slower.
     */
    const judge = async (
      project: ProjectRow,
      event: ChangeEvent,
    ): Promise<InboxRowState | null | undefined> => {
      if (event.issue_number === undefined) return undefined;
      if (!INBOX_ENTITIES.has(event.entity)) return undefined;
      if (queue.length > INBOX_JUDGE_QUEUE_MAX) return undefined;
      try {
        crossRefVisible ??= await visibleProjects(ctx, user);
        // Read per judgement, never cached: changing a preference emits no
        // change event, so a cached copy could go stale in the one direction
        // that matters — a card that should light the badge and does not.
        const prefs = await readPrefs(ctx.router.system(), user.id);
        const db = await ctx.router.forProject(routeInfoOf(project));
        return await inboxRowState(
          ctx.router.system(),
          db,
          project,
          user,
          event.issue_number,
          prefs,
          crossRefVisible,
        );
      } catch (err) {
        // Loud but not fatal: an exception must never reach the drain loop.
        console.error("sse: inbox judgement failed", err);
        return undefined;
      }
    };

    const send = async (project: ProjectRow, event: PublishedChange) => {
      const { written_on: _, ...change } = event;
      const payload: CrossChangeEvent = { ...change, project: project.slug };
      if (wantInbox) {
        const row = await judge(project, event);
        // `null` is an answer and has to travel; only `undefined` omits the
        // key, which is how the client tells "not in your inbox" apart from
        // "the server did not work it out".
        if (row !== undefined) payload.inbox_row = row;
      }
      return write({
        event: SSE_CHANGE_EVENT,
        data: JSON.stringify(payload),
      });
    };

    // The declaration resolved to ids once, then re-filtered against
    // `visible` whenever it moves, so a project the account loses stops
    // listing it (T-540).
    const agentContext = c.get("agentContext");
    const connectionId = crypto.randomUUID();
    let resolved: { projects: number[]; issues: Array<[number, number]> } = {
      projects: [],
      issues: [],
    };
    let watcher: WatcherHandle | null = null;
    let watcherKey = "";
    const resolveDeclared = async () => {
      if (declared === null || declared.what.all) return;
      const { projects: refs, issues } = declared.what;
      const bySlug = new Map([...visible.values()].map((r) => [r.slug, r]));
      const idOf = new Map<string, number>();
      const misses: string[] = [];
      for (const ref of [...refs, ...issues.map(([ref]) => ref)]) {
        const row = visible.get(Number(ref)) ?? bySlug.get(ref);
        if (row !== undefined) idOf.set(ref, row.id);
        else misses.push(ref);
      }
      if (misses.length > 0) {
        for (const [ref, found] of await findProjectsByRefs(ctx, misses)) {
          idOf.set(ref, found.project.id);
        }
      }
      const projects = new Set<number>();
      for (const ref of refs) {
        const id = idOf.get(ref);
        if (id !== undefined) projects.add(id);
      }
      const pairs = new Map<string, [number, number]>();
      for (const [ref, number] of issues) {
        const id = idOf.get(ref);
        if (id === undefined) continue;
        // Somebody else's card is dropped like an unreadable project, so
        // the declaration cannot list a watcher on it (T-788).
        if (visible.get(id)?.cardScoped && !(await ownCard(id, number))) {
          continue;
        }
        pairs.set(`${id}/${number}`, [id, number]);
      }
      resolved = { projects: [...projects], issues: [...pairs.values()] };
    };
    const syncWatcher = () => {
      if (declared === null || agentContext === null) return;
      if (declared.what.all) {
        if (watcher === null) {
          watcher = ctx.watchers.register({
            userId: user.id,
            agentContext,
            kind: declared.kind,
            connectionId,
            scopes: { all: visible },
          });
        } else {
          watcher.touch();
        }
        return;
      }
      const scopes: WatcherScopes = {
        projects: resolved.projects.filter((id) => visible.has(id)),
        issues: resolved.issues.filter(([id]) => visible.has(id)),
      };
      const key = JSON.stringify(scopes);
      if (watcher !== null && key === watcherKey) return;
      const previous = watcher;
      watcherKey = key;
      watcher =
        scopes.projects.length + scopes.issues.length === 0
          ? null
          : ctx.watchers.register({
              userId: user.id,
              agentContext,
              kind: declared.kind,
              connectionId,
              scopes,
            });
      previous?.release();
    };

    const recompute = async () => {
      const rows = await accessibleProjectRows(ctx, user, {
        cardScoped: "filter",
      });
      visible.clear();
      for (const row of rows) {
        if (scope.kind === "all" || row.id === scope.row.id) {
          visible.set(row.id, row);
        }
      }
      // The pinned scope carries its own copy for the close-out messages.
      if (scope.kind === "project") {
        const row = visible.get(scope.row.id);
        if (row !== undefined) scope.row = row;
      }
      // What the caller can read just moved, and the judgement filters
      // cross-references against exactly that.
      crossRefVisible = null;
      syncWatcher();
    };

    /**
     * Would this request still authenticate (T-624)? Closing is the whole
     * answer to "no": the client's reconnect then meets the 401 the REST
     * API already gives. A failed lookup closes too — the reconnect rebuilds
     * everything, and an error is no proof the credential is still good.
     */
    const recheck = async () => {
      if (!recheckDue) return;
      recheckDue = false;
      let fresh: UserRow | null;
      try {
        fresh = await recheckStreamCredential(
          ctx.router.system(),
          credential,
          user.id,
        );
      } catch {
        fresh = null;
      }
      if (fresh === null) {
        closed = true;
        return;
      }
      const demoted = fresh.isInstanceAdmin !== user.isInstanceAdmin;
      user = fresh;
      if (!demoted) return;
      try {
        await recompute();
      } catch {
        closed = true;
        return;
      }
      // Admin visibility was all that held a pinned project open.
      if (scope.kind === "project" && !visible.has(scope.row.id)) {
        closed = true;
      }
    };

    let lease: { end(): void } | null = null;
    try {
      if (declared !== null && agentContext !== null) await resolveDeclared();
      // Leased whether or not anything ends up listed: the parameters alone
      // decide, so `hello` tells the client all it needs to know about what
      // it has to renew (T-992).
      let hello: StreamHello = {};
      if (declared?.ttlSeconds !== undefined) {
        const held = ctx.watchers.lease({
          connectionId,
          userId: user.id,
          ttlMs: declared.ttlSeconds * 1000,
          onLapse: sever,
        });
        lease = held;
        hello = {
          lease: {
            id: connectionId,
            ttl_seconds: declared.ttlSeconds,
            expires_at: held.expiresAt.toISOString(),
          },
        };
      }
      // Lets clients (and tests) know the subscription is live.
      await write({
        event: SSE_HELLO_EVENT,
        data: hello.lease === undefined ? "{}" : JSON.stringify(hello),
      });
      syncWatcher();

      while (!closed && !stream.aborted && !shutdown.aborted) {
        while (meQueue.length > 0 && !stream.aborted && !closed) {
          await recheck();
          if (closed) break;
          const event = meQueue.shift() as MeEvent;
          await write({
            event: SSE_ME_EVENT,
            data: JSON.stringify(event),
          });
        }
        while (queue.length > 0 && !stream.aborted && !closed) {
          await recheck();
          if (closed) break;
          const { projectId, event } = queue.shift() as {
            projectId: number;
            event: PublishedChange;
          };
          try {
            // My own membership changed: the visible set moved under us.
            if (event.entity === "member" && event.id === user.id) {
              if (scope.kind === "all") {
                // Recompute, then deliver unconditionally — a just-granted
                // project is not in the old set, a just-revoked one is not in
                // the new; the union covers both. Only an add-then-remove race
                // leaves the project unknown, and then there is nothing to say.
                const before = visible.get(projectId);
                try {
                  await recompute();
                } catch {
                  closed = true; // fail-closed: reconnect rebuilds the set
                  continue;
                }
                const row = visible.get(projectId) ?? before;
                if (row !== undefined) await send(row, event);
                continue;
              }
              if (projectId === scope.row.id && event.action === "deleted") {
                // Revoked mid-stream: say why, then close (this is the hole
                // the pre-T-122 route had — the subscription outlived access).
                await send(scope.row, event);
                closed = true;
                continue;
              }
              // A role change keeps the project readable but may move it in
              // or out of card scope (T-788), so the pinned row is refreshed
              // before the event is judged against it.
              if (projectId === scope.row.id) {
                try {
                  await recompute();
                } catch {
                  closed = true;
                  continue;
                }
                if (!visible.has(scope.row.id)) {
                  await send(scope.row, event);
                  closed = true;
                  continue;
                }
              }
            }

            if (
              event.entity === "project" &&
              event.action === "updated" &&
              visible.has(projectId)
            ) {
              // A rename moves the slug every later payload is stamped with,
              // and nothing else in this loop would ever notice (T-156).
              try {
                await recompute();
              } catch {
                closed = true;
                continue;
              }
            }

            if (event.entity === "project" && scope.kind === "all") {
              if (event.action === "created") {
                // Covers both ways a project appears without a member event:
                // the creator's implicit admin row and instance-admin
                // visibility.
                try {
                  await recompute();
                } catch {
                  closed = true;
                  continue;
                }
              } else if (event.action === "deleted") {
                const row = visible.get(projectId);
                if (row !== undefined) {
                  await send(row, event);
                  visible.delete(projectId);
                  syncWatcher();
                  // recompute() is deliberately not called on this path — the
                  // send above needs the project as it was — so the
                  // judgement's set has to be dropped by hand, or it would go
                  // on filtering references against a project that is gone.
                  crossRefVisible = null;
                }
                continue;
              }
            }
            if (
              event.entity === "project" &&
              scope.kind === "project" &&
              projectId === scope.row.id &&
              event.action === "deleted"
            ) {
              await send(scope.row, event);
              closed = true;
              continue;
            }

            const row = visible.get(projectId);
            if (
              row !== undefined &&
              (await inCardScope(row, event)) &&
              (await sourceReadable(event))
            ) {
              await send(row, event);
            }
          } finally {
            if (reshapesVisible(event)) reshaping--;
          }
        }
        if (closed || stream.aborted || shutdown.aborted) break;
        // Heartbeat keeps proxies from idling the connection out. Sent as
        // a real event, not an SSE comment: EventSource can't see comments,
        // and the web client counts heartbeats to detect dead streams.
        // One promise, one timer, cleared every iteration: an uncancelled
        // sleep would keep the event loop (and thus the process, during
        // shutdown) alive for up to HEARTBEAT_MS after the stream ends.
        let pingDue = false;
        let heartbeat: ReturnType<typeof setTimeout> | undefined;
        await new Promise<void>((resolve) => {
          wake = resolve;
          heartbeat = setTimeout(() => {
            pingDue = true;
            recheckDue = true;
            resolve();
          }, heartbeatMs);
        });
        clearTimeout(heartbeat);
        wake = null;
        // Also the only re-check for what publishes no signal: expiry, and
        // writes made by another process (the admin CLI).
        await recheck();
        if (pingDue && !closed && !stream.aborted && !shutdown.aborted) {
          await write({ event: SSE_PING_EVENT, data: "{}" });
        }
      }
    } finally {
      // Assigned only inside closures, which narrowing cannot see.
      (watcher as WatcherHandle | null)?.release();
      lease?.end();
      unsubscribe();
      unsubscribeMe?.();
      unsubscribeCredentials();
      unsubscribeHolderCredentials?.();
      shutdown.removeEventListener("abort", onShutdown);
    }
  });
}

export function sseRoutes() {
  const app = new OpenAPIHono<AppEnv>();

  app.openapi(userEventsRoute, async (c) => {
    const query = c.req.valid("query");
    // Checked before the stream opens, so a bad declaration is a 400 the
    // client can see rather than a stream that silently lists nothing.
    const declared =
      query.watch === undefined
        ? null
        : {
            what: parseWatchParam(query.watch),
            kind: parseWatchKind(query.watch_kind),
            ...(query.watch_ttl === undefined
              ? {}
              : { ttlSeconds: parseWatchTtl(query.watch_ttl) }),
          };
    return streamChanges(
      c,
      c.get("appCtx"),
      c.get("user"),
      streamCredentialOf(c),
      { kind: "all" },
      query.inbox === "1",
      query.metadata,
      query.presence === "1",
      declared,
    );
  });

  app.openapi(renewWatchLeaseRoute, async (c) => {
    const renewed = c
      .get("appCtx")
      .watchers.renewLease(c.req.valid("param").id, c.get("user").id);
    if (renewed === null) throw new NotFoundError("watch lease not found");
    return c.json(
      {
        id: c.req.valid("param").id,
        ttl_seconds: renewed.ttlMs / 1000,
        expires_at: renewed.expiresAt.toISOString(),
      },
      200,
    );
  });

  app.openapi(projectEventsRoute, async (c) => {
    const ctx = c.get("appCtx");
    const user = c.get("user");
    const { project, role } = await requireCapability(
      ctx,
      user,
      c.req.valid("param").slug,
      "project.stream",
    );
    return streamChanges(
      c,
      ctx,
      user,
      streamCredentialOf(c),
      {
        kind: "project",
        row: cardScoped(role) ? { ...project, cardScoped: true } : project,
      },
      c.req.valid("query").inbox === "1",
      c.req.valid("query").metadata,
      c.req.valid("query").presence === "1",
      null,
    );
  });

  return app;
}

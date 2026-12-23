import { randomUUID } from "node:crypto";
import { readdir, rm } from "node:fs/promises";
import { connect, createServer, type Socket } from "node:net";
import { dirname, isAbsolute, join } from "node:path";
import { type Clock, systemClock } from "./clock.ts";
import { alive } from "./pid.ts";
import { describeError } from "./watch-loop.ts";

/** Receipt statuses that mean the message did not reach the session. */
const NEGATIVE = new Set(["held", "refused", "denied", "dropped", "expired"]);

/** How long a pushed batch stays unconfirmed before it counts as landed. */
const RECEIPT_WINDOW_MS = 30_000;

/**
 * Consecutive `send` failures tolerated before giving up. Bounded because
 * every failure leaves its batch in the pending queue, and a queue that
 * grows for the length of a twelve-hour watch is its own problem.
 */
const MAX_FAILURES = 3;

/**
 * The longest payload the receiver accepts. It appends each chunk to a
 * buffer and destroys the connection when the buffer passes this length,
 * before it looks for a line break — so the budget covers the auth line,
 * the frame and the newline together, not each line on its own. Measured in
 * claude 2.1.258; the docs say "about a million characters".
 *
 * Exported because todou now writes a receiver of its own — the omp extension
 * in `src/integrations/omp/` — which has to agree with this to the character.
 * A receiver with a smaller cap silently drops the batches the sender's own
 * check let through, and the sender reads a destroyed connection as delivery.
 */
export const MAX_PAYLOAD_CHARS = 1_048_576;

/**
 * The first line of every connection, in the serialization Claude Code
 * itself writes. Only the first frame counts as an auth frame, and only a
 * fresh connection can carry one, so every push sends it again.
 */
function authFrame(token: string): string {
  return `${JSON.stringify({ type: "auth", token })}\n`;
}

/** Why the push channel is unusable: a receipt status, or `unreachable`. */
export type Rejection = { status: string; reason?: string };

/** Every frame that arrives on the listener, as far as this reads them. */
type Inbound = {
  type?: unknown;
  action?: unknown;
  status?: unknown;
  status_detail?: unknown;
  reason?: unknown;
  msg_id?: unknown;
  orig_msg_id?: unknown;
  dropped_msg_ids?: unknown;
  from?: unknown;
};

/** What goes back to a replier, in place of the answer it was hoping for. */
const BOUNCE_REASON =
  "this address takes no replies — it is a todou watch's receipt listener";

/**
 * The address a bounce may be written to, or null. The rule is the mirror
 * of the one the receiver applies to us — same directory, `.sock` suffix —
 * which makes it the one rule here that needs no separate justification,
 * and it bounds what this process will connect to to the socket namespace
 * it already talks to. Decoding matches the receiver too, undecodable
 * addresses included.
 */
function bounceTarget(from: unknown, self: string): string | null {
  if (typeof from !== "string" || !from.startsWith("uds:")) return null;
  const raw = from.slice("uds:".length);
  let path: string;
  try {
    path = decodeURIComponent(raw);
  } catch {
    path = raw;
  }
  if (!isAbsolute(path) || !path.endsWith(".sock")) return null;
  return dirname(path) === dirname(self) ? path : null;
}

/** One push's worth of entries and the cursor range they cover. */
type Batch<T> = {
  items: T[];
  since: string | undefined;
  cursor: string | undefined;
};

export type PeerPush<T> = {
  /**
   * Renders and writes one push, then returns — it does not wait out the
   * receipt window. `since` is where this batch starts, `cursor` where it
   * ends; a batch merged with earlier unsent ones keeps the oldest `since`,
   * so the range still abuts the last successful push. Never throws: a
   * failed write leaves the batch queued and shows up in `rejected` or in
   * `unconfirmed()`, both of which the caller reads anyway.
   */
  send(
    items: T[],
    since: string | undefined,
    cursor: string | undefined,
  ): Promise<void>;
  /**
   * Pushes a line that is no batch: news about the watch itself. It covers no
   * range, so one that cannot be written is dropped rather than sent again or
   * handed over at the end. What it says about the channel counts all the
   * same: a refusal of it is a refusal. Never throws either.
   */
  tell(text: string): Promise<void>;
  /** Set once the channel is known unusable; the caller then degrades. */
  readonly rejected: Rejection | null;
  /** Everything not known to have landed: unsent plus still-in-window. */
  unconfirmed(): Batch<T>;
  /**
   * What arrived at an address that takes no mail: how many replies were
   * discarded, and how many of those could not be bounced back. Counted
   * because a peer talking into a void is otherwise invisible on both
   * sides, and the count does not depend on the bounce landing.
   */
  replies(): { discarded: number; unbounced: number };
  /** Resolves when `rejected` is set, so a quiet phase can be cut short. */
  whenRejected: Promise<void>;
  /** Idempotent; resolves once the listener is down and its node is gone. */
  close(): Promise<void>;
};

/**
 * Wraps a push body in the envelope that lets the receiving session name its
 * sender. The receiver re-serializes the attributes it parsed and compares
 * the result byte for byte against what arrived, dropping the whole envelope
 * on any difference — so the attribute order, the single space between
 * attributes, and the newline on each side of the body are all load-bearing
 * rather than cosmetic.
 *
 * This is the Claude Code side's contract only. An omp receiver hands
 * `frame.message.content` to the session untouched and never parses the
 * envelope, so `send` skips it there entirely (see `PeerPushReceiver`).
 */
export function wrapEnvelope(opts: {
  from: string;
  fromName?: string;
  fromMode?: string;
  body: string;
}): string {
  const attrs = [
    `from="${opts.from}"`,
    ...(opts.fromName === undefined ? [] : [`from-name="${opts.fromName}"`]),
    ...(opts.fromMode === undefined ? [] : [`from-mode="${opts.fromMode}"`]),
  ];
  return `<cross-session-message ${attrs.join(" ")}>\n${opts.body}\n</cross-session-message>`;
}

/**
 * What kind of session is on the other end. The omp and pi receivers read the body
 * as-is, so the envelope is a Claude Code side's contract and asking for a
 * `fromName` to put inside it there would be a silently ignored field — the
 * union keeps such an option from being passed at all.
 */
type PeerPushReceiver =
  | {
      /** Which side is receiving, decided by the harness detector. */
      receiver?: "claude-code";
      /** Display label on the receiving side; never part of its admission check. */
      fromName: string;
      /**
       * Attested permission mode, where it can be read without guessing.
       * Called once per push rather than read once per channel, because the
       * attestation is a claim about the sender at the moment its frame goes
       * out and a resident watch outlives the mode it opened in.
       */
      fromMode?: () => Promise<"bypass" | "prompting" | undefined>;
    }
  | { receiver: "omp" }
  | { receiver: "pi" };

export type PeerPushOptions<T> = {
  /** The target session's socket, from CLAUDE_CODE_MESSAGING_SOCKET. */
  target: string;
  /** One push body from a batch and the cursor range it covers. */
  render: (
    items: T[],
    since: string | undefined,
    cursor: string | undefined,
  ) => string;
} & PeerPushReceiver & {
    clock?: Clock;
    signal?: AbortSignal;
    receiptWindowMs?: number;
    /**
     * The session's CLAUDE_CODE_MESSAGING_TOKEN, absent on Claude Code before
     * v2.1.228. It is a credential: no diagnostic on any path here may print
     * the payload or this value, which is why the failure paths describe the
     * error alone and never what was written.
     */
    token?: string;
    /** Test seam for the platform branches; production reads process.platform. */
    platform?: NodeJS.Platform;
    /** One diagnostic line at open time; only the Windows branch uses it. */
    note?: (message: string) => void;
    /** Test seam; production leaves it unset and a real socket is dialled. */
    dial?: (target: string, payload: string) => Promise<void>;
    /** Test seam for the signal path; production re-raises on this process. */
    raise?: (signal: NodeJS.Signals) => void;
  };

/**
 * The files this channel owns, matched by the pid they are named after.
 *
 * Two names, not one: the address was `todou-watch-<pid>.sock` before it was
 * renamed to carry its no-reply meaning, and the machines the card measured
 * carry files under both. A file whose writer is gone is only removable by a
 * later version if that version still knows the name, so the retired
 * alternative stays — a rename adds an alternative here rather than replacing
 * one, and that is the whole cost of the next rename.
 *
 * What the pattern excludes needs no special case to exclude it, and every
 * neighbouring name is somebody else's: `<pid>.sock` is the receiving
 * session's own inbox, `<pid>.json` is the omp extension's record, and
 * `peer.sock` is the target this channel dials. The anchored `.sock` suffix
 * keeps the matches inside this family.
 */
const SELF_NAMES = /^(?:no-reply-)?todou-watch-([0-9]+)\.sock$/;

/**
 * Housekeeping before the bind: unlink the files of this family whose process
 * is gone. `SIGKILL`, an OOM kill and a power cut run no cleanup at all, so
 * this is the only collector their residue ever gets — and it is also the only
 * one a previous name's leftover files ever get.
 *
 * Silent about failure by design: a directory that will not list, or a file
 * that will not unlink, leaves this where it stands and the channel opens
 * anyway. A watch that refused to start over a leftover file would be a worse
 * bug than the one being fixed, so nothing here is a precondition — the
 * unconditional removal of `self` at the bind stays exactly where it is,
 * because the bind must not rest on a pass that is allowed to fail.
 *
 * It is also the backstop for a watch that ended on the `exit` path alone,
 * where nothing can wait for a file to be removed (see `close`).
 *
 * A live pid means a live sibling watch, whose socket this must not take: the
 * pid check is what keeps one watch from unlinking another's receipts.
 */
async function sweepStale(dir: string): Promise<void> {
  let names: string[];
  try {
    names = await readdir(dir);
  } catch {
    return; // No such directory, or no permission to read it.
  }
  for (const name of names) {
    const pid = Number(SELF_NAMES.exec(name)?.[1]);
    if (!Number.isInteger(pid) || pid <= 0 || alive(pid)) continue;
    try {
      await rm(join(dir, name), { force: true });
    } catch {
      // Housekeeping: a file that will not unlink is not this watch's problem.
    }
  }
}

/**
 * The terminations that still run JavaScript. SIGKILL and a power cut do not,
 * which is why the sweep above is the backstop rather than belt and braces.
 */
const CLEANUP_SIGNALS: NodeJS.Signals[] = ["SIGINT", "SIGTERM", "SIGHUP"];

/**
 * The cross-session push transport behind `watch --follow=uds` (T-252): one
 * message per batch to the Claude Code session that started this process,
 * plus the listener its receipts come back on.
 *
 * Three wire details were measured rather than documented, and each fails
 * silently when written differently: `from` must be a `uds:` URI holding an
 * absolute `.sock` path or no receipt is sent at all; `msg_id` must be a
 * UUID, because a custom format still delivers but comes back with no
 * `orig_msg_id` to correlate; and receipts arrive on a connection the
 * receiver opens, so the listener stays up for the whole watch.
 *
 * Success is the absence of bad news. A session set to `accept` delivers
 * straight through and sends no `delivered` receipt, so the verdict can only
 * be "nothing negative arrived inside the window" — which is why `send`
 * returns immediately and the window is a confidence interval rather than a
 * wait. Blocking on it would charge every silent success 30 seconds, and
 * saving that wait is the whole point of pushing.
 */
export async function openPeerPush<T>(
  opts: PeerPushOptions<T>,
): Promise<PeerPush<T>> {
  const clock = opts.clock ?? systemClock;
  const receiptWindowMs = opts.receiptWindowMs ?? RECEIPT_WINDOW_MS;
  const dial =
    opts.dial ??
    ((target: string, payload: string) =>
      dialSocket(target, payload, opts.signal));
  // Native Windows is the only platform that requires the auth line, and the
  // only one where the socket is a named pipe rather than a file. WSL 2
  // reports "linux", which is the split the docs draw as well.
  const isWindows = (opts.platform ?? process.platform) === "win32";
  if (isWindows && opts.token === undefined) {
    throw new Error(
      "CLAUDE_CODE_MESSAGING_TOKEN is not set; native Windows closes any " +
        "connection that does not open with a valid auth line, and sends no " +
        "receipt for what it discards",
    );
  }
  const auth = opts.token === undefined ? "" : authFrame(opts.token);
  // Bound to the *target's* directory on purpose: a reply address in the
  // same directory only has to end in `.sock`, while any other permitted
  // directory also constrains the file name to a pid-derived shape. The
  // rest of the name is therefore free, which is what lets it carry the
  // channel's contract the way a `no-reply@` mail address does: the
  // receiving session hands this exact string to its Claude as the address
  // to reply to, so the address is where the "do not" belongs. It enforces
  // nothing — a reply sent anyway is bounced below — and the pid stays
  // because it is what an incident is traced by, surviving a session id
  // rotating underneath.
  const self = join(
    dirname(opts.target),
    `no-reply-todou-watch-${process.pid}.sock`,
  );
  const from = `uds:${self}`;

  const outstanding: Array<Batch<T> & { msgId: string; expiresAt: number }> =
    [];
  /** `tell`s still inside their receipt window, by id. */
  const told = new Map<string, number>();
  /** The batch not yet known to have been written; merged into the next. */
  let awaiting: Batch<T> | null = null;
  let rejected: Rejection | null = null;
  let failures = 0;
  let discarded = 0;
  let unbounced = 0;
  const bouncing = new Set<Promise<void>>();
  let closed = false;
  let announce: () => void = () => {};
  const whenRejected = new Promise<void>((resolve) => {
    announce = resolve;
  });

  const reject = (next: Rejection) => {
    if (rejected !== null) return;
    rejected = next;
    announce();
  };

  // Silence past the window is the only "delivered" this channel has, so a
  // receipt for an already-pruned batch is late news about a success.
  const prune = () => {
    const now = clock.now();
    while ((outstanding[0]?.expiresAt ?? Number.POSITIVE_INFINITY) <= now) {
      outstanding.shift();
    }
    for (const [msgId, expiresAt] of told) {
      if (expiresAt <= now) told.delete(msgId);
    }
  };

  const receipt = (frame: Inbound) => {
    if (typeof frame.status !== "string") return;
    // A local `refused` verdict travels as an expired status carrying the
    // real cause in status_detail; reporting "aged out unread" would send
    // the user looking at the wrong setting.
    const status =
      frame.status === "expired" && frame.status_detail === "refused"
        ? "refused"
        : frame.status;
    if (!NEGATIVE.has(status)) return;
    prune();
    // A batched drop receipt names the message that triggered it in
    // orig_msg_id and the messages actually discarded in a list; a full
    // queue discards older messages than the one that overflowed it, so the
    // two are not the same set.
    const ids = new Set<unknown>([
      frame.orig_msg_id,
      ...(Array.isArray(frame.dropped_msg_ids) ? frame.dropped_msg_ids : []),
    ]);
    if (
      !outstanding.some((batch) => ids.has(batch.msgId)) &&
      ![...told.keys()].some((msgId) => ids.has(msgId))
    ) {
      return;
    }
    reject({
      status,
      ...(typeof frame.reason === "string" ? { reason: frame.reason } : {}),
    });
  };

  /**
   * A reply to a no-reply address: counted, then answered the way a mail
   * server answers one. The status is what communicates — both wordings
   * the replying session shows come from a fixed table keyed on it, and
   * the `reason` below is never read there — and `orig_msg_id` is what
   * correlates it against that session's ring of outstanding sends, which
   * bouncing on receipt is always well inside.
   */
  const bounce = (frame: Inbound) => {
    discarded += 1;
    const target = bounceTarget(frame.from, self);
    if (target === null) return;
    // No auth line: the token this process holds is a child token for its
    // own parent session's inbox, and writing it to a peer would hand a
    // credential to whoever replied.
    const payload = `${JSON.stringify({
      type: "control",
      action: "peer_message_status",
      status: "refused",
      reason: BOUNCE_REASON,
      from,
      ...(typeof frame.msg_id === "string"
        ? { orig_msg_id: frame.msg_id }
        : {}),
      msg_id: randomUUID(),
    })}\n`;
    // Fire and forget, and its failure stays here: `socket.on("data")` is
    // synchronous, so a rejection settling later has nowhere left to be
    // caught, and `failures` must not move — a peer's unreachable socket
    // says nothing about whether our own session is still listening. It is
    // still kept until it settles, for `close` to wait on: the single-file
    // build ends the process as soon as the command returns (T-792).
    const sending = (async () => {
      try {
        await dial(target, payload);
      } catch {
        unbounced += 1;
      }
    })();
    bouncing.add(sending);
    void sending.finally(() => bouncing.delete(sending));
  };

  /** A control frame is never replied to, so a bounce provokes no bounce. */
  const inbound = (line: string) => {
    if (line.trim() === "") return;
    let frame: Inbound;
    try {
      frame = JSON.parse(line);
    } catch {
      return; // A foreign or half-written frame is not our business.
    }
    if (frame.type === "control" && frame.action === "peer_message_status") {
      receipt(frame);
    } else if (frame.type === "user") {
      bounce(frame);
    }
  };

  const sockets = new Set<Socket>();
  const server = createServer((socket) => {
    sockets.add(socket);
    socket.setEncoding("utf8");
    let buffer = "";
    socket.on("data", (chunk: string) => {
      buffer += chunk;
      for (
        let nl = buffer.indexOf("\n");
        nl !== -1;
        nl = buffer.indexOf("\n")
      ) {
        inbound(buffer.slice(0, nl));
        buffer = buffer.slice(nl + 1);
      }
    });
    // A peer that writes its receipt and hangs up may never send the
    // newline, so the last buffered fragment is a whole line after `end`.
    socket.on("end", () => {
      inbound(buffer);
      buffer = "";
    });
    socket.on("error", () => {});
    socket.on("close", () => sockets.delete(socket));
  });

  // A crash leaves the socket node behind and bind would fail EADDRINUSE.
  // A named pipe has no filesystem node to leave behind, so on Windows this
  // has nothing to clean and can fail with something other than ENOENT,
  // which would degrade the whole channel over a no-op.
  if (!isWindows) {
    await sweepStale(dirname(self));
    await rm(self, { force: true });
  }
  await new Promise<void>((resolve, reject_) => {
    server.once("error", reject_);
    server.listen(self, () => {
      server.removeListener("error", reject_);
      // Nothing to do about a later listener error, and an unhandled one
      // would take the whole watch down with it.
      server.on("error", () => {});
      resolve();
    });
  });
  // Said only once the channel is up, because a channel that never opened
  // has no delivery for this to qualify.
  if (isWindows) {
    opts.note?.(
      "--follow=uds is unverified on native Windows: the push carries its " +
        "auth line, but nothing here has confirmed that receipts come back, " +
        "so a refusal there may pass as delivered",
    );
  }

  // A `finally` in the watch loop is the only path to the old close, and a
  // standing watch is ended by a signal almost every time — so the cleanup
  // has to sit on the signal path too, where the stack never unwinds.
  //
  // The signal is re-raised rather than answered with `process.exit`, so the
  // parent still sees a process killed by that signal instead of one that
  // chose an exit code: a watch is normally a background task whose
  // supervisor reads exactly that distinction, and nothing here has the
  // authority to edit what its supervisor is told.
  const raise =
    opts.raise ??
    ((signal: NodeJS.Signals) => process.kill(process.pid, signal));
  const onSignal = async (signal: NodeJS.Signals) => {
    try {
      await close();
    } finally {
      raise(signal);
    }
  };
  /** The part of closing that awaits nothing, all an `exit` listener runs. */
  function shutDown(): void {
    closed = true;
    if (!isWindows) {
      for (const signal of CLEANUP_SIGNALS) process.off(signal, onSignal);
      process.off("exit", shutDown);
    }
    for (const socket of sockets) socket.destroy();
    sockets.clear();
    server.close();
  }
  async function close(): Promise<void> {
    if (closed) return;
    shutDown();
    if (!isWindows) await rm(self, { force: true });
    await Promise.all(bouncing);
  }
  // Registered after the bind rather than before it: an open that fails on
  // `listen` throws with nothing on `process` to take off again. Both are
  // removed by `close`, so a command that ends normally — or is closed twice
  // — leaves nothing behind. An `exit` listener cannot wait for anything, so
  // that path runs `shutDown` alone and leaves the explicit removal of the
  // node to the next open's sweep.
  if (!isWindows) {
    for (const signal of CLEANUP_SIGNALS) process.on(signal, onSignal);
    process.on("exit", shutDown);
  }

  /** The frame that carries a body, and the id its receipt comes back with. */
  const envelope = async () => {
    const msgId = randomUUID();
    // Asked here rather than inside `build`, which runs a second time on the
    // oversize path below: a batch's two renderings must not be able to
    // disagree about who sent them. Only the Claude Code receiver has the
    // field at all — extension receivers need no envelope.
    const claudeCode =
      opts.receiver === "omp" || opts.receiver === "pi" ? undefined : opts;
    const fromMode = await claudeCode?.fromMode?.();
    const build = (body: string) =>
      `${auth}${JSON.stringify({
        type: "user",
        // Queued rather than interrupting: a batch of tracker activity is
        // news the agent should see next, not mid-turn.
        priority: "next",
        from,
        msg_id: msgId,
        message: {
          role: "user",
          // omp's receiver hands this string to the session as it stands,
          // so an envelope there would be two lines of noise in every
          // batch; the envelope is the Claude Code side's admission
          // contract, not this protocol's.
          content:
            claudeCode === undefined
              ? body
              : wrapEnvelope({
                  from,
                  fromName: claudeCode.fromName,
                  fromMode,
                  body,
                }),
        },
      })}\n`;
    return { msgId, build };
  };

  /** Whether it was written; a failure that is final closes the channel. */
  const write = async (payload: string): Promise<boolean> => {
    try {
      await dial(opts.target, payload);
    } catch (error) {
      failures += 1;
      const code = (error as NodeJS.ErrnoException).code;
      // ENOENT / ECONNREFUSED: the session is gone, there is no recipient
      // to queue for. EACCES / EPERM: a sandbox is refusing the socket,
      // and no number of retries changes a setting.
      const blocked = code === "EACCES" || code === "EPERM";
      if (
        code === "ENOENT" ||
        code === "ECONNREFUSED" ||
        blocked ||
        failures >= MAX_FAILURES
      ) {
        reject({
          status: "unreachable",
          // describeError reports the error alone; the payload carries the
          // token and never belongs in a diagnostic.
          reason: blocked
            ? `${describeError(error)} — a sandbox may be refusing unix sockets (sandbox.network.allowUnixSockets, sandbox.network.allowAllUnixSockets)`
            : describeError(error),
        });
      }
      return false;
    }
    failures = 0;
    return true;
  };

  return {
    send: async (items, since, cursor) => {
      const batch: Batch<T> =
        awaiting === null
          ? { items: [...items], since, cursor }
          : {
              items: [...awaiting.items, ...items],
              since: awaiting.since,
              cursor,
            };
      awaiting = batch;
      const { msgId, build } = await envelope();
      let payload = build(opts.render(batch.items, batch.since, batch.cursor));
      if (payload.length > MAX_PAYLOAD_CHARS) {
        // Over the cap the receiver destroys the connection and sends no
        // receipt, which this channel would read as a delivery. The range
        // still goes out, so the reader can re-read the entries from the
        // tracker.
        payload = build(
          [
            `This batch of ${batch.items.length} ${
              batch.items.length === 1 ? "entry" : "entries"
            } was too large to push — re-read it from the since cursor below`,
            opts.render([], batch.since, batch.cursor),
          ].join("\n"),
        );
      }
      if (!(await write(payload))) return;
      awaiting = null;
      outstanding.push({
        ...batch,
        msgId,
        expiresAt: clock.now() + receiptWindowMs,
      });
    },
    tell: async (text) => {
      if (rejected !== null) return;
      const { msgId, build } = await envelope();
      if (await write(build(text))) {
        told.set(msgId, clock.now() + receiptWindowMs);
      }
    },
    get rejected() {
      return rejected;
    },
    unconfirmed: () => {
      prune();
      const batches = [
        ...outstanding,
        ...(awaiting === null ? [] : [awaiting]),
      ];
      return {
        items: batches.flatMap((batch) => batch.items),
        since: batches[0]?.since,
        cursor: batches.at(-1)?.cursor,
      };
    },
    replies: () => ({ discarded, unbounced }),
    whenRejected,
    close,
  };
}

/** One frame per connection, write end shut so the peer sees its length. */
function dialSocket(
  target: string,
  payload: string,
  signal?: AbortSignal,
): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason);
    const socket = connect(target);
    let settled = false;
    const settle = (error?: Error) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      signal?.removeEventListener("abort", onAbort);
      if (error) reject(error);
      else resolve();
    };
    const onAbort = () => settle(signal?.reason);
    signal?.addEventListener("abort", onAbort, { once: true });
    socket.on("error", settle);
    socket.on("connect", () => socket.end(payload, () => settle()));
  });
}

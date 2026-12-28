import { lstat } from "node:fs/promises";
import { Option } from "clipanion";
import type { Clock } from "./clock.ts";
import { type CodexTarget, openCodex, type QueueRunner } from "./codex-push.ts";
import { CliError } from "./errors.ts";
import { formatDuration, type makePainter, printable } from "./format.ts";
import { detectPermissionMode } from "./harness/claude-code.ts";
import type { HarnessMessaging } from "./harness/messaging.ts";
import { parseSeconds } from "./parse.ts";
import { openPeerPush, type PeerPush } from "./peer-push.ts";
import { describeError, type OutageNotice } from "./watch-loop.ts";
import { DEFER_SEC } from "./watch-tiers.ts";

/** Which channel a standing watch delivers each batch over. */
export type Transport = "stdout" | "uds" | "codex";

/**
 * The batching window a standing watch defaults to for urgent entries. The
 * receiving side appends ~140 tokens of boilerplate to every peer message
 * with no way to turn it off, so ten notifications pay for it ten times
 * while one merged notification pays once: message *count* costs far more
 * than message length, which makes a short wait to merge almost always the
 * better trade. The commonest scraps — references, attachments — already
 * wait in the minor tier, so this window need not stretch to catch them.
 * `--debounce 0` opts back into immediate delivery.
 */
export const FOLLOW_DEBOUNCE_SEC = 15;

/**
 * `--debounce` when none was given. The per-message cost above is a
 * model's; a script reading `--json` lines off stdout pays nothing per
 * line, so batching would only delay it.
 */
export function defaultDebounceSec(
  transport: Transport | null,
  json: boolean,
): number {
  if (transport === null) return 0;
  return transport === "stdout" && json ? 0 : FOLLOW_DEBOUNCE_SEC;
}

/**
 * `--defer` when none was given. Unlike `--debounce` it holds without
 * `--follow` too: a one-shot watch woken by a reference was woken for
 * nothing all the same. The `--json` script is spared for the reason above.
 */
export function defaultDeferSec(
  transport: Transport | null,
  json: boolean,
): number {
  return transport === "stdout" && json ? 0 : DEFER_SEC;
}

export function deferOption(): string | undefined {
  return Option.String("--defer", {
    description:
      "Hold minor entries — references, attachments, resolved spec comments, a blocker's edge changes — up to this many seconds unless something urgent comes first (default 300; 0 with --follow --json; --type does not change this, --defer 0 delivers them at once)",
  });
}

/**
 * Both batching windows of `issue watch` and `watch`, flags over defaults.
 * `zero` is accepted for both because 0 is how a watch asks for immediate
 * delivery back.
 */
export function batchingWindows(opts: {
  debounce: string | undefined;
  defer: string | undefined;
  transport: Transport | null;
  json: boolean;
}): { debounceSec: number; deferSec: number } {
  return {
    debounceSec:
      opts.debounce !== undefined
        ? parseSeconds(opts.debounce, "--debounce", { zero: true })
        : defaultDebounceSec(opts.transport, opts.json),
    deferSec:
      opts.defer !== undefined
        ? parseSeconds(opts.defer, "--defer", { zero: true })
        : defaultDeferSec(opts.transport, opts.json),
  };
}

/**
 * The display label a push attests to, `<prefix>-<subject>`. It only decides
 * how the receiving session names the sender and takes no part in its
 * admission check, so unlike the permission mode there is nothing here to
 * get wrong. The subject is what keeps a project watch and three card
 * watches apart in a TUI that otherwise shows the same sender four times;
 * the prefix is spelled once, here, so no caller can spell it differently.
 */
const FROM_PREFIX = "todou-watch";

/**
 * What to change, per receipt status. `crossSessionInbound` short-circuits
 * the receiving session's admission check *ahead* of its own-process rule,
 * so it holds or refuses even a background process that session started
 * itself — which is why it is the setting to name in every refusal here.
 */
const REJECTION_HINT: Record<string, string> = {
  held: 'queued for approval — crossSessionInbound: "accept" delivers without confirming each one',
  refused: 'crossSessionInbound is set to "refuse"',
  denied: "the user declined it",
  dropped: "the session discarded it",
  expired: "it aged out unread",
  unreachable: "the session's socket could not be written to",
};

/**
 * The refusals that are about the receiving session rather than about one
 * attempt: `refused` and `held` are what its `crossSessionInbound` setting
 * does to every message alike, and `denied` is the user's own decision. The
 * rest are not — `dropped` is this batch, `unreachable` is this socket, and a
 * channel that never opened is this process — so a watch that hit one of
 * those may well succeed on its next run and has nothing to escalate.
 *
 * `held` sits here despite being recoverable: a held message can still be
 * approved later, but the watch counts it as a refusal and stops, so from the
 * agent's side it is a failure to report either way.
 */
const SESSION_LEVEL_REFUSALS = new Set(["refused", "denied", "held"]);

/**
 * What to do about a refusal that keeps happening. Printed only where it can
 * be acted on, and phrased as an escalation because the switch is the user's
 * to throw: an agent that opted itself out would be silencing the channel
 * the user is waiting on.
 */
const ESCALATION =
  "if --follow=uds keeps failing this way, report it to the user and offer them " +
  "`todou agent opt-out-uds` — never run that yourself";

/**
 * What to do once Claude Code's socket has gone, as when the temporary
 * directory holding it was cleared (T-1224). Claude Code 2.1.358 makes the
 * socket when it starts and not again on a later turn, while the variable
 * naming it stays set: a watch started again in the same way ends in the same
 * way, one batch later.
 */
const SOCKET_GONE =
  "the session's socket is gone, and Claude Code makes it only when it starts: " +
  "tell the user that pushes need a restart of Claude Code. Until then run the " +
  "watch without --follow, and start it again from the cursor it prints";

/** Never true on Windows, where the channel is a pipe and not a file. */
async function isGone(path: string): Promise<boolean> {
  if (process.platform === "win32") return false;
  return lstat(path).then(
    () => false,
    (error: NodeJS.ErrnoException) => error.code === "ENOENT",
  );
}

/**
 * One spelling of `--follow` for every command that has it. A factory rather
 * than a shared constant because clipanion reads the option off the instance
 * and never asks where the value came from — and because this flag's parsing
 * has a trap in it (`tolerateBoolean` below) that two hand-written copies
 * would eventually disagree about.
 */
export function followOption(): string | boolean | undefined {
  // `tolerateBoolean` only accepts `--follow=<value>`, never `--follow
  // <value>`, so a bare `--follow` cannot swallow the next argument.
  return Option.String("--follow", {
    tolerateBoolean: true,
    description:
      "Stay resident: =stdout (default), =uds (agent messaging), or =codex (this Codex thread); conflicts with --poll",
  });
}

/**
 * `--follow`, `--follow=stdout`, `--follow=uds` (alias
 * `claude-code-messaging`), or null when the flag is absent — plus every
 * contradiction the flag can be in, refused here rather than at each call
 * site. Splitting the two apart is how a second command ends up parsing the
 * flag and silently skipping half its validation, which nothing would report
 * until a user walked into it.
 *
 * The transport is deliberately not inferred from the environment. A
 * supervisor that runs a command and reads its stdout is started *by* the
 * session, so the session's push socket is in its environment too — guessing
 * by that variable would send exactly the batches that belong on stdout down
 * the push channel instead. A bare `--follow` means stdout because stdout is
 * the transport with no outside dependency.
 */
export function followTransport(opts: {
  raw: string | boolean | undefined;
  poll: boolean;
  /** Omitted by a command that has no `--print-cursor` to conflict with. */
  printCursor?: boolean;
  socket: string | undefined;
  codex?: CodexTarget;
}): Transport | null {
  const { raw } = opts;
  if (raw === undefined || raw === false) return null;
  let transport: Transport;
  if (raw === true || raw === "stdout") {
    transport = "stdout";
  } else if (raw === "uds" || raw === "claude-code-messaging") {
    transport = "uds";
  } else if (raw === "codex") {
    transport = "codex";
  } else {
    throw new CliError(
      `unknown --follow transport "${raw}"`,
      "valid transports: stdout (the default), uds (alias claude-code-messaging), codex",
    );
  }
  if (opts.poll) {
    throw new CliError(
      "--follow conflicts with --poll",
      "--poll checks once and leaves; --follow is the opposite — it never leaves",
    );
  }
  if (opts.printCursor) {
    throw new CliError(
      "--follow conflicts with --print-cursor",
      "--print-cursor writes one bare cursor and exits; a standing watch keeps minting them",
    );
  }
  if (transport === "uds" && !opts.socket) {
    throw new CliError(
      "no agent session in this environment exports a push socket",
      "--follow=uds pushes into the session that started this command; " +
        "`todou agent how-to-watch` says whether this one can, and what to " +
        "do instead — `--follow=stdout` works anywhere",
    );
  }
  if (transport === "codex" && !opts.codex) {
    throw new CliError(
      "no Codex thread with a way to deliver into it",
      "--follow=codex requires CODEX_THREAD_ID plus a `codex` executable on PATH (or TODOU_CODEX_BIN) for `codex queue`; use --poll otherwise",
    );
  }
  return transport;
}

/**
 * How every batch ends. `since` appears only in standing mode, where the
 * pair states the range this batch covers — so a reader comparing one
 * message's `since` against the previous one's `cursor` can tell for itself
 * whether a notification went missing, instead of that being knowable only
 * on the sending side. A one-shot batch has no predecessor to abut and
 * keeps the single `cursor:` line it always had.
 */
export function cursorLines(
  since: string | undefined,
  cursor: string | undefined,
  paint: ReturnType<typeof makePainter>,
): string[] {
  return [
    ...(since === undefined ? [] : [paint("dim", `since: ${since}`)]),
    paint("dim", `cursor: ${cursor}`),
  ];
}

export type PushFrame = { header?: string; footer?: string };

/**
 * How long the server has to be gone before a push says so. The failures
 * themselves go to stderr, which the session a push goes to never sees
 * (T-1061); a deploy's restart is over in seconds and is not worth a message.
 */
const OUTAGE_AFTER_MS = 300_000;

/**
 * Tells of a long outage once, and once of its end.
 *
 * It lasts from the last sign of life, not from the first failure: a watch
 * idling on a feed that went silent takes a minute and a half to ask again,
 * and a request nobody answers takes another minute to fail.
 */
export function outageNotice(opts: {
  clock: Clock;
  /** When the change feed last carried anything; unset without a feed. */
  lastAlive?: () => number;
  tell: (lines: string[]) => Promise<void>;
  label: string;
}): OutageNotice {
  let lastAnswer = opts.clock.now();
  let since: number | undefined;
  let told = false;
  return {
    failed: async (reason) => {
      // Read once, at the first failure: a feed can go on beating while every
      // request fails, and must not put the outage off for ever.
      since ??= Math.max(lastAnswer, opts.lastAlive?.() ?? lastAnswer);
      const lasted = opts.clock.now() - since;
      if (told || lasted < OUTAGE_AFTER_MS) return;
      told = true;
      await opts.tell([
        `${opts.label} — no usable answer from the server for ${formatDuration(lasted)} (${reason})`,
        "This watch keeps trying and will say when the server is back. What happens meanwhile is not lost: it arrives then.",
      ]);
    },
    answered: async () => {
      const began = since;
      since = undefined;
      lastAnswer = opts.clock.now();
      if (!told || began === undefined) return;
      told = false;
      await opts.tell([
        `${opts.label} — the server answers again, after ${formatDuration(lastAnswer - began)}`,
      ]);
    },
  };
}

/** The standing-mode plumbing a watch branch hands to `runWatchLoop`. */
export type Follow<T> = {
  signal?: AbortSignal;
  afterItems?: (
    items: T[],
    cursor: string | undefined,
  ) => Promise<"continue" | "stop">;
  shouldStop?: () => boolean;
  wait: ((maxMs: number) => Promise<void>) | undefined;
  /** Where the batch being delivered starts; unset outside standing mode. */
  since: () => string | undefined;
  /** True while a push owns delivery, so stdout must stay empty. */
  silent: boolean;
  /** Records a position the loop reported, for the exit flush. */
  seen: (cursor: string | undefined) => void;
  /** Retain a collected batch for stdout when its native owner retires. */
  stopped: (items: T[], cursor: string | undefined) => void;
  /** Pushes the news of a long outage and of its end; unset without a push. */
  outage?: OutageNotice;
  /** Hands over what is not known to have landed, then closes. */
  finish: () => Promise<void>;
};

/**
 * The `fromMode` a `--follow=uds` push attests, re-read for every push
 * (T-292).
 *
 * Both halves of that matter and neither is worth doing alone: a resident
 * watch outlives the mode its user started in, and — because a `/clear`
 * retires the session id without ending the process — it outlives the
 * transcript that mode was read from too. Re-reading the wrong transcript
 * follows nothing; reading the right one once still freezes at open time.
 *
 * It says on stderr what it attests, at the first push and at every change,
 * because the value is otherwise invisible: it goes onto a wire nobody here
 * reads and produces no local output, so a read that silently never
 * succeeded would leave the old behaviour in place while looking fixed.
 */
export function attestedMode(opts: {
  session: () => Promise<string | undefined>;
  /** Test seam; production leaves it unset and the real home is read. */
  home?: string;
  note: (line: string) => void;
}): () => Promise<"bypass" | "prompting" | undefined> {
  let reported = false;
  let last: "bypass" | "prompting" | undefined;
  return async () => {
    const session = await opts.session();
    // `detectPermissionMode` takes its home default on `undefined`, so
    // production passing the unset seam straight through needs no branch.
    const mode = await detectPermissionMode(session, opts.home);
    if (reported && mode === last) return mode;
    const what = mode ?? "no permission mode";
    const where = `for session ${session ?? "(unknown)"}`;
    // "No mode" is not self-explanatory, so that line states what it costs
    // rather than what it is.
    const consequence =
      mode === undefined
        ? " — such a push is held only if the receiving session is in bypass"
        : "";
    opts.note(
      reported
        ? `--follow=uds now attests ${what} ${where}, was ${last ?? "nothing"}${consequence}`
        : `--follow=uds attests ${what} ${where}${consequence}`,
    );
    reported = true;
    last = mode;
    return mode;
  };
}

/**
 * The standing-mode plumbing (T-252): the two hooks `runWatchLoop` needs,
 * a wait a refusal can cut short, and the flush that hands over whatever
 * is not known to have been delivered.
 *
 * A push that cannot be opened degrades here instead of pushing blind.
 * The failure this flag exists to remove is a batch disappearing into a
 * hold with nobody the wiser, so a watch that cannot confirm delivery has
 * no business claiming any: it falls back to the one batch and the exit
 * that `todou watch` has always done.
 */
export async function openFollow<T>(opts: {
  transport: Transport | null;
  /** Names the command in a push header, so a reader can re-run it. */
  label: string;
  /** What this watch is on, for the sender's display name. */
  subject: string;
  /**
   * What this watch is following, in the project's own spelling — its slug,
   * or a card's ref — announced on stderr for a receiver that cannot work
   * the spelling out itself (T-357).
   */
  following: string;
  baseline: string | undefined;
  intervalSec: number;
  wait: ((maxMs: number) => Promise<void>) | undefined;
  /** See `outageNotice`. */
  lastAlive?: () => number;
  render: (
    items: T[],
    since: string | undefined,
    cursor: string | undefined,
  ) => string;
  emit: (
    items: T[],
    since: string | undefined,
    cursor: string | undefined,
  ) => void;
  /**
   * Where a push delivers and what it authenticates with, plus which side is
   * receiving — read once here rather than as loose fields at every caller,
   * so a field added to the channel (this card adds two) lands everywhere at
   * once.
   */
  messaging: HarnessMessaging;
  /**
   * Asked again for every push, never captured: a standing watch outlives
   * the session id it started under, and a `/clear` retires that id without
   * ending this process.
   */
  session: () => Promise<string | undefined>;
  /** Test seam; production leaves it unset and the real home is read. */
  home?: string;
  clock: Clock;
  signal?: AbortSignal;
  note: (line: string) => void;
  /** The server's `follow_header` / `follow_footer`, when it sets either. */
  frame?: PushFrame;
  /** Test seam; production leaves it unset and a real socket is dialled. */
  open?: typeof openPeerPush;
  /** Test seam; production runs the real `codex queue`. */
  runCodexQueue?: QueueRunner;
}): Promise<Follow<T>> {
  const stop = opts.transport === "codex" ? new AbortController() : undefined;
  const signal = stop
    ? opts.signal
      ? AbortSignal.any([stop.signal, opts.signal])
      : stop.signal
    : opts.signal;
  /** Newest position the loop has reported, for the exit flush. */
  let seenCursor = opts.baseline;
  /** Where the next batch's range starts: the last delivered cursor. */
  let rangeStart = opts.baseline;
  const oneShot: Follow<T> = {
    signal,
    wait: opts.wait,
    since: () => undefined,
    silent: false,
    seen: () => {},
    stopped: (items, cursor) => opts.emit(items, undefined, cursor),
    finish: async () => {},
  };
  if (opts.transport === null) return oneShot;

  // Header and footer are the user's words, set per server; with neither
  // set a push is what it says alone, the same on every channel.
  const framed = (lines: string[]) =>
    // A push goes past stdout's own way out, so it is made printable here.
    printable(
      [
        // Trimmed because a TOML multi-line string ends in the newline
        // before its closing quotes.
        opts.frame?.header?.trim(),
        lines.join("\n"),
        opts.frame?.footer?.trim(),
      ]
        .filter((part) => part !== undefined && part !== "")
        .join("\n\n"),
    );
  const pushBody = (
    items: T[],
    since: string | undefined,
    cursor: string | undefined,
  ) =>
    framed([
      `${opts.label} — ${items.length} new ${items.length === 1 ? "entry" : "entries"}`,
      opts.render(items, since, cursor),
    ]);

  const claudeSocketGone = async () =>
    opts.transport === "uds" &&
    opts.messaging.peer !== "omp" &&
    opts.messaging.peer !== "pi" &&
    (await isGone(opts.messaging.socket as string));

  let opened: PeerPush<T> | null = null;
  if (opts.transport === "codex") {
    if (!opts.messaging.codex) throw new CliError("missing Codex target");
    // Queue owns next-turn scheduling even when the App has an active turn.
    opened = await openCodex<T>({
      target: opts.messaging.codex,
      signal,
      run: opts.runCodexQueue,
      render: pushBody,
    });
    opts.note(
      `--follow=codex following ${opts.following} in thread ${opts.messaging.codex.threadId} via codex queue`,
    );
  }
  if (opts.transport === "uds") {
    const open = opts.open ?? openPeerPush;
    // Extension receivers read the body as-is, so they take no envelope and have
    // no `fromName` to pass; the union on `PeerPushOptions` makes the same
    // decision at the type level.
    const receiver =
      opts.messaging.peer === "omp" || opts.messaging.peer === "pi"
        ? ({ receiver: opts.messaging.peer } as const)
        : ({
            receiver: "claude-code",
            fromName: `${FROM_PREFIX}-${opts.subject}`,
            // Attested only where the transcript is unambiguous: an
            // unattested message is held only if the target session is in
            // bypass, while a wrongly attested one is held outright. A
            // function because the claim is about the sender at the moment
            // each frame goes out, and a standing watch outlives that
            // moment.
            fromMode: attestedMode({
              session: opts.session,
              home: opts.home,
              note: opts.note,
            }),
          } as const);
    try {
      opened = await open<T>({
        // `followTransport` refuses an unset socket before any I/O.
        target: opts.messaging.socket as string,
        token: opts.messaging.token,
        note: opts.note,
        clock: opts.clock,
        signal: opts.signal,
        ...receiver,
        render: pushBody,
      });
    } catch (error) {
      opts.note(
        `--follow=uds could not open its push channel (${describeError(error)}) — ` +
          "delivering one batch and exiting, as without --follow",
      );
      // With its directory gone too, the bind above failed as "permission
      // denied", which names the wrong thing to look at.
      if (await claudeSocketGone()) opts.note(SOCKET_GONE);
      return oneShot;
    }
    // Only on this transport: a stdout batch already opens with `label`,
    // which names the command, and saying it twice is the one repetition
    // this stream has no room for. Read by the omp extension's start
    // grace, which cannot work the project's own spelling out itself.
    opts.note(`--follow=uds following ${opts.following}`);
  }

  const push = opened;
  let stoppedItems: T[] = [];
  let stoppedCursor: string | undefined;
  let finished = false;
  let stoppedBy: NodeJS.Signals | undefined;
  const result: Follow<T> = {
    signal,
    since: () => rangeStart,
    silent: push !== null,
    seen: (cursor) => {
      seenCursor = cursor;
    },
    stopped: (items, cursor) => {
      seenCursor = cursor;
      if (push === null) opts.emit(items, rangeStart, cursor);
      else {
        stoppedItems = items;
        stoppedCursor = cursor;
      }
    },
    wait:
      push === null
        ? opts.wait
        : (maxMs) =>
            // Racing the refusal is what makes it noticed during the
            // quiet phase, where `shouldStop` can then act on it,
            // instead of whenever the next batch happens to land.
            Promise.race([
              (
                opts.wait ??
                ((ms: number) =>
                  opts.clock.sleep(Math.min(opts.intervalSec * 1000, ms)))
              )(maxMs),
              push.whenRejected,
            ]),
    afterItems: async (items, cursor) => {
      if (push !== null) await push.send(items, rangeStart, cursor);
      rangeStart = cursor;
      seenCursor = cursor;
      return push?.rejected ? "stop" : "continue";
    },
    shouldStop: push === null ? undefined : () => push.rejected !== null,
    outage:
      push === null
        ? undefined
        : outageNotice({
            clock: opts.clock,
            lastAlive: opts.lastAlive,
            tell: (lines) => push.tell(framed(lines)),
            label: opts.label,
          }),
    finish: async () => {
      if (finished) return;
      finished = true;
      for (const signal of signals) process.off(signal, onSignal);
      if (push === null) return;
      const held = push.unconfirmed();
      // The one moment uds mode writes to stdout. Whatever ended the
      // watch — a refusal, a fatal error — the background task's own
      // completion notice carries this over, which is the behaviour from
      // before this flag: print and exit, only with the accumulated
      // batches. The position goes out even with nothing held, so a
      // restart has a `--since` to resume from.
      opts.emit(
        [...held.items, ...stoppedItems],
        held.since ?? (stoppedItems.length > 0 ? rangeStart : undefined),
        stoppedCursor ?? held.cursor ?? seenCursor,
      );
      const why = push.rejected;
      if (why !== null) {
        opts.note(
          `--follow=${opts.transport} stopped: push ${why.status} ` +
            `(${opts.transport === "codex" ? "the existing Codex session did not confirm delivery" : (REJECTION_HINT[why.status] ?? "the receiving session did not take it")})` +
            `${why.reason === undefined ? "" : ` — ${why.reason}`}`,
        );
        // Its own line rather than a third clause on the one above, which
        // already carries our hint and the receipt's verbatim reason.
        if (opts.transport === "uds" && SESSION_LEVEL_REFUSALS.has(why.status))
          opts.note(ESCALATION);
        if (why.status === "unreachable" && (await claudeSocketGone()))
          opts.note(SOCKET_GONE);
      }
      // Unlike the note above this one is not conditional on the watch
      // stopping badly: a watch that ran twelve hours and exited cleanly is
      // exactly the case where nobody would otherwise learn that a peer had
      // been talking into a void.
      const { discarded, unbounced } = push.replies();
      if (discarded > 0) {
        opts.note(
          `--follow=uds discarded ${discarded} ` +
            `${discarded === 1 ? "reply" : "replies"} sent to its reply ` +
            "address" +
            (unbounced === 0 ? "" : ` (${unbounced} could not be bounced)`),
        );
      }
      await push.close();
      if (stoppedBy) {
        const interruptedBy = stoppedBy;
        process.stdout.write("", () =>
          process.kill(process.pid, interruptedBy),
        );
      }
    },
  };
  // A supervised Codex watch is often stopped by a signal. Flush its pending
  // batch and cursor before re-raising. Let the loop hand over a batch still
  // inside its debounce window before finish flushes and closes the channel.
  const signals: NodeJS.Signals[] =
    opts.transport === "codex" ? ["SIGINT", "SIGTERM", "SIGHUP"] : [];
  const onSignal = (signal: NodeJS.Signals) => {
    stoppedBy ??= signal;
    stop?.abort();
  };
  for (const signal of signals) process.on(signal, onSignal);
  return result;
}

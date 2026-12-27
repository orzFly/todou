import type {
  AgentContext,
  SpecInfo,
  SpecReviewStatus,
  TimelineItem,
  TodouClient,
} from "@todou/shared";
import { enumValue, formatRef } from "@todou/shared";
import {
  type ActivityLookups,
  NO_LOOKUPS,
  resolveActivityCards,
} from "./activity-cards.ts";
import { cursorRecord } from "./api-command.ts";
import { openChangeNudges } from "./change-nudges.ts";
import type { Clock } from "./clock.ts";
import { type Painter, plural } from "./format.ts";
import { refFormat } from "./refs.ts";
import { fetchRefSpelling } from "./resolve.ts";
import { shellArg } from "./shell-arg.ts";
import { drainTimeline, renderActivityLine, tailCursor } from "./timeline.ts";
import {
  quietNote,
  resolveSelfFilter,
  retryTransient,
  runWatchLoop,
  type SessionSource,
  watchRetryOptions,
} from "./watch-loop.ts";
import { isMinor } from "./watch-tiers.ts";

/**
 * The review gate, as one call (T-208). `write-cursor.ts` is the other half
 * of this story: it decides which cursor a write hands its waiter. This
 * module takes that cursor and blocks until the spec has been judged.
 *
 * Both entry points — `spec push --wait` and `spec wait` — run this same
 * code, so they cannot drift on what `--since` means, what the exits are
 * called, or what the output looks like.
 */

export type SpecOutcomeName =
  | "approved"
  | "changes_requested"
  | "withdrawn"
  | "feedback";

export type SpecOutcome = {
  outcome: SpecOutcomeName;
  review_status: SpecReviewStatus;
  unresolved_comments: number;
  /** Of those, the ones anchored to an older version — see `judgeSpec`. */
  carried_comments: number;
  version: number;
};

/**
 * The verdict, read off the spec's state rather than off the event stream:
 * an unrelated wake-up misread as an approval is worse than the idle wait it
 * would replace. `null` means nobody has judged this version yet.
 */
export function judgeSpec(info: SpecInfo): SpecOutcome | null {
  enumValue(info.review_status, "review_status");
  const state = {
    review_status: info.review_status,
    unresolved_comments: info.unresolved_comments,
    carried_comments: carriedComments(info),
    version: info.current_version,
  };
  // Approved beats outstanding annotations on purpose. "Approved, and fix
  // this nit while you are in there" is a verdict, not a revision round;
  // the count rides along on the outcome line so the nit is not lost.
  if (info.review_status === "approved") {
    return { outcome: "approved", ...state };
  }
  if (info.review_status === "changes_requested") {
    return { outcome: "changes_requested", ...state };
  }
  // Withdrawal describes the current version even when older annotations
  // remain open. Those counts are context, never a request-changes verdict.
  if (info.review_status === "withdrawn") {
    return { outcome: "withdrawn", ...state };
  }
  // A push resets the verdict but never the annotation count, so an
  // unreviewed version still carrying *older* annotations is the pusher's
  // own doing: it addressed a review and forgot to resolve what it
  // addressed. Annotations anchored to the current version are the other
  // case entirely — only a `comment` review can have left them there
  // (T-277), and that round judged nothing, so it belongs in `feedback`.
  if (info.review_status === "unreviewed" && state.carried_comments > 0) {
    return { outcome: "changes_requested", ...state };
  }
  return null;
}

/**
 * Widened against the response type for the same reason
 * `servedVersionCursor` is: the CLI ships ahead of every deployment at
 * least once, and a server predating T-277 sends no such key. Falling back
 * to the whole count reproduces that server's own behaviour, where an
 * unreviewed version with anything outstanding meant a revision round.
 */
function carriedComments(info: SpecInfo): number {
  return (
    (info as { unresolved_carried_comments?: number })
      .unresolved_carried_comments ?? info.unresolved_comments
  );
}

function currentOutcome(
  info: SpecInfo,
  expectedVersion: number,
): SpecOutcome | null {
  // A replacement manuscript needs its own review. Even carried annotations
  // cannot turn an unreviewed replacement into the old version's outcome.
  if (
    info.current_version !== expectedVersion &&
    info.review_status === "unreviewed"
  ) {
    return {
      outcome: "feedback",
      review_status: info.review_status,
      unresolved_comments: info.unresolved_comments,
      carried_comments: carriedComments(info),
      version: info.current_version,
    };
  }
  return judgeSpec(info);
}

function outcomeLine(outcome: SpecOutcome, paint: Painter): string {
  const n = outcome.unresolved_comments;
  const annotations = `${n} ${plural(n, "unresolved annotation")}`;
  const version = `spec v${outcome.version}`;
  if (outcome.outcome === "withdrawn") {
    return `${paint("dim", "withdrawn")} · ${version} · reworking`;
  }
  if (outcome.outcome === "approved") {
    return [
      paint("green", "approved"),
      version,
      ...(n > 0 ? [annotations] : []),
    ].join(" · ");
  }
  if (outcome.outcome === "changes_requested") {
    return [
      paint("yellow", "changes requested"),
      version,
      // Naming the state keeps the line honest where the routing is the
      // same but the cause is not: nobody requested changes here, the
      // pusher left annotations unresolved. Since T-277 the two counts can
      // differ — a `comment` round adds annotations on the current version,
      // which are not what made this a revision round — so the split is
      // spelled out rather than letting the total claim to be carried.
      outcome.review_status !== "unreviewed"
        ? annotations
        : outcome.carried_comments === n
          ? `${annotations} carried over — no new verdict`
          : `${annotations}, ${outcome.carried_comments} carried over — no new verdict`,
    ].join(" · ");
  }
  return `${paint("cyan", "feedback")} · no verdict on ${version} yet`;
}

/**
 * Where the current version was pushed, as the server reported it. Widened
 * against the response type on purpose: the schema calls the field
 * required, a server predating it sends nothing at all, and the CLI ships
 * ahead of every deployment at least once — the same posture `spec push`
 * takes towards its own cursor (T-182).
 */
function servedVersionCursor(info: SpecInfo): string | undefined {
  return (info as { current_version_cursor?: string }).current_version_cursor;
}

export async function waitForSpecReview(args: {
  client: TodouClient;
  project: string;
  number: number;
  /**
   * The cursor the caller already holds — a push's own position, or a
   * `--since` it was given. Undefined means "start where the current
   * version was pushed", which is what a cold re-entry wants.
   */
  from: string | undefined;
  /** A push already knows which version it submitted before the first read. */
  expectedVersion?: number;
  /** This session's identity, re-read per drain by the self-filter below. */
  session: SessionSource;
  /** `--invisible`: wait without being listed as a live watcher (T-540). */
  invisible: boolean;
  /** The agent context each feed (re)connect reports. */
  context: () => Promise<AgentContext | null>;
  debounceSec: number;
  timeoutSec: number;
  intervalSec: number;
  paint: Painter;
  clock: Clock;
  note: (line: string) => void;
  /** The command's own `outputBatch`: NDJSON under --json, prose otherwise. */
  emitBatch: (records: unknown[], human: () => string) => void;
}): Promise<number> {
  const { client, project, number, timeoutSec } = args;
  const retry = watchRetryOptions(
    { poll: false, forever: true },
    args.note,
    args.clock,
  );
  const readSpec = () =>
    retryTransient(() => client.getSpec(project, number), retry);

  let info = await readSpec();
  const expectedVersion = args.expectedVersion ?? info.current_version;
  let baseline: string | undefined = args.from ?? servedVersionCursor(info);
  if (baseline === undefined) {
    args.note(
      "this server does not report where the current version was pushed; " +
        "waiting from now instead — anything said between the push and now " +
        "stays unread (the verdict itself is still read from the spec state)",
    );
    baseline = await retryTransient(
      () => tailCursor(client, project, number),
      retry,
    );
    // That cursor was taken after the state read above, so a verdict landing
    // between the two would sit behind both. One more read closes it; the
    // other two ways in are already ordered write-then-read.
    info = await readSpec();
  }

  const spelling = await fetchRefSpelling(client, project);
  const { refPrefix } = spelling;
  // The one cursor line of the whole gate — `spec push --wait` leaves its own
  // out — so it names the card. A prefix-less project spells refs `#23`,
  // which a shell reads as a comment: the bare number is what pastes back.
  const resumeHint = `spec wait ${shellArg(refPrefix === null ? number : formatRef(refPrefix, number))} --since <cursor>`;
  const emit = (
    items: TimelineItem[],
    cursor: string | undefined,
    outcome: SpecOutcome,
    lookups: ActivityLookups,
  ): void =>
    args.emitBatch(
      [
        ...items,
        cursorRecord(cursor, refFormat(refPrefix)),
        { type: "outcome", ...outcome },
      ],
      () =>
        [
          ...items.map((item) =>
            renderActivityLine(item, args.paint, {
              ...spelling,
              refLabel: formatRef(refPrefix, number),
              issueNumber: number,
              // No flag reaches here, and this path exists for exactly the
              // case a truncated body ruins: somebody amended the
              // requirement in a plain comment instead of a verdict.
              summaryChars: 0,
              project,
              ...lookups,
            }),
          ),
          ...(cursor === undefined
            ? []
            : [args.paint("dim", `cursor: ${cursor} (${resumeHint})`)]),
          outcomeLine(outcome, args.paint),
        ].join("\n"),
    );

  // A wait only wakes for the future, so a verdict that is already in has to
  // be read before blocking rather than waited for.
  if (currentOutcome(info, expectedVersion) !== null) {
    // The version can have been resubmitted while its reference spelling was
    // being fetched. Never return an older withdrawal over that new version.
    info = await readSpec();
  }
  const settled = currentOutcome(info, expectedVersion);
  if (settled !== null) {
    emit([], baseline, settled, NO_LOOKUPS);
    return 0;
  }

  // This agent session, not the whole account — the same pair `issue watch`
  // uses. Filtering by account was safe while every review carried a
  // verdict, since the pusher's account was barred from reviewing at all;
  // a `comment` review is not (T-277), and a sibling agent on the shared
  // machine account is exactly who writes one. The price is that the
  // account's other sessions now wake this wait with ordinary comments too.
  //
  // Filtering on a session makes this the second holder that outlives one:
  // a `spec wait --forever` that spans a `/clear` would start waking on the
  // waiter's own comments (T-289), so it takes the note as well.
  const selfFilter = await resolveSelfFilter(
    client,
    args.session,
    retry,
    args.note,
  );
  const nudges = await openChangeNudges({
    client,
    projects: new Set([project]),
    issue: number,
    intervalSec: args.intervalSec,
    clock: args.clock,
    declare: args.invisible ? undefined : { kind: "spec_wait" },
    context: args.context,
  });

  let woke: TimelineItem[] = [];
  let cursor = baseline;
  let stateOutcome: SpecOutcome | null = null;
  let stateConfirmed = false;
  let batching = false;
  try {
    await runWatchLoop<TimelineItem>({
      poll: false,
      forever: true,
      timeoutSec,
      intervalSec: args.intervalSec,
      // Minor entries never wake a wait on their own: whatever wakes it
      // ends it with `feedback`, which is the very noise the tier exists to
      // spare a reviewing agent (T-694). They leave with the next urgent
      // entry, a verdict, or the stop flush.
      batching: {
        debounceSec: args.debounceSec,
        deferSec: Number.POSITIVE_INFINITY,
        isMinor,
      },
      baseline,
      retry,
      clock: args.clock,
      // Confirm a state-only result with another drain: a foreign event may
      // have committed between the empty timeline and its state GET. Once
      // entries arrive, preserve the full debounce and delivery order.
      shouldStop: () => stateOutcome !== null && stateConfirmed && !batching,
      wait: (maxMs) =>
        stateOutcome !== null && !batching
          ? Promise.resolve()
          : nudges.wait(maxMs),
      onQuiet: (_cursor, totalMs, held) =>
        args.note(
          quietNote("still waiting for a verdict", timeoutSec, totalMs, held),
        ),
      // No `types` filter: a plain comment — an amended requirement, a
      // question back — has to wake the waiter as surely as a verdict does.
      drain: async (after) => {
        const page = await drainTimeline(client, project, number, {
          after,
          ...(await selfFilter.params()),
        });
        // The loop retries this whole drain if either request fails. Do not
        // commit its cursor or state until both succeed: otherwise a failed
        // GET could skip entries that were fetched but never delivered.
        const nextInfo = await client.getSpec(project, number);
        stateConfirmed = stateOutcome !== null;
        stateOutcome = currentOutcome(nextInfo, expectedVersion);
        cursor = page.cursor ?? cursor;
        // Urgent entries only. Held minor ones never fall due here, so
        // letting them suppress a state-only stop — a withdrawal from this
        // very session, which the self-filter hides from the timeline —
        // would leave the wait hanging; the stop flush hands them over.
        batching ||= page.items.some((item) => !isMinor(item));
        return page;
      },
      onItems: (items, next) => {
        woke = items;
        cursor = next ?? cursor;
      },
      // Empty state-only outcomes leave through shouldStop, without an
      // onItems callback; the successful drain above holds their cursor.
      onEmpty: () => {},
    });
  } finally {
    nudges.close();
  }

  // After the drain, before the render: what woke this wait is usually a
  // comment, but a reference to the card is exactly the entry whose point is
  // the card it came from (T-286).
  const cards = await resolveActivityCards(
    client,
    woke.map((item) => ({ ...spelling, item, project, number })),
  );
  // Resolve cards first, then re-read immediately before rendering. An
  // intervening resubmission always takes precedence over an old withdrawal.
  const fresh = await readSpec();
  emit(
    woke,
    cursor,
    currentOutcome(fresh, expectedVersion) ?? {
      outcome: "feedback",
      review_status: fresh.review_status,
      unresolved_comments: fresh.unresolved_comments,
      carried_comments: carriedComments(fresh),
      version: fresh.current_version,
    },
    cards,
  );
  return 0;
}

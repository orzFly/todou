import type { AgentContext, TimelineComment, UserRef } from "@todou/shared";
import {
  authorKey,
  type RenderUnit,
} from "@/components/timeline/group-events.ts";

/**
 * How long one author may pause and still be in the same run (T-1161). The
 * user's choice, on a measure of 61 cards: 987 heads come to 447 at this,
 * and at no limit at all to 414.
 */
export const RUN_GAP_MS = 30 * 60_000;

/** What a run is made of: a unit of the timeline, or a comment being sent. */
export type RunUnit =
  | RenderUnit
  | { kind: "pending"; key: number; comment: TimelineComment };

export type Author = { user: UserRef; context: AgentContext | null };

/** Things one author did one after the other, under one head. */
export type Run = {
  /** `null` for what has no author: hidden comments, a kind of a newer server. */
  author: Author | null;
  units: RunUnit[];
  /** When the first of them happened, and the last. */
  from: string;
  to: string;
};

type Signed = { author: Author; from: string; to: string };

/** Who did a unit, and when it began and ended; `null` where nobody did. */
function signatureOf(unit: RunUnit): Signed | null {
  if (unit.kind === "hidden") return null;
  if (unit.kind === "group") {
    const first = unit.events[0];
    const last = unit.events.at(-1);
    if (!first || !last) return null;
    return {
      author: { user: first.actor, context: first.agent_context },
      from: first.created_at,
      to: last.created_at,
    };
  }
  const item = unit.kind === "pending" ? unit.comment : unit.item;
  // A type of a newer server's may come without either.
  if (item.type !== "comment" && item.type !== "event") return null;
  return {
    author: {
      user: item.type === "comment" ? item.author : item.actor,
      context: item.agent_context,
    },
    from: item.created_at,
    to: item.created_at,
  };
}

/** When the reader sees a unit to have happened; `null` where it shows none. */
export const shownAt = (unit: RunUnit): string | null =>
  signatureOf(unit)?.from ?? null;

/**
 * Whether the same author goes on. Another session of the same account is
 * another author: the badge in the head says which one it was. So is anybody
 * the reader may not be told of: they all come under one id (T-1055).
 */
function sameAuthor(a: Author, b: Author): boolean {
  return (
    a.user.hidden !== true &&
    authorKey(a.user, a.context) === authorKey(b.user, b.context)
  );
}

/**
 * Cut the units, in the order they are drawn, into runs. Anything somebody
 * else did ends one, and so does a line that stands for what is not on the
 * page: what comes after it is not known to follow on. The day changing does
 * not.
 *
 * Nothing is merged or moved here: a run is only which units share a head.
 */
export function runsOf(units: readonly RunUnit[]): Run[] {
  const runs: Run[] = [];
  for (const unit of units) {
    const signed = signatureOf(unit);
    const last = runs.at(-1);
    if (
      signed !== null &&
      last?.author != null &&
      sameAuthor(last.author, signed.author) &&
      Date.parse(signed.from) - Date.parse(last.to) <= RUN_GAP_MS
    ) {
      last.units.push(unit);
      last.to = signed.to;
    } else {
      runs.push({
        author: signed?.author ?? null,
        units: [unit],
        from: signed?.from ?? "",
        to: signed?.to ?? "",
      });
    }
  }
  return runs;
}

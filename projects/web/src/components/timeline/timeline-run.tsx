import {
  formatTimestamp,
  Timestamp,
  TimestampRange,
} from "@orz/ui/components/timestamp";
import { createContext, memo, useContext } from "react";
import { AgentContextBadge } from "@/components/shared/agent-badge.tsx";
import { PinnedEdge } from "@/components/shared/pinned-edge.tsx";
import { UserChip } from "@/components/shared/user-chip.tsx";
import type { Author } from "@/components/timeline/runs.ts";
import { STAND_IN } from "@/components/timeline/use-run-heads.ts";

/**
 * What an item of a run says of when it happened: the day is said over it, but
 * for the first item past midnight. Who did it is said over it as well.
 */
export type RunPlace = "time" | "datetime";

/** `null` around whatever says itself who did it. */
export const RunPlaceContext = createContext<RunPlace | null>(null);

export const useRunPlace = (): RunPlace | null => useContext(RunPlaceContext);

/** Where what a row holds starts: under its sentence. */
export const UNDER_SENTENCE = "ml-(--run-words)";

/** When an item of the timeline happened. */
export function RunTime({ at, place }: { at: string; place: RunPlace | null }) {
  return <Timestamp value={at} format={place ?? "datetime"} />;
}

/**
 * The head of a run (T-1161): the author's avatar at the top of the line that
 * goes down through the run's icons, and beside it a strip that says who and
 * how long. It stays under the page's title, which stands under the shell's
 * header, while the run goes by.
 *
 * A run that starts with a comment has a head already, in that comment's card.
 * There it stands in for that one, from when it goes under the title
 * (`useRunHeads`), and is out of sight until then.
 *
 * Laid over the rows of the timeline's grid that the run takes. Not a box
 * around them: a run gains and loses items as comments are hidden and more of
 * the timeline is loaded, and an item handed from one box to another mounts
 * anew, with the edit that was open in it gone.
 *
 * Out of the flow, so that it takes no height of its own. Its area is the
 * run's all the same, which is what the strip is held in. That starts with the
 * run, so the browser is not to anchor the page by it: with an entry of the run
 * getting longer over the reader, its top stays where it was (T-1312).
 */
export const RunHead = memo(function RunHead({
  author: { user, context },
  from,
  to,
  rows,
  standIn,
}: {
  author: Author;
  from: string;
  to: string;
  /** The grid lines the run lies between. */
  rows: string;
  standIn: boolean;
}) {
  return (
    <div
      data-run-head=""
      {...{ [STAND_IN]: standIn ? "" : undefined }}
      // What it says is said in the card as well.
      aria-hidden={standIn || undefined}
      className="todou-timeline-run absolute inset-x-0 top-(--run-rise) bottom-(--run-gap) [overflow-anchor:none]"
      style={{ gridRow: rows }}
    >
      <div
        data-header-follow=""
        data-makes-room={standIn ? "gone" : ""}
        className="todou-timeline-run-ground sticky top-[calc(var(--row-top)+var(--title-mirror)+var(--orz-vv-top,0px)-var(--orz-header-hide,0px))] z-10"
      >
        <div className="todou-timeline-run-strip flex items-center">
          <UserChip user={user} hung mirrored={standIn} />
          <AgentContextBadge context={context} mirrored={standIn} />
          <span className="todou-timeline-run-span ms-auto shrink-0 whitespace-nowrap">
            {formatTimestamp(from) === formatTimestamp(to) ? (
              <Timestamp value={from} />
            ) : (
              <TimestampRange start={from} end={to} />
            )}
          </span>
        </div>
        <PinnedEdge padded />
      </div>
    </div>
  );
});

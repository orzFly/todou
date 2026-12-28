import type { AgentContext, UserRef } from "@todou/shared";
import { clsx } from "clsx";
import type { ReactNode } from "react";
import { AgentContextBadge } from "@/components/shared/agent-badge.tsx";
import { CardLink } from "@/components/shared/card-link.tsx";
import { useReturnLinkState } from "@/components/shared/return-context.tsx";
import { UserChip } from "@/components/shared/user-chip.tsx";
import { RunTime, useRunPlace } from "@/components/timeline/timeline-run.tsx";
import {
  TIMELINE_ROW_NARROW,
  TIMELINE_TIME_NARROW,
} from "@/lib/timeline-time.ts";

/**
 * Centres what it holds on the row's first line: a box on the row's baseline,
 * whose own is that of the empty character its sheet puts first in it. Below
 * sm it is no box at all.
 */
const FIRST_LINE =
  "todou-event-head-row-beside sm:inline-flex sm:shrink-0 sm:items-center sm:self-baseline";

/** The same below sm, for a row that is a flex line there too. */
const FIRST_LINE_NARROW =
  "todou-event-head-row-beside items-center max-sm:inline-flex max-sm:shrink-0 max-sm:self-baseline";

/** The actor's name: one notch above the sentence it starts. */
export const EVENT_ACTOR_NAME = "todou-event-head-row-name";

/**
 * The first line of an event, of a group of them and of a collapsed run:
 * icon, actor, sentence, time. One component, where there were three copies
 * of it in `EventRow`, `ListGroup` and `CollapsedGroup` that a later edit
 * could only ever have moved one of (T-616).
 *
 * Below sm the row is plain inline flow — the whole event wraps like a
 * sentence (GitHub mobile), because truncate and a title tooltip are
 * unreadable without hover, and the time floats to the right edge. From sm
 * up it is one flex line on the text's baseline. The {" "} separators exist
 * for the inline mode only: whitespace-only flex items are never rendered,
 * so the flex line still spaces purely by gap.
 *
 * A sentence that wraps there makes the row taller than a line. What stands
 * beside it then keeps to the first one, where a part centred on the row
 * would come to stand below the name it belongs to (T-1097).
 *
 * In a run (T-1161) the head of the run says who. The first row beside a
 * groove still names them, and its icon follows the name, as the avatar has
 * the icon's place; every other row is its icon and its sentence, short
 * enough to be a flex line on a phone as well.
 */
export function EventHeadRow({
  id,
  icon,
  actor,
  summary,
  toggle,
  time,
  children,
}: {
  /** The row's own `#event-N`, when it is a single event's. */
  id?: string;
  icon: ReactNode;
  /** Who acted; `null` inside an expanded group, whose header named them. */
  actor: { user: UserRef; context: AgentContext | null } | null;
  /**
   * The sentence as plain text. Given, the sentence is cut to one line from
   * sm up and this is its tooltip; absent, it wraps.
   */
  summary?: string;
  /** A control just before the time: a group's expander. */
  toggle?: ReactNode;
  time: {
    at: string;
    /** Where the time links to; without one it is plain text. */
    link?: { slug: string; issueNumber: number; hash: string };
  };
  children: ReactNode;
}) {
  const returnState = useReturnLinkState();
  const place = useRunPlace();
  // A row inside an expanded group is not one of the run's items: the group
  // is, and its rows may lie days apart.
  const run = actor === null ? null : place;
  const nameless = run !== null && !run.lead;
  const stamp = <RunTime at={time.at} place={run} />;
  const wraps = summary === undefined;
  const beside = clsx(
    wraps ? FIRST_LINE : "sm:inline-flex sm:shrink-0 sm:self-center",
    nameless && FIRST_LINE_NARROW,
  );
  const timeClass = clsx(
    "todou-event-head-row-time shrink-0 whitespace-nowrap",
    !nameless && TIMELINE_TIME_NARROW,
  );
  // Text aligns on its baseline; icons and controls center independently.
  const mark = (
    <span
      className={clsx(
        "todou-event-head-row-icon inline-flex align-middle",
        beside,
      )}
    >
      {icon}
    </span>
  );
  return (
    <div
      id={id}
      data-slot="event-head-row"
      data-run={run === null ? undefined : run.lead ? "lead" : "rest"}
      className={
        nameless
          ? "todou-event-head-row flex items-baseline"
          : clsx(
              "todou-event-head-row sm:flex sm:items-baseline",
              TIMELINE_ROW_NARROW,
            )
      }
    >
      {run?.lead !== true && <>{mark} </>}
      {actor !== null && !nameless && (
        <>
          <UserChip
            user={actor.user}
            nameClassName={EVENT_ACTOR_NAME}
            face={run === null}
          />{" "}
          {actor.context && (
            <span className={clsx("max-sm:contents", beside)}>
              <AgentContextBadge
                context={actor.context}
                className="align-middle"
              />
            </span>
          )}{" "}
        </>
      )}
      {run?.lead === true && <>{mark} </>}
      {wraps ? (
        <span className="todou-event-head-row-sentence min-w-0 flex-1 wrap-anywhere sm:flex sm:min-w-36 sm:flex-wrap sm:items-baseline">
          {children}
        </span>
      ) : (
        // The padding/negative-margin pair buys vertical room inside the
        // clipping box — a link's focus ring stands outside its line box,
        // and truncate's overflow:hidden would shear it off — while leaving
        // the row exactly as tall as before.
        <span
          className="min-w-0 flex-1 wrap-anywhere sm:-my-1 sm:truncate sm:py-1"
          title={summary}
        >
          {children}
        </span>
      )}{" "}
      {toggle !== undefined && (
        <>
          {/* Below sm a line of its own, its words under the avatar and over
              what the group holds: wrapped where the sentence happened to
              end, it stood in line with neither (T-1104). */}
          {!nameless && <br className="sm:hidden" />}
          <span className={clsx(!nameless && "max-sm:ms-2.5", beside)}>
            {toggle}
          </span>{" "}
        </>
      )}
      {time.link === undefined ? (
        <span className={timeClass}>{stamp}</span>
      ) : (
        <CardLink
          slug={time.link.slug}
          number={time.link.issueNumber}
          hash={time.link.hash}
          // The anchor is a destination, not a scroll: arriving at it is
          // useTimelineAnchor's job, and a group may have to open first.
          hashScrollIntoView={false}
          state={returnState}
          className={timeClass}
        >
          {stamp}
        </CardLink>
      )}
    </div>
  );
}

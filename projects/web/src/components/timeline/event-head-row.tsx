import { cn } from "@orz/ui";
import { Timestamp } from "@orz/ui/components/timestamp";
import { Link } from "@tanstack/react-router";
import type { AgentContext, UserRef } from "@todou/shared";
import type { ReactNode } from "react";
import { AgentContextBadge } from "@/components/shared/agent-badge.tsx";
import { useReturnLinkState } from "@/components/shared/return-context.tsx";
import { UserChip } from "@/components/shared/user-chip.tsx";
import {
  TIMELINE_ROW_NARROW,
  TIMELINE_TIME_NARROW,
} from "@/lib/timeline-time.ts";

/** The actor's name: one notch above the sentence it starts. */
export const EVENT_ACTOR_NAME = "font-medium text-foreground text-ui";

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
  const stamp = <Timestamp value={time.at} />;
  const timeClass = cn(
    "shrink-0 text-ui-sm whitespace-nowrap text-muted-foreground",
    TIMELINE_TIME_NARROW,
  );
  return (
    <div
      id={id}
      data-slot="event-head-row"
      className={cn(
        "py-1.5 pl-1 text-ui text-muted-foreground sm:flex sm:items-baseline sm:gap-2",
        TIMELINE_ROW_NARROW,
      )}
    >
      {/* Text aligns on its baseline; icons and controls center independently. */}
      <span className="inline-flex shrink-0 align-middle sm:self-center">
        {icon}
      </span>{" "}
      {actor !== null && (
        <>
          <UserChip user={actor.user} nameClassName={EVENT_ACTOR_NAME} />{" "}
          <AgentContextBadge
            context={actor.context}
            className="align-middle sm:self-center"
          />{" "}
        </>
      )}
      {summary === undefined ? (
        <span className="min-w-0 flex-1 wrap-anywhere">{children}</span>
      ) : (
        // The padding/negative-margin pair buys vertical room inside the
        // clipping box — a UserChip's bot badge is positioned outside its
        // line box, and truncate's overflow:hidden would shear it off —
        // while leaving the row exactly as tall as before.
        <span
          className="min-w-0 flex-1 wrap-anywhere sm:-my-1 sm:truncate sm:py-1"
          title={summary}
        >
          {children}
        </span>
      )}{" "}
      {toggle !== undefined && <>{toggle} </>}
      {time.link === undefined ? (
        <span className={timeClass}>{stamp}</span>
      ) : (
        <Link
          to="/projects/$slug/issues/$number"
          params={{
            slug: time.link.slug,
            number: String(time.link.issueNumber),
          }}
          hash={time.link.hash}
          // The anchor is a destination, not a scroll: arriving at it is
          // useTimelineAnchor's job, and a group may have to open first.
          hashScrollIntoView={false}
          state={returnState}
          className={cn(timeClass, "hover:underline")}
        >
          {stamp}
        </Link>
      )}
    </div>
  );
}

import {
  formatTimestamp,
  Timestamp,
  TimestampRange,
} from "@orz/ui/components/timestamp";
import { useMediaQuery } from "@orz/ui/hooks/use-media-query";
import { Link } from "@tanstack/react-router";
import type { UserRef } from "@todou/shared";
import { clsx } from "clsx";
import { createContext, memo, useContext } from "react";
import { AgentContextBadge } from "@/components/shared/agent-badge.tsx";
import {
  displayNameOf,
  UserAvatar,
  UserChip,
} from "@/components/shared/user-chip.tsx";
import type { Author } from "@/components/timeline/runs.ts";
import { MD_UP } from "@/lib/breakpoints.ts";
import { useSkinShell } from "@/lib/skin-shell.ts";

/**
 * How the head of a run is drawn (T-1161), the user's pick out of twenty.
 *
 * `groove`: beside the run, a groove as long as it is, with the author's
 * avatar a block in it that slides along as the reader goes. The name stands
 * in the head of the run's first item. It takes the gutter a card has from
 * `md` up.
 *
 * `strip`: over the run, a bar with the author in it that stays under the
 * page's title while the run goes by.
 */
export type RunForm = "groove" | "strip";

export function useRunForm(): RunForm {
  // The window's width, as the media query that opens the gutter asks it.
  const wide = useMediaQuery(MD_UP);
  const { cardGutter } = useSkinShell();
  return wide && cardGutter ? "groove" : "strip";
}

/** What an item of a run leaves to the head of it. */
export type RunPlace = {
  form: RunForm;
  /** This item names the author: the first one beside a groove. */
  lead: boolean;
  /** Its time says the day as well. */
  dated: boolean;
};

const PLACES = new Map<string, RunPlace>();

/** One object for each place there is, so that a memoized item stays put. */
export function runPlace(
  form: RunForm,
  lead: boolean,
  dated: boolean,
): RunPlace {
  const key = `${form} ${lead} ${dated}`;
  const known = PLACES.get(key);
  if (known) return known;
  const place = { form, lead, dated };
  PLACES.set(key, place);
  return place;
}

/** `null` around whatever no run holds, which carries a head of its own. */
export const RunPlaceContext = createContext<RunPlace | null>(null);

export const useRunPlace = (): RunPlace | null => useContext(RunPlaceContext);

/** Where what a row holds starts: under its sentence, whatever stands before. */
export const underSentence = (place: RunPlace | null): string =>
  place === null
    ? "ml-6.5 max-sm:ml-5.5 md:ml-10"
    : place.form === "groove"
      ? "ml-10"
      : "ml-6.5";

/** When an item of a run happened: the day is the head's to say. */
export function RunTime({ at, place }: { at: string; place: RunPlace | null }) {
  return (
    <Timestamp
      value={at}
      format={place === null || place.dated ? "datetime" : "time"}
    />
  );
}

/**
 * The avatar in the groove, which says who this is once the name has scrolled
 * away. The name's own link is what the keyboard and a screen reader have.
 */
function Face({ user }: { user: UserRef }) {
  const avatar = (
    <UserAvatar user={user} className="todou-timeline-run-avatar" aria-hidden />
  );
  // Somebody the reader may not be told of has no page (T-1055).
  if (user.hidden === true) return avatar;
  return (
    <Link
      to="/users/$ref"
      params={{ ref: user.login }}
      title={displayNameOf(user)}
      className="flex"
      aria-hidden
      tabIndex={-1}
    >
      {avatar}
    </Link>
  );
}

/** Under the page's title, which stands under the shell's header. */
const UNDER_TITLE =
  "top-[calc(var(--row-top)+var(--title-mirror)+var(--orz-vv-top,0px)-var(--orz-header-hide,0px))]";
const UNDER_TITLE_ROOM =
  "top-[calc(var(--row-top)+var(--title-mirror)+0.375rem+var(--orz-vv-top,0px)-var(--orz-header-hide,0px))]";

/**
 * The head of a run, laid over the rows of the timeline's grid that the run
 * takes. Not a box around them: a run gains and loses items as comments are
 * hidden and more of the timeline is loaded, and an item handed from one box
 * to another mounts anew, with the edit that was open in it gone.
 *
 * Out of the flow, so that it takes no height of its own. Its area is the
 * run's all the same, which is what the avatar and the strip are held in.
 */
export const RunHead = memo(function RunHead({
  form,
  author: { user, context },
  from,
  to,
  rows,
}: {
  form: RunForm;
  author: Author;
  from: string;
  to: string;
  /** The grid lines the run lies between. */
  rows: string;
}) {
  if (form === "groove") {
    return (
      <div
        data-run-head=""
        className="todou-timeline-run absolute top-0 bottom-(--run-gap) -left-0.5 w-8"
        style={{ gridRow: rows }}
      >
        <div
          className={clsx(
            "todou-timeline-run-groove absolute",
            user.kind === "machine"
              ? // Half of what the hexagon is taller by at either end, so that
                // it stays level with the name.
                "todou-timeline-run-groove--shape-hexagon inset-x-0 -inset-y-[1.75px]"
              : "inset-0",
          )}
        />
        <div
          data-header-follow=""
          className={clsx(
            "todou-timeline-run-face sticky z-10 flex justify-center",
            UNDER_TITLE_ROOM,
          )}
        >
          <Face user={user} />
        </div>
      </div>
    );
  }
  return (
    <div
      data-run-head=""
      className="todou-timeline-run absolute inset-x-0 top-0 bottom-(--run-gap)"
      style={{ gridRow: rows }}
    >
      <div
        data-header-follow=""
        className={clsx("todou-timeline-run-ground sticky z-10", UNDER_TITLE)}
      >
        <div className="todou-timeline-run-strip flex items-center">
          <UserChip user={user} />
          <AgentContextBadge context={context} />
          <span className="todou-timeline-run-span ms-auto shrink-0 whitespace-nowrap">
            {formatTimestamp(from) === formatTimestamp(to) ? (
              <Timestamp value={from} />
            ) : (
              <TimestampRange start={from} end={to} />
            )}
          </span>
        </div>
      </div>
    </div>
  );
});
